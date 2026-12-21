import { test } from "node:test";
import assert from "node:assert/strict";
import { createProposalService } from "../service.js";
import { createProposalRoutes } from "../routes.js";
import { proposalCompareScreen, proposalAcceptScreen, proposalErrorScreen } from "../screen.js";

const T = "tenant-1";
let clockMs = Date.parse("2027-01-01T00:00:00Z");
const jobs = new Map();
function seedJob(over = {}) {
  const job = { id: "job-1", tenantId: T, ownerId: "buyer-1", status: "published", currency: "BDT", budgetMinor: 100000, ...over };
  jobs.set(`${job.tenantId}|${job.id}`, job);
  return job;
}
function make(over = {}) {
  jobs.clear(); seedJob();
  let n = 0;
  return createProposalService({
    clock: () => clockMs, idGen: () => `id-${++n}`,
    jobPort: { getJob: async ({ tenantId, jobId }) => jobs.get(`${tenantId}|${jobId}`) ?? null },
    escrowPort: { hold: async (req) => ({ status: "held", escrowRef: "esc-1", amountMinor: req.amountMinor, currency: req.currency }) },
    ...over,
  });
}
const base = (over = {}) => ({
  tenantId: T, actorId: "free-1", jobId: "job-1",
  coverBn: "আমি এই কাজটি যত্নে করব।", totalMinor: 60000, currency: "BDT",
  milestones: [
    { titleBn: "প্রথম অংশ", amountMinor: 25000 },
    { titleEn: "Final part", amountMinor: 35000 },
  ],
  deliveryDays: 10, revisions: 2, ...over,
});
const code = async (promise, expected) => {
  await assert.rejects(promise, (e) => e.code === expected);
};

test("submit -> compare -> accept with escrow: contract snapshot, others rejected openly", async () => {
  const s = make();
  const p1 = await s.submitProposal(base());
  const p2 = await s.submitProposal(base({ actorId: "free-2", coverEn: "I will deliver carefully.", totalMinor: 50000,
    milestones: [{ titleEn: "All", amountMinor: 50000 }] }));
  assert.equal(p1.state, "submitted");
  assert.equal(p1.proofStatus, "none");
  const cmp = await s.compareForJob({ tenantId: T, actorId: "buyer-1", jobId: "job-1" });
  assert.equal(cmp.count, 2);
  assert.equal(cmp.cards[0].proposalId, p2.id); // cheaper first
  assert.equal(cmp.cards[0].reputation, null); // no port: honest empty
  const { proposal, contract } = await s.acceptProposal({
    tenantId: T, actorId: "buyer-1", proposalId: p1.id, expectedVersion: p1.version, consent: true });
  assert.equal(proposal.state, "accepted");
  assert.equal(contract.state, "escrow_held");
  assert.equal(contract.feeMinor, 6000); // 1000 bps of 60000
  assert.equal(contract.feePayer, "freelancer");
  assert.equal(contract.freelancerNetMinor, 54000);
  assert.ok(contract.snapshotHash);
  const other = await s.getProposal({ tenantId: T, actorId: "free-2", proposalId: p2.id });
  assert.equal(other.state, "rejected");
  assert.equal(other.rejectionReason, "gig_filled");
  const notes = s.notificationsFor({ tenantId: T, recipientId: "free-2" });
  assert.ok(notes.some((n) => n.kind === "proposal_rejected" && n.status === "pending_host_delivery"));
});

test("milestone sum mismatch, over-budget, closed job, own job, duplicate are rejected", async () => {
  const s = make();
  await code(s.submitProposal(base({ milestones: [{ titleEn: "x", amountMinor: 1 }] })), "MILESTONE_SUM_MISMATCH");
  await code(s.submitProposal(base({ totalMinor: 200000, milestones: [{ titleEn: "x", amountMinor: 200000 }] })), "VALIDATION");
  await code(s.submitProposal(base({ actorId: "buyer-1" })), "OWN_JOB");
  await s.submitProposal(base());
  await code(s.submitProposal(base()), "DUPLICATE_PROPOSAL");
  seedJob({ status: "closed" });
  await code(s.submitProposal(base({ actorId: "free-9" })), "JOB_NOT_OPEN");
});

test("no escrow port / failed hold / wrong amount: no fake acceptance, state unchanged", async () => {
  const noEscrow = make({ escrowPort: null });
  const p = await noEscrow.submitProposal(base());
  await code(noEscrow.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id, consent: true }), "ESCROW_UNAVAILABLE");
  assert.equal((await noEscrow.getProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id })).state, "submitted");

  const wrong = make({ escrowPort: { hold: async () => ({ status: "held", escrowRef: "e", amountMinor: 1, currency: "BDT" }) } });
  const p2 = await wrong.submitProposal(base());
  await code(wrong.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p2.id, consent: true }), "ESCROW_NOT_HELD");
  assert.equal((await wrong.getProposal({ tenantId: T, actorId: "buyer-1", proposalId: p2.id })).contractId, null);

  const throwing = make({ escrowPort: { hold: async () => { throw new Error("down"); } } });
  const p3 = await throwing.submitProposal(base());
  await code(throwing.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p3.id, consent: true }), "ESCROW_NOT_HELD");
  await code(throwing.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p3.id }), "CONSENT_REQUIRED");
});

test("buyer-fee payer: escrow hold covers total + fee", async () => {
  let seen;
  const s = make({ feePayer: "buyer", escrowPort: { hold: async (r) => { seen = r; return { status: "held", escrowRef: "e", amountMinor: r.amountMinor, currency: r.currency }; } } });
  const p = await s.submitProposal(base());
  const { contract } = await s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id, consent: true });
  assert.equal(seen.amountMinor, 66000);
  assert.equal(contract.freelancerNetMinor, 60000);
});

test("discussion, counter-offer is a separate event, buyer cannot edit price directly", async () => {
  const s = make();
  const p = await s.submitProposal(base());
  await code(s.reviseProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id, totalMinor: 1,
    milestones: [{ titleEn: "x", amountMinor: 1 }], deliveryDays: 1 }), "FORBIDDEN");
  const asked = await s.addDiscussionMessage({ tenantId: T, actorId: "buyer-1", proposalId: p.id, messageBn: "নমুনা দেখাতে পারবেন?" });
  assert.equal(asked.state, "in_discussion");
  const countered = await s.counterOffer({ tenantId: T, actorId: "buyer-1", proposalId: p.id,
    totalMinor: 50000, milestones: [{ titleEn: "All", amountMinor: 50000 }] });
  assert.equal(countered.totalMinor, 60000); // not silently edited
  assert.equal(countered.pendingCounter.totalMinor, 50000);
  const agreed = await s.respondCounter({ tenantId: T, actorId: "free-1", proposalId: p.id, accept: true });
  assert.equal(agreed.totalMinor, 50000);
  assert.equal(agreed.history.length, 1);
});

test("withdraw/reject/expire close live proposals; expired cannot be accepted", async () => {
  const s = make();
  const p = await s.submitProposal(base({ expiresAt: new Date(clockMs + 1000).toISOString() }));
  clockMs += 2000;
  await code(s.acceptProposal({ tenantId: T, actorId: "buyer-1", proposalId: p.id, consent: true }), "PROPOSAL_EXPIRED");
  clockMs -= 2000;
  const p2 = await s.submitProposal(base({ actorId: "free-2" }));
  assert.equal((await s.withdrawProposal({ tenantId: T, actorId: "free-2", proposalId: p2.id })).state, "withdrawn");
  const p3 = await s.submitProposal(base({ actorId: "free-3" }));
  assert.equal((await s.rejectProposal({ tenantId: T, actorId: "buyer-1", proposalId: p3.id, reasonCode: "price" })).rejectionReason, "price");
  assert.deepEqual(await s.expireDue({ tenantId: T }), { expired: 0 });
});

test("idempotent resubmit returns the same proposal once", async () => {
  const s = make();
  const a = await s.submitProposal(base({ idempotencyKey: "k-1" }));
  const b = await s.submitProposal(base({ idempotencyKey: "k-1" }));
  assert.equal(a.id, b.id);
  assert.equal((await s.listForJob({ tenantId: T, actorId: "buyer-1", jobId: "job-1" })).length, 1);
});

test("screens bn/en: compare cards, accept escrow warning, error text, empty state", async () => {
  const s = make();
  await s.submitProposal(base());
  const cmp = await s.compareForJob({ tenantId: T, actorId: "buyer-1", jobId: "job-1" });
  const bn = proposalCompareScreen(cmp, "bn");
  const en = proposalCompareScreen(cmp, "en");
  assert.equal(bn.layout, "mobile_card_list");
  assert.match(bn.cards[0].rows[0].label, /মোট/);
  assert.match(en.cards[0].rows[0].label, /Total/);
  assert.equal(proposalCompareScreen({ cards: [] }, "bn").emptyState, "এখনো কোনো প্রস্তাব নেই।");
  const p = (await s.listForJob({ tenantId: T, actorId: "buyer-1", jobId: "job-1" }))[0];
  assert.match(proposalAcceptScreen(p, "bn").escrowWarning, /এসক্রো/);
  assert.match(proposalAcceptScreen(p, "en").escrowWarning, /escrow/);
  assert.match(proposalErrorScreen({ code: "CONTACT_LEAK" }, "bn").message, /যোগাযোগ/);
});

test("routes: session tenant/actor win over body spoofing", async () => {
  const s = make();
  const handle = createProposalRoutes(s);
  const res = await handle({
    method: "POST", path: "/api/jobs/job-1/proposals",
    context: { tenantId: T, actorId: "free-1", locale: "bn" },
    body: { ...base(), tenantId: "evil", actorId: "buyer-1" },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.tenantId, T);
  assert.equal(res.body.data.proposerId, "free-1");
  const bad = await handle({
    method: "POST", path: "/api/jobs/job-1/proposals",
    context: { tenantId: T, actorId: "free-2", locale: "en" },
    body: base({ coverEn: "mail me at a@b.com" }),
  });
  assert.equal(bad.status, 422);
  assert.equal(bad.body.error.code, "CONTACT_LEAK");
  assert.match(bad.body.error.message, /contact/);
});
