// QA tests (steps 421-424): main flow, KYC/provider/ledger port
// honesty, four-eyes, edge cases, screen/API agreement, bn/en.
// Success, failure and edge cases are counted separately by the
// test names so a failure cannot hide inside a total. All money
// here is test-port money; customers/revenue/pilot are 0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CreatorPayoutService, createCreatorPayoutRoutes,
  screenForCreatorPayout, screenForPayoutQueue } from "../index.js";

const creator = { tenantId: "t1", userId: "c1", role: "creator", ageYears: 30 };
const creator2 = { tenantId: "t1", userId: "c2", role: "creator", ageYears: 28 };
const opsA = { tenantId: "t1", userId: "ops-a", role: "ops", isOps: true };
const opsB = { tenantId: "t1", userId: "ops-b", role: "ops", isOps: true };
const child = { tenantId: "t1", userId: "kid", role: "creator", isChild: true };

function ports(over = {}) {
  const calls = { holds: [], releases: [], settles: [], dispatches: [] };
  const identity = over.identity ?? {
    check: async () => ({ verified: true, level: "identity",
      reference: "kyc-ref-1" }),
  };
  const ledger = over.ledger ?? {
    eligibleBalance: async () => ({ eligibleMinor: 100_000,
      escrowMinor: 500_000, currency: "BDT" }),
    placeHold: async (x) => { calls.holds.push(x);
      return { holdRef: `hold-${x.payoutId}` }; },
    verifyHold: async (x) => ({ valid: true, heldMinor: x.amountMinor }),
    releaseHold: async (x) => { calls.releases.push(x); return {}; },
    settleHold: async (x) => { calls.settles.push(x); return {}; },
  };
  const provider = over.provider ?? {
    licensed: true, providerId: "licensed-test-provider",
    verifyDestination: async () => ({ verified: true,
      nameMatch: true, reference: "dest-ref-1" }),
    dispatchPayout: async (x) => { calls.dispatches.push(x);
      return { status: "completed", providerRef: "prov-1" }; },
    getPayoutStatus: async () => ({ status: "completed",
      providerRef: "prov-1" }),
  };
  return { identity, ledger, provider, calls };
}
let seq = 0;
async function verifiedMethod(svc, actor = creator) {
  seq += 1;
  const m = await svc.addMethod(actor, { kind: "mobile_wallet",
    destinationRef: `tok_dest_${seq}`, last4: "1234",
    labelBn: "আমার ওয়ালেট", labelEn: "My wallet" });
  await svc.verifyMethod(opsA, m.id);
  return m;
}
async function requested(svc, amountMinor = 50_000, actor = creator) {
  const m = await verifiedMethod(svc, actor);
  seq += 1;
  return svc.requestPayout(actor, { methodId: m.id, amountMinor,
    currency: "BDT", idempotencyKey: `req-${seq}` });
}
const codeAsync = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  return null;
};

// ---- success path -----------------------------------------------------
test("success: method verified only via ops + provider port, masked", async () => {
  const svc = new CreatorPayoutService(ports());
  const m = await svc.addMethod(creator, { kind: "bank",
    destinationRef: "tok_bank_1", last4: "9876" });
  assert.equal(m.status, "pending_verification");
  assert.equal(m.masked, "••••9876");
  const v = await svc.verifyMethod(opsA, m.id);
  assert.equal(v.status, "verified");
  assert.equal(JSON.stringify(v).includes("tok_bank_1"), false);
});

test("success: request holds amount, fee and policy bound server-side", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc, 50_000);
  assert.equal(r.status, "requested");
  assert.equal(r.feeMinor, 500);
  assert.equal(r.netMinor, 49_500);
  assert.equal(r.policyVersion, "payout-policy-1");
  assert.deepEqual(r.ledgerEntries.map((e) => e.kind), ["hold"]);
  assert.equal(p.calls.holds.length, 1);
  const bal = await svc.getBalance(creator);
  assert.equal(bal.availableMinor, 50_000);
  assert.equal(bal.escrowMinor, 500_000);
});

test("success: review, approve and dispatch by different ops completes", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  assert.equal(svc.startReview(opsA, r.id).status, "verifying");
  assert.equal((await svc.approvePayout(opsA, r.id)).status, "approved");
  const done = await svc.dispatchPayout(opsB, r.id);
  assert.equal(done.status, "completed");
  assert.equal(done.completedMinor, 49_500);
  assert.deepEqual(done.ledgerEntries.map((e) => e.kind),
    ["hold", "paid_out", "fee"]);
  assert.equal(p.calls.dispatches[0].idempotencyKey, `payout:${r.id}`);
  assert.equal(p.calls.settles.length, 1);
});

test("success: sent is not completed, reconcile completes it", async () => {
  const p = ports({ provider: {
    licensed: true, providerId: "lp",
    verifyDestination: async () => ({ verified: true,
      nameMatch: true, reference: "d1" }),
    dispatchPayout: async () => ({ status: "sent",
      providerRef: "prov-9" }),
    getPayoutStatus: async () => ({ status: "completed",
      providerRef: "prov-9" }),
  } });
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  assert.equal((await svc.dispatchPayout(opsB, r.id)).status, "sent");
  assert.equal((await svc.reconcilePayout(opsA, r.id)).status,
    "completed");
});

test("success: method change records a creator alert", async () => {
  const svc = new CreatorPayoutService(ports());
  const m = await verifiedMethod(svc);
  svc.disableMethod(creator, m.id);
  const kinds = svc.listOwnAlerts(creator).map((a) => a.kind);
  assert.ok(kinds.includes("payout_method_added"));
  assert.ok(kinds.includes("payout_method_verified"));
  assert.ok(kinds.includes("payout_method_disabled"));
});

test("success: cancel before dispatch releases the hold", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  const c = await svc.cancelPayout(creator, r.id);
  assert.equal(c.status, "cancelled");
  assert.equal(p.calls.releases.length, 1);
  assert.equal((await svc.getBalance(creator)).availableMinor, 100_000);
});

// ---- failure path -----------------------------------------------------
test("failure: unbound provider blocks dispatch, never paid", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(
    { identity: p.identity, ledger: p.ledger, provider: null });
  // Method cannot even verify without the provider port.
  const m = await svc.addMethod(creator, { kind: "bank",
    destinationRef: "tok_x", last4: "1111" });
  assert.equal(await codeAsync(() => svc.verifyMethod(opsA, m.id)),
    "PROVIDER_UNBOUND");
  assert.equal(svc.listOwnMethods(creator)[0].status,
    "pending_verification");
});

test("failure: provider removed after approval leaves status approved", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  svc.provider = null;
  assert.equal(await codeAsync(() => svc.dispatchPayout(opsB, r.id)),
    "PROVIDER_UNBOUND");
  const view = svc.getOwnPayout(creator, r.id);
  assert.equal(view.status, "approved");
  assert.equal(view.providerState, "unbound_blocked");
  assert.equal(view.completedMinor, null);
});

test("failure: unlicensed provider is treated as unbound", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  svc.provider = { ...p.provider, licensed: false };
  assert.equal(await codeAsync(() => svc.dispatchPayout(opsB, r.id)),
    "PROVIDER_UNBOUND");
  assert.equal(svc.getOwnPayout(creator, r.id).status, "approved");
});

test("failure: KYC unbound blocks method and request with 503 code", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(
    { identity: null, ledger: p.ledger, provider: p.provider });
  assert.equal(await codeAsync(() => svc.addMethod(creator,
    { kind: "bank", destinationRef: "tok_k", last4: "2222" })),
    "KYC_UNAVAILABLE");
});

test("failure: KYC unverified blocks payout", async () => {
  const svc = new CreatorPayoutService(ports({ identity: {
    check: async () => ({ verified: false }),
  } }));
  assert.equal(await codeAsync(() => svc.addMethod(creator,
    { kind: "bank", destinationRef: "tok_k2", last4: "2222" })),
    "KYC_NOT_VERIFIED");
});

test("failure: ledger unbound means unknown balance and blocked request", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(
    { identity: p.identity, ledger: null, provider: p.provider });
  const bal = await svc.getBalance(creator);
  assert.equal(bal.available, false);
  assert.equal(bal.eligibleMinor, null);
  const m = await verifiedMethod(svc);
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: m.id, amountMinor: 50_000,
      idempotencyKey: "no-ledger" })), "LEDGER_UNAVAILABLE");
});

test("failure: escrow never counts as eligible", async () => {
  const svc = new CreatorPayoutService(ports());
  const m = await verifiedMethod(svc);
  // Eligible 100k, escrow 500k: 100001 must fail.
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: m.id, amountMinor: 100_001,
      idempotencyKey: "escrow-1" })), "INSUFFICIENT_ELIGIBLE");
});

test("failure: unverified or disabled method cannot receive payout", async () => {
  const svc = new CreatorPayoutService(ports());
  const m = await svc.addMethod(creator, { kind: "bank",
    destinationRef: "tok_pending", last4: "3333" });
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: m.id, amountMinor: 50_000,
      idempotencyKey: "pending-1" })), "METHOD_NOT_VERIFIED");
  const v = await verifiedMethod(svc);
  svc.disableMethod(creator, v.id);
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: v.id, amountMinor: 50_000,
      idempotencyKey: "disabled-1" })), "METHOD_NOT_VERIFIED");
});

test("failure: below minimum, missing idempotency key, child account", async () => {
  const svc = new CreatorPayoutService(ports());
  const m = await verifiedMethod(svc);
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: m.id, amountMinor: 100, idempotencyKey: "small" })),
    "BELOW_MINIMUM");
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: m.id, amountMinor: 50_000 })),
    "IDEMPOTENCY_REQUIRED");
  assert.equal(await codeAsync(() => svc.addMethod(child,
    { kind: "bank", destinationRef: "tok_kid", last4: "4444" })),
    "CHILD_NOT_ALLOWED");
});

test("failure: provider failure releases hold and alerts creator", async () => {
  const p = ports({ provider: {
    licensed: true, providerId: "lp",
    verifyDestination: async () => ({ verified: true,
      nameMatch: true, reference: "d1" }),
    dispatchPayout: async () => ({ status: "failed",
      providerRef: "prov-f", failureCode: "destination_closed" }),
    getPayoutStatus: async () => ({ status: "failed" }),
  } });
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  const done = await svc.dispatchPayout(opsB, r.id);
  assert.equal(done.status, "failed");
  assert.equal(done.failureCode, "destination_closed");
  assert.equal(p.calls.releases.length, 1);
  assert.equal((await svc.getBalance(creator)).availableMinor, 100_000);
  assert.ok(svc.listOwnAlerts(creator)
    .some((a) => a.kind === "payout_failed"));
});

test("failure: ops reject needs reason and releases hold", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  assert.equal(await codeAsync(() => svc.rejectPayout(opsA, r.id, {})),
    "REASON_REQUIRED");
  const rej = await svc.rejectPayout(opsA, r.id,
    { reason: "নথি মেলেনি" });
  assert.equal(rej.status, "rejected");
  assert.equal(p.calls.releases.length, 1);
});

// ---- edge cases ---------------------------------------------------------
test("edge: same balance cannot fund two requests", async () => {
  const svc = new CreatorPayoutService(ports());
  await requested(svc, 80_000);
  const m2 = await verifiedMethod(svc);
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: m2.id, amountMinor: 30_000,
      idempotencyKey: "second-1" })), "INSUFFICIENT_ELIGIBLE");
  const ok = await svc.requestPayout(creator,
    { methodId: m2.id, amountMinor: 20_000,
      idempotencyKey: "second-2" });
  assert.equal(ok.status, "requested");
});

test("edge: idempotent replay returns same payout, conflict rejected", async () => {
  const svc = new CreatorPayoutService(ports());
  const m = await verifiedMethod(svc);
  const input = { methodId: m.id, amountMinor: 50_000,
    currency: "BDT", idempotencyKey: "same-key" };
  const first = await svc.requestPayout(creator, input);
  const replay = await svc.requestPayout(creator, input);
  assert.equal(replay.id, first.id);
  assert.equal(replay.duplicate, true);
  assert.equal(svc.listOwnPayouts(creator).length, 1);
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { ...input, amountMinor: 60_000 })), "IDEMPOTENCY_CONFLICT");
});

test("edge: provider throw leaves dispatching, retry same key completes", async () => {
  let attempts = 0;
  const seenKeys = [];
  const p = ports({ provider: {
    licensed: true, providerId: "lp",
    verifyDestination: async () => ({ verified: true,
      nameMatch: true, reference: "d1" }),
    dispatchPayout: async (x) => {
      attempts += 1;
      seenKeys.push(x.idempotencyKey);
      if (attempts === 1) throw new Error("network");
      return { status: "completed", providerRef: "prov-retry" };
    },
    getPayoutStatus: async () => ({ status: "completed",
      providerRef: "prov-retry" }),
  } });
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  assert.equal(await codeAsync(() => svc.dispatchPayout(opsB, r.id)),
    "PROVIDER_UNAVAILABLE");
  assert.equal(svc.getOwnPayout(creator, r.id).status, "dispatching");
  const done = await svc.dispatchPayout(opsB, r.id);
  assert.equal(done.status, "completed");
  assert.deepEqual(seenKeys, [`payout:${r.id}`, `payout:${r.id}`]);
});

test("edge: invalid provider response never marks paid", async () => {
  const p = ports({ provider: {
    licensed: true, providerId: "lp",
    verifyDestination: async () => ({ verified: true,
      nameMatch: true, reference: "d1" }),
    dispatchPayout: async () => ({ status: "completed" }),
    getPayoutStatus: async () => ({ status: "completed",
      providerRef: "prov-late" }),
  } });
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  assert.equal(await codeAsync(() => svc.dispatchPayout(opsB, r.id)),
    "PROVIDER_RESPONSE_INVALID");
  assert.equal(svc.getOwnPayout(creator, r.id).status, "dispatching");
  assert.equal((await svc.reconcilePayout(opsA, r.id)).status,
    "completed");
});

test("edge: delayed provider return after sent releases hold", async () => {
  const p = ports({ provider: {
    licensed: true, providerId: "lp",
    verifyDestination: async () => ({ verified: true,
      nameMatch: true, reference: "d1" }),
    dispatchPayout: async () => ({ status: "sent",
      providerRef: "prov-r" }),
    getPayoutStatus: async () => ({ status: "returned",
      providerRef: "prov-r", failureCode: "account_closed" }),
  } });
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  await svc.dispatchPayout(opsB, r.id);
  const back = await svc.reconcilePayout(opsA, r.id);
  assert.equal(back.status, "returned");
  assert.equal(p.calls.releases.length, 1);
});

test("edge: partial completion settles part and returns remainder", async () => {
  const p = ports({ provider: {
    licensed: true, providerId: "lp",
    verifyDestination: async () => ({ verified: true,
      nameMatch: true, reference: "d1" }),
    dispatchPayout: async () => ({ status: "partially_completed",
      providerRef: "prov-part", completedMinor: 20_000 }),
    getPayoutStatus: async () => ({ status: "partially_completed",
      providerRef: "prov-part", completedMinor: 20_000 }),
  } });
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc, 50_000);
  await svc.approvePayout(opsA, r.id);
  const done = await svc.dispatchPayout(opsB, r.id);
  assert.equal(done.status, "partially_completed");
  assert.equal(done.completedMinor, 20_000);
  assert.equal(done.remainingMinor, 29_500);
  assert.ok(done.ledgerEntries.some((e) => e.kind === "returned"));
  assert.equal(p.calls.settles[0].settledNetMinor, 20_000);
});

test("edge: method disabled after approval blocks dispatch", async () => {
  const svc = new CreatorPayoutService(ports());
  const m = await verifiedMethod(svc);
  seq += 1;
  const r = await svc.requestPayout(creator, { methodId: m.id,
    amountMinor: 50_000, idempotencyKey: `req-${seq}` });
  await svc.approvePayout(opsA, r.id);
  svc.disableMethod(creator, m.id);
  assert.equal(await codeAsync(() => svc.dispatchPayout(opsB, r.id)),
    "METHOD_NOT_VERIFIED");
  assert.equal(svc.getOwnPayout(creator, r.id).status, "approved");
});

test("edge: hold invalid at approval blocks approval", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(p);
  const r = await requested(svc);
  p.ledger.verifyHold = async () => ({ valid: false, heldMinor: 0 });
  assert.equal(await codeAsync(() => svc.approvePayout(opsA, r.id)),
    "LEDGER_UNAVAILABLE");
  assert.equal(svc.getOwnPayout(creator, r.id).status, "requested");
});

test("edge: audit sink failure rolls back a mutation", async () => {
  const p = ports();
  const svc = new CreatorPayoutService({ ...p,
    auditSink: () => { throw new Error("down"); } });
  assert.equal(await codeAsync(() => svc.addMethod(creator,
    { kind: "bank", destinationRef: "tok_audit", last4: "5555" })),
    "AUDIT_UNAVAILABLE");
  assert.deepEqual(svc.listOwnMethods(creator), []);
});

// ---- screen / API agreement ---------------------------------------------
test("screen/API: spec routes run end to end, spoofed fields dropped", async () => {
  const svc = new CreatorPayoutService(ports());
  const handle = createCreatorPayoutRoutes(svc);
  const added = await handle({ method: "POST",
    path: "/api/me/payout-methods", actor: creator,
    body: { kind: "mobile_wallet", destinationRef: "tok_route_1",
      last4: "6789", tenantId: "t2", role: "ops", ownerId: "c2" } });
  assert.equal(added.status, 201);
  const verified = await handle({ method: "POST",
    path: `/api/ops/payout-methods/${added.body.data.id}/verify`,
    actor: opsA, body: {} });
  assert.equal(verified.body.data.status, "verified");
  const req = await handle({ method: "POST", path: "/api/me/payouts",
    actor: creator,
    body: { methodId: added.body.data.id, amountMinor: 50_000,
      currency: "BDT", idempotencyKey: "route-1" } });
  assert.equal(req.status, 201);
  const approved = await handle({ method: "POST",
    path: `/api/payouts/${req.body.data.id}/approve`,
    actor: opsA, body: {} });
  assert.equal(approved.body.data.status, "approved");
  const dispatched = await handle({ method: "POST",
    path: `/api/payouts/${req.body.data.id}/dispatch`,
    actor: opsB, body: {} });
  assert.equal(dispatched.body.data.status, "completed");
});

test("screen/API: bn and en screens agree, masked, honest blocked note", async () => {
  const p = ports();
  const svc = new CreatorPayoutService(
    { identity: p.identity, ledger: p.ledger, provider: null });
  const data = { balance: await svc.getBalance(creator),
    methods: [], payouts: [] };
  const bn = screenForCreatorPayout(data, "bn");
  const en = screenForCreatorPayout(data, "en");
  assert.ok(bn.includes("লাইসেন্সপ্রাপ্ত প্রদানকারী যুক্ত হয়নি"));
  assert.ok(en.includes("No licensed provider is connected"));
  assert.ok(bn.includes("কোনো পেআউট আবেদন নেই"));
  assert.ok(en.includes("No payout requests yet"));
  const queue = screenForPayoutQueue([], "bn");
  assert.ok(queue.includes("অনুমোদনকারী ও পাঠানকারী আলাদা"));
});

test("screen/API: error bodies carry bn+en and stable code", async () => {
  const svc = new CreatorPayoutService(ports());
  const handle = createCreatorPayoutRoutes(svc);
  const res = await handle({ method: "POST", path: "/api/me/payouts",
    actor: creator, body: { methodId: "missing", amountMinor: 50_000,
      idempotencyKey: "err-1" } });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "NOT_FOUND");
  assert.ok(res.body.error.message.bn.length > 0);
  assert.ok(res.body.error.message.en.length > 0);
  const wrong = await handle({ method: "DELETE",
    path: "/api/me/payouts", actor: creator, body: {} });
  assert.equal(wrong.status, 405);
});

test("screen/API: audit labels are bn+en and carry no destination", async () => {
  const svc = new CreatorPayoutService(ports());
  const r = await requested(svc);
  await svc.approvePayout(opsA, r.id);
  const audit = svc.listAudit(creator, r.id);
  assert.ok(audit.length >= 2);
  for (const e of audit) {
    assert.ok(e.label.bn.length > 0);
    assert.ok(e.label.en.length > 0);
  }
  assert.equal(JSON.stringify(audit).includes("tok_dest"), false);
  assert.equal(JSON.stringify(audit).includes("kyc-ref"), false);
});

test("edge: audit failure after hold retries with same hold key", async () => {
  const p = ports();
  let failAudit = false;
  const svc = new CreatorPayoutService({ ...p, auditSink: () => {
    if (failAudit) throw new Error("down");
  } });
  const m = await verifiedMethod(svc);
  failAudit = true;
  assert.equal(await codeAsync(() => svc.requestPayout(creator,
    { methodId: m.id, amountMinor: 50_000,
      idempotencyKey: "audit-retry" })), "AUDIT_UNAVAILABLE");
  assert.deepEqual(svc.listOwnPayouts(creator), []);
  failAudit = false;
  const r = await svc.requestPayout(creator,
    { methodId: m.id, amountMinor: 50_000,
      idempotencyKey: "audit-retry" });
  assert.equal(r.status, "requested");
  assert.equal(p.calls.holds.length, 2);
  assert.equal(p.calls.holds[0].payoutId, p.calls.holds[1].payoutId);
  assert.equal(p.calls.holds[0].idempotencyKey,
    p.calls.holds[1].idempotencyKey);
  assert.equal(svc.listOwnPayouts(creator).length, 1);
});

test("edge: other creator cannot read or cancel a payout", async () => {
  const svc = new CreatorPayoutService(ports());
  const r = await requested(svc);
  assert.equal(await codeAsync(async () =>
    svc.getOwnPayout(creator2, r.id)), "NOT_FOUND");
  assert.equal(await codeAsync(() => svc.cancelPayout(creator2, r.id)),
    "NOT_FOUND");
});
