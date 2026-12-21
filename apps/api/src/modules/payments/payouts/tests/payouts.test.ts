import assert from "node:assert/strict";
import test from "node:test";
import { PayoutError } from "../errors.ts";
import { payoutScreen } from "../presentation.ts";
import { createPayoutRouter } from "../routes.ts";
import { PAYOUT_PERMISSIONS, PayoutService } from "../service.ts";
import type {
  EarningsAccountView,
  EarningsEntryView,
  PayoutActor,
  PayoutAuditEvent,
  PayoutDestinationView,
  ProviderPayoutResult,
} from "../types.ts";

const NOW = new Date("2026-12-21T00:00:00.000Z");

function actor(
  accountId: string,
  permissions: string[],
  extra: Partial<PayoutActor> = {},
): PayoutActor {
  return {
    accountId,
    tenantId: "tenant-1",
    permissions,
    requestId: "req-test",
    stepUpVerifiedAt: NOW.toISOString(),
    ...extra,
  };
}

const creator = actor("creator-1", [PAYOUT_PERMISSIONS.request, PAYOUT_PERMISSIONS.read]);
const creator2 = actor("creator-2", [PAYOUT_PERMISSIONS.request, PAYOUT_PERMISSIONS.read]);
const admin1 = actor("admin-1", [PAYOUT_PERMISSIONS.approve]);
const admin2 = actor("admin-2", [PAYOUT_PERMISSIONS.approve]);
const dispatcher = actor("admin-3", [PAYOUT_PERMISSIONS.dispatch]);

interface Fixture {
  service: PayoutService;
  accounts: Map<string, EarningsAccountView>;
  destinations: Map<string, PayoutDestinationView>;
  settlements: { key: string; amountMinor: number }[];
  audits: PayoutAuditEvent[];
  failSettlement: { value: boolean };
}

function fixture(config: { enabled?: boolean; rateLimit?: { max: number; windowMs: number } } = {}): Fixture {
  const accounts = new Map<string, EarningsAccountView>();
  accounts.set("tenant-1:creator-1", {
    accountId: "creator-1",
    tenantId: "tenant-1",
    currency: "BDT",
    status: "active",
    entries: [
      { id: "e1", direction: "credit", amountMinor: 100_000, currency: "BDT", kind: "earning" },
      { id: "e2", direction: "debit", amountMinor: 10_000, currency: "BDT", kind: "refund" },
    ],
  });
  accounts.set("tenant-1:creator-2", {
    accountId: "creator-2",
    tenantId: "tenant-1",
    currency: "USD",
    status: "active",
    entries: [{ id: "e9", direction: "credit", amountMinor: 5_000, currency: "USD" }],
  });
  const destinations = new Map<string, PayoutDestinationView>();
  destinations.set("dst-1", {
    id: "dst-1",
    tenantId: "tenant-1",
    ownerAccountId: "creator-1",
    status: "verified",
    version: 1,
    maskedRef: "bank:****1234",
    last4: "1234",
    verifiedAt: NOW.toISOString(),
  });
  destinations.set("dst-2", {
    id: "dst-2",
    tenantId: "tenant-1",
    ownerAccountId: "creator-2",
    status: "verified",
    version: 1,
    maskedRef: "bank:****9999",
    last4: "9999",
  });
  const settlements: Fixture["settlements"] = [];
  const audits: PayoutAuditEvent[] = [];
  const failSettlement = { value: false };
  const settledKeys = new Map<string, string>();
  let seq = 0;
  const service = new PayoutService({
    enabled: config.enabled,
    rateLimit: config.rateLimit,
    now: () => NOW,
    idFactory: (prefix) => `${prefix}-${++seq}`,
    onAudit: (e) => {
      audits.push(e);
    },
    ledger: {
      async readEarningsAccount(a) {
        const account = accounts.get(`${a.tenantId}:${a.accountId}`);
        return account ? structuredClone(account) : null;
      },
      async postSettlement(input) {
        if (failSettlement.value) throw new Error("ledger down");
        const prior = settledKeys.get(input.idempotencyKey);
        if (prior) return { entryId: prior };
        const entryId = `settle-${settlements.length + 1}`;
        settledKeys.set(input.idempotencyKey, entryId);
        settlements.push({ key: input.idempotencyKey, amountMinor: input.amountMinor });
        const account = accounts.get(`${input.tenantId}:${input.accountId}`);
        (account?.entries as EarningsEntryView[] | undefined)?.push({
          id: entryId,
          direction: "debit",
          amountMinor: input.amountMinor,
          currency: input.currency,
          kind: "payout_settlement",
        });
        return { entryId };
      },
    },
    destinations: {
      async readDestination(a, destinationId) {
        const dest = destinations.get(destinationId);
        if (!dest || dest.tenantId !== a.tenantId) return null;
        const isAdmin =
          a.permissions.includes(PAYOUT_PERMISSIONS.approve) ||
          a.permissions.includes(PAYOUT_PERMISSIONS.dispatch);
        if (dest.ownerAccountId !== a.accountId && !isAdmin) return null;
        return { ...dest };
      },
    },
  });
  return { service, accounts, destinations, settlements, audits, failSettlement };
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof PayoutError, `expected PayoutError, got ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

async function requested(f: Fixture, amountMinor = 40_000, key = "k1") {
  const { request } = await f.service.requestPayout(creator, {
    amountMinor,
    destinationId: "dst-1",
    idempotencyKey: key,
  });
  return request;
}

async function approved(f: Fixture, amountMinor = 40_000, key = "k1") {
  const request = await requested(f, amountMinor, key);
  return f.service.approveRequest(admin1, request.id);
}

function successProvider(overrides: Partial<ProviderPayoutResult> = {}) {
  const calls: unknown[] = [];
  return {
    calls,
    adapter: {
      async sendPayout(input: { amountMinor: number; currency: string; destinationRef: string }) {
        calls.push(input);
        return {
          providerPayoutId: "prov-1",
          status: "succeeded" as const,
          amountMinor: input.amountMinor,
          currency: input.currency,
          destinationRef: input.destinationRef,
          ...overrides,
        };
      },
    },
  };
}

test("balance is recomputed from ledger entries; reservation reduces available", async () => {
  const f = fixture();
  const before = await f.service.getBalance(creator);
  assert.equal(before.ledgerBalanceMinor, 90_000);
  assert.equal(before.reservedMinor, 0);
  assert.equal(before.availableMinor, 90_000);
  assert.equal(before.presentation.available.formatted.en, "900.00 BDT");
  assert.match(before.presentation.available.formatted.bn, /৯০০\.০০ BDT/);

  const request = await requested(f);
  assert.equal(request.status, "pending_approval");
  assert.equal(request.presentation.tone, "pending");
  const after = await f.service.getBalance(creator);
  assert.equal(after.reservedMinor, 40_000);
  assert.equal(after.availableMinor, 50_000);

  // Same balance cannot be promised twice.
  await expectCode(
    f.service.requestPayout(creator, { amountMinor: 50_001, destinationId: "dst-1", idempotencyKey: "k2" }),
    "INSUFFICIENT_BALANCE",
  );
  const second = await f.service.requestPayout(creator, {
    amountMinor: 50_000,
    destinationId: "dst-1",
    idempotencyKey: "k2",
  });
  assert.equal(second.request.status, "pending_approval");
  assert.equal((await f.service.getBalance(creator)).availableMinor, 0);
});

test("concurrent requests against one balance: only the covered one succeeds", async () => {
  const f = fixture();
  const results = await Promise.allSettled([
    f.service.requestPayout(creator, { amountMinor: 90_000, destinationId: "dst-1", idempotencyKey: "c1" }),
    f.service.requestPayout(creator, { amountMinor: 90_000, destinationId: "dst-1", idempotencyKey: "c2" }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});

test("invalid amount, currency claim, unverified/incomplete destination, frozen account", async () => {
  const f = fixture();
  for (const amountMinor of [0, -5, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expectCode(
      f.service.requestPayout(creator, { amountMinor, destinationId: "dst-1", idempotencyKey: `a${amountMinor}` }),
      "VALIDATION_FAILED",
    );
  }
  await expectCode(
    f.service.requestPayout(creator, { amountMinor: 100, destinationId: "dst-1", idempotencyKey: "cur", currency: "USD" }),
    "VALIDATION_FAILED",
  );
  const dest = f.destinations.get("dst-1") as PayoutDestinationView;
  dest.status = "pending_verification";
  await expectCode(requested(f, 100, "unv"), "DESTINATION_NOT_VERIFIED");
  dest.status = "verified";
  // Another creator's destination is not usable.
  await expectCode(
    f.service.requestPayout(creator, { amountMinor: 100, destinationId: "dst-2", idempotencyKey: "oth" }),
    "DESTINATION_NOT_VERIFIED",
  );
  const account = f.accounts.get("tenant-1:creator-1") as EarningsAccountView;
  account.status = "pending_provider";
  await expectCode(requested(f, 100, "frz"), "ACCOUNT_NOT_ACTIVE");
});

test("idempotency replay/conflict and rate limit", async () => {
  const f = fixture({ rateLimit: { max: 2, windowMs: 3_600_000 } });
  const first = await requested(f, 1_000, "same");
  const replay = await f.service.requestPayout(creator, {
    amountMinor: 1_000,
    destinationId: "dst-1",
    idempotencyKey: "same",
  });
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.request.id, first.id);
  await expectCode(
    f.service.requestPayout(creator, { amountMinor: 2_000, destinationId: "dst-1", idempotencyKey: "same" }),
    "IDEMPOTENCY_CONFLICT",
  );
  await requested(f, 1_000, "second");
  await expectCode(requested(f, 1_000, "third"), "RATE_LIMITED");
  await expectCode(
    f.service.requestPayout(creator, { amountMinor: 1_000, destinationId: "dst-1", idempotencyKey: "" }),
    "IDEMPOTENCY_KEY_REQUIRED",
  );
});

test("no licensed provider: approved payout stays blocked, never paid", async () => {
  const f = fixture();
  assert.deepEqual(f.service.providerStatus(), {
    configured: false,
    id: null,
    currencies: [],
    enabled: false,
  });
  const request = await approved(f);
  assert.equal(request.status, "approved");
  assert.equal(request.blockedReason, "no_licensed_provider");
  assert.equal(request.presentation.tone, "blocked");
  await expectCode(f.service.dispatchRequest(dispatcher, request.id), "PROVIDER_NOT_CONFIGURED");
  const after = await f.service.getRequest(creator, request.id);
  assert.equal(after.status, "approved");
  assert.equal(after.blockedReason, "no_licensed_provider");
  assert.equal(after.providerPayoutId, null);
  assert.equal(f.settlements.length, 0);
  assert.equal((await f.service.getBalance(creator)).reservedMinor, 40_000);
  const screen = payoutScreen(after, "creator", "bn");
  assert.equal(screen.state, "blocked_no_provider");
  assert.equal(screen.minTouchTargetPx, 44);
});

test("destination change forces re-verification and a second, different approver", async () => {
  const f = fixture();
  const request = await requested(f);
  const dest = f.destinations.get("dst-1") as PayoutDestinationView;
  dest.version = 2;
  dest.maskedRef = "bank:****5678";
  dest.last4 = "5678";
  const first = await f.service.approveRequest(admin1, request.id);
  assert.equal(first.status, "pending_second_approval");
  assert.equal(first.requiredApprovals, 2);
  assert.equal(first.destinationChangedSinceRequest, true);
  assert.equal(first.destination.maskedRef, "bank:****5678");
  await expectCode(f.service.approveRequest(admin1, request.id), "SAME_APPROVER");
  const second = await f.service.approveRequest(admin2, request.id);
  assert.equal(second.status, "approved");
  assert.equal(second.approvals.length, 2);
});

test("unverified destination change blocks approval entirely", async () => {
  const f = fixture();
  const request = await requested(f);
  const dest = f.destinations.get("dst-1") as PayoutDestinationView;
  dest.version = 2;
  dest.status = "pending_verification";
  await expectCode(f.service.approveRequest(admin1, request.id), "DESTINATION_NOT_VERIFIED");
  const after = await f.service.getRequest(admin1, request.id);
  assert.equal(after.status, "pending_approval");
  assert.equal(after.blockedReason, "destination_not_verified");
  assert.equal(after.approvals.length, 0);
});

test("separation of duties: creator cannot decide, approver cannot dispatch", async () => {
  const f = fixture();
  const request = await requested(f);
  const creatorAsAdmin = actor("creator-1", [PAYOUT_PERMISSIONS.approve, PAYOUT_PERMISSIONS.dispatch]);
  await expectCode(f.service.approveRequest(creatorAsAdmin, request.id), "FORBIDDEN");
  await expectCode(f.service.rejectRequest(creatorAsAdmin, request.id, "self"), "FORBIDDEN");
  await expectCode(f.service.approveRequest(dispatcher, request.id), "FORBIDDEN");
  await f.service.approveRequest(admin1, request.id);
  const approverAsDispatcher = actor("admin-1", [PAYOUT_PERMISSIONS.dispatch]);
  await expectCode(f.service.dispatchRequest(approverAsDispatcher, request.id), "APPROVER_CANNOT_DISPATCH");
  await expectCode(f.service.dispatchRequest(creatorAsAdmin, request.id), "FORBIDDEN");
});

test("provider success with exact echo pays once and posts settlement", async () => {
  const f = fixture();
  const provider = successProvider();
  f.service.registerProvider({ id: "licensed-1", currencies: ["BDT"], adapter: provider.adapter });
  const request = await approved(f);
  assert.equal(request.blockedReason, null);
  const paid = await f.service.dispatchRequest(dispatcher, request.id);
  assert.equal(paid.status, "paid");
  assert.equal(paid.presentation.tone, "success");
  assert.equal(paid.settlementEntryId, "settle-1");
  assert.equal(f.settlements.length, 1);
  // Re-dispatch is a no-op: no second provider call, no second entry.
  const again = await f.service.dispatchRequest(dispatcher, request.id);
  assert.equal(again.status, "paid");
  assert.equal(provider.calls.length, 1);
  assert.equal(f.settlements.length, 1);
  const balance = await f.service.getBalance(creator);
  assert.equal(balance.ledgerBalanceMinor, 50_000);
  assert.equal(balance.reservedMinor, 0);
  assert.equal(balance.availableMinor, 50_000);
});

test("provider pending then reconcile success pays; failed releases the hold", async () => {
  const f = fixture();
  let status: ProviderPayoutResult["status"] = "pending";
  f.service.registerProvider({
    id: "licensed-1",
    currencies: ["BDT"],
    adapter: {
      async sendPayout() {
        return { providerPayoutId: "prov-p", status: "pending" as const };
      },
      async fetchPayoutStatus(input) {
        return {
          providerPayoutId: "prov-p",
          status,
          amountMinor: 40_000,
          currency: "BDT",
          destinationRef: "bank:****1234",
        };
      },
    },
  });
  const request = await approved(f);
  const pending = await f.service.dispatchRequest(dispatcher, request.id);
  assert.equal(pending.status, "pending_provider_confirmation");
  await expectCode(f.service.dispatchRequest(dispatcher, request.id), "RECONCILE_REQUIRED");
  status = "succeeded";
  const paid = await f.service.reconcileRequest(dispatcher, request.id);
  assert.equal(paid.status, "paid");

  const f2 = fixture();
  f2.service.registerProvider({
    id: "licensed-1",
    currencies: ["BDT"],
    adapter: {
      async sendPayout() {
        return { providerPayoutId: "prov-f", status: "failed" as const, failureReason: "bank_rejected" };
      },
    },
  });
  const req2 = await approved(f2);
  const failed = await f2.service.dispatchRequest(dispatcher, req2.id);
  assert.equal(failed.status, "failed");
  assert.equal((await f2.service.getBalance(creator)).availableMinor, 90_000);
});

test("provider throw keeps the hold; reconcile decides, blind re-send refused", async () => {
  const f = fixture();
  f.service.registerProvider({
    id: "licensed-1",
    currencies: ["BDT"],
    adapter: {
      async sendPayout() {
        throw new Error("network down");
      },
      async fetchPayoutStatus() {
        return { providerPayoutId: "prov-x", status: "failed" as const, failureReason: "not_sent" };
      },
    },
  });
  const request = await approved(f);
  const errored = await f.service.dispatchRequest(dispatcher, request.id);
  assert.equal(errored.status, "provider_error");
  assert.equal((await f.service.getBalance(creator)).reservedMinor, 40_000);
  await expectCode(f.service.dispatchRequest(dispatcher, request.id), "RECONCILE_REQUIRED");
  await expectCode(f.service.rejectRequest(admin1, request.id, "too late"), "INVALID_STATE");
  const reconciled = await f.service.reconcileRequest(dispatcher, request.id);
  assert.equal(reconciled.status, "failed");
  assert.equal((await f.service.getBalance(creator)).availableMinor, 90_000);

  const f2 = fixture();
  f2.service.registerProvider({
    id: "licensed-1",
    currencies: ["BDT"],
    adapter: {
      async sendPayout() {
        throw new Error("down");
      },
    },
  });
  const req2 = await approved(f2);
  await f2.service.dispatchRequest(dispatcher, req2.id);
  await expectCode(f2.service.reconcileRequest(dispatcher, req2.id), "RECONCILE_NOT_SUPPORTED");
  assert.equal((await f2.service.getRequest(creator, req2.id)).status, "provider_error");
});

test("missing echo waits, wrong echo quarantines; neither is paid", async () => {
  const f = fixture();
  const noEcho = successProvider({ amountMinor: undefined, currency: undefined, destinationRef: undefined });
  f.service.registerProvider({ id: "licensed-1", currencies: ["BDT"], adapter: noEcho.adapter });
  const request = await approved(f);
  const waiting = await f.service.dispatchRequest(dispatcher, request.id);
  assert.equal(waiting.status, "pending_verification");
  assert.equal(f.settlements.length, 0);

  const f2 = fixture();
  const wrong = successProvider({ amountMinor: 39_999 });
  f2.service.registerProvider({ id: "licensed-1", currencies: ["BDT"], adapter: wrong.adapter });
  const req2 = await approved(f2);
  const quarantined = await f2.service.dispatchRequest(dispatcher, req2.id);
  assert.equal(quarantined.status, "quarantined");
  assert.equal(quarantined.presentation.tone, "blocked");
  assert.equal(f2.settlements.length, 0);
  assert.equal((await f2.service.getBalance(creator)).reservedMinor, 40_000);
});

test("settlement failure is settlement_pending, reconcile completes it", async () => {
  const f = fixture();
  const provider = successProvider();
  f.service.registerProvider({
    id: "licensed-1",
    currencies: ["BDT"],
    adapter: {
      ...provider.adapter,
      async fetchPayoutStatus() {
        return {
          providerPayoutId: "prov-1",
          status: "succeeded" as const,
          amountMinor: 40_000,
          currency: "BDT",
          destinationRef: "bank:****1234",
        };
      },
    },
  });
  const request = await approved(f);
  f.failSettlement.value = true;
  await expectCode(f.service.dispatchRequest(dispatcher, request.id), "SETTLEMENT_PENDING");
  assert.equal((await f.service.getRequest(creator, request.id)).status, "settlement_pending");
  f.failSettlement.value = false;
  const paid = await f.service.reconcileRequest(dispatcher, request.id);
  assert.equal(paid.status, "paid");
  assert.equal(f.settlements.length, 1);
});

test("refund after request blocks approval; FIFO coverage for two requests", async () => {
  const f = fixture();
  const first = await requested(f, 60_000, "r1");
  const second = await requested(f, 30_000, "r2");
  const account = f.accounts.get("tenant-1:creator-1") as EarningsAccountView;
  (account.entries as EarningsEntryView[]).push({ id: "refund-2", direction: "debit", amountMinor: 20_000, currency: "BDT", kind: "refund" });
  // Ledger now 70_000: first (60_000) covered, second (cumulative 90_000) not.
  const approvedFirst = await f.service.approveRequest(admin1, first.id);
  assert.equal(approvedFirst.status, "approved");
  await expectCode(f.service.approveRequest(admin1, second.id), "INSUFFICIENT_AFTER_REFUND");
  const blocked = await f.service.getRequest(creator, second.id);
  assert.equal(blocked.blockedReason, "insufficient_after_refund");
  const balance = await f.service.getBalance(creator);
  assert.equal(balance.availableMinor, 0);
  assert.equal(balance.shortfallMinor, 20_000);
});

test("destination change at dispatch sends it back for two approvals", async () => {
  const f = fixture();
  const provider = successProvider();
  f.service.registerProvider({ id: "licensed-1", currencies: ["BDT"], adapter: provider.adapter });
  const request = await approved(f);
  const dest = f.destinations.get("dst-1") as PayoutDestinationView;
  dest.version = 2;
  dest.maskedRef = "bank:****5678";
  await expectCode(f.service.dispatchRequest(dispatcher, request.id), "DESTINATION_CHANGED");
  const after = await f.service.getRequest(creator, request.id);
  assert.equal(after.status, "pending_approval");
  assert.equal(after.requiredApprovals, 2);
  assert.equal(after.approvals.length, 0);
  assert.equal(provider.calls.length, 0);
});

test("cancel and reject release the reservation", async () => {
  const f = fixture();
  const a = await requested(f, 40_000, "ca");
  const cancelled = await f.service.cancelRequest(creator, a.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal((await f.service.getBalance(creator)).availableMinor, 90_000);
  const b = await requested(f, 40_000, "cb");
  const rejected = await f.service.rejectRequest(admin1, b.id, "details mismatch");
  assert.equal(rejected.status, "rejected");
  assert.equal((await f.service.getBalance(creator)).availableMinor, 90_000);
  await expectCode(f.service.cancelRequest(creator2, b.id), "PAYOUT_NOT_FOUND");
});

test("tenant and owner isolation: foreign reads/decisions are one 404", async () => {
  const f = fixture();
  const request = await requested(f);
  await expectCode(f.service.getRequest(creator2, request.id), "PAYOUT_NOT_FOUND");
  const foreignAdmin = actor("admin-9", [PAYOUT_PERMISSIONS.approve], { tenantId: "tenant-2" });
  await expectCode(f.service.approveRequest(foreignAdmin, request.id), "PAYOUT_NOT_FOUND");
  const foreignDispatcher = actor("admin-8", [PAYOUT_PERMISSIONS.dispatch], { tenantId: "tenant-2" });
  await expectCode(f.service.dispatchRequest(foreignDispatcher, request.id), "PAYOUT_NOT_FOUND");
  assert.equal((await f.service.listOwnRequests(creator2)).length, 0);
  assert.equal((await f.service.listAdminQueue(foreignAdmin)).length, 0);
  await expectCode(f.service.getRequest(actor("nobody", []), request.id), "FORBIDDEN");
});

test("batch: server total, one batch per request, blocked without provider", async () => {
  const f = fixture();
  const a = await approved(f, 40_000, "ba");
  const b = await approved(f, 30_000, "bb");
  const { batch } = await f.service.createBatch(dispatcher, {
    requestIds: [a.id, b.id],
    idempotencyKey: "batch-1",
  });
  assert.equal(batch.totalMinor, 70_000);
  assert.equal(batch.status, "created");
  const replay = await f.service.createBatch(dispatcher, {
    requestIds: [a.id, b.id],
    idempotencyKey: "batch-1",
  });
  assert.equal(replay.deduplicated, true);
  await expectCode(
    f.service.createBatch(dispatcher, { requestIds: [a.id], idempotencyKey: "batch-2" }),
    "INVALID_STATE",
  );
  await expectCode(f.service.cancelRequest(creator, a.id), "INVALID_STATE");
  const dispatched = await f.service.dispatchBatch(dispatcher, batch.id);
  assert.equal(dispatched.batch.status, "blocked_no_provider");
  assert.deepEqual(
    dispatched.outcomes.map((o) => o.code),
    ["PROVIDER_NOT_CONFIGURED", "PROVIDER_NOT_CONFIGURED"],
  );
  assert.equal(f.settlements.length, 0);
});

test("batch dispatch with provider pays members and reports counts", async () => {
  const f = fixture();
  const provider = successProvider();
  f.service.registerProvider({ id: "licensed-1", currencies: ["BDT"], adapter: provider.adapter });
  const a = await approved(f, 40_000, "pa");
  const b = await approved(f, 30_000, "pb");
  const { batch } = await f.service.createBatch(dispatcher, {
    requestIds: [a.id, b.id],
    idempotencyKey: "batch-p",
  });
  const dispatched = await f.service.dispatchBatch(dispatcher, batch.id);
  assert.equal(dispatched.batch.status, "paid");
  assert.equal(dispatched.batch.counts.paid, 2);
  assert.equal(f.settlements.length, 2);
});

test("kill-switch, step-up, provider registration guards", async () => {
  const off = fixture({ enabled: false });
  await expectCode(off.service.getBalance(creator), "PAYOUT_DISABLED");
  await expectCode(requested(off), "PAYOUT_DISABLED");

  const f = fixture();
  const stale = actor("creator-1", [PAYOUT_PERMISSIONS.request], {
    stepUpVerifiedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
  });
  await expectCode(
    f.service.requestPayout(stale, { amountMinor: 100, destinationId: "dst-1", idempotencyKey: "st" }),
    "STEP_UP_REQUIRED",
  );
  const noStepUp = actor("creator-1", [PAYOUT_PERMISSIONS.request], { stepUpVerifiedAt: null });
  await expectCode(
    f.service.requestPayout(noStepUp, { amountMinor: 100, destinationId: "dst-1", idempotencyKey: "ns" }),
    "STEP_UP_REQUIRED",
  );
  assert.throws(
    () =>
      f.service.registerProvider({
        id: "x",
        currencies: ["BDT"],
        adapter: successProvider().adapter,
        apiKey: "should-not-be-here",
      } as never),
    (err: unknown) => err instanceof PayoutError && err.code === "SENSITIVE_DATA_FORBIDDEN",
  );
  f.service.registerProvider({
    id: "licensed-1",
    currencies: ["USD"],
    adapter: successProvider().adapter,
    enabled: false,
  });
  const request = await approved(f);
  assert.equal(request.blockedReason, "provider_disabled");
  await expectCode(f.service.dispatchRequest(dispatcher, request.id), "PROVIDER_DISABLED");
  f.service.registerProvider({ id: "licensed-1", currencies: ["USD"], adapter: successProvider().adapter });
  await expectCode(f.service.dispatchRequest(dispatcher, request.id), "PROVIDER_CURRENCY_UNSUPPORTED");
});

test("ledger mismatch: duplicate, fractional and negative-sum entries block everything", async () => {
  for (const mutate of [
    (a: EarningsAccountView) => (a.entries as EarningsEntryView[]).push({ id: "e1", direction: "credit", amountMinor: 1, currency: "BDT" }),
    (a: EarningsAccountView) => (a.entries as EarningsEntryView[]).push({ id: "fx", direction: "credit", amountMinor: 1.5, currency: "BDT" }),
    (a: EarningsAccountView) => (a.entries as EarningsEntryView[]).push({ id: "neg", direction: "debit", amountMinor: 999_999, currency: "BDT" }),
    (a: EarningsAccountView) => (a.entries as EarningsEntryView[]).push({ id: "cur", direction: "credit", amountMinor: 1, currency: "USD" }),
  ]) {
    const f = fixture();
    mutate(f.accounts.get("tenant-1:creator-1") as EarningsAccountView);
    await expectCode(f.service.getBalance(creator), "LEDGER_MISMATCH");
    await expectCode(requested(f, 100, "mm"), "LEDGER_MISMATCH");
  }
});

test("routes: spec paths, host-bound actor, sensitive body refused, bn/en errors", async () => {
  const f = fixture();
  const router = createPayoutRouter(f.service);
  const created = await router({
    method: "POST",
    path: "/api/payouts/requests",
    actor: creator,
    body: {
      amountMinor: 40_000,
      destinationId: "dst-1",
      idempotencyKey: "route-1",
      // Identity claims in the body must be ignored.
      accountId: "creator-2",
      tenantId: "tenant-2",
      status: "paid",
    },
  });
  assert.equal(created.status, 201);
  const data = created.body["data"] as { request: { id: string; creatorAccountId: string; status: string } };
  assert.equal(data.request.creatorAccountId, "creator-1");
  assert.equal(data.request.status, "pending_approval");

  const sensitive = await router({
    method: "POST",
    path: "/api/payouts/requests",
    actor: creator,
    body: { amountMinor: 100, destinationId: "dst-1", idempotencyKey: "route-2", accountNumber: "123" },
  });
  assert.equal(sensitive.status, 400);
  assert.equal((sensitive.body["error"] as { code: string }).code, "SENSITIVE_DATA_FORBIDDEN");

  const approvedRes = await router({
    method: "POST",
    path: `/api/admin/payouts/${data.request.id}/approve`,
    actor: admin1,
    body: {},
  });
  assert.equal(approvedRes.status, 200);
  const dispatchRes = await router({
    method: "POST",
    path: `/api/admin/payouts/${data.request.id}/dispatch`,
    actor: dispatcher,
    body: {},
  });
  assert.equal(dispatchRes.status, 503);
  const error = dispatchRes.body["error"] as { code: string; message: { bn: string; en: string } };
  assert.equal(error.code, "PROVIDER_NOT_CONFIGURED");
  assert.ok(error.message.bn.length > 0 && error.message.en.length > 0);

  const forbidden = await router({ method: "GET", path: "/api/payouts/requests", actor: actor("x", []) });
  assert.equal(forbidden.status, 403);
  const missing = await router({ method: "GET", path: "/api/payouts/nope", actor: creator });
  assert.equal(missing.status, 404);
  const list = await router({ method: "GET", path: "/api/payouts/requests", actor: creator });
  assert.equal(list.status, 200);
});

test("audit trail records the flow without destination or secret material", async () => {
  const f = fixture();
  const provider = successProvider();
  f.service.registerProvider({ id: "licensed-1", currencies: ["BDT"], adapter: provider.adapter });
  const request = await approved(f);
  await f.service.dispatchRequest(dispatcher, request.id);
  assert.deepEqual(
    f.audits.map((a) => a.kind),
    ["requested", "approved", "dispatch_started", "paid"],
  );
  const serialized = JSON.stringify(f.audits);
  assert.ok(!serialized.includes("bank:****1234"));
  assert.ok(!/secret|apiKey|password/i.test(serialized));
});
