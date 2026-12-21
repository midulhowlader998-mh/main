/**
 * Payout service (steps 126-130): creator/seller earnings payout.
 *
 * Flow: creator requests -> server recomputes the balance from ledger
 * entries and reserves (holds) the amount in the same lock -> admin
 * approves (second, different admin when the recipient changed) ->
 * a different admin dispatches through a host-registered licensed
 * provider -> paid ONLY on exact provider echo + ledger settlement
 * entry. No provider is connected today, so dispatch is honestly
 * blocked (503, blockedReason recorded) and nothing is ever marked
 * paid. In-memory reference store; migrations/ holds the matching
 * PostgreSQL schema (not applied to a live database here).
 */
import { createHash, randomUUID } from "node:crypto";
import { PayoutError } from "./errors.ts";
import {
  PAYOUT_BATCH_LABELS,
  PAYOUT_LABELS,
  buildPayoutPresentation,
  formatPayoutMinor,
} from "./presentation.ts";
import type {
  EarningsAccountView,
  PayoutActor,
  PayoutApprovalView,
  PayoutAuditEvent,
  PayoutBalanceView,
  PayoutBatchStatus,
  PayoutBatchView,
  PayoutBlockedReason,
  PayoutDestinationView,
  PayoutProviderAdapter,
  PayoutRequestView,
  PayoutServiceConfig,
  PayoutStatus,
  ProviderPayoutResult,
} from "./types.ts";

export const PAYOUT_PERMISSIONS = {
  request: "payout:request",
  read: "payout:read",
  approve: "payout:approve",
  dispatch: "payout:dispatch",
} as const;

const ACTIVE_RESERVATION: ReadonlySet<PayoutStatus> = new Set([
  "pending_approval",
  "pending_second_approval",
  "approved",
  "dispatching",
  "pending_provider_confirmation",
  "pending_verification",
  "provider_error",
  "settlement_pending",
  "quarantined",
]);

interface PayoutRecord {
  id: string;
  tenantId: string;
  creatorAccountId: string;
  amountMinor: number;
  currency: string;
  status: PayoutStatus;
  blockedReason: PayoutBlockedReason;
  destinationId: string;
  destinationVersion: number;
  destinationMaskedRef: string;
  destinationLast4: string | null;
  destinationChangedSinceRequest: boolean;
  requiredApprovals: number;
  approvals: PayoutApprovalView[];
  batchId: string | null;
  providerPayoutId: string | null;
  settlementEntryId: string | null;
  failureReason: string | null;
  rejectionReason: string | null;
  dispatchIdempotencyKey: string;
  createdAt: string;
  updatedAt: string;
}

interface BatchRecord {
  id: string;
  tenantId: string;
  currency: string;
  requestIds: string[];
  createdBy: string;
  dispatchAttempted: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ProviderRegistration {
  id: string;
  currencies: readonly string[];
  adapter: PayoutProviderAdapter;
  enabled: boolean;
}

const SECRET_FIELD = /(secret|api[-_]?key|password|token|credential|private[-_]?key)/i;

function isSafePositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

function assertId(v: unknown, field: string): string {
  if (typeof v !== "string" || v.trim().length === 0 || v.length > 200) {
    throw new PayoutError("VALIDATION_FAILED", { field });
  }
  return v;
}

function requireIdempotencyKey(v: unknown): string {
  if (typeof v !== "string" || v.trim().length === 0 || v.length > 200) {
    throw new PayoutError("IDEMPOTENCY_KEY_REQUIRED");
  }
  return v;
}

export class PayoutService {
  private readonly config: PayoutServiceConfig;
  private readonly requests = new Map<string, PayoutRecord>();
  private readonly batches = new Map<string, BatchRecord>();
  /** scope -> { payloadHash, recordId } for request/batch creation. */
  private readonly idempotency = new Map<string, { payloadHash: string; recordId: string }>();
  private readonly creationTimes = new Map<string, number[]>();
  private provider: ProviderRegistration | null = null;
  private lock: Promise<void> = Promise.resolve();

  constructor(config: PayoutServiceConfig) {
    this.config = config;
  }

  // -- host-only provider registration (never routed) --------------------

  registerProvider(input: {
    id: string;
    currencies: readonly string[];
    adapter: PayoutProviderAdapter;
    enabled?: boolean;
    [key: string]: unknown;
  }): void {
    for (const key of Object.keys(input)) {
      if (SECRET_FIELD.test(key)) {
        throw new PayoutError("SENSITIVE_DATA_FORBIDDEN", { field: key });
      }
    }
    const id = assertId(input.id, "providerId");
    if (
      !Array.isArray(input.currencies) ||
      input.currencies.length === 0 ||
      input.currencies.some((c) => !/^[A-Z]{3}$/.test(c)) ||
      !input.adapter ||
      typeof input.adapter.sendPayout !== "function"
    ) {
      throw new PayoutError("VALIDATION_FAILED", { field: "provider" });
    }
    this.provider = {
      id,
      currencies: [...input.currencies],
      adapter: input.adapter,
      enabled: input.enabled !== false,
    };
  }

  /** Public provider view: id/currencies/enabled only, never secrets. */
  providerStatus(): { configured: boolean; id: string | null; currencies: string[]; enabled: boolean } {
    return this.provider
      ? { configured: true, id: this.provider.id, currencies: [...this.provider.currencies], enabled: this.provider.enabled }
      : { configured: false, id: null, currencies: [], enabled: false };
  }

  // -- helpers -------------------------------------------------------------

  private now(): Date {
    return this.config.now ? this.config.now() : new Date();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private newId(prefix: string): string {
    return this.config.idFactory ? this.config.idFactory(prefix) : `${prefix}_${randomUUID()}`;
  }

  private assertEnabled(): void {
    if (this.config.enabled === false) throw new PayoutError("PAYOUT_DISABLED");
  }

  private has(actor: PayoutActor, permission: string): boolean {
    return actor.permissions.includes(permission);
  }

  private isAdmin(actor: PayoutActor): boolean {
    return this.has(actor, PAYOUT_PERMISSIONS.approve) || this.has(actor, PAYOUT_PERMISSIONS.dispatch);
  }

  private assertStepUp(actor: PayoutActor): void {
    const maxAgeMs = (this.config.stepUpMaxAgeMinutes ?? 5) * 60_000;
    const verifiedAt = actor.stepUpVerifiedAt ? Date.parse(actor.stepUpVerifiedAt) : Number.NaN;
    const ageMs = this.now().getTime() - verifiedAt;
    if (!Number.isFinite(ageMs) || ageMs > maxAgeMs || ageMs < -60_000) {
      throw new PayoutError("STEP_UP_REQUIRED");
    }
  }

  /** Serialize mutations; provider calls happen outside via claim/finalize. */
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async audit(event: Omit<PayoutAuditEvent, "at">): Promise<void> {
    if (!this.config.onAudit) return;
    try {
      await this.config.onAudit({ ...event, at: this.nowIso() });
    } catch {
      // Audit sink failure must not rewrite a money outcome; the host
      // binds a durable sink and monitors its own failures.
    }
  }

  private auditFor(
    kind: PayoutAuditEvent["kind"],
    actor: PayoutActor,
    record: PayoutRecord | null,
    batchId: string | null = null,
  ): Promise<void> {
    return this.audit({
      kind,
      tenantId: record?.tenantId ?? actor.tenantId,
      payoutRequestId: record?.id ?? null,
      batchId,
      actorAccountId: actor.accountId,
      amountMinor: record?.amountMinor ?? null,
      currency: record?.currency ?? null,
    });
  }

  /**
   * Recompute the ledger balance from entries. Any malformed entry,
   * currency mismatch, duplicate id or negative sum is a mismatch —
   * no value is trusted and no payout proceeds.
   */
  private ledgerSum(account: EarningsAccountView): number {
    const seen = new Set<string>();
    let sum = 0n;
    for (const entry of account.entries) {
      if (
        !entry ||
        typeof entry.id !== "string" ||
        seen.has(entry.id) ||
        !isSafePositiveInt(entry.amountMinor) ||
        entry.currency !== account.currency ||
        (entry.direction !== "credit" && entry.direction !== "debit")
      ) {
        throw new PayoutError("LEDGER_MISMATCH");
      }
      seen.add(entry.id);
      sum += entry.direction === "credit" ? BigInt(entry.amountMinor) : -BigInt(entry.amountMinor);
    }
    if (sum < 0n || sum > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new PayoutError("LEDGER_MISMATCH");
    }
    return Number(sum);
  }

  private activeReservations(tenantId: string, creatorAccountId: string): PayoutRecord[] {
    return [...this.requests.values()]
      .filter(
        (r) =>
          r.tenantId === tenantId &&
          r.creatorAccountId === creatorAccountId &&
          ACTIVE_RESERVATION.has(r.status),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  private reservedTotal(tenantId: string, creatorAccountId: string): number {
    let total = 0n;
    for (const r of this.activeReservations(tenantId, creatorAccountId)) {
      total += BigInt(r.amountMinor);
    }
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new PayoutError("LEDGER_MISMATCH");
    return Number(total);
  }

  /**
   * FIFO coverage: earlier reservations are covered first. A refund
   * that drops the ledger sum below this request's cumulative share
   * blocks approval/dispatch honestly instead of paying invented money.
   */
  private assertCovered(record: PayoutRecord, ledgerBalanceMinor: number): void {
    let cumulative = 0n;
    for (const r of this.activeReservations(record.tenantId, record.creatorAccountId)) {
      cumulative += BigInt(r.amountMinor);
      if (r.id === record.id) break;
    }
    if (cumulative > BigInt(ledgerBalanceMinor)) {
      record.blockedReason = "insufficient_after_refund";
      record.updatedAt = this.nowIso();
      throw new PayoutError("INSUFFICIENT_AFTER_REFUND");
    }
  }

  private async earningsFor(actor: PayoutActor): Promise<EarningsAccountView> {
    const account = await this.config.ledger.readEarningsAccount(actor);
    if (!account || account.tenantId !== actor.tenantId || account.accountId !== actor.accountId) {
      // Missing/foreign account is indistinguishable: no oracle.
      throw new PayoutError("PAYOUT_NOT_FOUND");
    }
    if (!/^[A-Z]{3}$/.test(account.currency)) throw new PayoutError("LEDGER_MISMATCH");
    return account;
  }

  /** Ledger account of a request's creator, read as the admin actor. */
  private async earningsForRecord(
    actor: PayoutActor,
    record: PayoutRecord,
  ): Promise<EarningsAccountView> {
    const creatorActor: PayoutActor = {
      ...actor,
      accountId: record.creatorAccountId,
      tenantId: record.tenantId,
    };
    const account = await this.config.ledger.readEarningsAccount(creatorActor);
    if (
      !account ||
      account.tenantId !== record.tenantId ||
      account.accountId !== record.creatorAccountId ||
      account.currency !== record.currency
    ) {
      throw new PayoutError("LEDGER_MISMATCH");
    }
    return account;
  }

  private async verifiedDestination(
    actor: PayoutActor,
    destinationId: string,
    ownerAccountId: string,
    tenantId: string,
  ): Promise<PayoutDestinationView> {
    const dest = await this.config.destinations.readDestination(actor, destinationId);
    if (
      !dest ||
      dest.tenantId !== tenantId ||
      dest.ownerAccountId !== ownerAccountId ||
      dest.status !== "verified" ||
      !Number.isSafeInteger(dest.version) ||
      dest.version < 1 ||
      typeof dest.maskedRef !== "string" ||
      dest.maskedRef.length === 0
    ) {
      throw new PayoutError("DESTINATION_NOT_VERIFIED");
    }
    return dest;
  }

  private recordForActor(actor: PayoutActor, id: string): PayoutRecord {
    const record = this.requests.get(id);
    if (
      !record ||
      record.tenantId !== actor.tenantId ||
      (record.creatorAccountId !== actor.accountId && !this.isAdmin(actor))
    ) {
      throw new PayoutError("PAYOUT_NOT_FOUND");
    }
    return record;
  }

  private view(record: PayoutRecord): PayoutRequestView {
    return {
      id: record.id,
      tenantId: record.tenantId,
      creatorAccountId: record.creatorAccountId,
      amountMinor: record.amountMinor,
      currency: record.currency,
      status: record.status,
      blockedReason: record.blockedReason,
      destination: {
        id: record.destinationId,
        version: record.destinationVersion,
        maskedRef: record.destinationMaskedRef,
        last4: record.destinationLast4,
      },
      destinationChangedSinceRequest: record.destinationChangedSinceRequest,
      requiredApprovals: record.requiredApprovals,
      approvals: record.approvals.map((a) => ({ ...a })),
      batchId: record.batchId,
      providerPayoutId: record.providerPayoutId,
      settlementEntryId: record.settlementEntryId,
      failureReason: record.failureReason,
      rejectionReason: record.rejectionReason,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      presentation: buildPayoutPresentation(record),
    };
  }

  // -- balance + request ---------------------------------------------------

  async getBalance(actor: PayoutActor): Promise<PayoutBalanceView> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.read) && !this.has(actor, PAYOUT_PERMISSIONS.request)) {
      throw new PayoutError("FORBIDDEN");
    }
    return this.withLock(async () => {
      const account = await this.earningsFor(actor);
      const ledgerBalanceMinor = this.ledgerSum(account);
      const reservedMinor = this.reservedTotal(actor.tenantId, actor.accountId);
      const availableMinor = Math.max(0, ledgerBalanceMinor - reservedMinor);
      const shortfallMinor = Math.max(0, reservedMinor - ledgerBalanceMinor);
      const money = (label: { bn: string; en: string }, amount: number) => ({
        label: { ...label },
        formatted: {
          bn: formatPayoutMinor(amount, account.currency, "bn"),
          en: formatPayoutMinor(amount, account.currency, "en"),
        },
      });
      return {
        accountId: account.accountId,
        currency: account.currency,
        accountStatus: account.status,
        ledgerBalanceMinor,
        reservedMinor,
        availableMinor,
        shortfallMinor,
        entryCount: account.entries.length,
        presentation: {
          ledgerBalance: money(PAYOUT_LABELS.ledgerBalance, ledgerBalanceMinor),
          reserved: money(PAYOUT_LABELS.reserved, reservedMinor),
          available: money(PAYOUT_LABELS.available, availableMinor),
          emptyLabel: account.entries.length === 0 ? { ...PAYOUT_LABELS.emptyEarnings } : null,
        },
      };
    });
  }

  async requestPayout(
    actor: PayoutActor,
    input: {
      amountMinor: number;
      destinationId: string;
      idempotencyKey: string;
      /** Client currency claim: checked against the ledger, never trusted. */
      currency?: string;
    },
  ): Promise<{ request: PayoutRequestView; deduplicated: boolean }> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.request)) throw new PayoutError("FORBIDDEN");
    this.assertStepUp(actor);
    if (!isSafePositiveInt(input.amountMinor)) {
      throw new PayoutError("VALIDATION_FAILED", { field: "amountMinor" });
    }
    const destinationId = assertId(input.destinationId, "destinationId");
    const key = requireIdempotencyKey(input.idempotencyKey);
    const min = this.config.minAmountMinor ?? 1;
    if (input.amountMinor < min) throw new PayoutError("VALIDATION_FAILED", { field: "amountMinor" });

    return this.withLock(async () => {
      const scope = `${actor.tenantId}:${actor.accountId}:payout.request:${key}`;
      const payloadHash = createHash("sha256")
        .update(JSON.stringify([input.amountMinor, destinationId]))
        .digest("hex");
      const prior = this.idempotency.get(scope);
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new PayoutError("IDEMPOTENCY_CONFLICT");
        const existing = this.requests.get(prior.recordId);
        if (existing) return { request: this.view(existing), deduplicated: true };
      }

      // Abuse guard counts new creations only, never replays.
      const limit = this.config.rateLimit ?? { max: 10, windowMs: 3_600_000 };
      const nowMs = this.now().getTime();
      const creatorKey = `${actor.tenantId}:${actor.accountId}`;
      const times = (this.creationTimes.get(creatorKey) ?? [])
        .filter((t) => nowMs - t < limit.windowMs);
      if (times.length >= limit.max) throw new PayoutError("RATE_LIMITED");

      const account = await this.earningsFor(actor);
      if (input.currency !== undefined && input.currency !== account.currency) {
        throw new PayoutError("VALIDATION_FAILED", { field: "currency" });
      }
      if (account.status !== "active") throw new PayoutError("ACCOUNT_NOT_ACTIVE");
      const dest = await this.verifiedDestination(
        actor,
        destinationId,
        actor.accountId,
        actor.tenantId,
      );
      const ledgerBalanceMinor = this.ledgerSum(account);
      const available = ledgerBalanceMinor - this.reservedTotal(actor.tenantId, actor.accountId);
      if (input.amountMinor > available) throw new PayoutError("INSUFFICIENT_BALANCE");

      // Reservation and balance check share this lock: the same money
      // cannot be promised to two requests.
      const record: PayoutRecord = {
        id: this.newId("po"),
        tenantId: actor.tenantId,
        creatorAccountId: actor.accountId,
        amountMinor: input.amountMinor,
        currency: account.currency,
        status: "pending_approval",
        blockedReason: null,
        destinationId: dest.id,
        destinationVersion: dest.version,
        destinationMaskedRef: dest.maskedRef,
        destinationLast4: dest.last4 ?? null,
        destinationChangedSinceRequest: false,
        requiredApprovals: 1,
        approvals: [],
        batchId: null,
        providerPayoutId: null,
        settlementEntryId: null,
        failureReason: null,
        rejectionReason: null,
        dispatchIdempotencyKey: createHash("sha256")
          .update(JSON.stringify([actor.tenantId, actor.accountId, key, "dispatch"]))
          .digest("hex"),
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.requests.set(record.id, record);
      this.idempotency.set(scope, { payloadHash, recordId: record.id });
      times.push(nowMs);
      this.creationTimes.set(creatorKey, times);
      await this.auditFor("requested", actor, record);
      return { request: this.view(record), deduplicated: false };
    });
  }

  async listOwnRequests(
    actor: PayoutActor,
    filter: { status?: PayoutStatus; limit?: number } = {},
  ): Promise<PayoutRequestView[]> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.read) && !this.has(actor, PAYOUT_PERMISSIONS.request)) {
      throw new PayoutError("FORBIDDEN");
    }
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 100);
    return [...this.requests.values()]
      .filter(
        (r) =>
          r.tenantId === actor.tenantId &&
          r.creatorAccountId === actor.accountId &&
          (filter.status === undefined || r.status === filter.status),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, limit)
      .map((r) => this.view(r));
  }

  async getRequest(actor: PayoutActor, id: string): Promise<PayoutRequestView> {
    this.assertEnabled();
    if (
      !this.has(actor, PAYOUT_PERMISSIONS.read) &&
      !this.has(actor, PAYOUT_PERMISSIONS.request) &&
      !this.isAdmin(actor)
    ) {
      throw new PayoutError("FORBIDDEN");
    }
    return this.view(this.recordForActor(actor, assertId(id, "id")));
  }

  /** Admin approval/batch queue for the actor's tenant scope. */
  async listAdminQueue(
    actor: PayoutActor,
    filter: { status?: PayoutStatus; limit?: number } = {},
  ): Promise<PayoutRequestView[]> {
    this.assertEnabled();
    if (!this.isAdmin(actor)) throw new PayoutError("FORBIDDEN");
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 100);
    return [...this.requests.values()]
      .filter(
        (r) =>
          r.tenantId === actor.tenantId &&
          (filter.status === undefined || r.status === filter.status),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((r) => this.view(r));
  }

  async cancelRequest(actor: PayoutActor, id: string): Promise<PayoutRequestView> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.request)) throw new PayoutError("FORBIDDEN");
    return this.withLock(async () => {
      const record = this.requests.get(assertId(id, "id"));
      if (!record || record.tenantId !== actor.tenantId || record.creatorAccountId !== actor.accountId) {
        throw new PayoutError("PAYOUT_NOT_FOUND");
      }
      if (
        record.status !== "pending_approval" &&
        record.status !== "pending_second_approval" &&
        record.status !== "approved"
      ) {
        throw new PayoutError("INVALID_STATE", { status: record.status });
      }
      if (record.batchId !== null) throw new PayoutError("INVALID_STATE", { reason: "batched" });
      record.status = "cancelled";
      record.blockedReason = null;
      record.updatedAt = this.nowIso();
      await this.auditFor("cancelled", actor, record);
      return this.view(record);
    });
  }

  // -- approval --------------------------------------------------------------

  async approveRequest(actor: PayoutActor, id: string): Promise<PayoutRequestView> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.approve)) throw new PayoutError("FORBIDDEN");
    this.assertStepUp(actor);
    return this.withLock(async () => {
      const record = this.requests.get(assertId(id, "id"));
      if (!record || record.tenantId !== actor.tenantId) {
        throw new PayoutError("PAYOUT_NOT_FOUND");
      }
      if (record.creatorAccountId === actor.accountId) throw new PayoutError("FORBIDDEN");
      if (record.status !== "pending_approval" && record.status !== "pending_second_approval") {
        throw new PayoutError("INVALID_STATE", { status: record.status });
      }
      if (record.approvals.some((a) => a.adminAccountId === actor.accountId)) {
        throw new PayoutError("SAME_APPROVER");
      }
      // Recipient re-verified at decision time; a change since the
      // request raises the bar to two different admins.
      let dest: PayoutDestinationView;
      try {
        dest = await this.verifiedDestination(
          actor,
          record.destinationId,
          record.creatorAccountId,
          record.tenantId,
        );
      } catch (err) {
        record.blockedReason = "destination_not_verified";
        record.updatedAt = this.nowIso();
        throw err;
      }
      const changed = dest.version !== record.destinationVersion;
      if (changed && record.approvals.length === 0) {
        record.destinationChangedSinceRequest = true;
        record.requiredApprovals = 2;
        record.blockedReason = "destination_changed";
        record.destinationVersion = dest.version;
        record.destinationMaskedRef = dest.maskedRef;
        record.destinationLast4 = dest.last4 ?? null;
        await this.auditFor("second_approval_required", actor, record);
      } else if (changed) {
        // Changed again between approvals: restart the approval pair
        // against the newest verified recipient.
        record.destinationChangedSinceRequest = true;
        record.requiredApprovals = 2;
        record.approvals = [];
        record.blockedReason = "destination_changed";
        record.destinationVersion = dest.version;
        record.destinationMaskedRef = dest.maskedRef;
        record.destinationLast4 = dest.last4 ?? null;
        await this.auditFor("second_approval_required", actor, record);
      }
      const account = await this.earningsForRecord(actor, record);
      this.assertCovered(record, this.ledgerSum(account));

      record.approvals.push({
        adminAccountId: actor.accountId,
        destinationVersion: record.destinationVersion,
        at: this.nowIso(),
      });
      if (record.approvals.length >= record.requiredApprovals) {
        record.status = "approved";
        record.blockedReason = this.provider
          ? this.provider.enabled
            ? null
            : "provider_disabled"
          : "no_licensed_provider";
      } else {
        record.status = "pending_second_approval";
      }
      record.updatedAt = this.nowIso();
      await this.auditFor("approved", actor, record);
      return this.view(record);
    });
  }

  async rejectRequest(
    actor: PayoutActor,
    id: string,
    reason: string,
  ): Promise<PayoutRequestView> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.approve)) throw new PayoutError("FORBIDDEN");
    this.assertStepUp(actor);
    const rejectionReason = assertId(reason, "reason").slice(0, 500);
    return this.withLock(async () => {
      const record = this.requests.get(assertId(id, "id"));
      if (!record || record.tenantId !== actor.tenantId) {
        throw new PayoutError("PAYOUT_NOT_FOUND");
      }
      if (record.creatorAccountId === actor.accountId) throw new PayoutError("FORBIDDEN");
      if (
        record.status !== "pending_approval" &&
        record.status !== "pending_second_approval" &&
        record.status !== "approved"
      ) {
        // After dispatch starts the money may be in flight; releasing
        // the reservation here could pay twice. Reconcile instead.
        throw new PayoutError("INVALID_STATE", { status: record.status });
      }
      record.status = "rejected";
      record.rejectionReason = rejectionReason;
      record.blockedReason = null;
      record.updatedAt = this.nowIso();
      await this.auditFor("rejected", actor, record);
      return this.view(record);
    });
  }

  // -- dispatch / reconcile --------------------------------------------------

  private assertDispatchable(actor: PayoutActor, record: PayoutRecord): void {
    if (record.creatorAccountId === actor.accountId) throw new PayoutError("FORBIDDEN");
    if (record.approvals.some((a) => a.adminAccountId === actor.accountId)) {
      throw new PayoutError("APPROVER_CANNOT_DISPATCH");
    }
  }

  private providerOrBlocked(record: PayoutRecord): ProviderRegistration {
    if (!this.provider) {
      record.blockedReason = "no_licensed_provider";
      record.updatedAt = this.nowIso();
      throw new PayoutError("PROVIDER_NOT_CONFIGURED");
    }
    if (!this.provider.enabled) {
      record.blockedReason = "provider_disabled";
      record.updatedAt = this.nowIso();
      throw new PayoutError("PROVIDER_DISABLED");
    }
    if (!this.provider.currencies.includes(record.currency)) {
      throw new PayoutError("PROVIDER_CURRENCY_UNSUPPORTED");
    }
    return this.provider;
  }

  /**
   * Finalize a provider result inside the lock. Paid requires exact
   * amount+currency+destination echo AND a posted settlement entry.
   */
  private async finalizeProviderResult(
    actor: PayoutActor,
    record: PayoutRecord,
    result: ProviderPayoutResult,
  ): Promise<PayoutRequestView> {
    if (
      !result ||
      typeof result.providerPayoutId !== "string" ||
      result.providerPayoutId.length === 0 ||
      !["succeeded", "pending", "failed"].includes(result.status)
    ) {
      record.status = "provider_error";
      record.failureReason = "provider_bad_response";
      record.updatedAt = this.nowIso();
      await this.auditFor("provider_error", actor, record);
      return this.view(record);
    }
    record.providerPayoutId = result.providerPayoutId;
    if (result.status === "pending") {
      record.status = "pending_provider_confirmation";
      record.blockedReason = null;
      record.updatedAt = this.nowIso();
      return this.view(record);
    }
    if (result.status === "failed") {
      // Definitive failure: reservation releases, creator can retry.
      record.status = "failed";
      record.failureReason =
        typeof result.failureReason === "string" && result.failureReason.length > 0
          ? result.failureReason.slice(0, 200)
          : "provider_failed";
      record.blockedReason = null;
      record.updatedAt = this.nowIso();
      await this.auditFor("failed", actor, record);
      return this.view(record);
    }
    // succeeded: a claim, not proof, until the echo matches exactly.
    const echoPresent =
      result.amountMinor !== undefined &&
      result.currency !== undefined &&
      result.destinationRef !== undefined;
    if (!echoPresent) {
      record.status = "pending_verification";
      record.updatedAt = this.nowIso();
      return this.view(record);
    }
    if (
      result.amountMinor !== record.amountMinor ||
      result.currency !== record.currency ||
      result.destinationRef !== record.destinationMaskedRef
    ) {
      record.status = "quarantined";
      record.failureReason = "provider_echo_mismatch";
      record.updatedAt = this.nowIso();
      await this.auditFor("quarantined", actor, record);
      return this.view(record);
    }
    try {
      const settlement = await this.config.ledger.postSettlement({
        tenantId: record.tenantId,
        accountId: record.creatorAccountId,
        payoutRequestId: record.id,
        amountMinor: record.amountMinor,
        currency: record.currency,
        providerPayoutId: result.providerPayoutId,
        idempotencyKey: `payout:${record.id}:settlement`,
      });
      record.settlementEntryId = settlement.entryId;
    } catch {
      record.status = "settlement_pending";
      record.updatedAt = this.nowIso();
      await this.auditFor("settlement_pending", actor, record);
      throw new PayoutError("SETTLEMENT_PENDING");
    }
    record.status = "paid";
    record.blockedReason = null;
    record.failureReason = null;
    record.updatedAt = this.nowIso();
    await this.auditFor("paid", actor, record);
    return this.view(record);
  }

  async dispatchRequest(actor: PayoutActor, id: string): Promise<PayoutRequestView> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.dispatch)) throw new PayoutError("FORBIDDEN");
    this.assertStepUp(actor);
    const claimed = await this.withLock(async () => {
      const record = this.requests.get(assertId(id, "id"));
      if (!record || record.tenantId !== actor.tenantId) {
        throw new PayoutError("PAYOUT_NOT_FOUND");
      }
      this.assertDispatchable(actor, record);
      if (record.status === "paid") return { done: this.view(record) };
      if (
        record.status === "provider_error" ||
        record.status === "pending_provider_confirmation" ||
        record.status === "pending_verification" ||
        record.status === "settlement_pending"
      ) {
        throw new PayoutError("RECONCILE_REQUIRED", { status: record.status });
      }
      if (record.status !== "approved") {
        throw new PayoutError("INVALID_STATE", { status: record.status });
      }
      // Recipient + coverage re-checked at send time, not only approval.
      const dest = await this.verifiedDestination(
        actor,
        record.destinationId,
        record.creatorAccountId,
        record.tenantId,
      );
      if (dest.version !== record.destinationVersion) {
        record.destinationChangedSinceRequest = true;
        record.requiredApprovals = 2;
        record.approvals = [];
        record.status = "pending_approval";
        record.blockedReason = "destination_changed";
        record.destinationVersion = dest.version;
        record.destinationMaskedRef = dest.maskedRef;
        record.destinationLast4 = dest.last4 ?? null;
        record.updatedAt = this.nowIso();
        await this.auditFor("second_approval_required", actor, record);
        throw new PayoutError("DESTINATION_CHANGED");
      }
      const account = await this.earningsForRecord(actor, record);
      this.assertCovered(record, this.ledgerSum(account));
      let provider: ProviderRegistration;
      try {
        provider = this.providerOrBlocked(record);
      } catch (err) {
        await this.auditFor("dispatch_blocked", actor, record);
        throw err;
      }
      record.status = "dispatching";
      record.blockedReason = null;
      record.updatedAt = this.nowIso();
      await this.auditFor("dispatch_started", actor, record);
      return { record, provider };
    });
    if ("done" in claimed && claimed.done) return claimed.done;
    const { record, provider } = claimed as { record: PayoutRecord; provider: ProviderRegistration };

    let result: ProviderPayoutResult;
    try {
      result = await provider.adapter.sendPayout({
        payoutRequestId: record.id,
        amountMinor: record.amountMinor,
        currency: record.currency,
        destinationRef: record.destinationMaskedRef,
        idempotencyKey: record.dispatchIdempotencyKey,
      });
    } catch {
      // Outcome unknown: hold stays, reconcile is the only way forward.
      return this.withLock(async () => {
        if (record.status === "dispatching") {
          record.status = "provider_error";
          record.failureReason = "provider_unreachable";
          record.updatedAt = this.nowIso();
          await this.auditFor("provider_error", actor, record);
        }
        return this.view(record);
      });
    }
    return this.withLock(() => this.finalizeProviderResult(actor, record, result));
  }

  async reconcileRequest(actor: PayoutActor, id: string): Promise<PayoutRequestView> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.dispatch)) throw new PayoutError("FORBIDDEN");
    this.assertStepUp(actor);
    const claimed = await this.withLock(async () => {
      const record = this.requests.get(assertId(id, "id"));
      if (!record || record.tenantId !== actor.tenantId) {
        throw new PayoutError("PAYOUT_NOT_FOUND");
      }
      this.assertDispatchable(actor, record);
      if (record.status === "paid") return { done: this.view(record) };
      if (
        record.status !== "provider_error" &&
        record.status !== "pending_provider_confirmation" &&
        record.status !== "pending_verification" &&
        record.status !== "settlement_pending"
      ) {
        throw new PayoutError("INVALID_STATE", { status: record.status });
      }
      const provider = this.providerOrBlocked(record);
      if (typeof provider.adapter.fetchPayoutStatus !== "function") {
        throw new PayoutError("RECONCILE_NOT_SUPPORTED");
      }
      return { record, provider };
    });
    if ("done" in claimed && claimed.done) return claimed.done;
    const { record, provider } = claimed as { record: PayoutRecord; provider: ProviderRegistration };
    let result: ProviderPayoutResult;
    try {
      result = await provider.adapter.fetchPayoutStatus!({
        payoutRequestId: record.id,
        providerPayoutId: record.providerPayoutId,
        idempotencyKey: record.dispatchIdempotencyKey,
      });
    } catch {
      return this.withLock(async () => this.view(record));
    }
    return this.withLock(() => this.finalizeProviderResult(actor, record, result));
  }

  // -- batches -----------------------------------------------------------------

  private batchView(batch: BatchRecord): PayoutBatchView {
    const members = batch.requestIds
      .map((rid) => this.requests.get(rid))
      .filter((r): r is PayoutRecord => r !== undefined);
    const counts: Partial<Record<PayoutStatus, number>> = {};
    let total = 0n;
    for (const m of members) {
      counts[m.status] = (counts[m.status] ?? 0) + 1;
      total += BigInt(m.amountMinor);
    }
    const paid = counts.paid ?? 0;
    const failed = (counts.failed ?? 0) + (counts.rejected ?? 0) + (counts.cancelled ?? 0);
    let status: PayoutBatchStatus;
    if (members.length > 0 && paid === members.length) status = "paid";
    else if (paid > 0 && paid + failed === members.length) status = "partially_paid";
    else if (paid > 0) status = "partially_paid";
    else if (members.length > 0 && failed === members.length) status = "failed";
    else if (failed > 0) status = "partially_failed";
    else if (
      batch.dispatchAttempted &&
      members.every((m) => m.status === "approved" && m.blockedReason === "no_licensed_provider")
    ) {
      status = "blocked_no_provider";
    } else if (members.some((m) => m.status !== "approved")) status = "in_progress";
    else status = "created";
    const totalMinor = Number(total);
    return {
      id: batch.id,
      tenantId: batch.tenantId,
      currency: batch.currency,
      status,
      totalMinor,
      requestIds: [...batch.requestIds],
      counts,
      createdBy: batch.createdBy,
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
      presentation: {
        statusLabel: { ...PAYOUT_BATCH_LABELS[status] },
        totalFormatted: {
          bn: formatPayoutMinor(totalMinor, batch.currency, "bn"),
          en: formatPayoutMinor(totalMinor, batch.currency, "en"),
        },
      },
    };
  }

  async createBatch(
    actor: PayoutActor,
    input: { requestIds: readonly string[]; idempotencyKey: string },
  ): Promise<{ batch: PayoutBatchView; deduplicated: boolean }> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.dispatch)) throw new PayoutError("FORBIDDEN");
    this.assertStepUp(actor);
    const key = requireIdempotencyKey(input.idempotencyKey);
    if (
      !Array.isArray(input.requestIds) ||
      input.requestIds.length === 0 ||
      input.requestIds.length > 100 ||
      new Set(input.requestIds).size !== input.requestIds.length
    ) {
      throw new PayoutError("VALIDATION_FAILED", { field: "requestIds" });
    }
    const requestIds = input.requestIds.map((r) => assertId(r, "requestIds"));
    return this.withLock(async () => {
      const scope = `${actor.tenantId}:${actor.accountId}:payout.batch:${key}`;
      const payloadHash = createHash("sha256").update(JSON.stringify(requestIds)).digest("hex");
      const prior = this.idempotency.get(scope);
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new PayoutError("IDEMPOTENCY_CONFLICT");
        const existing = this.batches.get(prior.recordId);
        if (existing) return { batch: this.batchView(existing), deduplicated: true };
      }
      const members = requestIds.map((rid) => {
        const record = this.requests.get(rid);
        if (!record || record.tenantId !== actor.tenantId) {
          throw new PayoutError("PAYOUT_NOT_FOUND");
        }
        if (record.status !== "approved") {
          throw new PayoutError("INVALID_STATE", { status: record.status });
        }
        if (record.batchId !== null) throw new PayoutError("INVALID_STATE", { reason: "already_batched" });
        return record;
      });
      const currency = (members[0] as PayoutRecord).currency;
      if (members.some((m) => m.currency !== currency)) {
        throw new PayoutError("VALIDATION_FAILED", { field: "currency" });
      }
      const batch: BatchRecord = {
        id: this.newId("pob"),
        tenantId: actor.tenantId,
        currency,
        requestIds: [...requestIds],
        createdBy: actor.accountId,
        dispatchAttempted: false,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.batches.set(batch.id, batch);
      for (const m of members) {
        m.batchId = batch.id;
        m.updatedAt = this.nowIso();
      }
      this.idempotency.set(scope, { payloadHash, recordId: batch.id });
      await this.audit({
        kind: "batch_created",
        tenantId: actor.tenantId,
        payoutRequestId: null,
        batchId: batch.id,
        actorAccountId: actor.accountId,
        amountMinor: null,
        currency,
      });
      return { batch: this.batchView(batch), deduplicated: false };
    });
  }

  async getBatch(actor: PayoutActor, id: string): Promise<PayoutBatchView> {
    this.assertEnabled();
    if (!this.isAdmin(actor)) throw new PayoutError("FORBIDDEN");
    const batch = this.batches.get(assertId(id, "id"));
    if (!batch || batch.tenantId !== actor.tenantId) throw new PayoutError("BATCH_NOT_FOUND");
    return this.batchView(batch);
  }

  /**
   * Dispatch every member; per-item outcomes are reported honestly.
   * With no licensed provider every item stays approved+blocked and
   * the batch reads blocked_no_provider — never paid.
   */
  async dispatchBatch(
    actor: PayoutActor,
    id: string,
  ): Promise<{ batch: PayoutBatchView; outcomes: { requestId: string; status: PayoutStatus | "error"; code: string | null }[] }> {
    this.assertEnabled();
    if (!this.has(actor, PAYOUT_PERMISSIONS.dispatch)) throw new PayoutError("FORBIDDEN");
    this.assertStepUp(actor);
    const batch = this.batches.get(assertId(id, "id"));
    if (!batch || batch.tenantId !== actor.tenantId) throw new PayoutError("BATCH_NOT_FOUND");
    await this.withLock(async () => {
      batch.dispatchAttempted = true;
      batch.updatedAt = this.nowIso();
    });
    const outcomes: { requestId: string; status: PayoutStatus | "error"; code: string | null }[] = [];
    for (const requestId of batch.requestIds) {
      try {
        const view = await this.dispatchRequest(actor, requestId);
        outcomes.push({ requestId, status: view.status, code: null });
      } catch (err) {
        const record = this.requests.get(requestId);
        outcomes.push({
          requestId,
          status: record ? record.status : "error",
          code: err instanceof PayoutError ? err.code : "INTERNAL",
        });
      }
    }
    await this.audit({
      kind: "batch_dispatched",
      tenantId: actor.tenantId,
      payoutRequestId: null,
      batchId: batch.id,
      actorAccountId: actor.accountId,
      amountMinor: null,
      currency: batch.currency,
    });
    return { batch: this.batchView(batch), outcomes };
  }
}
