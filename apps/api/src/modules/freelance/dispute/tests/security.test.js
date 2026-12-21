import { test } from "node:test";
import assert from "node:assert/strict";
import { createDisputeService } from "../service.js";
import { createDisputeRoutes } from "../routes.js";

const T = "tenant-1";
const BUYER = "buyer-1";
const FREELANCER = "freelancer-1";
const MEDIATOR = "mediator-1";
const OPS = "ops-1";
const SHA = "a".repeat(64);

function harness({ scanPort = null, limits } = {}) {
  const contractPort = {
    async getContract({ tenantId, contractId }) {
      if (contractId !== "contract-1") return null;
      return {
        id: "contract-1", tenantId, buyerId: BUYER, freelancerId: FREELANCER,
        state: "delivered", escrowRef: "esc-1", escrowHeldMinor: 100000, currency: "BDT",
        milestones: [],
      };
    },
  };
  const escrowPort = {
    async freeze(a) { return { status: "frozen", escrowRef: a.escrowRef, amountMinor: a.amountMinor, currency: a.currency }; },
    async settleDispute(a) {
      return { status: "settled", settlementRef: "s-1", currency: a.currency,
        buyerRefundMinor: a.buyerRefundMinor, freelancerReleaseMinor: a.freelancerReleaseMinor, feeMinor: a.feeMinor };
    },
    async unfreeze(a) { return { status: "unfrozen", escrowRef: a.escrowRef, amountMinor: a.amountMinor, currency: a.currency }; },
  };
  return createDisputeService({ contractPort, escrowPort, scanPort, limits });
}

const open = (service, extra = {}) => service.openDispute({
  tenantId: T, actorId: BUYER, contractId: "contract-1", reasonCode: "quality",
  statementEn: "Quality problem.", ...extra,
});

test("বাইরের ব্যক্তি ও অনিয়োগপ্রাপ্ত মধ্যস্থতাকারীর কাছে বিরোধের অস্তিত্বই ফাঁস নয়", async () => {
  const service = harness();
  const d = await open(service);
  for (const actorId of ["outsider", "mediator-9", OPS]) {
    await assert.rejects(service.getDispute({ tenantId: T, actorId, disputeId: d.id }),
      (e) => e.code === "NOT_FOUND" && e.status === 404);
  }
  assert.equal((await service.listMine({ tenantId: T, actorId: "outsider" })).length, 0);
  assert.throws(() => service.auditFor({ tenantId: T, actorId: "outsider", disputeId: d.id }),
    (e) => e.code === "NOT_FOUND");
});

test("tenant বিচ্ছিন্নতা: অন্য tenant-এ পড়া, প্রমাণ, সিদ্ধান্ত সব NOT_FOUND/খালি", async () => {
  const service = harness();
  const d = await open(service);
  await assert.rejects(service.getDispute({ tenantId: "tenant-2", actorId: BUYER, disputeId: d.id }),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(service.addEvidence({
    tenantId: "tenant-2", actorId: BUYER, disputeId: d.id, kind: "statement", statementEn: "x",
  }), (e) => e.code === "NOT_FOUND");
  assert.equal((await service.listMine({ tenantId: "tenant-2", actorId: BUYER })).length, 0);
  assert.equal(service.notificationsFor({ tenantId: "tenant-2", recipientId: FREELANCER }).length, 0);
  assert.equal(service.reputationEventsFor({ tenantId: "tenant-2", actorRole: "ops" }).length, 0);
});

test("decider_only প্রমাণ: অপর পক্ষ শুধু metadata, সিদ্ধান্তদাতা পুরোটা দেখেন", async () => {
  const service = harness();
  const d = await open(service);
  await service.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d.id, kind: "statement",
    visibility: "decider_only", statementEn: "sensitive detail",
  });
  const freelancerView = await service.getDispute({ tenantId: T, actorId: FREELANCER, disputeId: d.id });
  const redacted = freelancerView.evidence.find((e) => e.visibility === "decider_only");
  assert.equal(redacted.contentRedacted, true);
  assert.ok(!JSON.stringify(freelancerView).includes("sensitive detail"));
  await service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR, conflictFree: true,
  });
  const mediatorView = await service.getDispute({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  assert.ok(JSON.stringify(mediatorView).includes("sensitive detail"));
  const buyerView = await service.getDispute({ tenantId: T, actorId: BUYER, disputeId: d.id });
  assert.ok(JSON.stringify(buyerView).includes("sensitive detail"), "জমাদাতা নিজের প্রমাণ দেখেন");
});

test("ক্ষতিকর ফাইল প্রমাণ বাতিল: executable, svg, html, বড় ফাইল, fingerprint ছাড়া", async () => {
  const service = harness();
  const d = await open(service);
  const base = { tenantId: T, actorId: BUYER, disputeId: d.id, kind: "file",
    fileRef: "file_1", sizeBytes: 1000, sha256: SHA };
  for (const mimeType of ["application/x-msdownload", "image/svg+xml", "text/html",
    "application/javascript", "application/zip"]) {
    await assert.rejects(service.addEvidence({ ...base, mimeType }),
      (e) => e.code === "EVIDENCE_REJECTED", mimeType);
  }
  await assert.rejects(service.addEvidence({ ...base, mimeType: "application/pdf", sizeBytes: 10 ** 12 }),
    (e) => e.code === "EVIDENCE_REJECTED");
  await assert.rejects(service.addEvidence({ ...base, mimeType: "application/pdf", sha256: "nope" }),
    (e) => e.code === "EVIDENCE_REJECTED");
  await assert.rejects(service.addEvidence({
    ...base, mimeType: "application/pdf", fileRef: "https://evil.example/x.pdf",
  }), (e) => e.code === "EVIDENCE_REJECTED");
  await assert.rejects(service.addEvidence({
    ...base, mimeType: "application/pdf", fileRef: "../../etc/passwd",
  }), (e) => e.code === "EVIDENCE_REJECTED");
});

test("scan port না থাকলে ফাইল quarantine; infected বাতিল; clean হলেই clean", async () => {
  const noScan = harness();
  const d1 = await open(noScan);
  const quarantined = await noScan.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d1.id, kind: "file",
    fileRef: "file_1", mimeType: "application/pdf", sizeBytes: 100, sha256: SHA,
  });
  assert.equal(quarantined.evidence.scanStatus, "quarantined_unscanned");

  const infected = harness({ scanPort: { async scan() { return { status: "infected", sha256: SHA }; } } });
  const d2 = await open(infected);
  await assert.rejects(infected.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d2.id, kind: "file",
    fileRef: "file_1", mimeType: "application/pdf", sizeBytes: 100, sha256: SHA,
  }), (e) => e.code === "EVIDENCE_REJECTED");

  const clean = harness({ scanPort: { async scan() { return { status: "clean", sha256: SHA }; } } });
  const d3 = await open(clean);
  const ok = await clean.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d3.id, kind: "file",
    fileRef: "file_1", mimeType: "application/pdf", sizeBytes: 100, sha256: SHA,
  });
  assert.equal(ok.evidence.scanStatus, "clean");
});

test("ভুয়া ক্ষেত্র পাঠালে বাতিল: অবস্থা, পক্ষ, এসক্রো অঙ্ক, সিদ্ধান্তদাতা ছদ্মবেশ", async () => {
  const service = harness();
  for (const extra of [{ status: "executed" }, { buyerId: "x" }, { escrowHeldMinor: 1 },
    { deciderId: BUYER }, { isMediator: true }, { settlementRef: "fake" }, { password: "x" }]) {
    await assert.rejects(open(service, extra), (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(extra));
  }
  const d = await open(service);
  await assert.rejects(service.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d.id, kind: "statement", statementEn: "x", executed: true,
  }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("পক্ষ নিজে সিদ্ধান্ত বা কার্যকর করতে পারেন না; ক্ষমতা বাড়ানো যায় না", async () => {
  const service = harness();
  const d = await open(service);
  await service.respondDispute({ tenantId: T, actorId: FREELANCER, disputeId: d.id, statementEn: "ok" });
  await service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR, conflictFree: true,
  });
  await service.moveToReview({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  const decision = {
    tenantId: T, disputeId: d.id, outcome: "full_refund",
    buyerRefundMinor: 100000, freelancerReleaseMinor: 0, feeMinor: 0, feePayer: "none",
    rationaleBn: "কারণ।", rationaleEn: "Rationale.", citedEvidenceIds: [d.evidence[0].id],
  };
  await assert.rejects(service.decide({ ...decision, actorId: BUYER }), (e) => e.code === "FORBIDDEN");
  await assert.rejects(service.decide({ ...decision, actorId: "mediator-9" }), (e) => e.code === "NOT_FOUND");
  await service.decide({ ...decision, actorId: MEDIATOR });
  await assert.rejects(service.executeDecision({ tenantId: T, actorId: BUYER, disputeId: d.id }),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(service.closeAppealWindow({
    tenantId: T, actorId: BUYER, actorRole: "buyer", disputeId: d.id,
  }), (e) => e.code === "FORBIDDEN");
});

test("route-এ body দিয়ে tenant/actor/role বদলানো যায় না", async () => {
  const service = harness();
  const routes = createDisputeRoutes(service);
  const d = await open(service);
  const res = await routes({
    method: "POST", path: `/api/disputes/${d.id}/assign-decider`,
    context: { tenantId: T, actorId: BUYER, locale: "en" },
    body: { deciderId: MEDIATOR, conflictFree: true, actorRole: "ops", actorId: OPS, tenantId: "tenant-2" },
  });
  assert.equal(res.status, 403);
  const view = await service.getDispute({ tenantId: T, actorId: BUYER, disputeId: d.id });
  assert.equal(view.deciderId, null);
});

test("বারবার বিরোধ খুলে টাকা আটকে রাখার অপব্যবহারে সীমা", async () => {
  const service = harness({ limits: { maxDisputesPerContract: 2, opensPerWindow: 50 } });
  for (let i = 0; i < 2; i += 1) {
    const d = await open(service);
    await service.withdrawDispute({ tenantId: T, actorId: BUYER, disputeId: d.id });
  }
  await assert.rejects(open(service), (e) => e.code === "DISPUTE_LIMIT");
});

test("প্রমাণের সীমা ও হার-সীমা", async () => {
  const service = harness({ limits: { maxEvidencePerParty: 3, evidencePerWindow: 50 } });
  const d = await open(service); // opening statement counts as one
  await service.addEvidence({ tenantId: T, actorId: BUYER, disputeId: d.id, kind: "statement", statementEn: "a" });
  await service.addEvidence({ tenantId: T, actorId: BUYER, disputeId: d.id, kind: "statement", statementEn: "b" });
  await assert.rejects(service.addEvidence({
    tenantId: T, actorId: BUYER, disputeId: d.id, kind: "statement", statementEn: "c",
  }), (e) => e.code === "EVIDENCE_LIMIT");
});

test("একই এসক্রো অঙ্কে সিদ্ধান্ত কার্যকরের পর আবার বিরোধ নয়", async () => {
  const service = harness();
  const d = await open(service);
  await service.proposeSettlement({
    tenantId: T, actorId: BUYER, disputeId: d.id,
    buyerRefundMinor: 100000, freelancerReleaseMinor: 0, feeMinor: 0, feePayer: "none",
  });
  await service.respondSettlement({ tenantId: T, actorId: FREELANCER, disputeId: d.id, accept: true });
  await service.executeDecision({ tenantId: T, actorId: BUYER, disputeId: d.id });
  await assert.rejects(open(service), (e) => e.code === "DUPLICATE_DISPUTE");
});

test("সিদ্ধান্তদাতার প্রতিটি কাজ ঘটনাপঞ্জিতে ধরা পড়ে", async () => {
  const service = harness();
  const d = await open(service);
  await service.respondDispute({ tenantId: T, actorId: FREELANCER, disputeId: d.id, statementEn: "ok" });
  await service.assignDecider({
    tenantId: T, actorId: OPS, actorRole: "ops", disputeId: d.id, deciderId: MEDIATOR, conflictFree: true,
  });
  await service.moveToReview({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  const view = await service.getDispute({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  await service.decide({
    tenantId: T, actorId: MEDIATOR, disputeId: d.id, outcome: "split",
    buyerRefundMinor: 50000, freelancerReleaseMinor: 50000, feeMinor: 0, feePayer: "none",
    rationaleBn: "কারণ।", rationaleEn: "Rationale.", citedEvidenceIds: [view.evidence[0].id],
  });
  const audit = service.auditFor({ tenantId: T, actorId: MEDIATOR, disputeId: d.id });
  const deciderActions = audit.filter((a) => a.actorId === MEDIATOR).map((a) => a.action);
  assert.deepEqual(deciderActions, ["review_started", "decided"]);
  assert.ok(audit.every((a) => a.messages.bn && a.messages.en));
});
