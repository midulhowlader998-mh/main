// Steps 401-402, 404: core flow, four-eyes, honest blocked/pending/
// partial, entitlement rules, edge states.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RefundFlowService } from "../service.js";

const buyer = { tenantId: "t1", accountId: "buyer1" };
const seller = { tenantId: "t1", accountId: "seller1" };
const ops1 = { tenantId: "t1", accountId: "ops1" };
const ops2 = { tenantId: "t1", accountId: "ops2" };
const executor = { tenantId: "t1", accountId: "exec1" };
const can = (id, code) =>
  (["ops1", "ops2"].includes(id) && code === "shop.refund.ops") ||
  (id === "exec1" && code === "shop.refund.execute") ||
  (id === "ops1" && code === "shop.refund.audit.read");
const order = (extra = {}) => ({ tenantId: "t1", orderId: "ord1", buyerId: "buyer1",
  sellerId: "seller1", status: "completed", paidMinor: 50000, currency: "BDT",
  paymentRef: "pay_1", policyVersion: "v3", policyEligible: true,
  entitlementIds: ["ent_a", "ent_b"], creatorMinor: 45000, platformFeeMinor: 5000, ...extra });
const ports = (o = {}) => ({
  orderPort: { getOrder: async () => order(o.order) },
  ledgerPort: { postReversal: async ({ entries }) => {
    assert.equal(entries.reduce((n, e) => n + e.debitMinor, 0),
      entries.reduce((n, e) => n + e.creditMinor, 0));
    return { entryIds: entries.map((_, i) => `le_${i}`) }; } },
  providerPort: { refund: async ({ amountMinor, currency }) =>
    ({ status: "completed", providerRef: "prov_1", refundedMinor: amountMinor, currency }) },
  entitlementPort: { revoke: async ({ entitlementIds }) => ({ revokedIds: entitlementIds }) },
  ...o.extra,
});
const mk = (o = {}) => new RefundFlowService({ can, ...ports(o) });
const code = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };
async function approvedFull(svc, amountMinor = 50000) {
  const r = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor, reasonCode: "not_as_described" });
  svc.decide(seller, { refundId: r.id, decision: "approve", reasonCode: "policy_goodwill",
    ...(amountMinor < 50000 ? { revokeEntitlementIds: ["ent_a"] } : {}) });
  return r;
}

test("full refund: seller approves, executor executes, provider+ledger+revoke complete it", async () => {
  const svc = mk();
  const r = await approvedFull(svc);
  const done = await svc.execute(executor, { refundId: r.id });
  assert.equal(done.status, "completed");
  assert.equal(done.refundedMinor, 50000);
  assert.equal(done.revocationState, "revoked");
  assert.ok(done.ledgerEntryIds.length >= 2);
  const again = await svc.execute(executor, { refundId: r.id });
  assert.equal(again.status, "completed"); // idempotent, no double refund
  assert.equal(again.refundedMinor, 50000);
});

test("unbound provider: honest blocked, never refunded/completed", async () => {
  const svc = mk({ extra: { providerPort: null } });
  const r = await approvedFull(svc);
  const out = await svc.execute(executor, { refundId: r.id });
  assert.equal(out.blocked, "PROVIDER_PORT_UNBOUND");
  assert.equal(out.status, "approved");
  assert.equal(out.executionState, "blocked_provider_unbound");
  assert.equal(out.refundedMinor, 0);
});

test("unbound ledger blocks before provider is ever called", async () => {
  let called = false;
  const svc = mk({ extra: { ledgerPort: null,
    providerPort: { refund: async () => { called = true; } } } });
  const r = await approvedFull(svc);
  const out = await svc.execute(executor, { refundId: r.id });
  assert.equal(out.blocked, "LEDGER_PORT_UNBOUND");
  assert.equal(called, false);
});

test("provider pending and partial stay open; remainder can finish", async () => {
  let call = 0;
  const svc = mk({ extra: { providerPort: { refund: async ({ amountMinor, currency }) => {
    call += 1;
    if (call === 1) return { status: "pending", providerRef: "p1", currency };
    if (call === 2) return { status: "partial", providerRef: "p1", refundedMinor: 20000, currency };
    return { status: "completed", providerRef: "p1", refundedMinor: amountMinor, currency };
  } } } });
  const r = await approvedFull(svc);
  assert.equal((await svc.execute(executor, { refundId: r.id })).status, "provider_pending");
  const part = await svc.execute(executor, { refundId: r.id });
  assert.equal(part.status, "partially_completed");
  assert.equal(part.refundedMinor, 20000);
  const done = await svc.execute(executor, { refundId: r.id });
  assert.equal(done.status, "completed");
  assert.equal(done.refundedMinor, 50000);
});

test("provider amount/currency mismatch and failure never complete", async () => {
  const bad = mk({ extra: { providerPort: { refund: async () =>
    ({ status: "completed", providerRef: "p", refundedMinor: 1, currency: "USD" }) } } });
  const r1 = await approvedFull(bad);
  assert.equal(await code(() => bad.execute(executor, { refundId: r1.id })),
    "PROVIDER_RESULT_MISMATCH");
  const failing = mk({ extra: { providerPort: { refund: async () => { throw new Error("down"); } } } });
  const r2 = await approvedFull(failing);
  const out = await failing.execute(executor, { refundId: r2.id });
  assert.equal(out.status, "failed");
  assert.equal(out.refundedMinor, 0);
});

test("four-eyes: large amount and ops approval need a second distinct approver", async () => {
  const svc = mk({ order: { paidMinor: 200000, creatorMinor: 180000, platformFeeMinor: 20000 } });
  const r = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 200000, reasonCode: "other" });
  const first = svc.decide(seller, { refundId: r.id, decision: "approve", reasonCode: "other" });
  assert.equal(first.secondApproverRequired, true);
  assert.equal(first.status, "under_review");
  assert.equal(await code(() => svc.decide(seller,
    { refundId: r.id, decision: "approve", reasonCode: "other" })), "SAME_APPROVER");
  const second = svc.decide(ops1, { refundId: r.id, decision: "approve", reasonCode: "other" });
  assert.equal(second.status, "approved");
  // Executor must differ from approvers.
  const sellerExec = new RefundFlowService({ can: () => true, ...ports() });
  const rr = await sellerExec.createRefund(buyer,
    { orderId: "ord1", amountMinor: 50000, reasonCode: "other" });
  sellerExec.decide(seller, { refundId: rr.id, decision: "approve", reasonCode: "other" });
  assert.equal(await code(() => sellerExec.execute(seller, { refundId: rr.id })),
    "EXECUTOR_MUST_DIFFER");
});

test("ops approval alone is not enough (four-eyes), buyer cannot decide", async () => {
  const svc = mk();
  const r = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 1000, reasonCode: "other" });
  assert.equal(await code(() => svc.decide(buyer,
    { refundId: r.id, decision: "approve", reasonCode: "other",
      revokeEntitlementIds: [] })), "SELF_DECISION_FORBIDDEN");
  const first = svc.decide(ops1, { refundId: r.id, decision: "approve",
    reasonCode: "other", revokeEntitlementIds: [] });
  assert.equal(first.secondApproverRequired, true);
  assert.equal(svc.decide(ops2, { refundId: r.id, decision: "approve",
    reasonCode: "other", revokeEntitlementIds: [] }).status, "approved");
});

test("partial refund must name revoked entitlements; rest stay; full revokes all", async () => {
  const svc = mk();
  const r = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 10000, reasonCode: "other" });
  assert.equal(await code(() => svc.decide(seller,
    { refundId: r.id, decision: "approve", reasonCode: "other" })), "REVOCATION_RULE");
  assert.equal(await code(() => svc.decide(seller,
    { refundId: r.id, decision: "approve", reasonCode: "other",
      revokeEntitlementIds: ["ent_nope"] })), "REVOCATION_RULE");
  const ok = svc.decide(seller, { refundId: r.id, decision: "approve",
    reasonCode: "other", revokeEntitlementIds: ["ent_a"] });
  assert.deepEqual(ok.revokeEntitlementIds, ["ent_a"]);
  const done = await svc.execute(executor, { refundId: r.id });
  assert.equal(done.status, "completed");
  assert.equal(done.revocationState, "revoked");
});

test("revocation blocked is honest and retryable", async () => {
  const svc = mk({ extra: { entitlementPort: null } });
  const r = await approvedFull(svc);
  const out = await svc.execute(executor, { refundId: r.id });
  assert.equal(out.status, "completed_revocation_blocked");
  assert.equal(out.revocationState, "blocked_entitlement_unbound");
  svc.entitlementPort = { revoke: async ({ entitlementIds }) => ({ revokedIds: entitlementIds }) };
  assert.equal((await svc.retryRevocation(executor, { refundId: r.id })).status, "completed");
});

test("create guards: other buyer, expired policy, over-amount, duplicate, subscription used part", async () => {
  const svc = mk();
  assert.equal(await code(() => svc.createRefund(
    { tenantId: "t1", accountId: "buyer2" },
    { orderId: "ord1", amountMinor: 1, reasonCode: "other" })), "NOT_FOUND");
  assert.equal(await code(() => svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 50001, reasonCode: "other" })), "AMOUNT_EXCEEDS_PAID");
  const r = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 100, reasonCode: "other", idempotencyKey: "k1" });
  const replay = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 100, reasonCode: "other", idempotencyKey: "k1" });
  assert.equal(replay.id, r.id);
  assert.equal(await code(() => svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 200, reasonCode: "other", idempotencyKey: "k1" })),
    "IDEMPOTENCY_CONFLICT");
  assert.equal(await code(() => svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 100, reasonCode: "other" })), "DUPLICATE_REFUND");
  const expired = mk({ order: { policyEligible: false } });
  assert.equal(await code(() => expired.createRefund(buyer,
    { orderId: "ord1", amountMinor: 1, reasonCode: "other" })), "POLICY_EXPIRED");
  const sub = mk({ order: { usedMinor: 40000 } });
  assert.equal(await code(() => sub.createRefund(buyer,
    { orderId: "ord1", amountMinor: 10001, reasonCode: "other" })), "AMOUNT_EXCEEDS_PAID");
});

test("info round-trip, rejection, re-apply needs new evidence", async () => {
  const svc = mk();
  const r = await svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 100, reasonCode: "other" });
  assert.equal(svc.requestInfo(seller, { refundId: r.id, reasonCode: "other" }).status,
    "info_requested");
  assert.equal(svc.respondInfo(buyer, { refundId: r.id, note: "প্রমাণ দিলাম" }).status,
    "under_review");
  assert.equal(svc.decide(seller, { refundId: r.id, decision: "reject",
    reasonCode: "other" }).status, "rejected");
  assert.equal(await code(() => svc.createRefund(buyer,
    { orderId: "ord1", amountMinor: 100, reasonCode: "other" })), "VALIDATION");
  const re = await svc.createRefund(buyer, { orderId: "ord1", amountMinor: 100,
    reasonCode: "other", evidenceRefs: ["private/new-evidence"] });
  assert.equal(re.status, "submitted");
  assert.notEqual(re.id, r.id);
});
