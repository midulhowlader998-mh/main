import { test } from "node:test";
import assert from "node:assert/strict";
import { createEscrowStatusService } from "../service.js";
import { createEscrowStatusRoutes } from "../routes.js";
import { escrowStatusScreen, escrowOpsScreen, escrowErrorScreen } from "../screen.js";

const T = "tenant-1";
let clockMs = Date.parse("2027-01-01T00:00:00Z");

function contract(over = {}) {
  return {
    id: "contract-1", tenantId: T, buyerId: "buyer-1", freelancerId: "free-1",
    totalMinor: 60000, currency: "BDT", feeBps: 1000, feePayer: "freelancer",
    state: "accepted", releaseTerms: { mode: "buyer_approval" },
    milestones: [
      { id: "m1", titleBn: "প্রথম অংশ", titleEn: "First part", amountMinor: 25000 },
      { id: "m2", titleBn: "শেষ অংশ", titleEn: "Final part", amountMinor: 35000 },
    ],
    ...over,
  };
}
function provider(over = {}) {
  const calls = { fund: [], release: [], refund: [], getStatus: [] };
  const p = {
    providerId: "provider-1", calls,
    fund: async (req) => { calls.fund.push(req); return { status: "held", providerRef: `hold-${req.milestoneId}`, amountMinor: req.amountMinor, currency: req.currency, tenantId: req.tenantId, contractId: req.contractId, milestoneId: req.milestoneId }; },
    release: async (req) => { calls.release.push(req); return { status: "released", providerRef: `rel-${calls.release.length}`, amountMinor: req.amountMinor, currency: req.currency, tenantId: req.tenantId, contractId: req.contractId, milestoneId: req.milestoneId }; },
    refund: async (req) => { calls.refund.push(req); return { status: "refunded", providerRef: `ref-${calls.refund.length}`, amountMinor: req.amountMinor, currency: req.currency, tenantId: req.tenantId, contractId: req.contractId, milestoneId: req.milestoneId }; },
    getStatus: async (req) => { calls.getStatus.push(req); return { status: "held", providerRef: req.providerRef ?? "hold-m1", amountMinor: 60000, currency: "BDT" }; },
    ...over,
  };
  return p;
}
function make({ contractOver = {}, providerOver = null, serviceOver = {} } = {}) {
  clockMs = Date.parse("2027-01-01T00:00:00Z");
  let n = 0;
  const prov = providerOver === null ? provider() : providerOver;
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
const fund = (svc, e, milestoneId = "m1", over = {}) => svc.fundMilestone({
  tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId, consent: true, ...over });
const code = async (promise, expected) => {
  await assert.rejects(promise, (e) => e.code === expected);
};

test("fund -> deliver -> approve -> partial release -> release: fee, ledger, states", async () => {
  const { svc, prov } = make();
  const e = await create(svc);
  assert.equal(e.state, "created");
  assert.equal(e.heldMinor, 0);
  let v = await fund(svc, e);
  assert.equal(v.state, "held");
  assert.equal(v.milestones[0].state, "held");
  assert.equal(v.milestones[0].heldMinor, 25000);
  assert.equal(prov.calls.fund[0].amountMinor, 25000);
  v = await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  assert.equal(v.milestones[0].state, "delivered");
  v = await svc.approveMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].state, "approved");
  v = await svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", amountMinor: 10000, consent: true });
  assert.equal(v.milestones[0].state, "partially_released");
  assert.equal(v.milestones[0].heldMinor, 15000);
  assert.equal(v.milestones[0].feeTakenMinor, 1000);
  v = await svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].state, "released");
  assert.equal(v.milestones[0].feeTakenMinor, 2500);
  const led = svc.ledgerFor({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(led.balanced, true);
  const sum = (account, side) => led.entries.filter((l) => l.account === account)
    .reduce((a, l) => a + l[side], 0);
  assert.equal(sum("escrow_liability", "creditMinor"), 25000);
  assert.equal(sum("escrow_liability", "debitMinor"), 25000);
  assert.equal(sum("freelancer_payable", "creditMinor"), 22500);
  assert.equal(sum("platform_fee_revenue", "creditMinor"), 2500);
});

test("unbound provider: honest not_connected, never held or released", async () => {
  const { svc } = make({ providerOver: null, serviceOver: { providerPort: null } });
  const e = await create(svc);
  assert.equal(e.providerStatus, "not_connected");
  assert.equal(e.state, "not_connected");
  assert.equal(e.heldMinor, 0);
  assert.equal(e.milestones[0].state, "pending_funding");
  assert.deepEqual(e.milestones[0].allowedActions, []);
  await code(fund(svc, e), "PROVIDER_NOT_CONNECTED");
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "PROVIDER_NOT_CONNECTED");
  await code(svc.refundMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "PROVIDER_NOT_CONNECTED");
  const synced = await svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(synced.state, "not_connected");
  assert.equal(synced.heldMinor, 0);
  assert.equal(svc.ledgerFor({ tenantId: T, actorId: "buyer-1", escrowId: e.id }).entries.length, 0);
  const bn = escrowStatusScreen(synced, "bn");
  const en = escrowStatusScreen(synced, "en");
  assert.match(bn.warning, /যুক্ত নেই/);
  assert.match(en.warning, /not connected/);
  assert.equal(bn.cards[0].stateLabel, "টাকা আটকানোর অপেক্ষায়");
});

test("malformed provider binding is also not_connected", async () => {
  for (const bad of [{}, { providerId: "p", fund: async () => {} },
    { providerId: "", fund: async () => {}, release: async () => {}, refund: async () => {}, getStatus: async () => {} }]) {
    const { svc } = make({ serviceOver: { providerPort: bad } });
    const e = await create(svc);
    assert.equal(e.state, "not_connected");
    await code(fund(svc, e), "PROVIDER_NOT_CONNECTED");
  }
});

test("contract truth: unbound port, unaccepted, sum mismatch, outsider", async () => {
  const noPort = createEscrowStatusService({});
  await code(noPort.createEscrow({ tenantId: T, actorId: "buyer-1", contractId: "contract-1" }),
    "CONTRACT_UNAVAILABLE");
  const { svc } = make({ contractOver: { state: "draft" } });
  await code(create(svc), "INVALID_STATE");
  const bad = make({ contractOver: { milestones: [{ id: "m1", amountMinor: 1 }] } });
  await code(create(bad.svc), "VALIDATION");
  const ok = make();
  await code(create(ok.svc, { actorId: "outsider-1" }), "NOT_FOUND");
  const e1 = await create(ok.svc);
  const e2 = await create(ok.svc, { actorId: "free-1" });
  assert.equal(e1.id, e2.id); // one escrow per contract, replay-safe
});

test("buyer-paid fee: fund covers amount+fee, release pays full, refund returns fee share", async () => {
  const { svc, prov } = make({ contractOver: { feePayer: "buyer" } });
  const e = await create(svc);
  let v = await fund(svc, e, "m1");
  assert.equal(prov.calls.fund[0].amountMinor, 27500); // 25000 + 2500 fee share
  assert.equal(v.milestones[0].heldMinor, 25000);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  v = await svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].feeTakenMinor, 2500);
  v = await fund(svc, e, "m2");
  assert.equal(prov.calls.fund[1].amountMinor, 38500);
  v = await svc.refundMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m2", amountMinor: 17500, consent: true });
  assert.equal(v.milestones[1].state, "partially_refunded");
  assert.equal(v.milestones[1].heldMinor, 17500);
  const led = svc.ledgerFor({ tenantId: T, actorId: "free-1", escrowId: e.id });
  assert.equal(led.balanced, true);
  const refundPayable = led.entries.filter((l) => l.account === "buyer_refund_payable")
    .reduce((a, l) => a + l.creditMinor, 0);
  assert.equal(refundPayable, 17500 + 1750); // half the milestone, half its fee share
});

test("delivered work refund needs freelancer consent; undelivered does not", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e, "m1");
  await fund(svc, e, "m2");
  let v = await svc.refundMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m2", consent: true });
  assert.equal(v.milestones[1].state, "refunded");
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await code(svc.refundMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "CONSENT_REQUIRED");
  await svc.consentRefund({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1", consent: true });
  v = await svc.refundMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].state, "refunded");
  assert.equal(v.state, "refunded");
});

test("dispute freezes money; ops split with second approver settles exactly", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  let v = await svc.openDispute({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    reasonCode: "quality", evidenceRef: "ev-1" });
  assert.equal(v.milestones[0].state, "dispute_frozen");
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "DISPUTE_FROZEN");
  await code(svc.refundMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "DISPUTE_FROZEN");
  v = await svc.proposeDisputeResolution({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", releaseMinor: 15000, refundMinor: 10000, evidenceRef: "ev-2", consent: true });
  assert.equal(v.milestones[0].dispute.resolutionProposed, true);
  v = await svc.approveDisputeResolution({ tenantId: T, actorId: "ops-2", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].state, "partially_settled");
  assert.equal(v.milestones[0].heldMinor, 0);
  assert.equal(v.milestones[0].releasedMinor, 15000);
  assert.equal(v.milestones[0].refundedMinor, 10000);
  assert.equal(svc.ledgerFor({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id }).balanced, true);
});

test("auto-release only under contract terms and only when its condition is met", async () => {
  const { svc } = make({ contractOver: {
    releaseTerms: { mode: "auto_after_delivery", autoReleaseWindowMs: 1000 } } });
  const e = await create(svc);
  await fund(svc, e);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await code(svc.releaseMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "FORBIDDEN");
  clockMs += 1000;
  const v = await svc.releaseMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].state, "released");
  const plain = make();
  const e2 = await create(plain.svc);
  await fund(plain.svc, e2);
  await plain.svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e2.id, milestoneId: "m1" });
  clockMs += 10_000_000;
  await code(plain.svc.releaseMilestone({ tenantId: T, actorId: "free-1", escrowId: e2.id, milestoneId: "m1", consent: true }),
    "FORBIDDEN"); // buyer_approval terms: silence is not approval
});

test("split change needs both parties and stops once funded", async () => {
  const { svc } = make();
  const e = await create(svc);
  let v = await svc.proposeSplit({ tenantId: T, actorId: "buyer-1", escrowId: e.id, amountsMinor: [30000, 30000] });
  assert.deepEqual(v.pendingSplit.amountsMinor, [30000, 30000]);
  await code(svc.respondSplit({ tenantId: T, actorId: "buyer-1", escrowId: e.id, accept: true, consent: true }),
    "FORBIDDEN");
  v = await svc.respondSplit({ tenantId: T, actorId: "free-1", escrowId: e.id, accept: true, consent: true });
  assert.equal(v.milestones[0].amountMinor, 30000);
  await fund(svc, e);
  await code(svc.proposeSplit({ tenantId: T, actorId: "free-1", escrowId: e.id, amountsMinor: [25000, 35000] }),
    "INVALID_STATE");
});

test("contract-claimed hold reads held only after provider sync confirms it", async () => {
  const { svc, prov } = make({ contractOver: { escrowRef: "hold-claimed", escrowHeldMinor: 60000 } });
  const e = await create(svc);
  assert.equal(e.heldMinor, 0); // a claim is not proof
  assert.equal(e.milestones[0].state, "pending_funding");
  await code(fund(svc, e), "INVALID_STATE"); // never fund twice
  const v = await svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.state, "held");
  assert.equal(v.heldMinor, 60000);
  assert.equal(prov.calls.getStatus[0].providerRef, "hold-claimed");
  assert.equal(svc.ledgerFor({ tenantId: T, actorId: "buyer-1", escrowId: e.id }).balanced, true);
  const unbound = make({ contractOver: { escrowRef: "hold-claimed", escrowHeldMinor: 60000 },
    serviceOver: { providerPort: null } });
  const e2 = await create(unbound.svc);
  const v2 = await unbound.svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e2.id });
  assert.equal(v2.state, "not_connected");
  assert.equal(v2.heldMinor, 0);
});

test("claimed hold the provider does not confirm stays unheld", async () => {
  const prov = provider({ getStatus: async () => ({ status: "not_found", providerRef: "x", amountMinor: 0, currency: "BDT" }) });
  const { svc } = make({ contractOver: { escrowRef: "hold-claimed", escrowHeldMinor: 60000 }, providerOver: prov });
  const e = await create(svc);
  await code(svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e.id }), "PROVIDER_MISMATCH");
  const v = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.heldMinor, 0);
});

test("provider decline leaves state unchanged", async () => {
  const prov = provider({ fund: async () => ({ status: "declined" }) });
  const { svc } = make({ providerOver: prov });
  const e = await create(svc);
  await code(fund(svc, e), "PROVIDER_DECLINED");
  const v = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].state, "pending_funding");
  assert.equal(v.heldMinor, 0);
});

test("fund unknown outcome: not held, sync reconciles both ways", async () => {
  let statusReply = { status: "held", providerRef: "hold-m1", amountMinor: 25000, currency: "BDT" };
  const prov = provider({
    fund: async () => { throw new Error("network"); },
    getStatus: async () => statusReply,
  });
  const { svc } = make({ providerOver: prov });
  const e = await create(svc);
  await code(fund(svc, e), "PROVIDER_UNKNOWN");
  let v = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].state, "funding_unknown");
  assert.equal(v.heldMinor, 0);
  v = await svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].state, "held");
  assert.equal(v.heldMinor, 25000);

  const prov2 = provider({
    fund: async () => { throw new Error("network"); },
    getStatus: async () => ({ status: "not_found", providerRef: "x", amountMinor: 0, currency: "BDT" }),
  });
  const second = make({ providerOver: prov2 });
  const e2 = await create(second.svc);
  await code(fund(second.svc, e2), "PROVIDER_UNKNOWN");
  const v2 = await second.svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e2.id });
  assert.equal(v2.milestones[0].state, "pending_funding");
  assert.equal(v2.heldMinor, 0);
});

test("release unknown outcome reconciles from provider settled totals", async () => {
  const prov = provider({
    release: async () => { throw new Error("network"); },
    getStatus: async () => ({ status: "held", providerRef: "rel-1", amountMinor: 25000,
      currency: "BDT", releasedMinor: 25000, heldMinor: 0 }),
  });
  const { svc } = make({ providerOver: prov });
  const e = await create(svc);
  await fund(svc, e);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1", consent: true }),
    "PROVIDER_UNKNOWN");
  let v = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].state, "reconciliation_required");
  assert.equal(v.milestones[0].releasedMinor, 0); // not guessed
  v = await svc.syncStatus({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].state, "released");
  assert.equal(v.milestones[0].releasedMinor, 25000);
});

test("idempotent fund/release replay calls the provider once", async () => {
  const { svc, prov } = make();
  const e = await create(svc);
  await fund(svc, e, "m1", { idempotencyKey: "k1" });
  await fund(svc, e, "m1", { idempotencyKey: "k1" });
  assert.equal(prov.calls.fund.length, 1);
  await svc.deliverMilestone({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1" });
  await svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    amountMinor: 10000, consent: true, idempotencyKey: "r1" });
  await svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    amountMinor: 10000, consent: true, idempotencyKey: "r1" });
  assert.equal(prov.calls.release.length, 1);
  await code(svc.releaseMilestone({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    amountMinor: 5000, consent: true, idempotencyKey: "r1" }), "IDEMPOTENCY_CONFLICT");
});

test("cancel only before funding", async () => {
  const { svc } = make();
  const e = await create(svc);
  const v = await svc.cancelEscrow({ tenantId: T, actorId: "buyer-1", escrowId: e.id, consent: true });
  assert.equal(v.state, "cancelled");
  const second = make();
  const e2 = await create(second.svc);
  await fund(second.svc, e2);
  await code(second.svc.cancelEscrow({ tenantId: T, actorId: "buyer-1", escrowId: e2.id, consent: true }),
    "INVALID_STATE");
});

test("screens bn/en, ops overview totals count confirmed held only, routes", async () => {
  const { svc } = make();
  const e = await create(svc);
  await fund(svc, e);
  await svc.openDispute({ tenantId: T, actorId: "free-1", escrowId: e.id, milestoneId: "m1",
    reasonCode: "buyer_unresponsive" });
  const view = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  const bn = escrowStatusScreen(view, "bn");
  const en = escrowStatusScreen(view, "en");
  assert.equal(bn.cards[0].stateLabel, "বিরোধে আটকানো");
  assert.equal(en.cards[0].stateLabel, "Frozen in dispute");
  assert.match(bn.notRevenueNotice, /আয় নয়/);
  const overview = await svc.opsOverview({ tenantId: T, actorId: "ops-1", actorRole: "ops" });
  assert.equal(overview.byCurrency.BDT.heldMinor, 25000);
  assert.equal(overview.disputes.length, 1);
  const opsBn = escrowOpsScreen(overview, "bn");
  assert.equal(opsBn.disputes[0].rows[0].value, "25000 BDT");
  assert.equal(escrowErrorScreen({ code: "PROVIDER_NOT_CONNECTED" }, "en").code, "PROVIDER_NOT_CONNECTED");

  const handle = createEscrowStatusRoutes(svc);
  const ctx = { tenantId: T, actorId: "buyer-1", locale: "en" };
  const got = await handle({ method: "GET", path: `/api/escrow/${e.id}`, context: ctx });
  assert.equal(got.status, 200);
  assert.equal(got.body.data.heldMinor, 25000);
  const screen = await handle({ method: "GET", path: `/api/escrow/${e.id}/screen`, context: ctx });
  assert.equal(screen.body.data.screen, "escrow_status");
  const missing = await handle({ method: "GET", path: "/api/nope", context: ctx });
  assert.equal(missing.status, 404);
});

test("dispute leg failure: confirmed leg stands, remainder can be re-proposed", async () => {
  let refundAttempts = 0;
  const prov = provider({
    refund: async (req) => {
      refundAttempts += 1;
      if (refundAttempts === 1) return { status: "declined" };
      return { status: "refunded", providerRef: "ref-2", amountMinor: req.amountMinor, currency: req.currency };
    },
  });
  const { svc } = make({ providerOver: prov });
  const e = await create(svc);
  await fund(svc, e);
  await svc.openDispute({ tenantId: T, actorId: "buyer-1", escrowId: e.id, milestoneId: "m1",
    reasonCode: "scope", evidenceRef: "ev-1" });
  await svc.proposeDisputeResolution({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", releaseMinor: 15000, refundMinor: 10000, evidenceRef: "ev-2", consent: true });
  await code(svc.approveDisputeResolution({ tenantId: T, actorId: "ops-2", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", consent: true }), "PROVIDER_DECLINED");
  let v = await svc.getEscrowView({ tenantId: T, actorId: "buyer-1", escrowId: e.id });
  assert.equal(v.milestones[0].releasedMinor, 15000); // confirmed leg stands
  assert.equal(v.milestones[0].refundedMinor, 0); // declined leg not claimed
  assert.equal(v.milestones[0].state, "dispute_frozen");
  await svc.proposeDisputeResolution({ tenantId: T, actorId: "ops-1", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", releaseMinor: 0, refundMinor: 10000, evidenceRef: "ev-3", consent: true });
  v = await svc.approveDisputeResolution({ tenantId: T, actorId: "ops-2", actorRole: "ops", escrowId: e.id,
    milestoneId: "m1", consent: true });
  assert.equal(v.milestones[0].heldMinor, 0);
  assert.equal(v.milestones[0].refundedMinor, 10000);
});
