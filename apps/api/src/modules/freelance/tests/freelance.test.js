import { test } from "node:test";
import assert from "node:assert/strict";
import { FreelanceService, validateCategory, feeSplit, disputeSplit, GIG_CATEGORIES } from "../index.js";

let seq = 0;
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new FreelanceService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    ...opts,
  });
  return { svc, advanceDays: (d) => { clock += d * 86_400_000; } };
}
const gigInput = (over = {}) => ({
  ownerId: "client1", kind: "request", title: "Build a landing page",
  description: "A fast responsive landing page for our online course launch.",
  category: "web-design", skills: ["HTML", "css"], languages: ["bn", "en"],
  amountMinor: 100_000, currency: "BDT", deliveryDays: 14, revisionsIncluded: 2, ...over,
});
const proposalInput = (gigId, over = {}) => ({
  gigId, proposerId: "free1",
  coverLetter: "I have built many landing pages and can deliver this in ten days.",
  amountMinor: 90_000, deliveryDays: 10,
  milestonePlan: [
    { title: "Design mockup", amountMinor: 30_000 },
    { title: "Build and deliver", amountMinor: 60_000 },
  ], ...over,
});
function liveContract(svc, gigOver = {}, propOver = {}) {
  const gig = svc.createGig(gigInput(gigOver));
  svc.publishGig({ gigId: gig.id, actorId: gig.ownerId });
  const prop = svc.submitProposal(proposalInput(gig.id, propOver));
  const { contract, milestones } = svc.acceptProposal({ proposalId: prop.id, actorId: gig.ownerId });
  return { gig: svc.getGig(gig.id), prop, contract, milestones };
}
function fundedSubmitted(svc, milestones, n = 0) {
  const m = milestones[n];
  svc.fundMilestone({ milestoneId: m.id, actorId: "client1", escrowRef: `escrow-${m.id}` });
  svc.startMilestone({ milestoneId: m.id, actorId: "free1" });
  return svc.submitMilestone({ milestoneId: m.id, actorId: "free1",
    deliverableNote: "First version is ready for your review online.",
    deliverableUrl: "https://example.com/preview" });
}

// ---- digital-only catalog ----
test("categories are a digital-only allowlist", () => {
  assert.ok(GIG_CATEGORIES.length >= 20);
  assert.equal(validateCategory("Web-Design"), "web-design");
  for (const c of ["real-estate", "delivery", "plumbing", "physical-goods", "event-planning-in-person", ""]) {
    assert.throws(() => validateCategory(c), (e) => e.code === "INVALID_CATEGORY", c);
  }
});
test("gigs reject physical delivery, addresses and on-site work", () => {
  const { svc } = makeService();
  assert.throws(() => svc.createGig(gigInput({ category: "real-estate" })), /digital-service category/);
  assert.throws(() => svc.createGig(gigInput({ deliveryMode: "on-site" })), (e) => e.code === "DIGITAL_ONLY");
  assert.throws(() => svc.createGig(gigInput({ shippingAddress: "Dhaka" })), (e) => e.code === "DIGITAL_ONLY");
  assert.throws(() => svc.createGig(gigInput({ amountMinor: 10.5 })), /integer/);
  assert.throws(() => svc.createGig(gigInput({ skills: [] })), /at least one skill/);
  assert.throws(() => svc.createGig(gigInput({ kind: "job" })), /kind/);
});

// ---- gig lifecycle + discovery ----
test("gig draft -> publish -> pause -> close; discovery shows published only", () => {
  const { svc } = makeService();
  const gig = svc.createGig(gigInput());
  assert.equal(gig.status, "draft");
  assert.equal(svc.listGigs().length, 0);
  svc.publishGig({ gigId: gig.id, actorId: "client1" });
  assert.equal(svc.listGigs().length, 1);
  assert.equal(svc.listGigs({ category: "web-design", skill: "html", language: "bn" }).length, 1);
  assert.equal(svc.listGigs({ category: "graphic-design" }).length, 0);
  assert.equal(svc.listGigs({ query: "landing" }).length, 1);
  assert.throws(() => svc.updateGig({ gigId: gig.id, actorId: "client1", title: "New title here" }), /pause it first/);
  assert.throws(() => svc.pauseGig({ gigId: gig.id, actorId: "intruder" }), (e) => e.code === "FORBIDDEN");
  svc.pauseGig({ gigId: gig.id, actorId: "client1" });
  assert.equal(svc.listGigs().length, 0);
  svc.updateGig({ gigId: gig.id, actorId: "client1", title: "Build a course landing page" });
  svc.publishGig({ gigId: gig.id, actorId: "client1" });
  svc.closeGig({ gigId: gig.id, actorId: "client1", reason: "hired elsewhere" });
  assert.equal(svc.getGig(gig.id).status, "closed");
  assert.throws(() => svc.publishGig({ gigId: gig.id, actorId: "client1" }), (e) => e.code === "INVALID_STATE");
});

// ---- proposals ----
test("proposal rules: no self-proposal, budget cap, plan sums exactly, one live", () => {
  const { svc } = makeService();
  const gig = svc.createGig(gigInput());
  assert.throws(() => svc.submitProposal(proposalInput(gig.id)), /does not accept proposals/);
  svc.publishGig({ gigId: gig.id, actorId: "client1" });
  assert.throws(() => svc.submitProposal(proposalInput(gig.id, { proposerId: "client1" })), /own gig/);
  assert.throws(() => svc.submitProposal(proposalInput(gig.id, { amountMinor: 100_001,
    milestonePlan: [{ title: "All", amountMinor: 100_001 }] })), /exceeds the gig budget/);
  assert.throws(() => svc.submitProposal(proposalInput(gig.id, {
    milestonePlan: [{ title: "Part", amountMinor: 10_000 }] })), /sum to 10000, must equal/);
  assert.throws(() => svc.submitProposal(proposalInput(gig.id, { currency: "USD" })), /must match gig currency/);
  const p = svc.submitProposal(proposalInput(gig.id));
  assert.throws(() => svc.submitProposal(proposalInput(gig.id)), (e) => e.code === "DUPLICATE");
  const updated = svc.updateProposal({ proposalId: p.id, actorId: "free1", amountMinor: 80_000,
    milestonePlan: [{ title: "Everything", amountMinor: 80_000 }] });
  assert.equal(updated.amountMinor, 80_000);
  assert.throws(() => svc.updateProposal({ proposalId: p.id, actorId: "free1", amountMinor: 70_000 }), /must equal/);
  assert.equal(svc.listProposalsForGig({ gigId: gig.id, actorId: "client1" }).length, 1);
  assert.equal(svc.listProposalsForGig({ gigId: gig.id, actorId: "stranger" }).length, 0);
  svc.withdrawProposal({ proposalId: p.id, actorId: "free1" });
  assert.equal(svc.submitProposal(proposalInput(gig.id)).status, "submitted");
});

test("service gig: client proposes at/above starting price, gig stays published", () => {
  const { svc } = makeService();
  const gig = svc.createGig(gigInput({ ownerId: "free9", kind: "service", amountMinor: 50_000,
    title: "Logo design service", category: "logo-and-branding" }));
  svc.publishGig({ gigId: gig.id, actorId: "free9" });
  assert.throws(() => svc.submitProposal(proposalInput(gig.id, { proposerId: "client9", amountMinor: 40_000,
    milestonePlan: [{ title: "Logo", amountMinor: 40_000 }] })), /below the service starting price/);
  const p = svc.submitProposal(proposalInput(gig.id, { proposerId: "client9", amountMinor: 50_000,
    milestonePlan: [{ title: "Logo concepts", amountMinor: 20_000 }, { title: "Final files", amountMinor: 30_000 }] }));
  const { contract } = svc.acceptProposal({ proposalId: p.id, actorId: "free9" });
  assert.equal(contract.clientId, "client9");
  assert.equal(contract.freelancerId, "free9");
  assert.equal(svc.getGig(gig.id).status, "published"); // many clients allowed
});

// ---- contract + milestones happy path ----
test("accept fills a request gig, rejects rivals, milestones run sequentially", () => {
  const { svc } = makeService();
  const gig = svc.createGig(gigInput());
  svc.publishGig({ gigId: gig.id, actorId: "client1" });
  const rival = svc.submitProposal(proposalInput(gig.id, { proposerId: "free2" }));
  const mine = svc.submitProposal(proposalInput(gig.id));
  const { contract, milestones } = svc.acceptProposal({ proposalId: mine.id, actorId: "client1" });
  assert.equal(svc.getGig(gig.id).status, "filled");
  assert.equal(svc.getProposal(rival.id).status, "rejected");
  assert.equal(svc.getProposal(rival.id).rejectionReason, "gig_filled");
  assert.equal(contract.totalMinor, 90_000);
  assert.equal(milestones.length, 2);
  // Sequential escrow: milestone 2 cannot fund before milestone 1 finishes.
  assert.throws(() => svc.fundMilestone({ milestoneId: milestones[1].id, actorId: "client1", escrowRef: "esc-2" }),
    /must finish before/);
  assert.throws(() => svc.fundMilestone({ milestoneId: milestones[0].id, actorId: "free1", escrowRef: "esc-1" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.fundMilestone({ milestoneId: milestones[0].id, actorId: "client1",
    escrowRef: "esc-1", amountMinor: 29_999 }), /must equal the milestone amount/);
  fundedSubmitted(svc, milestones, 0);
  const { release } = svc.approveMilestone({ milestoneId: milestones[0].id, actorId: "client1" });
  assert.deepEqual(release, { grossMinor: 30_000, feeMinor: 3_000, netMinor: 27_000 }); // 10% fee
  fundedSubmitted(svc, milestones, 1);
  const done = svc.approveMilestone({ milestoneId: milestones[1].id, actorId: "client1" });
  assert.equal(done.contract.status, "completed");
  assert.equal(done.contract.outcome, "completed");
  assert.equal(done.contract.releasedGrossMinor, 90_000);
  const ledger = svc.listLedgerEntries({ contractId: contract.id, actorId: "free1" });
  assert.equal(ledger.reduce((s, e) => s + e.amountMinor, 0), 90_000); // net + fees, exact
  assert.ok(ledger.every((e) => e.status === "recorded")); // instructed, never claimed paid
  assert.throws(() => svc.listLedgerEntries({ contractId: contract.id, actorId: "stranger" }),
    (e) => e.code === "FORBIDDEN");
});

test("revision loop respects the included-revision limit", () => {
  const { svc } = makeService();
  const { milestones } = liveContract(svc, { revisionsIncluded: 1 });
  fundedSubmitted(svc, milestones, 0);
  svc.requestRevision({ milestoneId: milestones[0].id, actorId: "client1", reason: "Header colour is off brand" });
  const again = svc.submitMilestone({ milestoneId: milestones[0].id, actorId: "free1",
    deliverableNote: "Fixed the header colour to match your brand.", deliverableFileRef: "files/v2.zip" });
  assert.equal(again.submissionCount, 2);
  assert.throws(() => svc.requestRevision({ milestoneId: milestones[0].id, actorId: "client1", reason: "More" }),
    (e) => e.code === "REVISION_LIMIT");
  assert.throws(() => svc.submitMilestone({ milestoneId: milestones[0].id, actorId: "free1",
    deliverableNote: "No deliverable reference attached here." }), (e) => e.code === "INVALID_STATE");
});

test("auto-approval only after the review window, claimed explicitly", () => {
  const { svc, advanceDays } = makeService();
  const { milestones } = liveContract(svc);
  fundedSubmitted(svc, milestones, 0);
  assert.throws(() => svc.claimAutoApproval({ milestoneId: milestones[0].id, actorId: "free1" }),
    /review window runs until/);
  advanceDays(7);
  const { milestone, release } = svc.claimAutoApproval({ milestoneId: milestones[0].id, actorId: "free1" });
  assert.equal(milestone.autoApproved, true);
  assert.equal(release.netMinor, 27_000);
});

test("mutual cancel refunds funded escrow in full, cancels the rest", () => {
  const { svc } = makeService();
  const { contract, milestones } = liveContract(svc);
  svc.fundMilestone({ milestoneId: milestones[0].id, actorId: "client1", escrowRef: "esc-x" });
  svc.requestCancelContract({ contractId: contract.id, actorId: "free1", reason: "Cannot continue this month" });
  assert.throws(() => svc.acceptCancelContract({ contractId: contract.id, actorId: "free1" }), /other party/);
  const cancelled = svc.acceptCancelContract({ contractId: contract.id, actorId: "client1" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.refundedMinor, 30_000);
  const ms = svc.listMilestones({ contractId: contract.id, actorId: "client1" });
  assert.ok(ms.every((m) => m.status === "cancelled"));
  const refunds = svc.listLedgerEntries({ contractId: contract.id, isOps: true })
    .filter((e) => e.type === "milestone_refund");
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].amountMinor, 30_000);
  assert.equal(refunds[0].partyId, "client1");
});

// ---- disputes ----
test("dispute freezes escrow; split resolution is exact to the minor unit", () => {
  const { svc } = makeService();
  const { contract, milestones } = liveContract(svc);
  fundedSubmitted(svc, milestones, 0);
  const d = svc.openDispute({ milestoneId: milestones[0].id, actorId: "client1",
    reason: "quality_issue", description: "The mockup does not match the brief we agreed in writing." });
  assert.equal(svc.getMilestone({ milestoneId: milestones[0].id, actorId: "client1" }).status, "disputed");
  assert.equal(svc.getContract({ contractId: contract.id, actorId: "client1" }).status, "disputed");
  assert.throws(() => svc.approveMilestone({ milestoneId: milestones[0].id, actorId: "client1" }),
    (e) => e.code === "INVALID_STATE");
  assert.throws(() => svc.openDispute({ milestoneId: milestones[0].id, actorId: "free1",
    reason: "other", description: "Second dispute on the same frozen milestone here." }),
    (e) => e.code === "INVALID_STATE");
  svc.addDisputeEvidence({ disputeId: d.id, actorId: "free1", note: "Brief screenshot attached",
    url: "https://example.com/brief" });
  assert.throws(() => svc.resolveDispute({ disputeId: d.id, actorId: "client1", isOps: true,
    outcome: "split", freelancerShareBps: 5000 }), /own dispute/);
  assert.throws(() => svc.resolveDispute({ disputeId: d.id, actorId: "ops1", outcome: "split",
    freelancerShareBps: 5000 }), /only ops/);
  svc.startDisputeReview({ disputeId: d.id, actorId: "ops1", isOps: true });
  // 30,000 escrow, 1/3 to freelancer: gross 9,999 (floor), fee 999, net 9,000,
  // client refund 20,001 — every minor unit accounted for.
  const { dispute, milestone, contract: after } = svc.resolveDispute({
    disputeId: d.id, actorId: "ops1", isOps: true, outcome: "split", freelancerShareBps: 3333,
    note: "Partial delivery proven" });
  assert.deepEqual(
    [dispute.resolution.freelancerGrossMinor, dispute.resolution.feeMinor,
     dispute.resolution.freelancerNetMinor, dispute.resolution.clientRefundMinor],
    [9_999, 999, 9_000, 20_001]);
  assert.equal(milestone.status, "resolved_split");
  assert.equal(after.status, "active"); // milestone 2 still to run
  const ledger = svc.listLedgerEntries({ contractId: contract.id, isOps: true });
  assert.equal(ledger.reduce((s, e) => s + e.amountMinor, 0), 30_000);
});

test("dispute withdraw unfreezes; full refund completes contract as refunded", () => {
  const { svc } = makeService();
  const { contract, milestones } = liveContract(svc, {}, {
    amountMinor: 10_000, milestonePlan: [{ title: "Only step", amountMinor: 10_000 }] });
  svc.fundMilestone({ milestoneId: milestones[0].id, actorId: "client1", escrowRef: "esc-y" });
  const d1 = svc.openDispute({ milestoneId: milestones[0].id, actorId: "free1",
    reason: "client_unresponsive", description: "Client has not replied to any message for two weeks." });
  assert.throws(() => svc.withdrawDispute({ disputeId: d1.id, actorId: "client1" }), /opened the dispute/);
  svc.withdrawDispute({ disputeId: d1.id, actorId: "free1" });
  assert.equal(svc.getMilestone({ milestoneId: milestones[0].id, actorId: "free1" }).status, "funded");
  const d2 = svc.openDispute({ milestoneId: milestones[0].id, actorId: "client1",
    reason: "work_not_delivered", description: "No work was delivered and the deadline has passed." });
  const { contract: after } = svc.resolveDispute({ disputeId: d2.id, actorId: "ops1", isOps: true,
    outcome: "refund_to_client" });
  assert.equal(after.status, "completed");
  assert.equal(after.outcome, "completed_all_refunded");
  assert.equal(after.refundedMinor, 10_000);
  assert.throws(() => svc.openDispute({ milestoneId: milestones[0].id, actorId: "client1",
    reason: "other", description: "Trying to dispute an already settled milestone." }),
    (e) => e.code === "INVALID_STATE");
});

test("money splits always sum back to gross", () => {
  for (const gross of [1, 99, 10_001, 123_457]) {
    const f = feeSplit(gross, 1000);
    assert.equal(f.feeMinor + f.netMinor, gross);
    const s = disputeSplit(gross, 3333, 1000);
    assert.equal(s.freelancerNetMinor + s.feeMinor + s.clientRefundMinor, gross);
  }
  assert.throws(() => feeSplit(100, 5001), /basis points/);
});

// ---- expiry, summary, kill-switch ----
test("expireDue expires gigs/proposals only; summary counts recorded rows", () => {
  const { svc, advanceDays } = makeService();
  const gig = svc.createGig(gigInput({ expiresAt: "2026-01-10T00:00:00.000Z" }));
  svc.publishGig({ gigId: gig.id, actorId: "client1" });
  const p = svc.submitProposal(proposalInput(gig.id));
  assert.equal(p.expiresAt, "2026-01-10T00:00:00.000Z"); // capped by gig expiry
  advanceDays(20);
  assert.deepEqual(svc.expireDue({ actorId: "ops1" }), { gigsExpired: 1, proposalsExpired: 1 });
  assert.equal(svc.listGigs().length, 0);
  assert.throws(() => svc.acceptProposal({ proposalId: p.id, actorId: "client1" }), (e) => e.code === "INVALID_STATE");
  const summary = svc.summaryForUser({ userId: "free1" });
  assert.equal(summary.proposalsSubmitted, 1);
  assert.equal(summary.source, "recorded_rows_only");
  assert.deepEqual(summary.ledgerByCurrency, {});
});

test("kill-switch blocks new work per flag, reads and safety exits stay open", () => {
  const { svc } = makeService();
  const { contract, milestones } = liveContract(svc);
  svc.killSwitch.set("milestones", false, { by: "ops1", reason: "payment incident" });
  assert.throws(() => svc.fundMilestone({ milestoneId: milestones[0].id, actorId: "client1", escrowRef: "esc-z" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.getContract({ contractId: contract.id, actorId: "client1" }).status, "active"); // read ok
  svc.requestCancelContract({ contractId: contract.id, actorId: "client1", reason: "Pausing all work" });
  assert.equal(svc.acceptCancelContract({ contractId: contract.id, actorId: "free1" }).status, "cancelled");
  svc.killSwitch.set("gigCreation", false, { by: "ops1", reason: "maintenance" });
  assert.throws(() => svc.createGig(gigInput({ ownerId: "client2" })), (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => svc.killSwitch.set("proposals", false, { by: "ops1" }), (e) => e.code === "REASON_REQUIRED");
  assert.throws(() => svc.killSwitch.set("nope", false, { by: "ops1", reason: "x" }), (e) => e.code === "UNKNOWN_FLAG");
  assert.ok(svc.killSwitch.snapshot().history.length >= 2);
  assert.ok(svc.listAudit({ entityId: contract.id }).length >= 2);
});
