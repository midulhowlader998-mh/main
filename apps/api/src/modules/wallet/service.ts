/**
 * Wallet service — double-entry ledger, escrow, payouts, points.
 *
 * Invariants enforced here (architecture README + ADR-003/008/009):
 *  1. Balances are derived from ledger entries; never mutated directly.
 *  2. Every transaction's debits equal its credits per currency, or
 *     nothing is written.
 *  3. A user ledger account (available / held / points) never goes negative.
 *  4. Every money operation requires an idempotency key scoped
 *     tenant+principal+operation (SEC-17); replaying the same key +
 *     same payload returns the original result, the same key with a
 *     different payload is a conflict. Principal is the acting account,
 *     except ops/provider-on-resource work (top-up confirm, escrow
 *     settle, payout settle/release, points earn) where it is the
 *     resource — permission/party-gated before the claim, so a retry by
 *     a different operator dedupes instead of moving money twice, and
 *     another tenant member reusing a key gets neither a replay of
 *     someone else's record nor a conflict oracle.
 *  5. No licensed provider => no activation, no top-up confirmation, no
 *     payout. Honest failure, never fake success.
 *  6. Tenant + owner isolation on every read/write (IDOR): another
 *     tenant's or owner's wallet is indistinguishable from missing.
 *  7. Available and held balances are separate; points are not money.
 *  8. Posted transactions are immutable (frozen; readers get copies)
 *     and every transaction records its reason. A mistake is corrected
 *     only by an ops reversal transaction that exactly inverts the
 *     original, links to it, and can be posted at most once (91-95).
 *
 * Mutations are serialized through one in-process lock in this
 * implementation. The PostgreSQL store must replace that with a DB
 * transaction + row locks on the wallet rows (see migrations/).
 */
import { createHash, randomUUID } from "node:crypto";
import { WalletError } from "./errors.ts";
import {
  assertAmountMinor,
  assertCurrency,
  assertId,
  assertNonNegativeMinor,
  assertPoints,
  requireIdempotencyKey,
} from "./money.ts";
import {
  assertBalancedLegs,
  buildLedgerHistory,
  copyTransaction,
  freezeTransaction,
  inverseLegs,
  parseWalletAccount,
} from "./ledger.ts";
import type { LedgerHistoryRow } from "./ledger.ts";
import { accountBalanceMinor, allEntries, InMemoryWalletStore } from "./store.ts";
import type { WalletStore } from "./store.ts";
import type {
  ActorContext,
  EscrowHold,
  KycTier,
  LedgerEntry,
  LedgerTransaction,
  LedgerTransactionKind,
  Payout,
  PayoutDestination,
  Topup,
  WalletAccount,
  WalletBalance,
  WalletLimits,
  WalletServiceConfig,
} from "./types.ts";

export const WALLET_PERMISSIONS = {
  read: "wallet:read",
  write: "wallet:write",
  ops: "wallet:ops",
  providerCallback: "wallet:provider-callback",
  points: "wallet:points",
} as const;

const DEFAULT_LIMITS: WalletLimits = {
  perTransactionMinor: 5_000_000, // 50,000.00 in a 2-decimal currency
  dailyOutgoingMinor: 20_000_000,
  minKycTierToSend: 1,
};

const availableAccount = (walletId: string): string => `wallet:${walletId}:available`;
const heldAccount = (walletId: string): string => `wallet:${walletId}:held`;
const pointsAccount = (walletId: string): string => `wallet:${walletId}:points`;
const externalAccount = (currency: string): string => `system:external:${currency}`;
const POINTS_UNIT = "PTS";

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function payloadHash(payload: unknown): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

interface EntryDraft {
  account: string;
  direction: "debit" | "credit";
  amountMinor: number;
  currency: string;
}

export class WalletService {
  private readonly store: WalletStore;
  private readonly config: WalletServiceConfig;
  private lock: Promise<unknown> = Promise.resolve();
  // SEC-29: process-local claims for operations whose provider call
  // runs unlocked (wallet open/activate, topup confirm, payout
  // execute). Provider calls carry idempotency keys where money
  // moves, so a crash mid-call retries safely.
  private inFlight = new Set<string>();

  constructor(config: WalletServiceConfig, store: WalletStore = new InMemoryWalletStore()) {
    this.config = config;
    this.store = store;
  }

  // -- plumbing ------------------------------------------------------------

  private nowIso(): string {
    return (this.config.now ? this.config.now() : new Date()).toISOString();
  }

  private newId(prefix: string): string {
    return this.config.newId ? this.config.newId(prefix) : `${prefix}_${randomUUID()}`;
  }

  private assertEnabled(): void {
    if (this.config.enabled === false) throw new WalletError("WALLET_DISABLED");
  }

  /** Serialize mutations so concurrent requests cannot double-spend. */
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private has(actor: ActorContext, permission: string): boolean {
    return actor.permissions.includes(permission);
  }

  private findWallet(walletId: string): WalletAccount {
    const wallet = this.store.wallets.get(walletId);
    if (!wallet) throw new WalletError("WALLET_NOT_FOUND", { walletId });
    return wallet;
  }

  /** Owner-or-ops within the same tenant; otherwise the wallet "does not exist". */
  private accessibleWallet(actor: ActorContext, walletId: string): WalletAccount {
    const wallet = this.store.wallets.get(walletId);
    if (
      !wallet ||
      wallet.tenantId !== actor.tenantId ||
      (wallet.ownerAccountId !== actor.accountId && !this.has(actor, WALLET_PERMISSIONS.ops))
    ) {
      throw new WalletError("WALLET_NOT_FOUND", { walletId });
    }
    return wallet;
  }

  private assertCanSend(wallet: WalletAccount): void {
    if (wallet.status === "frozen") {
      throw new WalletError("WALLET_FROZEN", {
        reason: wallet.freezeReason,
        appealPath: wallet.appealPath,
      });
    }
    if (wallet.status !== "active") {
      throw new WalletError("WALLET_NOT_ACTIVE", { status: wallet.status });
    }
    if (wallet.kycTier < wallet.limits.minKycTierToSend) {
      throw new WalletError("KYC_TIER_INSUFFICIENT", {
        kycTier: wallet.kycTier,
        requiredTier: wallet.limits.minKycTierToSend,
      });
    }
  }

  private assertCanReceive(wallet: WalletAccount): void {
    if (wallet.status === "closed" || wallet.status === "pending_provider") {
      throw new WalletError("WALLET_NOT_ACTIVE", { status: wallet.status });
    }
    // Frozen wallets may still receive; freezing blocks outgoing movement.
  }

  private balanceOf(wallet: WalletAccount): WalletBalance {
    return {
      walletId: wallet.id,
      currency: wallet.currency,
      availableMinor: accountBalanceMinor(this.store, availableAccount(wallet.id)),
      heldMinor: accountBalanceMinor(this.store, heldAccount(wallet.id)),
      points: accountBalanceMinor(this.store, pointsAccount(wallet.id)),
    };
  }

  private dailyOutgoingMinor(walletId: string): number {
    const today = this.nowIso().slice(0, 10);
    const account = availableAccount(walletId);
    let total = 0;
    for (const tx of this.store.transactions) {
      if (!tx.createdAt.startsWith(today)) continue;
      if (!["transfer", "escrow_hold", "payout_hold"].includes(tx.kind)) continue;
      for (const e of tx.entries) {
        if (e.account === account && e.direction === "debit") total += e.amountMinor;
      }
    }
    return total;
  }

  private assertWithinLimits(wallet: WalletAccount, amountMinor: number): void {
    if (amountMinor > wallet.limits.perTransactionMinor) {
      throw new WalletError("LIMIT_EXCEEDED", {
        limit: "perTransaction",
        limitMinor: wallet.limits.perTransactionMinor,
        amountMinor,
      });
    }
    const used = this.dailyOutgoingMinor(wallet.id);
    if (used + amountMinor > wallet.limits.dailyOutgoingMinor) {
      throw new WalletError("LIMIT_EXCEEDED", {
        limit: "dailyOutgoing",
        limitMinor: wallet.limits.dailyOutgoingMinor,
        usedMinor: used,
        amountMinor,
      });
    }
  }

  /**
   * The only path that writes money. Validates balance, non-negativity of
   * user accounts and idempotency, then appends one transaction.
   * Returns the existing transaction on an idempotent replay.
   */
  /** SEC-17 scope key (see invariant 4). JSON-encoded: no component can
   *  forge another scope with separator characters. */
  private operationScopeKey(
    tenantId: string,
    principal: string,
    idempotencyKey: string,
    payload: { op: string; [key: string]: unknown },
  ): string {
    return JSON.stringify([tenantId, principal, payload.op, idempotencyKey]);
  }

  private postTransaction(input: {
    tenantId: string;
    /** SEC-17 principal: `account:<id>` or `resource:<kind>:<id>`. */
    principal: string;
    kind: LedgerTransactionKind;
    idempotencyKey: string;
    payload: { op: string; [key: string]: unknown };
    entries: EntryDraft[];
    externalRef?: string | null;
    /** Why this movement exists; recorded on the transaction (91-95). */
    reason?: string | null;
    /** Correction link; only for kind "reversal". */
    reversesTransactionId?: string | null;
    metadata?: Record<string, unknown>;
  }): LedgerTransaction {
    const hash = payloadHash(input.payload);
    const indexKey = this.operationScopeKey(input.tenantId, input.principal, input.idempotencyKey, input.payload);
    const existingId = this.store.idempotencyIndex.get(indexKey);
    if (existingId) {
      const existing = this.store.transactions.find((t) => t.id === existingId);
      if (existing) {
        if (existing.payloadHash !== hash) {
          throw new WalletError("IDEMPOTENCY_CONFLICT", { idempotencyKey: input.idempotencyKey });
        }
        return existing;
      }
    }

    // One currency, integer minor units, debits = credits exactly,
    // no duplicate or malformed leg (ledger.ts). Nothing is written
    // unless every check below passes — no half transactions.
    assertBalancedLegs(input.entries);
    if ((input.kind === "reversal") !== Boolean(input.reversesTransactionId)) {
      throw new WalletError("LEDGER_REVERSAL_NOT_ALLOWED", { reason: "reversal_link_mismatch" });
    }
    // Every wallet leg must name a real wallet of this tenant in the
    // wallet's own currency (points bucket: PTS). A leg can never
    // invent a wallet, cross a tenant, or move a foreign currency
    // through a wallet.
    for (const e of input.entries) {
      const parsed = parseWalletAccount(e.account);
      if (!parsed) continue;
      const wallet = this.store.wallets.get(parsed.walletId);
      if (!wallet || wallet.tenantId !== input.tenantId) {
        throw new WalletError("WALLET_NOT_FOUND", { walletId: parsed.walletId });
      }
      if (parsed.bucket !== "points" && e.currency !== wallet.currency) {
        throw new WalletError("CURRENCY_MISMATCH", {
          walletId: wallet.id, walletCurrency: wallet.currency, currency: e.currency,
        });
      }
    }
    // User accounts may never go negative; system accounts may (they mirror
    // the outside world / points issuance). Final projected balance per
    // account decides, and it must stay an exact safe integer.
    const projected = new Map<string, bigint>();
    for (const e of input.entries) {
      if (!e.account.startsWith("wallet:")) continue;
      const current = projected.get(e.account) ?? BigInt(accountBalanceMinor(this.store, e.account));
      projected.set(e.account, current + (e.direction === "credit" ? BigInt(e.amountMinor) : -BigInt(e.amountMinor)));
    }
    for (const [account, next] of projected) {
      if (next > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new WalletError("INVALID_AMOUNT", { field: "amountMinor", reason: "balance_overflow", account });
      }
      if (next < 0n) {
        throw new WalletError(
          account.endsWith(":points") ? "POINTS_INSUFFICIENT" : "INSUFFICIENT_FUNDS",
          { account },
        );
      }
    }

    const txId = this.newId("wtx");
    const createdAt = this.nowIso();
    const entries: LedgerEntry[] = input.entries.map((e) => ({
      id: this.newId("wle"),
      transactionId: txId,
      tenantId: input.tenantId,
      account: e.account,
      direction: e.direction,
      amountMinor: e.amountMinor,
      currency: e.currency,
      createdAt,
    }));
    const tx: LedgerTransaction = freezeTransaction({
      id: txId,
      tenantId: input.tenantId,
      kind: input.kind,
      idempotencyKey: input.idempotencyKey,
      payloadHash: hash,
      entries,
      externalRef: input.externalRef ?? null,
      reason: input.reason ?? null,
      reversesTransactionId: input.reversesTransactionId ?? null,
      metadata: { ...(input.metadata ?? {}) },
      createdAt,
    });
    this.store.transactions.push(tx);
    this.store.idempotencyIndex.set(indexKey, txId);
    return tx;
  }

  /** Idempotency for record-creating operations that write no ledger entry yet. */
  private claimOperation<T extends { id: string }>(
    actor: ActorContext,
    principal: string,
    idempotencyKey: string,
    payload: { op: string; [key: string]: unknown },
    lookup: (recordId: string) => T | undefined,
  ): T | null {
    const indexKey = this.operationScopeKey(actor.tenantId, principal, idempotencyKey, payload);
    const existing = this.store.operationIndex.get(indexKey);
    if (!existing) return null;
    if (existing.payloadHash !== payloadHash(payload)) {
      throw new WalletError("IDEMPOTENCY_CONFLICT", { idempotencyKey });
    }
    return lookup(existing.recordId) ?? null;
  }

  private recordOperation(
    actor: ActorContext,
    principal: string,
    idempotencyKey: string,
    payload: { op: string; [key: string]: unknown },
    recordId: string,
  ): void {
    this.store.operationIndex.set(this.operationScopeKey(actor.tenantId, principal, idempotencyKey, payload), {
      payloadHash: payloadHash(payload),
      recordId,
    });
  }

  // -- wallet lifecycle ------------------------------------------------------

  /**
   * Open (or return the existing) wallet for the actor in one currency.
   * Without a licensed provider the wallet is `pending_provider` — created
   * honestly, not shown as active.
   */
  async openWallet(
    actor: ActorContext,
    input: { currency: string; ownerAccountId?: string },
  ): Promise<WalletAccount> {
    this.assertEnabled();
    const currency = assertCurrency(input.currency);
    const ownerAccountId = input.ownerAccountId ?? actor.accountId;
    if (ownerAccountId !== actor.accountId && !this.has(actor, WALLET_PERMISSIONS.ops)) {
      throw new WalletError("FORBIDDEN");
    }
    // SEC-29 claim -> provider (unlocked) -> settle. The pending
    // wallet row is claimed under the lock first, so concurrent
    // opens return the same wallet instead of creating duplicates,
    // and a slow provider stalls nobody else.
    const claimed = await this.withLock(async () => {
      for (const w of this.store.wallets.values()) {
        if (
          w.tenantId === actor.tenantId &&
          w.ownerAccountId === ownerAccountId &&
          w.currency === currency &&
          w.status !== "closed"
        ) {
          const needsProvider = w.status === "pending_provider" &&
            Boolean(this.config.provider) && !this.inFlight.has(`wallet:${w.id}`);
          if (needsProvider) this.inFlight.add(`wallet:${w.id}`);
          return { wallet: w, created: false, needsProvider };
        }
      }
      const wallet: WalletAccount = {
        id: this.newId("wal"),
        tenantId: actor.tenantId,
        ownerAccountId,
        currency,
        status: "pending_provider",
        kycTier: 0,
        providerRef: null,
        limits: { ...(this.config.defaultLimits ?? DEFAULT_LIMITS) },
        freezeReason: null,
        appealPath: null,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.wallets.set(wallet.id, wallet);
      const needsProvider = Boolean(this.config.provider);
      if (needsProvider) this.inFlight.add(`wallet:${wallet.id}`);
      return { wallet, created: true, needsProvider };
    });
    const { wallet, created, needsProvider } = claimed;
    if (!needsProvider || !this.config.provider) return wallet;
    let opened = null;
    try {
      opened = await this.config.provider.openAccount({
        tenantId: actor.tenantId,
        ownerAccountId,
        currency,
      });
    } catch {
      opened = null;
    }
    const settled = await this.withLock(async () => {
      this.inFlight.delete(`wallet:${wallet.id}`);
      if (opened) {
        wallet.providerRef = opened.providerRef;
        wallet.kycTier = opened.kycTier;
        // A freeze/close that landed while the provider call was in
        // flight wins over activation.
        if (wallet.status === "pending_provider") wallet.status = "active";
        wallet.updatedAt = this.nowIso();
      }
      return wallet;
    });
    if (!opened && created) {
      // Provider refused/failed: keep the honest pending record, tell caller.
      throw new WalletError("WALLET_NOT_ACTIVE", {
        walletId: wallet.id,
        reason: "provider_open_failed",
      });
    }
    // Existing pending wallet + provider failure: still pending,
    // returned honestly, activation can be retried.
    return settled;
  }

  /** Ops: activate a pending wallet once a provider is connected. */
  async activateWallet(actor: ActorContext, walletId: string): Promise<WalletAccount> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const claimed = await this.withLock(async () => {
      const wallet = this.findWallet(walletId);
      if (wallet.tenantId !== actor.tenantId) throw new WalletError("WALLET_NOT_FOUND", { walletId });
      if (wallet.status === "active" || this.inFlight.has(`wallet:${wallet.id}`)) {
        return { wallet, needsProvider: false };
      }
      if (!this.config.provider) {
        throw new WalletError("WALLET_NOT_ACTIVE", { reason: "no_licensed_provider" });
      }
      this.inFlight.add(`wallet:${wallet.id}`);
      return { wallet, needsProvider: true };
    });
    const { wallet, needsProvider } = claimed;
    if (!needsProvider || !this.config.provider) return wallet;
    let opened;
    try {
      opened = await this.config.provider.openAccount({
        tenantId: wallet.tenantId,
        ownerAccountId: wallet.ownerAccountId,
        currency: wallet.currency,
      });
    } catch (err) {
      this.inFlight.delete(`wallet:${wallet.id}`);
      throw err;
    }
    return this.withLock(async () => {
      this.inFlight.delete(`wallet:${wallet.id}`);
      wallet.providerRef = opened.providerRef;
      wallet.kycTier = opened.kycTier;
      if (wallet.status === "pending_provider") wallet.status = "active";
      wallet.updatedAt = this.nowIso();
      return wallet;
    });
  }

  async getWallet(actor: ActorContext, walletId: string): Promise<WalletAccount> {
    return this.accessibleWallet(actor, assertId(walletId, "walletId"));
  }

  async freezeWallet(
    actor: ActorContext,
    walletId: string,
    input: { reason: string; appealPath: string },
  ): Promise<WalletAccount> {
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const reason = assertId(input.reason, "reason");
    const appealPath = assertId(input.appealPath, "appealPath");
    return this.withLock(async () => {
      const wallet = this.accessibleWallet(actor, walletId);
      if (wallet.status === "closed") throw new WalletError("WALLET_NOT_ACTIVE", { status: wallet.status });
      wallet.status = "frozen";
      wallet.freezeReason = reason;
      wallet.appealPath = appealPath;
      wallet.updatedAt = this.nowIso();
      return wallet;
    });
  }

  async unfreezeWallet(actor: ActorContext, walletId: string): Promise<WalletAccount> {
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    return this.withLock(async () => {
      const wallet = this.accessibleWallet(actor, walletId);
      if (wallet.status !== "frozen") return wallet;
      wallet.status = wallet.providerRef ? "active" : "pending_provider";
      wallet.freezeReason = null;
      wallet.appealPath = null;
      wallet.updatedAt = this.nowIso();
      return wallet;
    });
  }

  async setLimits(actor: ActorContext, walletId: string, limits: WalletLimits): Promise<WalletAccount> {
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    assertNonNegativeMinor(limits.perTransactionMinor, "perTransactionMinor");
    assertNonNegativeMinor(limits.dailyOutgoingMinor, "dailyOutgoingMinor");
    if (![0, 1, 2, 3].includes(limits.minKycTierToSend)) {
      throw new WalletError("VALIDATION_FAILED", { field: "minKycTierToSend" });
    }
    return this.withLock(async () => {
      const wallet = this.accessibleWallet(actor, walletId);
      wallet.limits = { ...limits };
      wallet.updatedAt = this.nowIso();
      return wallet;
    });
  }

  // -- balance & statement ---------------------------------------------------

  async getBalance(actor: ActorContext, walletId: string): Promise<WalletBalance> {
    const wallet = this.accessibleWallet(actor, assertId(walletId, "walletId"));
    return this.balanceOf(wallet);
  }

  /** Strict page validation: no NaN limits, no "1abc" cursors, no fractions. */
  private pageBounds(page: { limit?: number; cursor?: string }): { limit: number; offset: number } {
    const limit = page.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new WalletError("VALIDATION_FAILED", { field: "limit" });
    }
    if (page.cursor !== undefined && !/^\d+$/.test(page.cursor)) {
      throw new WalletError("VALIDATION_FAILED", { field: "cursor" });
    }
    const offset = page.cursor === undefined ? 0 : Number(page.cursor);
    if (!Number.isSafeInteger(offset)) {
      throw new WalletError("VALIDATION_FAILED", { field: "cursor" });
    }
    return { limit, offset };
  }

  /** Paginated statement; every row is a real ledger entry (architecture 04 rule 3). */
  async getStatement(
    actor: ActorContext,
    walletId: string,
    page: { limit?: number; cursor?: string } = {},
  ): Promise<{ items: LedgerEntry[]; nextCursor: string | null }> {
    const wallet = this.accessibleWallet(actor, assertId(walletId, "walletId"));
    const { limit, offset } = this.pageBounds(page);
    const accounts = new Set([
      availableAccount(wallet.id),
      heldAccount(wallet.id),
      pointsAccount(wallet.id),
    ]);
    const rows = allEntries(this.store).filter((e) => accounts.has(e.account));
    // Copies: mutating a returned row can never rewrite the ledger.
    const items = rows.slice(offset, offset + limit).map((e) => ({ ...e }));
    const nextOffset = offset + items.length;
    return { items, nextCursor: nextOffset < rows.length ? String(nextOffset) : null };
  }

  /**
   * Owner-facing history (steps 91-95): every real entry of this wallet
   * with its kind label (bn/en), reason, business reference, correction
   * links and the bucket's running balance. Another owner's or
   * tenant's wallet does not exist here. Empty history is an honest
   * empty list — never sample rows.
   */
  async getLedgerHistory(
    actor: ActorContext,
    walletId: string,
    page: { limit?: number; cursor?: string } = {},
  ): Promise<{ items: LedgerHistoryRow[]; nextCursor: string | null }> {
    const wallet = this.accessibleWallet(actor, assertId(walletId, "walletId"));
    const { limit, offset } = this.pageBounds(page);
    const rows = buildLedgerHistory(
      this.store.transactions.filter((t) => t.tenantId === actor.tenantId),
      wallet.id,
    );
    const items = rows.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    return { items, nextCursor: nextOffset < rows.length ? String(nextOffset) : null };
  }

  /**
   * Correct a posted transaction with an inverse transaction (91-95).
   * Ops only, reason required, idempotent, at most once per original,
   * and a reversal itself can never be reversed. The original stays
   * untouched; both rows link to each other in the history. If the
   * money has already been spent, the reversal is refused
   * (INSUFFICIENT_FUNDS) instead of driving a wallet negative —
   * ops must reconcile first. Resource records (topup/escrow/payout
   * status) are NOT rewritten by a reversal; reconciling them is an
   * explicit ops duty, never a silent side effect.
   */
  async reverseTransaction(
    actor: ActorContext,
    input: { transactionId: string; reason: string; idempotencyKey: string },
  ): Promise<LedgerTransaction> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const transactionId = assertId(input.transactionId, "transactionId");
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      throw new WalletError("VALIDATION_FAILED", { field: "reason" });
    }
    const key = requireIdempotencyKey(input.idempotencyKey);
    return this.withLock(async () => {
      const original = this.store.transactions.find(
        (t) => t.id === transactionId && t.tenantId === actor.tenantId,
      );
      if (!original) throw new WalletError("LEDGER_TX_NOT_FOUND", { transactionId });
      if (original.kind === "reversal") {
        throw new WalletError("LEDGER_REVERSAL_NOT_ALLOWED", { reason: "cannot_reverse_a_reversal" });
      }
      const existing = this.store.transactions.find(
        (t) => t.kind === "reversal" && t.reversesTransactionId === original.id,
      );
      if (existing) {
        // Idempotent replay of the same correction (any operator: the
        // principal is the resource) returns it; anything else is a
        // second correction of the same money and is refused.
        if (existing.idempotencyKey === key && existing.reason === reason) {
          return copyTransaction(existing);
        }
        if (existing.idempotencyKey === key) {
          throw new WalletError("IDEMPOTENCY_CONFLICT", { idempotencyKey: key });
        }
        throw new WalletError("LEDGER_REVERSAL_NOT_ALLOWED", {
          reason: "already_reversed", reversalTransactionId: existing.id,
        });
      }
      const tx = this.postTransaction({
        principal: `resource:ledger:${original.id}`,
        tenantId: actor.tenantId,
        kind: "reversal",
        idempotencyKey: key,
        payload: { op: "ledger.reverse", transactionId: original.id, reason },
        entries: inverseLegs(original),
        reason,
        reversesTransactionId: original.id,
        metadata: { originalKind: original.kind },
      });
      return copyTransaction(tx);
    });
  }

  /** Compare derived balance with the provider's reported figure. */
  async reconcile(
    actor: ActorContext,
    walletId: string,
    providerReportedAvailableMinor: number,
  ): Promise<{ matched: true; availableMinor: number }> {
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    assertNonNegativeMinor(providerReportedAvailableMinor, "providerReportedAvailableMinor");
    const wallet = this.accessibleWallet(actor, walletId);
    const availableMinor = this.balanceOf(wallet).availableMinor;
    if (availableMinor !== providerReportedAvailableMinor) {
      throw new WalletError("BALANCE_MISMATCH", {
        walletId,
        ledgerAvailableMinor: availableMinor,
        providerReportedAvailableMinor,
      });
    }
    return { matched: true, availableMinor };
  }

  /**
   * Whole-ledger integrity check for ops/QA (91-95): every transaction
   * balanced in one currency with valid legs, entry/tenant/link
   * consistency, reversal linkage exact and unique, and no user
   * account negative at any point in write order.
   */
  async verifyLedgerIntegrity(
    actor: ActorContext,
  ): Promise<{ transactions: number; entries: number; walletsChecked: number; reversals: number }> {
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const txs = this.store.transactions.filter((t) => t.tenantId === actor.tenantId);
    const byId = new Map<string, LedgerTransaction>();
    const entryIds = new Set<string>();
    const reversedTargets = new Set<string>();
    let entries = 0;
    let reversals = 0;
    const running = new Map<string, bigint>();
    for (const tx of txs) {
      if (byId.has(tx.id)) throw new WalletError("BALANCE_MISMATCH", { transactionId: tx.id, reason: "duplicate_transaction_id" });
      byId.set(tx.id, tx);
      try {
        assertBalancedLegs(tx.entries);
      } catch {
        throw new WalletError("LEDGER_UNBALANCED", { transactionId: tx.id });
      }
      for (const e of tx.entries) {
        entries += 1;
        if (e.transactionId !== tx.id || e.tenantId !== tx.tenantId) {
          throw new WalletError("BALANCE_MISMATCH", { transactionId: tx.id, entryId: e.id, reason: "entry_link_mismatch" });
        }
        if (entryIds.has(e.id)) {
          throw new WalletError("BALANCE_MISMATCH", { entryId: e.id, reason: "duplicate_entry_id" });
        }
        entryIds.add(e.id);
        if (e.account.startsWith("wallet:")) {
          const next = (running.get(e.account) ?? 0n) +
            (e.direction === "credit" ? BigInt(e.amountMinor) : -BigInt(e.amountMinor));
          running.set(e.account, next);
          if (next < 0n) {
            throw new WalletError("BALANCE_MISMATCH", { account: e.account, transactionId: tx.id, reason: "negative_running_balance" });
          }
        }
      }
      if (tx.kind === "reversal") {
        reversals += 1;
        const targetId = tx.reversesTransactionId;
        if (!targetId || !tx.reason || reversedTargets.has(targetId)) {
          throw new WalletError("BALANCE_MISMATCH", { transactionId: tx.id, reason: "bad_reversal_link" });
        }
        reversedTargets.add(targetId);
        const target = byId.get(targetId) ??
          this.store.transactions.find((t) => t.id === targetId && t.tenantId === actor.tenantId);
        if (!target || target.kind === "reversal") {
          throw new WalletError("BALANCE_MISMATCH", { transactionId: tx.id, reason: "reversal_target_missing" });
        }
        const expected = inverseLegs(target)
          .map((l) => `${l.account}|${l.direction}|${l.amountMinor}|${l.currency}`).sort();
        const actual = tx.entries
          .map((l) => `${l.account}|${l.direction}|${l.amountMinor}|${l.currency}`).sort();
        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
          throw new WalletError("BALANCE_MISMATCH", { transactionId: tx.id, reason: "reversal_not_exact_inverse" });
        }
      } else if (tx.reversesTransactionId) {
        throw new WalletError("BALANCE_MISMATCH", { transactionId: tx.id, reason: "non_reversal_with_link" });
      }
    }
    let walletsChecked = 0;
    for (const wallet of this.store.wallets.values()) {
      if (wallet.tenantId !== actor.tenantId) continue;
      walletsChecked += 1;
      const b = this.balanceOf(wallet);
      if (b.availableMinor < 0 || b.heldMinor < 0 || b.points < 0) {
        throw new WalletError("BALANCE_MISMATCH", { walletId: wallet.id });
      }
    }
    return { transactions: txs.length, entries, walletsChecked, reversals };
  }

  // -- top-up ------------------------------------------------------------------

  /** Creates a pending top-up. Balance does NOT move here. */
  async createTopup(
    actor: ActorContext,
    input: { walletId: string; amountMinor: number; idempotencyKey: string },
  ): Promise<Topup> {
    this.assertEnabled();
    const amountMinor = assertAmountMinor(input.amountMinor);
    const key = requireIdempotencyKey(input.idempotencyKey);
    const payload = { op: "topup.create", walletId: input.walletId, amountMinor };
    return this.withLock(async () => {
      const wallet = this.accessibleWallet(actor, input.walletId);
      const replay = this.claimOperation(actor, `account:${actor.accountId}`, key, payload, (id) => this.store.topups.get(id));
      if (replay) return replay;
      this.assertCanReceive(wallet);
      if (!this.config.provider || !wallet.providerRef) {
        throw new WalletError("WALLET_NOT_ACTIVE", { reason: "no_licensed_provider" });
      }
      const topup: Topup = {
        id: this.newId("top"),
        tenantId: actor.tenantId,
        walletId: wallet.id,
        amountMinor,
        currency: wallet.currency,
        status: "pending_confirmation",
        providerConfirmationRef: null,
        ledgerTransactionId: null,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.topups.set(topup.id, topup);
      this.recordOperation(actor, `account:${actor.accountId}`, key, payload, topup.id);
      return topup;
    });
  }

  /**
   * Confirm a top-up from the provider (server-to-server). Only an exact
   * amount+currency confirmation credits the wallet, exactly once.
   */
  async confirmTopup(
    actor: ActorContext,
    input: { topupId: string; confirmationRef: string; idempotencyKey: string },
  ): Promise<Topup> {
    this.assertEnabled();
    if (
      !this.has(actor, WALLET_PERMISSIONS.ops) &&
      !this.has(actor, WALLET_PERMISSIONS.providerCallback)
    ) {
      throw new WalletError("FORBIDDEN");
    }
    const confirmationRef = assertId(input.confirmationRef, "confirmationRef");
    const key = requireIdempotencyKey(input.idempotencyKey);
    // SEC-29 claim -> provider (unlocked) -> settle. The in-flight
    // claim stops a concurrent duplicate confirmation from calling
    // the provider twice or double-crediting.
    const claimed = await this.withLock(async () => {
      const topup = this.store.topups.get(input.topupId);
      if (!topup || topup.tenantId !== actor.tenantId) {
        throw new WalletError("TOPUP_FAILED", { reason: "topup_not_found" });
      }
      if (topup.status === "confirmed") {
        // Webhook replay with the same confirmation: no double credit.
        // A different confirmation for an already-confirmed top-up is a
        // mismatch to reconcile, not a silent success.
        if (topup.providerConfirmationRef !== confirmationRef) {
          throw new WalletError("BALANCE_MISMATCH", { topupId: topup.id });
        }
        return { done: topup };
      }
      if (topup.status !== "pending_confirmation") {
        throw new WalletError("TOPUP_FAILED", { status: topup.status });
      }
      if (this.inFlight.has(`topup:${topup.id}`)) {
        throw new WalletError("TOPUP_FAILED", { reason: "confirmation_in_progress" });
      }
      const wallet = this.findWallet(topup.walletId);
      if (!this.config.provider || !wallet.providerRef) {
        throw new WalletError("TOPUP_FAILED", { reason: "no_licensed_provider" });
      }
      this.inFlight.add(`topup:${topup.id}`);
      return { topup, wallet, provider: this.config.provider };
    });
    if (claimed.done) return claimed.done;
    const { topup, wallet, provider } = claimed;
    let result;
    try {
      result = await provider.confirmTopup({
        providerRef: wallet.providerRef as string,
        amountMinor: topup.amountMinor,
        currency: topup.currency,
        confirmationRef,
      });
    } catch (err) {
      this.inFlight.delete(`topup:${topup.id}`);
      throw err;
    }
    return this.withLock(async () => {
      this.inFlight.delete(`topup:${topup.id}`);
      if (topup.status === "confirmed") {
        if (topup.providerConfirmationRef !== confirmationRef) {
          throw new WalletError("BALANCE_MISMATCH", { topupId: topup.id });
        }
        return topup;
      }
      if (!result.confirmed) {
        topup.status = "failed";
        topup.updatedAt = this.nowIso();
        throw new WalletError("TOPUP_FAILED", { topupId: topup.id });
      }
      if (result.amountMinor !== topup.amountMinor || result.currency !== topup.currency) {
        // Money may have moved at the provider but does not match our record:
        // stay pending for reconciliation, never credit a guessed amount.
        // SEC-28: expected/confirmed amounts stay server-side.
        throw new WalletError("BALANCE_MISMATCH", { topupId: topup.id });
      }
      const tx = this.postTransaction({
        principal: `resource:topup:${topup.id}`,
        tenantId: actor.tenantId,
        kind: "topup",
        idempotencyKey: key,
        payload: { op: "topup.confirm", topupId: topup.id, confirmationRef },
        entries: [
          { account: externalAccount(topup.currency), direction: "debit", amountMinor: topup.amountMinor, currency: topup.currency },
          { account: availableAccount(wallet.id), direction: "credit", amountMinor: topup.amountMinor, currency: topup.currency },
        ],
        externalRef: confirmationRef,
        reason: "topup.confirmed",
        metadata: { topupId: topup.id },
      });
      topup.status = "confirmed";
      topup.providerConfirmationRef = confirmationRef;
      topup.ledgerTransactionId = tx.id;
      topup.updatedAt = this.nowIso();
      return topup;
    });
  }

  // -- transfer ----------------------------------------------------------------

  async transfer(
    actor: ActorContext,
    input: {
      fromWalletId: string;
      toWalletId: string;
      amountMinor: number;
      idempotencyKey: string;
    },
  ): Promise<LedgerTransaction> {
    this.assertEnabled();
    const amountMinor = assertAmountMinor(input.amountMinor);
    const key = requireIdempotencyKey(input.idempotencyKey);
    if (input.fromWalletId === input.toWalletId) {
      throw new WalletError("TRANSFER_BLOCKED", { reason: "same_wallet" });
    }
    return this.withLock(async () => {
      const from = this.accessibleWallet(actor, input.fromWalletId);
      const to = this.store.wallets.get(input.toWalletId);
      if (!to || to.tenantId !== actor.tenantId) {
        throw new WalletError("TRANSFER_BLOCKED", { reason: "receiver_not_found" });
      }
      if (from.currency !== to.currency) {
        throw new WalletError("CURRENCY_MISMATCH", { from: from.currency, to: to.currency });
      }
      // Idempotent replay returns the original transaction even if the
      // wallet has since been frozen or limits have changed.
      const replayId = this.store.idempotencyIndex.get(
        this.operationScopeKey(actor.tenantId, `account:${actor.accountId}`, key, { op: "transfer" }),
      );
      if (replayId) {
        const existing = this.store.transactions.find((t) => t.id === replayId);
        if (existing) {
          const hash = payloadHash({
            op: "transfer", from: from.id, to: to.id, amountMinor, currency: from.currency,
          });
          if (existing.payloadHash !== hash) {
            throw new WalletError("IDEMPOTENCY_CONFLICT", { idempotencyKey: key });
          }
          return existing;
        }
      }
      this.assertCanSend(from);
      this.assertCanReceive(to);
      this.assertWithinLimits(from, amountMinor);
      return this.postTransaction({
        principal: `account:${actor.accountId}`,
        tenantId: actor.tenantId,
        kind: "transfer",
        idempotencyKey: key,
        payload: { op: "transfer", from: from.id, to: to.id, amountMinor, currency: from.currency },
        entries: [
          { account: availableAccount(from.id), direction: "debit", amountMinor, currency: from.currency },
          { account: availableAccount(to.id), direction: "credit", amountMinor, currency: from.currency },
        ],
        reason: "transfer",
        metadata: { fromWalletId: from.id, toWalletId: to.id },
      });
    });
  }

  // -- escrow --------------------------------------------------------------------

  async createEscrow(
    actor: ActorContext,
    input: {
      buyerWalletId: string;
      sellerWalletId: string;
      amountMinor: number;
      reference: string;
      idempotencyKey: string;
    },
  ): Promise<EscrowHold> {
    this.assertEnabled();
    const amountMinor = assertAmountMinor(input.amountMinor);
    const reference = assertId(input.reference, "reference");
    const key = requireIdempotencyKey(input.idempotencyKey);
    const payload = {
      op: "escrow.create",
      buyer: input.buyerWalletId,
      seller: input.sellerWalletId,
      amountMinor,
      reference,
    };
    return this.withLock(async () => {
      const buyer = this.accessibleWallet(actor, input.buyerWalletId);
      const replay = this.claimOperation(actor, `account:${actor.accountId}`, key, payload, (id) => this.store.escrows.get(id));
      if (replay) return replay;
      const seller = this.store.wallets.get(input.sellerWalletId);
      if (!seller || seller.tenantId !== actor.tenantId || seller.id === buyer.id) {
        throw new WalletError("ESCROW_CONFLICT", { reason: "seller_invalid" });
      }
      if (buyer.currency !== seller.currency) {
        throw new WalletError("CURRENCY_MISMATCH", { buyer: buyer.currency, seller: seller.currency });
      }
      this.assertCanSend(buyer);
      this.assertCanReceive(seller);
      this.assertWithinLimits(buyer, amountMinor);
      // Hold first (available -> held); if funds are short nothing is recorded.
      this.postTransaction({
        principal: `account:${actor.accountId}`,
        tenantId: actor.tenantId,
        kind: "escrow_hold",
        idempotencyKey: `${key}:hold`,
        payload,
        entries: [
          { account: availableAccount(buyer.id), direction: "debit", amountMinor, currency: buyer.currency },
          { account: heldAccount(buyer.id), direction: "credit", amountMinor, currency: buyer.currency },
        ],
        reason: "escrow.hold",
        metadata: { reference, sellerWalletId: seller.id },
      });
      const hold: EscrowHold = {
        id: this.newId("esc"),
        tenantId: actor.tenantId,
        buyerWalletId: buyer.id,
        sellerWalletId: seller.id,
        amountMinor,
        currency: buyer.currency,
        status: "held",
        reference,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.escrows.set(hold.id, hold);
      this.recordOperation(actor, `account:${actor.accountId}`, key, payload, hold.id);
      return hold;
    });
  }

  private escrowForActor(actor: ActorContext, escrowId: string): EscrowHold {
    const hold = this.store.escrows.get(escrowId);
    if (!hold || hold.tenantId !== actor.tenantId) {
      throw new WalletError("ESCROW_CONFLICT", { reason: "escrow_not_found" });
    }
    const buyer = this.findWallet(hold.buyerWalletId);
    const seller = this.findWallet(hold.sellerWalletId);
    const isParty =
      actor.accountId === buyer.ownerAccountId || actor.accountId === seller.ownerAccountId;
    if (!isParty && !this.has(actor, WALLET_PERMISSIONS.ops)) {
      throw new WalletError("ESCROW_CONFLICT", { reason: "escrow_not_found" });
    }
    return hold;
  }

  private settleEscrow(
    actor: ActorContext,
    hold: EscrowHold,
    decision: "release" | "refund",
    idempotencyKey: string,
  ): EscrowHold {
    const buyer = this.findWallet(hold.buyerWalletId);
    const seller = this.findWallet(hold.sellerWalletId);
    const destination = decision === "release" ? seller : buyer;
    this.postTransaction({
      principal: `resource:escrow:${hold.id}`,
      tenantId: actor.tenantId,
      kind: decision === "release" ? "escrow_release" : "escrow_refund",
      idempotencyKey,
      payload: { op: `escrow.${decision}`, escrowId: hold.id, amountMinor: hold.amountMinor },
      entries: [
        { account: heldAccount(buyer.id), direction: "debit", amountMinor: hold.amountMinor, currency: hold.currency },
        { account: availableAccount(destination.id), direction: "credit", amountMinor: hold.amountMinor, currency: hold.currency },
      ],
      reason: decision === "release" ? "escrow.release" : "escrow.refund",
      metadata: { escrowId: hold.id, reference: hold.reference },
    });
    hold.status = decision === "release" ? "released" : "refunded";
    hold.updatedAt = this.nowIso();
    return hold;
  }

  /** Buyer (or ops) releases held funds to the seller. Disputed holds cannot move. */
  async releaseEscrow(actor: ActorContext, escrowId: string, idempotencyKey: string): Promise<EscrowHold> {
    this.assertEnabled();
    const key = requireIdempotencyKey(idempotencyKey);
    return this.withLock(async () => {
      const hold = this.escrowForActor(actor, escrowId);
      if (hold.status === "released") return hold;
      if (hold.status !== "held") throw new WalletError("ESCROW_CONFLICT", { status: hold.status });
      const buyer = this.findWallet(hold.buyerWalletId);
      if (actor.accountId !== buyer.ownerAccountId && !this.has(actor, WALLET_PERMISSIONS.ops)) {
        throw new WalletError("FORBIDDEN", { reason: "only_buyer_or_ops_releases" });
      }
      return this.settleEscrow(actor, hold, "release", key);
    });
  }

  /** Seller (or ops) refunds held funds to the buyer. */
  async refundEscrow(actor: ActorContext, escrowId: string, idempotencyKey: string): Promise<EscrowHold> {
    this.assertEnabled();
    const key = requireIdempotencyKey(idempotencyKey);
    return this.withLock(async () => {
      const hold = this.escrowForActor(actor, escrowId);
      if (hold.status === "refunded") return hold;
      if (hold.status !== "held") throw new WalletError("ESCROW_CONFLICT", { status: hold.status });
      const seller = this.findWallet(hold.sellerWalletId);
      if (actor.accountId !== seller.ownerAccountId && !this.has(actor, WALLET_PERMISSIONS.ops)) {
        throw new WalletError("FORBIDDEN", { reason: "only_seller_or_ops_refunds" });
      }
      return this.settleEscrow(actor, hold, "refund", key);
    });
  }

  /** Either party can dispute; funds stay held until ops resolves. */
  async disputeEscrow(actor: ActorContext, escrowId: string): Promise<EscrowHold> {
    this.assertEnabled();
    return this.withLock(async () => {
      const hold = this.escrowForActor(actor, escrowId);
      if (hold.status === "disputed") return hold;
      if (hold.status !== "held") throw new WalletError("ESCROW_CONFLICT", { status: hold.status });
      hold.status = "disputed";
      hold.updatedAt = this.nowIso();
      return hold;
    });
  }

  async resolveEscrow(
    actor: ActorContext,
    escrowId: string,
    decision: "release" | "refund",
    idempotencyKey: string,
  ): Promise<EscrowHold> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const key = requireIdempotencyKey(idempotencyKey);
    return this.withLock(async () => {
      const hold = this.escrowForActor(actor, escrowId);
      if (hold.status !== "disputed" && hold.status !== "held") {
        throw new WalletError("ESCROW_CONFLICT", { status: hold.status });
      }
      return this.settleEscrow(actor, hold, decision, key);
    });
  }

  // -- payout --------------------------------------------------------------------

  /**
   * Payout verification comes ONLY from the host-bound ActorContext
   * (identity layer): a fresh step-up timestamp and a destination ref
   * the host/provider verified for this account. There is deliberately
   * no boolean input — a client-sent `stepUpVerified: true` in a request
   * body must never satisfy this (body-trust flaw, Wave9).
   */
  /** Fresh step-up (password/TOTP/backup-code re-proof, bound to the
   * session by the identity layer) — never a client-sent boolean. */
  private assertStepUp(actor: ActorContext): void {
    const maxAgeMs = (this.config.stepUpMaxAgeMinutes ?? 5) * 60_000;
    const verifiedAt = actor.stepUpVerifiedAt ? Date.parse(actor.stepUpVerifiedAt) : Number.NaN;
    const ageMs = (this.config.now ? this.config.now() : new Date()).getTime() - verifiedAt;
    // Fresh, and not implausibly future-dated (60s clock-skew allowance).
    if (!Number.isFinite(ageMs) || ageMs > maxAgeMs || ageMs < -60_000) {
      throw new WalletError("STEP_UP_REQUIRED");
    }
  }

  private assertPayoutVerification(actor: ActorContext, destinationRef: string): void {
    this.assertStepUp(actor);
    // SEC-03: a destination is verified only when (a) this module holds
    // an ops-verified PayoutDestination for THIS tenant+account+ref, or
    // (b) the host asserted it in the actor context (provider-side
    // verification done outside this module). Body claims never count.
    const inStore = [...this.store.payoutDestinations.values()].some((d) =>
      d.tenantId === actor.tenantId && d.ownerAccountId === actor.accountId &&
      d.destinationRef === destinationRef && d.status === "verified");
    if (!inStore && !(actor.verifiedPayoutDestinationRefs ?? []).includes(destinationRef)) {
      throw new WalletError("DESTINATION_NOT_VERIFIED", { destinationRef });
    }
  }

  // -- payout destinations (SEC-03 verification flow) --------------------
  // Owner registers (fresh step-up required: a hijacked session must not
  // silently add an attacker's destination) -> pending_verification.
  // Platform ops verify/reject with an evidence reference; ops can never
  // verify their OWN destination. Owner (or ops) may disable. Only a
  // verified record satisfies requestPayout (above).

  async addPayoutDestination(
    actor: ActorContext,
    input: { destinationRef: string; label?: string | null; last4?: string | null },
  ): Promise<PayoutDestination> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.write)) throw new WalletError("FORBIDDEN");
    this.assertStepUp(actor);
    const destinationRef = assertId(input.destinationRef, "destinationRef");
    const label = input.label == null ? null : assertId(input.label, "label").slice(0, 80);
    let last4: string | null = null;
    if (input.last4 != null) {
      if (!/^[0-9]{2,4}$/.test(input.last4)) {
        throw new WalletError("VALIDATION_FAILED", { field: "last4" });
      }
      last4 = input.last4;
    }
    return this.withLock(async () => {
      for (const d of this.store.payoutDestinations.values()) {
        if (d.tenantId === actor.tenantId && d.ownerAccountId === actor.accountId &&
            d.destinationRef === destinationRef && d.status !== "disabled" &&
            d.status !== "rejected") {
          throw new WalletError("VALIDATION_FAILED",
            { field: "destinationRef", reason: "already_registered" });
        }
      }
      const destination: PayoutDestination = {
        id: this.newId("dst"), tenantId: actor.tenantId,
        ownerAccountId: actor.accountId, destinationRef, label, last4,
        status: "pending_verification", verificationRef: null,
        rejectionReason: null, verifiedBy: null,
        createdAt: this.nowIso(), updatedAt: this.nowIso(),
      };
      this.store.payoutDestinations.set(destination.id, destination);
      return { ...destination };
    });
  }

  async listPayoutDestinations(actor: ActorContext): Promise<PayoutDestination[]> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.read) &&
        !this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const ops = this.has(actor, WALLET_PERMISSIONS.ops);
    return [...this.store.payoutDestinations.values()]
      .filter((d) => d.tenantId === actor.tenantId &&
        (ops || d.ownerAccountId === actor.accountId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((d) => ({ ...d }));
  }

  private destinationForOps(actor: ActorContext, id: string): PayoutDestination {
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const d = this.store.payoutDestinations.get(id);
    if (!d || d.tenantId !== actor.tenantId) {
      throw new WalletError("VALIDATION_FAILED", { field: "destinationId", reason: "not_found" });
    }
    if (d.ownerAccountId === actor.accountId) {
      throw new WalletError("FORBIDDEN", { reason: "cannot_verify_own_destination" });
    }
    return d;
  }

  async verifyPayoutDestination(
    actor: ActorContext, id: string, verificationRef: string,
  ): Promise<PayoutDestination> {
    this.assertEnabled();
    const ref = assertId(verificationRef, "verificationRef");
    return this.withLock(async () => {
      const d = this.destinationForOps(actor, id);
      if (d.status !== "pending_verification") {
        throw new WalletError("VALIDATION_FAILED", { status: d.status });
      }
      d.status = "verified"; d.verificationRef = ref;
      d.verifiedBy = actor.accountId; d.updatedAt = this.nowIso();
      return { ...d };
    });
  }

  async rejectPayoutDestination(
    actor: ActorContext, id: string, reason: string,
  ): Promise<PayoutDestination> {
    this.assertEnabled();
    const rejectionReason = assertId(reason, "reason").slice(0, 500);
    return this.withLock(async () => {
      const d = this.destinationForOps(actor, id);
      if (d.status !== "pending_verification") {
        throw new WalletError("VALIDATION_FAILED", { status: d.status });
      }
      d.status = "rejected"; d.rejectionReason = rejectionReason;
      d.updatedAt = this.nowIso();
      return { ...d };
    });
  }

  async disablePayoutDestination(
    actor: ActorContext, id: string,
  ): Promise<PayoutDestination> {
    this.assertEnabled();
    return this.withLock(async () => {
      const d = this.store.payoutDestinations.get(id);
      if (!d || d.tenantId !== actor.tenantId ||
          (d.ownerAccountId !== actor.accountId &&
           !this.has(actor, WALLET_PERMISSIONS.ops))) {
        throw new WalletError("VALIDATION_FAILED",
          { field: "destinationId", reason: "not_found" });
      }
      if (d.status === "disabled") {
        throw new WalletError("VALIDATION_FAILED", { status: d.status });
      }
      d.status = "disabled"; d.updatedAt = this.nowIso();
      return { ...d };
    });
  }

  /**
   * Request a payout: funds move available -> held immediately so they
   * cannot be spent twice while the provider settles. Requires fresh
   * step-up verification and a host-verified destination, both read from
   * the actor context — never from client input (developer docs vol.01 ch.5).
   */
  async requestPayout(
    actor: ActorContext,
    input: {
      walletId: string;
      amountMinor: number;
      destinationRef: string;
      idempotencyKey: string;
    },
  ): Promise<Payout> {
    this.assertEnabled();
    const amountMinor = assertAmountMinor(input.amountMinor);
    const destinationRef = assertId(input.destinationRef, "destinationRef");
    const key = requireIdempotencyKey(input.idempotencyKey);
    this.assertPayoutVerification(actor, destinationRef);
    const payload = { op: "payout.request", walletId: input.walletId, amountMinor, destinationRef };
    return this.withLock(async () => {
      const wallet = this.accessibleWallet(actor, input.walletId);
      const replay = this.claimOperation(actor, `account:${actor.accountId}`, key, payload, (id) => this.store.payouts.get(id));
      if (replay) return replay;
      if (!this.config.provider || !wallet.providerRef) {
        throw new WalletError("PAYOUT_REJECTED", { reason: "no_licensed_provider" });
      }
      this.assertCanSend(wallet);
      this.assertWithinLimits(wallet, amountMinor);
      this.postTransaction({
        principal: `account:${actor.accountId}`,
        tenantId: actor.tenantId,
        kind: "payout_hold",
        idempotencyKey: `${key}:hold`,
        payload,
        entries: [
          { account: availableAccount(wallet.id), direction: "debit", amountMinor, currency: wallet.currency },
          { account: heldAccount(wallet.id), direction: "credit", amountMinor, currency: wallet.currency },
        ],
        reason: "payout.hold",
        metadata: { destinationRef },
      });
      const payout: Payout = {
        id: this.newId("pay"),
        tenantId: actor.tenantId,
        walletId: wallet.id,
        amountMinor,
        currency: wallet.currency,
        status: "requested",
        destinationRef,
        providerRef: null,
        failureReason: null,
        createdAt: this.nowIso(),
        updatedAt: this.nowIso(),
      };
      this.store.payouts.set(payout.id, payout);
      this.recordOperation(actor, `account:${actor.accountId}`, key, payload, payout.id);
      return payout;
    });
  }

  /**
   * Execute a requested payout through the provider. Provider failure
   * releases the hold back to available and returns the payout in honest
   * `failed` state — money is never lost in limbo or marked settled.
   */
  async executePayout(actor: ActorContext, payoutId: string, idempotencyKey: string): Promise<Payout> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const key = requireIdempotencyKey(idempotencyKey);
    // SEC-29 claim -> provider (unlocked) -> settle. The claim also
    // blocks rejectPayout while execution is in flight, so the hold
    // cannot be released underneath a settling payout.
    const claimed = await this.withLock(async () => {
      const payout = this.store.payouts.get(payoutId);
      if (!payout || payout.tenantId !== actor.tenantId) {
        throw new WalletError("PAYOUT_REJECTED", { reason: "payout_not_found" });
      }
      if (payout.status === "settled") return { done: payout };
      if (payout.status !== "requested") {
        throw new WalletError("PAYOUT_REJECTED", { status: payout.status });
      }
      if (this.inFlight.has(`payout:${payout.id}`)) return { done: payout };
      const wallet = this.findWallet(payout.walletId);
      if (!this.config.provider || !wallet.providerRef) {
        throw new WalletError("PAYOUT_REJECTED", { reason: "no_licensed_provider" });
      }
      this.inFlight.add(`payout:${payout.id}`);
      return { payout, wallet, provider: this.config.provider };
    });
    if (claimed.done) return claimed.done;
    const { payout, wallet, provider } = claimed;
    let result = null;
    let failure = null;
    try {
      result = await provider.payout({
        providerRef: wallet.providerRef as string,
        amountMinor: payout.amountMinor,
        currency: payout.currency,
        destinationRef: payout.destinationRef,
        idempotencyKey: createHash("sha256")
          .update(JSON.stringify([actor.tenantId, `resource:payout:${payout.id}`, "payout.execute", key]))
          .digest("hex"),
      });
    } catch (err) {
      failure = err;
    }
    return this.withLock(async () => {
      this.inFlight.delete(`payout:${payout.id}`);
      if (payout.status !== "requested") return payout;
      if (result) {
        this.postTransaction({
          principal: `resource:payout:${payout.id}`,
          tenantId: actor.tenantId,
          kind: "payout_settle",
          idempotencyKey: `${key}:settle`,
          payload: { op: "payout.settle", payoutId: payout.id, amountMinor: payout.amountMinor },
          entries: [
            { account: heldAccount(wallet.id), direction: "debit", amountMinor: payout.amountMinor, currency: payout.currency },
            { account: externalAccount(payout.currency), direction: "credit", amountMinor: payout.amountMinor, currency: payout.currency },
          ],
          externalRef: result.providerPayoutRef,
          reason: "payout.settled",
          metadata: { payoutId: payout.id },
        });
        payout.status = "settled";
        payout.providerRef = result.providerPayoutRef;
      } else {
        this.postTransaction({
          principal: `resource:payout:${payout.id}`,
          tenantId: actor.tenantId,
          kind: "payout_release",
          idempotencyKey: `${key}:release`,
          payload: { op: "payout.release", payoutId: payout.id, amountMinor: payout.amountMinor },
          entries: [
            { account: heldAccount(wallet.id), direction: "debit", amountMinor: payout.amountMinor, currency: payout.currency },
            { account: availableAccount(wallet.id), direction: "credit", amountMinor: payout.amountMinor, currency: payout.currency },
          ],
        reason: "payout.hold_released",
        metadata: { payoutId: payout.id },
        });
        payout.status = "failed";
        payout.failureReason = failure instanceof Error ? failure.message : "provider_payout_failed";
      }
      payout.updatedAt = this.nowIso();
      return payout;
    });
  }

  async rejectPayout(actor: ActorContext, payoutId: string, idempotencyKey: string): Promise<Payout> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.ops)) throw new WalletError("FORBIDDEN");
    const key = requireIdempotencyKey(idempotencyKey);
    return this.withLock(async () => {
      const payout = this.store.payouts.get(payoutId);
      if (!payout || payout.tenantId !== actor.tenantId) {
        throw new WalletError("PAYOUT_REJECTED", { reason: "payout_not_found" });
      }
      if (payout.status === "rejected") return payout;
      if (payout.status !== "requested") {
        throw new WalletError("PAYOUT_REJECTED", { status: payout.status });
      }
      if (this.inFlight.has(`payout:${payout.id}`)) {
        throw new WalletError("PAYOUT_REJECTED", { reason: "payout_in_progress" });
      }
      const wallet = this.findWallet(payout.walletId);
      this.postTransaction({
        principal: `resource:payout:${payout.id}`,
        tenantId: actor.tenantId,
        kind: "payout_release",
        idempotencyKey: `${key}:release`,
        payload: { op: "payout.release", payoutId: payout.id, amountMinor: payout.amountMinor },
        entries: [
          { account: heldAccount(wallet.id), direction: "debit", amountMinor: payout.amountMinor, currency: payout.currency },
          { account: availableAccount(wallet.id), direction: "credit", amountMinor: payout.amountMinor, currency: payout.currency },
        ],
      reason: "payout.hold_released",
      metadata: { payoutId: payout.id },
      });
      payout.status = "rejected";
      payout.updatedAt = this.nowIso();
      return payout;
    });
  }

  // -- points (separate ledger, not money) ---------------------------------------

  async earnPoints(
    actor: ActorContext,
    input: { walletId: string; points: number; reason: string; idempotencyKey: string },
  ): Promise<WalletBalance> {
    this.assertEnabled();
    if (!this.has(actor, WALLET_PERMISSIONS.points) && !this.has(actor, WALLET_PERMISSIONS.ops)) {
      throw new WalletError("FORBIDDEN");
    }
    const points = assertPoints(input.points);
    const reason = assertId(input.reason, "reason");
    const key = requireIdempotencyKey(input.idempotencyKey);
    return this.withLock(async () => {
      // Issuing points is a system action (rewards engine), not the owner
      // acting on their own wallet: tenant match + points permission is
      // the gate, checked above. Other tenants' wallets do not exist.
      const wallet = this.store.wallets.get(input.walletId);
      if (!wallet || wallet.tenantId !== actor.tenantId) {
        throw new WalletError("WALLET_NOT_FOUND", { walletId: input.walletId });
      }
      if (wallet.status === "closed") {
        throw new WalletError("WALLET_NOT_ACTIVE", { status: wallet.status });
      }
      this.postTransaction({
        principal: `resource:wallet:${wallet.id}`,
        tenantId: actor.tenantId,
        kind: "points_earn",
        idempotencyKey: key,
        payload: { op: "points.earn", walletId: wallet.id, points, reason },
        entries: [
          { account: "system:points_issuance", direction: "debit", amountMinor: points, currency: POINTS_UNIT },
          { account: pointsAccount(wallet.id), direction: "credit", amountMinor: points, currency: POINTS_UNIT },
        ],
        reason,
        metadata: { reason },
      });
      return this.balanceOf(wallet);
    });
  }

  async spendPoints(
    actor: ActorContext,
    input: { walletId: string; points: number; reason: string; idempotencyKey: string },
  ): Promise<WalletBalance> {
    this.assertEnabled();
    const points = assertPoints(input.points);
    const reason = assertId(input.reason, "reason");
    const key = requireIdempotencyKey(input.idempotencyKey);
    return this.withLock(async () => {
      const wallet = this.accessibleWallet(actor, input.walletId);
      if (wallet.status === "frozen") {
        throw new WalletError("WALLET_FROZEN", { reason: wallet.freezeReason, appealPath: wallet.appealPath });
      }
      if (wallet.status === "closed") throw new WalletError("WALLET_NOT_ACTIVE", { status: wallet.status });
      this.postTransaction({
        principal: `account:${actor.accountId}`,
        tenantId: actor.tenantId,
        kind: "points_spend",
        idempotencyKey: key,
        payload: { op: "points.spend", walletId: wallet.id, points, reason },
        entries: [
          { account: pointsAccount(wallet.id), direction: "debit", amountMinor: points, currency: POINTS_UNIT },
          { account: "system:points_redemption", direction: "credit", amountMinor: points, currency: POINTS_UNIT },
        ],
        reason,
        metadata: { reason },
      });
      return this.balanceOf(wallet);
    });
  }

  async getPoints(actor: ActorContext, walletId: string): Promise<{ walletId: string; points: number }> {
    const wallet = this.accessibleWallet(actor, assertId(walletId, "walletId"));
    return { walletId: wallet.id, points: this.balanceOf(wallet).points };
  }
}

export type { KycTier };
