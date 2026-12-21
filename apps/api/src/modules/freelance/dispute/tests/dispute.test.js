import { test } from "node:test";
import assert from "node:assert/strict";
import { createDisputeService } from "../service.js";
import { createDisputeRoutes } from "../routes.js";
import { disputePartyScreen, disputeReviewScreen, disputeDecisionScreen } from "../screen.js";

const T = "tenant-1";
const BUYER = "buyer-1";
const FREELANCER = "freelancer-1";
const MEDIATOR = "mediator-1";
const MEDIATOR2 = "mediator-2";
const OPS = "ops-1";

function harness({ escrow = {}, contract = {}, scanPort = null, limits, enabled } = {}) {
  const calls = { freeze: [], settle: [], unfreeze: [] };
  const contractPort = {
    async getContract({ tenantId, contractId }) {
      if (contractId !== "contract-1") return null;
      return {
        id: "contract-1", tenantId, buyerId: BUYER, freelancerId: FREELANCER,
        state: "delivered", escrowRef: "esc-1", escrowHeldMinor: 100000, currency: "BDT",
        milestones: [
          { id: "m1", titleBn: "নকশা", titleEn: "Design", amountMinor: 40000 },
          { id: "m2", titleBn: "তৈরি", titleEn: "Build", amountMinor: 60000 },
        ],
        ...contract,
      };
    },
  };
  const escrowPort = {
    async freeze(args) {
      calls.freeze.push(args);
      return { status: "frozen", escrowRef: args.escrowRef, amountMinor: args.amountMinor, currency: args.currency };
    },
    async settleDispute(args) {
      calls.settle.push(args);
      return {
        status: "settled", settlementRef: "settle-1", currency: args.currency,
        buyerRefundMinor: args.buyerRefundMinor,
        freelancerReleaseMinor: args.freelancerReleaseMinor, feeMinor: args.feeMinor,
      };
    },
    async unfreeze(args) {
      calls.unfreeze.push(args);
      return { status: "unfrozen", escrowRef: args.escrowRef, amountMinor: args.amountMinor, currency: args.currency };
    },
    ...escrow,
  };
  const service = createDisputeService({ contractPort, escrowPort, scanPort, limits, enabled });
  return { service, calls };
}

const open = (service, extra = {}) => service.openDispute({
  tenantId: T, actorId: BUYER, contractId: "contract-1", reasonCode: "partial_delivery",
  statementBn: "অর্ধেক কাজ হয়েছে।", statementEn: "Only half the work was delivered.", ...extra,
});

async function toReview(service) {
  const d = await open(service);
  await service.respondDispute({
    tenantId: T, actorId: FREELANCER, disputeId: d.id,
    statementBn: "কাজ সম্পূর্ণ।", statementEn: "The work is complete.",
  });
  await service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id,
    deciderId: MEDIATOR, conflictFree: true,
  });
  const reviewed = await service.moveToReview({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  return reviewed;
}

const splitDecision = (d, extra = {}) => ({
  tenantId: T, actorId: MEDIATOR, disputeId: d.id, outcome: "split",
  buyerRefundMinor: 30000, freelancerReleaseMinor: 65000, feeMinor: 5000, feePayer: "freelancer",
  rationaleBn: "প্রমাণে আংশিক সরবরাহ দেখা গেছে।",
  rationaleEn: "The evidence shows partial delivery.",
  citedEvidenceIds: [d.evidence[0].id], ...extra,
});

test("মূল প্রবাহ: খোলা, সাড়া, প্রমাণ, ভাগ সিদ্ধান্ত, সম্মতির পর কার্যকর", async () => {
  const { service, calls } = harness();
  const d = await open(service);
  assert.equal(d.state, "awaiting_response");
  assert.equal(calls.freeze.length, 1);
  assert.equal(calls.freeze[0].amountMinor, 100000);
  await service.respondDispute({
    tenantId: T, actorId: FREELANCER, disputeId: d.id, statementEn: "Delivered in full.",
  });
  const ev = await service.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d.id, kind: "delivery_ref", refId: "delivery_9",
  });
  assert.equal(ev.evidence.kind, "delivery_ref");
  await service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR, conflictFree: true,
  });
  const reviewed = await service.moveToReview({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  const decided = await service.decide(splitDecision(reviewed));
  assert.equal(decided.state, "decided_pending_execution");
  assert.equal(decided.decision.buyerRefundMinor + decided.decision.freelancerReleaseMinor
    + decided.decision.feeMinor, 100000);
  assert.equal(calls.settle.length, 0, "সিদ্ধান্ত মানেই টাকা সরেনি");
  await assert.rejects(
    service.executeDecision({ tenantId: T, actorId: MEDIATOR, disputeId: d.id }),
    (e) => e.code === "EXECUTION_BLOCKED",
  );
  await service.acknowledgeDecision({ tenantId: T, actorId: BUYER, disputeId: d.id });
  await service.acknowledgeDecision({ tenantId: T, actorId: FREELANCER, disputeId: d.id });
  const executed = await service.executeDecision({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  assert.equal(executed.state, "executed");
  assert.equal(executed.settlementRef, "settle-1");
  assert.equal(calls.settle.length, 1);
  const again = await service.executeDecision({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  assert.equal(again.state, "executed");
  assert.equal(calls.settle.length, 1, "দ্বৈত কার্যকর নয়");
  const reputation = service.reputationEventsFor({ tenantId: T, actorRole: "ops" });
  assert.equal(reputation.length, 1);
  assert.equal(reputation[0].status, "pending_host_delivery");
});

test("চুক্তি ছাড়া বা পক্ষ না হলে বিরোধ খোলে না", async () => {
  const { service } = harness();
  await assert.rejects(open(service, { contractId: "nope" }), (e) => e.code === "NOT_FOUND");
  await assert.rejects(open(service, { actorId: "outsider" }), (e) => e.code === "NOT_FOUND");
  const noPort = createDisputeService({});
  await assert.rejects(open(noPort), (e) => e.code === "CONTRACT_PORT_UNAVAILABLE" && e.status === 503);
});

test("এসক্রো freeze নিশ্চিত না হলে বিরোধই তৈরি হয় না", async () => {
  const failing = harness({ escrow: { async freeze() { throw new Error("down"); } } });
  await assert.rejects(open(failing.service), (e) => e.code === "ESCROW_NOT_FROZEN");
  assert.equal((await failing.service.listMine({ tenantId: T, actorId: BUYER })).length, 0);
  const wrongAmount = harness({
    escrow: { async freeze(a) { return { status: "frozen", escrowRef: a.escrowRef, amountMinor: 1, currency: a.currency }; } },
  });
  await assert.rejects(open(wrongAmount.service), (e) => e.code === "ESCROW_NOT_FROZEN");
  const unbound = createDisputeService({
    contractPort: { async getContract({ tenantId }) {
      return { id: "contract-1", tenantId, buyerId: BUYER, freelancerId: FREELANCER,
        state: "delivered", escrowRef: "esc-1", escrowHeldMinor: 5000, currency: "BDT" };
    } },
  });
  await assert.rejects(open(unbound), (e) => e.code === "ESCROW_FREEZE_UNAVAILABLE" && e.status === 503);
});

test("বন্ধ চুক্তিতে বিরোধ নয়; একই চুক্তিতে দ্বৈত সক্রিয় বিরোধ নয়", async () => {
  const released = harness({ contract: { state: "released" } });
  await assert.rejects(open(released.service), (e) => e.code === "CONTRACT_NOT_DISPUTABLE");
  const { service } = harness();
  await open(service);
  await assert.rejects(open(service, { actorId: FREELANCER }), (e) => e.code === "DUPLICATE_DISPUTE");
});

test("idempotency: একই চাবিতে একই বিরোধ ফেরত", async () => {
  const { service, calls } = harness();
  const first = await open(service, { idempotencyKey: "k-1" });
  const second = await open(service, { idempotencyKey: "k-1" });
  assert.equal(first.id, second.id);
  assert.equal(calls.freeze.length, 1);
});

test("সাড়া শুধু অপর পক্ষ দিতে পারেন; খোলা পক্ষ নিজে সাড়া নয়", async () => {
  const { service } = harness();
  const d = await open(service);
  await assert.rejects(service.respondDispute({
    tenantId: T, actorId: BUYER, disputeId: d.id, statementEn: "self",
  }), (e) => e.code === "FORBIDDEN");
  const responded = await service.respondDispute({
    tenantId: T, actorId: FREELANCER, disputeId: d.id, statementBn: "সাড়া।",
  });
  assert.equal(responded.state, "evidence_open");
  assert.equal(responded.evidence.length, 2);
});

test("সিদ্ধান্তদাতা পক্ষ হতে পারেন না; দ্বন্দ্ব ঘোষণা বাধ্যতামূলক", async () => {
  const { service } = harness();
  const d = await open(service);
  await assert.rejects(service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: BUYER, conflictFree: true,
  }), (e) => e.code === "DECIDER_CONFLICT");
  await assert.rejects(service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR,
  }), (e) => e.code === "VALIDATION");
  await assert.rejects(service.assignDecider({
    tenantId: T, actorId: BUYER, disputeId: d.id, deciderId: MEDIATOR, conflictFree: true,
  }), (e) => e.code === "FORBIDDEN");
  const claimed = await service.assignDecider({
    tenantId: T, actorId: MEDIATOR, actorRole: "mediator", disputeId: d.id,
    deciderId: MEDIATOR, conflictFree: true,
  });
  assert.equal(claimed.deciderId, MEDIATOR);
});

test("অপর পক্ষ সাড়া না দিলে প্রকাশ্য ঘোষণা ছাড়া পর্যালোচনা নয়", async () => {
  const { service } = harness();
  const d = await open(service);
  await service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR, conflictFree: true,
  });
  await assert.rejects(service.moveToReview({ tenantId: T, actorId: MEDIATOR, disputeId: d.id }),
    (e) => e.code === "INVALID_STATE");
  const reviewed = await service.moveToReview({
    tenantId: T, actorId: MEDIATOR, disputeId: d.id, noResponse: true,
  });
  assert.equal(reviewed.state, "under_review");
  assert.equal(reviewed.noResponseDeclared, true);
});

test("যোগফল না মিললে, প্রমাণ উদ্ধৃতি ছাড়া বা একভাষা কারণে সিদ্ধান্ত নয়", async () => {
  const { service } = harness();
  const d = await toReview(service);
  await assert.rejects(service.decide(splitDecision(d, { buyerRefundMinor: 1 })),
    (e) => e.code === "SPLIT_SUM_MISMATCH");
  await assert.rejects(service.decide(splitDecision(d, { citedEvidenceIds: [] })),
    (e) => e.code === "VALIDATION");
  await assert.rejects(service.decide(splitDecision(d, { citedEvidenceIds: ["fake"] })),
    (e) => e.code === "VALIDATION");
  await assert.rejects(service.decide(splitDecision(d, { rationaleEn: null })),
    (e) => e.code === "VALIDATION");
  await assert.rejects(service.decide(splitDecision(d, { outcome: "full_release" })),
    (e) => e.code === "VALIDATION");
  const still = await service.getDispute({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  assert.equal(still.state, "under_review");
  assert.equal(still.decision, null);
});

test("পূর্ণ ফেরত ও মাইলফলক ধরে আংশিক ভাগ", async () => {
  const { service } = harness();
  const d = await toReview(service);
  const decided = await service.decide({
    tenantId: T, actorId: MEDIATOR, disputeId: d.id, outcome: "split",
    buyerRefundMinor: 60000, freelancerReleaseMinor: 40000, feeMinor: 0, feePayer: "none",
    rationaleBn: "প্রথম মাইলফলক হয়েছে, দ্বিতীয়টি হয়নি।",
    rationaleEn: "First milestone done, second not delivered.",
    citedEvidenceIds: [d.evidence[0].id],
    milestoneAllocations: [
      { milestoneId: "m1", releaseMinor: 40000, refundMinor: 0 },
      { milestoneId: "m2", releaseMinor: 0, refundMinor: 60000 },
    ],
  });
  assert.equal(decided.decision.milestoneAllocations.length, 2);
  const bad = harness();
  const d2 = await toReview(bad.service);
  await assert.rejects(bad.service.decide(splitDecision(d2, {
    milestoneAllocations: [{ milestoneId: "m1", releaseMinor: 1, refundMinor: 39999 }],
  })), (e) => e.code === "SPLIT_SUM_MISMATCH");
});

test("provider port না থাকলে সিদ্ধান্ত pending, টাকা সরেছে বলে দাবি নয়", async () => {
  const contractPort = { async getContract({ tenantId }) {
    return { id: "contract-1", tenantId, buyerId: BUYER, freelancerId: FREELANCER,
      state: "delivered", escrowRef: "esc-1", escrowHeldMinor: 100000, currency: "BDT", milestones: [] };
  } };
  let settleBound = false;
  const escrowPort = {
    async freeze(a) { return { status: "frozen", escrowRef: a.escrowRef, amountMinor: a.amountMinor, currency: a.currency }; },
  };
  const service = createDisputeService({ contractPort, escrowPort });
  const d = await toReview(service);
  const decided = await service.decide(splitDecision(d));
  assert.equal(decided.executionStatus, "blocked_no_provider");
  await service.acknowledgeDecision({ tenantId: T, actorId: BUYER, disputeId: d.id });
  await service.acknowledgeDecision({ tenantId: T, actorId: FREELANCER, disputeId: d.id });
  await assert.rejects(service.executeDecision({ tenantId: T, actorId: MEDIATOR, disputeId: d.id }),
    (e) => e.code === "EXECUTION_BLOCKED" && e.status === 503);
  const after = await service.getDispute({ tenantId: T, actorId: BUYER, disputeId: d.id });
  assert.equal(after.state, "decided_pending_execution");
  assert.equal(after.settlementRef, null);
  assert.equal(settleBound, false);
});

test("provider ব্যর্থ বা ভুল অঙ্ক নিশ্চিত করলে executed নয়, পুনঃচেষ্টা চলে", async () => {
  let attempts = 0;
  const { service } = harness({
    escrow: {
      async settleDispute(args) {
        attempts += 1;
        if (attempts === 1) throw new Error("provider down");
        if (attempts === 2) {
          return { status: "settled", settlementRef: "x", currency: args.currency,
            buyerRefundMinor: 1, freelancerReleaseMinor: 1, feeMinor: 0 };
        }
        return { status: "settled", settlementRef: "settle-9", currency: args.currency,
          buyerRefundMinor: args.buyerRefundMinor,
          freelancerReleaseMinor: args.freelancerReleaseMinor, feeMinor: args.feeMinor };
      },
    },
  });
  const d = await toReview(service);
  await service.decide(splitDecision(d));
  await service.closeAppealWindow({ tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id });
  await assert.rejects(service.executeDecision({ tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id }),
    (e) => e.code === "EXECUTION_BLOCKED");
  await assert.rejects(service.executeDecision({ tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id }),
    (e) => e.code === "EXECUTION_BLOCKED");
  const executed = await service.executeDecision({ tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id });
  assert.equal(executed.state, "executed");
  assert.equal(attempts, 3);
});

test("আপিলে কার্যকর স্থগিত; অন্য নিরপেক্ষ সিদ্ধান্তদাতা উল্টে দিতে পারেন", async () => {
  const { service, calls } = harness();
  const d = await toReview(service);
  await service.decide(splitDecision(d));
  const appealed = await service.appeal({
    tenantId: T, actorId: FREELANCER, disputeId: d.id,
    groundsBn: "সরবরাহের প্রমাণ বিবেচনা হয়নি।", groundsEn: "Delivery evidence was not considered.",
  });
  assert.equal(appealed.state, "appealed");
  await assert.rejects(service.executeDecision({ tenantId: T, actorId: MEDIATOR, disputeId: d.id }),
    (e) => e.code === "EXECUTION_BLOCKED");
  await assert.rejects(service.assignAppealDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR, conflictFree: true,
  }), (e) => e.code === "DECIDER_CONFLICT");
  await service.assignAppealDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR2, conflictFree: true,
  });
  const view = await service.getDispute({ tenantId: T, actorId: MEDIATOR2, disputeId: d.id });
  const overturned = await service.decideAppeal({
    tenantId: T, actorId: MEDIATOR2, disputeId: d.id, uphold: false, outcome: "full_release",
    buyerRefundMinor: 0, freelancerReleaseMinor: 95000, feeMinor: 5000, feePayer: "freelancer",
    rationaleBn: "সরবরাহ সম্পূর্ণ প্রমাণিত।", rationaleEn: "Full delivery is proven.",
    citedEvidenceIds: [view.evidence[1].id],
  });
  assert.equal(overturned.state, "decided_pending_execution");
  assert.equal(overturned.decision.final, true);
  assert.ok(overturned.decision.supersededDecisionId);
  const executed = await service.executeDecision({ tenantId: T, actorId: MEDIATOR2, disputeId: d.id });
  assert.equal(executed.state, "executed");
  assert.equal(calls.settle[0].freelancerReleaseMinor, 95000);
  await assert.rejects(service.appeal({
    tenantId: T, actorId: BUYER, disputeId: d.id, groundsBn: "আবার।", groundsEn: "Again.",
  }), (e) => e.code === "APPEAL_NOT_ALLOWED");
});

test("আপিল বহাল থাকলে মূল সিদ্ধান্তই কার্যকর হয়", async () => {
  const { service } = harness();
  const d = await toReview(service);
  await service.decide(splitDecision(d));
  await service.appeal({
    tenantId: T, actorId: BUYER, disputeId: d.id, groundsBn: "কারণ।", groundsEn: "Grounds.",
  });
  await service.assignAppealDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR2, conflictFree: true,
  });
  const upheld = await service.decideAppeal({
    tenantId: T, actorId: MEDIATOR2, disputeId: d.id, uphold: true,
    rationaleBn: "মূল সিদ্ধান্ত ঠিক আছে।", rationaleEn: "The original decision stands.",
  });
  assert.equal(upheld.decision.final, true);
  assert.equal(upheld.decision.buyerRefundMinor, 30000);
  const executed = await service.executeDecision({ tenantId: T, actorId: MEDIATOR2, disputeId: d.id });
  assert.equal(executed.state, "executed");
});

test("যৌথ মিটমাট: প্রস্তাবক নিজে গ্রহণ নয়, অপর পক্ষ সম্মত হলে কার্যকর পথ", async () => {
  const { service } = harness();
  const d = await open(service);
  await service.proposeSettlement({
    tenantId: T, actorId: BUYER, disputeId: d.id,
    buyerRefundMinor: 50000, freelancerReleaseMinor: 50000, feeMinor: 0, feePayer: "none",
    noteBn: "অর্ধেক অর্ধেক।", noteEn: "Half and half.",
  });
  await assert.rejects(service.respondSettlement({
    tenantId: T, actorId: BUYER, disputeId: d.id, accept: true,
  }), (e) => e.code === "FORBIDDEN");
  const agreed = await service.respondSettlement({
    tenantId: T, actorId: FREELANCER, disputeId: d.id, accept: true,
  });
  assert.equal(agreed.decision.outcome, "mutual_agreement");
  assert.equal(agreed.decision.final, true);
  const executed = await service.executeDecision({ tenantId: T, actorId: BUYER, disputeId: d.id });
  assert.equal(executed.state, "executed");
});

test("মিটমাট প্রত্যাখ্যান হলে বিরোধ চলতে থাকে", async () => {
  const { service } = harness();
  const d = await open(service);
  await service.proposeSettlement({
    tenantId: T, actorId: FREELANCER, disputeId: d.id,
    buyerRefundMinor: 0, freelancerReleaseMinor: 100000, feeMinor: 0, feePayer: "none",
  });
  const rejected = await service.respondSettlement({
    tenantId: T, actorId: BUYER, disputeId: d.id, accept: false,
  });
  assert.equal(rejected.state, "awaiting_response");
  assert.equal(rejected.pendingSettlement, null);
});

test("প্রত্যাহার: সাড়ার আগে খোলা পক্ষ, পরে যৌথ সম্মতি; unfreeze নিশ্চিত হলেই withdrawn", async () => {
  const { service, calls } = harness();
  const d = await open(service);
  const withdrawn = await service.withdrawDispute({ tenantId: T, actorId: BUYER, disputeId: d.id });
  assert.equal(withdrawn.state, "withdrawn");
  assert.equal(calls.unfreeze.length, 1);

  const second = harness();
  const d2 = await open(second.service);
  await second.service.respondDispute({
    tenantId: T, actorId: FREELANCER, disputeId: d2.id, statementEn: "Response.",
  });
  await assert.rejects(second.service.withdrawDispute({ tenantId: T, actorId: BUYER, disputeId: d2.id }),
    (e) => e.code === "INVALID_STATE");
  const mutual = await second.service.withdrawDispute({
    tenantId: T, actorId: BUYER, disputeId: d2.id, mutualConsent: true,
  });
  assert.equal(mutual.state, "withdrawn");
});

test("unfreeze ব্যর্থ হলে এসক্রো আটকানোই থাকে, withdrawn দাবি নয়", async () => {
  const { service } = harness({ escrow: { async unfreeze() { throw new Error("down"); } } });
  const d = await open(service);
  await assert.rejects(service.withdrawDispute({ tenantId: T, actorId: BUYER, disputeId: d.id }),
    (e) => e.code === "EXECUTION_BLOCKED");
  const after = await service.getDispute({ tenantId: T, actorId: BUYER, disputeId: d.id });
  assert.equal(after.state, "withdrawal_pending_unfreeze");
});

test("পর্যালোচনায় প্রমাণ বন্ধ; সিদ্ধান্তদাতা আবার খুলতে পারেন", async () => {
  const { service } = harness();
  const d = await toReview(service);
  await assert.rejects(service.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d.id, kind: "statement", statementEn: "late",
  }), (e) => e.code === "INVALID_STATE");
  await service.reopenEvidence({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  const added = await service.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d.id, kind: "statement", statementEn: "more",
  });
  assert.equal(added.dispute.state, "evidence_open");
});

test("দ্বিতীয় সিদ্ধান্ত নয়; সংস্করণ অমিলে সিদ্ধান্ত নয়", async () => {
  const { service } = harness();
  const d = await toReview(service);
  await assert.rejects(service.decide(splitDecision(d, { expectedVersion: 999 })),
    (e) => e.code === "VERSION_CONFLICT");
  await service.decide(splitDecision(d));
  await assert.rejects(service.decide(splitDecision(d)), (e) => e.code === "INVALID_STATE");
});

test("পর্দা ও API মিলন: বাংলা/ইংরেজি, মোবাইল কার্ড, body-তে ভূমিকা ছদ্মবেশ নয়", async () => {
  const { service } = harness();
  const routes = createDisputeRoutes(service);
  const buyerCtx = { tenantId: T, actorId: BUYER, locale: "bn" };
  const opened = await routes({
    method: "POST", path: "/api/disputes", context: buyerCtx,
    body: {
      contractId: "contract-1", reasonCode: "quality",
      statementBn: "মান খারাপ।", tenantId: "evil", actorId: FREELANCER,
    },
  });
  assert.equal(opened.status, 201);
  assert.equal(opened.body.data.openedBy, BUYER);
  assert.equal(opened.body.data.tenantId, T);
  const id = opened.body.data.id;
  const got = await routes({ method: "GET", path: `/api/disputes/${id}`, context: buyerCtx });
  assert.equal(got.body.data.screen.locale, "bn");
  assert.equal(got.body.data.screen.layout, "mobile_card_list");
  const enScreen = disputePartyScreen(got.body.data.dispute, "en");
  assert.match(enScreen.stateLabel, /Awaiting/);
  const reviewDenied = await routes({
    method: "GET", path: `/api/disputes/${id}/review-screen`, context: buyerCtx,
  });
  assert.equal(reviewDenied.status, 404);
  const missing = await routes({ method: "GET", path: "/api/disputes/nope", context: buyerCtx });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "NOT_FOUND");
  assert.ok(missing.body.error.message.length > 0);
});

test("সিদ্ধান্ত পর্দায় ভাগ, ফি কার, কারণ ও টাকা না সরার কথা দুই ভাষায়", async () => {
  const { service } = harness();
  const d = await toReview(service);
  const decided = await service.decide(splitDecision(d));
  const bn = disputeDecisionScreen(decided, "bn");
  const en = disputeDecisionScreen(decided, "en");
  assert.equal(bn.rows.length, 5);
  assert.match(bn.executionNotice, /সরানো হয়নি/);
  assert.match(en.executionNotice, /No money/);
  assert.ok(bn.appealNotice && en.appealNotice);
  const review = disputeReviewScreen(decided, "bn");
  assert.equal(review.columns.length, 2);
  assert.equal(review.milestones.length, 2);
});

test("ঘটনাপঞ্জি ও বিজ্ঞপ্তি: বাংলা/ইংরেজি, pending, বক্তব্যের লেখা ঘটনাপঞ্জিতে নয়", async () => {
  const { service } = harness();
  const d = await toReview(service);
  await service.decide(splitDecision(d));
  const audit = service.auditFor({ tenantId: T, actorId: BUYER, disputeId: d.id });
  assert.ok(audit.length >= 4);
  for (const row of audit) {
    assert.ok(row.messages.bn && row.messages.en);
    assert.ok(!JSON.stringify(row).includes("অর্ধেক কাজ"));
  }
  const notes = service.notificationsFor({ tenantId: T, recipientId: FREELANCER });
  assert.ok(notes.length >= 1);
  assert.ok(notes.every((n) => n.status === "pending_host_delivery"));
});

test("kill switch: খোলা/সিদ্ধান্ত/কার্যকর আলাদাভাবে বন্ধ করা যায়", async () => {
  const { service } = harness({ enabled: { opening: false } });
  await assert.rejects(open(service), (e) => e.code === "MODULE_DISABLED");
  service.setEnabled({ opening: true });
  const d = await toReview(service);
  service.setEnabled({ decisions: false });
  await assert.rejects(service.decide(splitDecision(d)), (e) => e.code === "MODULE_DISABLED");
  service.setEnabled({ decisions: true, execution: false });
  await service.decide(splitDecision(d));
  await service.closeAppealWindow({ tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id });
  await assert.rejects(service.executeDecision({ tenantId: T, actorId: MEDIATOR, disputeId: d.id }),
    (e) => e.code === "MODULE_DISABLED");
});
