// Security tests (step 425): tenant isolation, four-eyes, raw
// destination and fake-paid rejection, payload spoofing, masked
// views/screens/audit, bn/en error shape. All money is test-port
// money; customers/revenue/pilot are 0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CreatorPayoutService, createCreatorPayoutRoutes,
  screenForCreatorPayout, screenForPayoutQueue } from "../index.js";

const creator = { tenantId: "t1", userId: "c1", role: "creator", ageYears: 30 };
const creator2 = { tenantId: "t1", userId: "c2", role: "creator", ageYears: 28 };
const opsA = { tenantId: "t1", userId: "ops-a", role: "ops", isOps: true };
const opsB = { tenantId: "t1", userId: "ops-b", role: "ops", isOps: true };
const otherTenantCreator = { tenantId: "t2", userId: "c1", role: "creator", ageYears: 30 };
const otherTenantOps = { tenantId: "t2", userId: "ops-a", role: "ops", isOps: true };

function ports() {
  return {
    identity: { check: async () => ({ verified: true,
      level: "identity", reference: "kyc-secret-ref" }) },
    ledger: {
      eligibleBalance: async () => ({ eligibleMinor: 100_000,
        escrowMinor: 0, currency: "BDT" }),
      placeHold: async (x) => ({ holdRef: `hold-${x.payoutId}` }),
      verifyHold: async (x) => ({ valid: true, heldMinor: x.amountMinor }),
      releaseHold: async () => ({}),
      settleHold: async () => ({}),
    },
    provider: {
      licensed: true, providerId: "licensed-test-provider",
      verifyDestination: async () => ({ verified: true,
        nameMatch: true, reference: "dest-secret-ref" }),
      dispatchPayout: async () => ({ status: "completed",
        providerRef: "prov-secret-ref" }),
      getPayoutStatus: async () => ({ status: "completed",
        providerRef: "prov-secret-ref" }),
    },
  };
}
let seq = 100;
async function setup(svc) {
  seq += 1;
  const m = await svc.addMethod(creator, { kind: "mobile_wallet",
    destinationRef: `tok_secret_${seq}`, last4: "1234" });
  await svc.verifyMethod(opsA, m.id);
  seq += 1;
  const p = await svc.requestPayout(creator, { methodId: m.id,
    amountMinor: 50_000, currency: "BDT",
    idempotencyKey: `sec-${seq}` });
  return { m, p };
}
const codeAsync = async (fn) => {
  try { await fn(); } catch (e) { return e.code; }
  return null;
};

test("security: tenant isolation on read, approve, dispatch, queue", async () => {
  const svc = new CreatorPayoutService(ports());
  const { m, p } = await setup(svc);
  assert.equal(await codeAsync(async () =>
    svc.getOwnPayout(otherTenantCreator, p.id)), "NOT_FOUND");
  assert.equal(await codeAsync(async () =>
    svc.getPayoutForOps(otherTenantOps, p.id)), "NOT_FOUND");
  assert.equal(await codeAsync(() =>
    svc.approvePayout(otherTenantOps, p.id)), "NOT_FOUND");
  assert.equal(await codeAsync(() =>
    svc.dispatchPayout(otherTenantOps, p.id)), "NOT_FOUND");
  assert.equal(await codeAsync(() =>
    svc.verifyMethod(otherTenantOps, m.id)), "NOT_FOUND");
  assert.deepEqual(svc.opsQueue(otherTenantOps), []);
  assert.deepEqual(svc.listOwnPayouts(otherTenantCreator), []);
  assert.deepEqual(svc.listOwnMethods(otherTenantCreator), []);
  // Same destination token in another tenant is a separate record.
  const m2 = await svc.addMethod(otherTenantCreator,
    { kind: "mobile_wallet", destinationRef: `tok_secret_${seq - 1}`,
      last4: "1234" });
  assert.equal(m2.status, "pending_verification");
});

test("security: four-eyes — creator cannot approve or dispatch own", async () => {
  const svc = new CreatorPayoutService(ports());
  const { p } = await setup(svc);
  const creatorAsOps = { ...creator, role: "ops", isOps: true };
  assert.equal(await codeAsync(() =>
    svc.approvePayout(creatorAsOps, p.id)), "SELF_DECISION_FORBIDDEN");
  await svc.approvePayout(opsA, p.id);
  assert.equal(await codeAsync(() =>
    svc.dispatchPayout(creatorAsOps, p.id)), "SELF_DECISION_FORBIDDEN");
});

test("security: four-eyes — approver cannot dispatch", async () => {
  const svc = new CreatorPayoutService(ports());
  const { p } = await setup(svc);
  await svc.approvePayout(opsA, p.id);
  assert.equal(await codeAsync(() => svc.dispatchPayout(opsA, p.id)),
    "FOUR_EYES_REQUIRED");
  assert.equal(svc.getOwnPayout(creator, p.id).status, "approved");
  assert.equal((await svc.dispatchPayout(opsB, p.id)).status,
    "completed");
});

test("security: owner cannot verify own method, creator cannot ops", async () => {
  const svc = new CreatorPayoutService(ports());
  seq += 1;
  const m = await svc.addMethod(creator, { kind: "bank",
    destinationRef: `tok_own_${seq}`, last4: "9999" });
  const creatorAsOps = { ...creator, role: "ops", isOps: true };
  assert.equal(await codeAsync(() =>
    svc.verifyMethod(creatorAsOps, m.id)), "SELF_DECISION_FORBIDDEN");
  assert.equal(await codeAsync(() => svc.verifyMethod(creator2, m.id)),
    "FORBIDDEN");
  assert.equal(await codeAsync(async () => svc.opsQueue(creator)),
    "FORBIDDEN");
});

test("security: raw destination numbers are rejected, never stored", async () => {
  const svc = new CreatorPayoutService(ports());
  for (const body of [
    { kind: "mobile_wallet", destinationRef: "tok_ok", last4: "1234",
      bkashNumber: "01700000000" },
    { kind: "bank", destinationRef: "tok_ok", last4: "1234",
      accountNumber: "1234567890123" },
    { kind: "bank", destinationRef: "1234567890123", last4: "1234" },
    { kind: "card", destinationRef: "tok_ok", last4: "1234",
      cardNumber: "4111111111111111" },
  ]) {
    assert.equal(await codeAsync(() => svc.addMethod(creator, body)),
      "RAW_DESTINATION_FORBIDDEN");
  }
  assert.deepEqual(svc.listOwnMethods(creator), []);
});

test("security: fake paid/status/balance/fee fields are rejected", async () => {
  const svc = new CreatorPayoutService(ports());
  const { m } = await setup(svc);
  for (const extra of [
    { status: "completed" }, { paid: true },
    { providerRef: "forged" }, { feeMinor: 0 }, { netMinor: 50_000 },
    { eligibleMinor: 999_999 }, { kycVerified: true },
  ]) {
    seq += 1;
    assert.equal(await codeAsync(() => svc.requestPayout(creator,
      { methodId: m.id, amountMinor: 20_000,
        idempotencyKey: `fake-${seq}`, ...extra })),
      "FAKE_FIELD_FORBIDDEN");
  }
});

test("security: destination token and refs never leak in any output", async () => {
  const svc = new CreatorPayoutService(ports());
  const { m, p } = await setup(svc);
  await svc.approvePayout(opsA, p.id);
  await svc.dispatchPayout(opsB, p.id);
  const outputs = [
    JSON.stringify(svc.listOwnMethods(creator)),
    JSON.stringify(svc.listOwnPayouts(creator)),
    JSON.stringify(svc.opsQueue(opsA)),
    JSON.stringify(svc.listAudit(opsA, p.id)),
    screenForCreatorPayout({ balance: await svc.getBalance(creator),
      methods: svc.listOwnMethods(creator),
      payouts: svc.listOwnPayouts(creator) }, "bn"),
    screenForPayoutQueue(svc.opsQueue(opsA), "en"),
  ];
  for (const out of outputs) {
    assert.equal(out.includes("tok_secret"), false);
    assert.equal(out.includes("kyc-secret-ref"), false);
    assert.equal(out.includes("dest-secret-ref"), false);
    assert.equal(out.includes("prov-secret-ref"), false);
    assert.equal(out.includes("hold-"), false);
  }
  assert.ok(outputs[0].includes("••••1234"));
  void m;
});

test("security: same destination for another creator is refused", async () => {
  const svc = new CreatorPayoutService(ports());
  seq += 1;
  const ref = `tok_shared_${seq}`;
  await svc.addMethod(creator, { kind: "mobile_wallet",
    destinationRef: ref, last4: "1234" });
  assert.equal(await codeAsync(() => svc.addMethod(creator2,
    { kind: "mobile_wallet", destinationRef: ref, last4: "1234" })),
    "DUPLICATE_METHOD");
});

test("security: payload role/tenant/owner spoof is dropped by routes", async () => {
  const svc = new CreatorPayoutService(ports());
  const { p } = await setup(svc);
  const handle = createCreatorPayoutRoutes(svc);
  // Creator claiming ops in the body still cannot approve.
  const res = await handle({ method: "POST",
    path: `/api/payouts/${p.id}/approve`, actor: creator,
    body: { role: "ops", isOps: true, tenantId: "t1",
      approvedBy: "ops-a" } });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "FORBIDDEN");
  assert.ok(res.body.error.message.bn.length > 0);
  assert.ok(res.body.error.message.en.length > 0);
  const anon = await handle({ method: "GET", path: "/api/me/payouts",
    actor: { tenantId: "t1", userId: null, role: "guest" },
    body: {} });
  assert.equal(anon.status, 401);
});

test("security: screen escapes creator label text", async () => {
  const svc = new CreatorPayoutService(ports());
  const html = screenForCreatorPayout({
    balance: await svc.getBalance(creator),
    methods: [{ masked: "••••1234",
      statusLabel: { bn: "<script>alert(1)</script>", en: "x" } }],
    payouts: [],
  }, "bn");
  assert.equal(html.includes("<script>alert"), false);
  assert.ok(html.includes("&lt;script&gt;"));
});
