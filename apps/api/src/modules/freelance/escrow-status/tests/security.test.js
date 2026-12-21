import { test } from "node:test";
import assert from "node:assert/strict";
import { createEscrowStatusService } from "../service.js";
import { createEscrowStatusRoutes } from "../routes.js";

const T = "tenant-1";
let clockMs = Date.parse("2027-01-01T00:00:00Z");

function contract(over = {}) {
  return {
    id: "contract-1", tenantId: T, buyerId: "buyer-1", freelancerId: "free-1",
    totalMinor: 60000, currency: "BDT", feeBps: 1000, feePayer: "freelancer",
    state: "accepted", releaseTerms: { mode: "buyer_approval" },
    milestones: [
      { id: "m1", titleBn: "প্রথম অংশ", amountMinor: 25000 },
      { id: "m2", titleBn: "শেষ অংশ", amountMinor: 35000 },
    ],
    ...over,
  };
}
function provider(over = {}) {
  const calls = { fund: [], release: [], refund: [], getStatus: [] };
  return {
    providerId: "provider-1", calls,
    fund: async (req) => { calls.fund.push(req); return { status: "held", providerRef: `hold-${req.milestoneId}`, amountMinor: req.amountMinor, currency: req.currency, tenantId: req.tenantId, contractId: req.contractId, milestoneId: req.milestoneId }; },
    release: async (req) => { calls.release.push(req); return { status: "released", providerRef: `rel-${calls.release.length}`, amountMinor: req.amountMinor, currency: req.currency, tenantId: req.tenantId, contractId: req.contractId, milestoneId: req.milestoneId }; },
    refund: async (req) => { calls.refund.push(req); return { status: "refunded", providerRef: `ref-${calls.refund.length}`, amountMinor: req.amountMinor, currency: req.currency, tenantId: req.tenantId, contractId: req.contractId, milestoneId: req.milestoneId }; },
    getStatus: async (req) => { calls.getStatus.push(req); return { status: "held", providerRef: req.providerRef ?? "hold-m1", amountMinor: 25000, currency: "BDT", heldMinor: 25000, releasedMinor: 0, refundedMinor: 0 }; },
    ...over,
  };
}
function make({ contractOver = {}, providerOver = null, serviceOver = {} } = {}) {
  clockMs = Date.parse("2027-01-01T00:00:00Z");
  let n = 0;
  const prov = providerOver ?? provider();
  const svc = createEscrowStatusService({
    clock: () => clockMs, idGen: () => `id-${++n}`,
    contractPort: { getContract: async ({ tenantId, contractId }) => {
      const c = contract(contractOver);
      return c.tenantId === tenantId && c.id === contractId ? c : null;
    } },
    providerPort: prov,
    ...serviceOver,
  });
  return { svc, prov };
}
const create = (svc, over = {}) => svc.createEscrow({ tenantId: T, actorId: "buyer-1", contractId: "contract-1", ...over });
const fund = (svc, e, over = {}) => svc.fundMilestone({
  tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true, ...over });
const code = async (promise, expected) => {
  await assert.rejects(promise, (e) => e.code === expected);
};
const codeSync = (fn, expected) => assert.throws(fn, (e) => e.code === expected);

test("tenant isolation: cross-tenant read/fund/audit/ledger/list reveal nothing", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  await code(svc.getEscrowView({ tenantId: "tenant-2", actorId: "buyer-1", escrowId: e.id }), "NOT_FOUND");
  await code(fund(svc, e, { tenantId: "tenant-2", milestoneId: "m2" }), "NOT_FOUND");
  await code(svc.releaseMilestone({ tenantId: "tenant-2", actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }), "NOT_FOUND");
  codeSync(() => svc.auditFor({ tenantId: "tenant-2", actorId: "buyer-1", escrowId: e.id }), "NOT_FOUND");
  codeSync(() => svc.ledgerFor({ tenantId: "tenant-2", actorId: "buyer-1", escrowId: e.id }), "NOT_FOUND");
  assert.deepEqual(await svc.listForActor({ tenantId: "tenant-2", actorId: "buyer-1" }), []);
  assert.deepEqual(svc.notificationsFor({ tenantId: "tenant-2", recipientId: "free-1" }), []);
  const overview = await svc.opsOverview({ tenantId: "tenant-2", actorId: "ops-1", actorRole: "ops" });
  assert.equal(overview.escrowCount, 0);
});

test("outsider sees nothing; ops views but cannot move money; party is not ops", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  await code(svc.getEscrowView({ tenantId: T, actorId: "outsider-1", escrowId: e.id }), "NOT_FOUND");
  const opsView = await svc.getEscrowView({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id });
  assert.equal(opsView.heldMinor, 25000);
  await code(svc.fundMilestone({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id, milestoneId: "m2", consent: true }), "FORBIDDEN");
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await code(svc.releaseMilestone({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id, milestoneId: "m1", consent: true }), "FORBIDDEN");
  await code(svc.opsOverview({ tenantId: T, actorId: "buyer-1" }), "FORBIDDEN");
  await code(svc.opsOverview({ tenantId: T, actorId: "buyer-1", actorRole: "buyer" }), "FORBIDDEN");
});

test("client cannot submit state, provider ref, fee, parties or totals", async () => {
  const { svc } = make();
  const e = await create(svc);
  for (const field of ["status", "state", "providerRef", "escrowRef", "feeBps", "buyerId",
    "freelancerId", "totalMinor", "heldMinor", "released", "providerStatus"]) {
    await code(fund(svc, e, { [field]: "x" }), "FORBIDDEN_FIELD");
  }
  await fund(svc, e);
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    amountMinor: 25001, consent: true }), "AMOUNT_EXCEEDS_HELD");
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    amountMinor: -5, consent: true }), "VALIDATION");
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    amountMinor: 10.5, consent: true }), "VALIDATION");
});

test("no release before delivery, without consent, or by the freelancer alone", async () => {
  const { svc, prov } = make();
  const e = await create(svc);
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "NOT_FUNDED");
  await fund(svc, e);
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "INVALID_STATE"); // undelivered
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1" }),
    "CONSENT_REQUIRED");
  await code(svc.releaseMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "FORBIDDEN");
  assert.equal(prov.calls.release.length, 0);
});

test("concurrent double release: one settles, provider called once", async () => {
  let releaseCalls = 0;
  const prov = provider({
    release: async (req) => {
      releaseCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { status: "released", providerRef: "rel-1", amountMinor: req.amountMinor, currency: req.currency };
    },
  });
  const { svc } = make({ providerOver: prov });
  const e = await create(svc);
  await fund(svc, e);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  const attempt = () => svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true });
  const results = await Promise.allSettled([attempt(), attempt()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.equal(releaseCalls, 1);
  await code(attempt(), "NOT_FUNDED"); // sequential second release also impossible
});

test("dispute four-eyes: proposer, parties and wrong splits are blocked", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  await svc.openDispute({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1",
    reasonCode: "quality", evidenceRef: "ev-secret-1" });
  await code(svc.proposeDisputeResolution({ tenantId: T, actorId: "buyer-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", releaseMinor: 25000, refundMinor: 0, evidenceRef: "ev-2", consent: true }), "FORBIDDEN");
  await code(svc.proposeDisputeResolution({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", releaseMinor: 20000, refundMinor: 0, evidenceRef: "ev-2", consent: true }), "VALIDATION");
  await code(svc.proposeDisputeResolution({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", releaseMinor: 25000, refundMinor: 0, consent: true }), "VALIDATION");
  await svc.proposeDisputeResolution({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", releaseMinor: 25000, refundMinor: 0, evidenceRef: "ev-2", consent: true });
  await code(svc.approveDisputeResolution({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", consent: true }), "SECOND_APPROVER_REQUIRED");
  await code(svc.approveDisputeResolution({ tenantId: T, actorId: "free-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", consent: true }), "SECOND_APPROVER_REQUIRED");
  const v = await svc.approveDisputeResolution({ tenantId: T, actorId: "ops-2", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].state, "released");
  const audit = svc.auditFor({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.ok(!JSON.stringify(audit).includes("ev-secret-1")); // evidence refs stay out of audit
});

test("provider mismatch on fund/release never claims held or released", async () => {
  for (const reply of [
    { status: "held", providerRef: "h", amountMinor: 24999, currency: "BDT" },
    { status: "held", providerRef: "h", amountMinor: 25000, currency: "USD" },
    { status: "held", providerRef: "h", amountMinor: 25000, currency: "BDT", tenantId: "tenant-2" },
    { status: "held", amountMinor: 25000, currency: "BDT" },
    { status: "released", providerRef: "h", amountMinor: 25000, currency: "BDT" },
  ]) {
    const prov = provider({ fund: async () => reply });
    const { svc } = make({ providerOver: prov });
    const e = await create(svc);
    await code(fund(svc, e), "PROVIDER_MISMATCH");
    const v = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
    assert.equal(v.heldMinor, 0);
    assert.equal(v.milestones[0].state, "reconciliation_required");
    assert.equal(svc.ledgerFor({ tenantId: T, actorId: "buyer-1", escrowId: e.id }).entries.length, 0);
  }
  const prov = provider({
    release: async (req) => ({ status: "released", providerRef: "r", amountMinor: req.amountMinor - 1, currency: "BDT" }),
  });
  const { svc } = make({ providerOver: prov });
  const e = await create(svc);
  await fund(svc, e);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "PROVIDER_MISMATCH");
  const v = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].releasedMinor, 0);
});

test("provider reversal (chargeback) un-holds remaining money and blocks release", async () => {
  const prov = provider({
    getStatus: async () => ({ status: "reversed", providerRef: "hold-m1", amountMinor: 25000, currency: "BDT" }),
  });
  const { svc } = make({ providerOver: prov });
  const e = await create(svc);
  await fund(svc, e);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  const v = await svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].state, "funding_reversed");
  assert.equal(v.heldMinor, 0);
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "NOT_FUNDED");
  assert.equal(svc.ledgerFor({ tenantId: T, actorId: "buyer-1", escrowId: e.id }).balanced, true);
});

test("audit is bn/en, tenant-bound and append-only in shape; outbox never claims sent", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  const audit = svc.auditFor({ tenantId: T, actorId: "free-1", escrowId: e.id });
  assert.ok(audit.length >= 2);
  for (const a of audit) {
    assert.equal(a.tenantId, T);
    assert.ok(a.messages.bn.length > 0 && a.messages.en.length > 0);
  }
  const notes = svc.notificationsFor({ tenantId: T, recipientId: "free-1" });
  assert.ok(notes.length >= 1);
  assert.ok(notes.every((n) => n.status === "pending_host_delivery"));
});

test("kill-switch blocks money movement but dispute and viewing stay open", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  svc.setEnabled({ funding: false, release: false, refund: false });
  await code(fund(svc, e, { milestoneId: "m2" }), "MODULE_DISABLED");
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "MODULE_DISABLED");
  const v = await svc.openDispute({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    reasonCode: "quality" });
  assert.equal(v.milestones[0].state, "dispute_frozen");
});

test("version conflict and rate limit", async () => {
  const { svc } = make({ serviceOver: { limits: { actionsPerWindow: 1 } } });
  const e = await create(svc);
  await code(fund(svc, e, { expectedVersion: 99 }), "VERSION_CONFLICT");
  await fund(svc, e);
  await code(fund(svc, e, { milestoneId: "m2" }), "RATE_LIMITED");
});

test("route body cannot spoof tenant, actor or ops role", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  const handle = createEscrowStatusRoutes(svc);
  const asOutsider = { tenantId: T, actorId: "outsider-1", locale: "bn" };
  const spoof = await handle({ method: "GET", path: `/api/escrow/${e.id}`, context: asOutsider,
    body: { tenantId: T, actorId: "buyer-1", actorRole: "ops" } });
  assert.equal(spoof.status, 404);
  const opsSpoof = await handle({ method: "GET", path: "/api/escrow/ops/overview", context: asOutsider,
    body: { actorRole: "ops" } });
  assert.equal(opsSpoof.status, 403);
  const fundSpoof = await handle({ method: "POST", path: `/api/escrow/${e.id}/fund`,
    context: { tenantId: "tenant-2", actorId: "buyer-1", locale: "bn" },
    body: { tenantId: T, actorId: "buyer-1", milestoneId: "m2", consent: true } });
  assert.equal(fundSpoof.status, 404);
  const errBn = await handle({ method: "POST", path: `/api/escrow/${e.id}/release`,
    context: { tenantId: T, actorId: "buyer-1", locale: "bn" },
    body: { milestoneId: "m1", consent: true } });
  assert.equal(errBn.body.error.code, "INVALID_STATE");
  assert.match(errBn.body.error.message, /অবস্থায়/);
});
