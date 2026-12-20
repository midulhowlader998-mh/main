import { test } from "node:test";
import assert from "node:assert/strict";
import { AdmissionService } from "../index.js";

let seq = 0;
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new AdmissionService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    ...opts,
  });
  return { svc, advanceDays: (d) => { clock += d * 86400000; },
           advanceHours: (h) => { clock += h * 3600000; } };
}
const throws = (fn, code) => assert.throws(fn, (e) => e.code === code, code);

/** Open cycle, capacity 2, transcript+photo required, reviewer rev1. */
function openCycle(svc, over = {}) {
  const c = svc.createCycle({ actorId: "admin1", institutionId: "inst1",
    title: "Class 6 Admission 2026", program: "Class 6", session: "2026",
    capacity: 2, reviewerIds: ["rev1"],
    requiredDocuments: [{ key: "transcript", label: "Transcript" },
                        { key: "photo", label: "Photo" },
                        { key: "recommendation", label: "Recommendation", required: false }],
    ...over });
  svc.openCycle(c.id, { actorId: "admin1" });
  return svc.getCycle(c.id);
}
/** Application with both required docs uploaded + verified, submitted. */
function readyApplication(svc, cycle, applicantId, { verify = true } = {}) {
  const app = svc.createApplication(cycle.id, { applicantId, fullName: `Applicant ${applicantId}`,
    contactEmail: `${applicantId}@example.com` });
  for (const key of ["transcript", "photo"])
    svc.uploadDocument(app.id, key, { applicantId, fileRef: `files/${applicantId}/${key}.pdf` });
  svc.submitApplication(app.id, { applicantId });
  if (verify) for (const key of ["transcript", "photo"])
    svc.verifyDocument(app.id, key, { actorId: "rev1" });
  return svc.getApplication(app.id, { applicantId });
}

test("cycle lifecycle: draft blocks applications, open/close/archive rules", () => {
  const { svc } = makeService();
  const c = svc.createCycle({ actorId: "admin1", institutionId: "inst1", title: "T", capacity: 1 });
  assert.equal(c.status, "draft");
  assert.deepEqual(c.seats, { capacity: 1, allocated: 0, available: 1, offered: 0, accepted: 0, enrolled: 0, waitlisted: 0 });
  throws(() => svc.createApplication(c.id, { applicantId: "a1", fullName: "A" }), "CYCLE_NOT_OPEN");
  throws(() => svc.openCycle(c.id, { actorId: "stranger" }), "FORBIDDEN");
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1", title: "X", capacity: 0 }), "VALIDATION_FAILED");
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1", title: "X", capacity: 1.5 }), "VALIDATION_FAILED");
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1", title: "X", capacity: 1,
    opensAt: "2026-02-01T00:00:00Z", closesAt: "2026-01-01T00:00:00Z" }), "VALIDATION_FAILED");
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1", title: "X", capacity: 1,
    requiredDocuments: ["transcript", "transcript"] }), "VALIDATION_FAILED");
  svc.openCycle(c.id, { actorId: "admin1" });
  throws(() => svc.archiveCycle(c.id, { actorId: "admin1" }), "INVALID_STATE"); // close first
  svc.closeCycle(c.id, { actorId: "admin1" });
  throws(() => svc.createApplication(c.id, { applicantId: "a1", fullName: "A" }), "CYCLE_NOT_OPEN");
  svc.archiveCycle(c.id, { actorId: "admin1" });
  assert.equal(svc.getCycle(c.id).status, "archived");
});

test("application window is enforced by time, not just status", () => {
  const { svc, advanceDays } = makeService();
  const c = openCycle(svc, { opensAt: "2026-01-05T00:00:00Z", closesAt: "2026-01-10T00:00:00Z" });
  throws(() => svc.createApplication(c.id, { applicantId: "a1", fullName: "A" }), "APPLICATION_WINDOW_NOT_OPEN");
  advanceDays(5);
  const app = svc.createApplication(c.id, { applicantId: "a1", fullName: "A" });
  assert.equal(app.status, "draft");
  advanceDays(6); // past closesAt: draft can no longer submit
  for (const key of ["transcript", "photo"])
    svc.uploadDocument(app.id, key, { applicantId: "a1", fileRef: `f/${key}` });
  throws(() => svc.submitApplication(app.id, { applicantId: "a1" }), "APPLICATION_WINDOW_CLOSED");
  throws(() => svc.createApplication(c.id, { applicantId: "a2", fullName: "B" }), "APPLICATION_WINDOW_CLOSED");
});

test("one live application per applicant; terminal state frees re-application", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const app = readyApplication(svc, c, "a1");
  throws(() => svc.createApplication(c.id, { applicantId: "a1", fullName: "Again" }), "APPLICATION_ALREADY_EXISTS");
  svc.rejectApplication(app.id, { actorId: "rev1", reason: "below cutoff" });
  const again = svc.createApplication(c.id, { applicantId: "a1", fullName: "Again" });
  assert.notEqual(again.id, app.id);
  assert.equal(svc.listApplications(c.id, { actorId: "rev1" }).length, 2); // history kept
});

test("documents: upload proves nothing, submit needs submitted, offer needs verified", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const app = svc.createApplication(c.id, { applicantId: "a1", fullName: "A" });
  assert.deepEqual(app.documents.map((d) => [d.key, d.status, d.required]),
    [["photo", "pending", true], ["recommendation", "pending", false], ["transcript", "pending", true]]);
  throws(() => svc.submitApplication(app.id, { applicantId: "a1" }), "DOCUMENTS_INCOMPLETE");
  throws(() => svc.verifyDocument(app.id, "transcript", { actorId: "rev1" }), "INVALID_STATE"); // nothing uploaded
  svc.uploadDocument(app.id, "transcript", { applicantId: "a1", fileRef: "f/t.pdf",
    checksumSha256: "a".repeat(64) });
  // Idempotent re-upload of the same file: no version bump.
  const same = svc.uploadDocument(app.id, "transcript", { applicantId: "a1", fileRef: "f/t.pdf",
    checksumSha256: "a".repeat(64) });
  assert.equal(same.version, 1);
  throws(() => svc.uploadDocument(app.id, "photo", { applicantId: "a1", fileRef: "f/p.jpg",
    checksumSha256: "not-hex" }), "VALIDATION_FAILED");
  svc.uploadDocument(app.id, "photo", { applicantId: "a1", fileRef: "f/p.jpg" });
  svc.submitApplication(app.id, { applicantId: "a1" });
  // Submitted is not verified: approval must refuse.
  throws(() => svc.approveApplication(app.id, { actorId: "rev1" }), "DOCUMENTS_NOT_VERIFIED");
  svc.verifyDocument(app.id, "transcript", { actorId: "rev1" });
  throws(() => svc.approveApplication(app.id, { actorId: "rev1" }), "DOCUMENTS_NOT_VERIFIED");
  // Rejected document: reason required, blocks approval, applicant can fix it.
  throws(() => svc.rejectDocument(app.id, "photo", { actorId: "rev1" }), "VALIDATION_FAILED");
  const rejected = svc.rejectDocument(app.id, "photo", { actorId: "rev1", reason: "blurry, unreadable" });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.rejectionReason, "blurry, unreadable");
  svc.requestDocuments(app.id, { actorId: "rev1", note: "re-upload photo" });
  throws(() => svc.submitApplication(app.id, { applicantId: "a1" }), "DOCUMENTS_INCOMPLETE");
  const fixed = svc.uploadDocument(app.id, "photo", { applicantId: "a1", fileRef: "f/p2.jpg" });
  assert.equal(fixed.version, 2);
  assert.equal(fixed.status, "submitted");
  svc.submitApplication(app.id, { applicantId: "a1" });
  svc.verifyDocument(app.id, "photo", { actorId: "rev1" });
  // A verified document cannot be silently replaced.
  throws(() => svc.uploadDocument(app.id, "photo", { applicantId: "a1", fileRef: "f/other.jpg" }),
    "DOCUMENT_ALREADY_VERIFIED");
  const offered = svc.approveApplication(app.id, { actorId: "rev1" });
  assert.equal(offered.status, "offered");
  assert.ok(offered.offerExpiresAt > offered.offeredAt);
  // Nor rejected out from under an offer.
  throws(() => svc.rejectDocument(app.id, "photo", { actorId: "rev1", reason: "changed mind" }), "INVALID_STATE");
});

test("seat capacity is a hard ceiling: third approval waitlists, never over-offers", () => {
  const { svc } = makeService();
  const c = openCycle(svc); // capacity 2
  const a1 = readyApplication(svc, c, "a1");
  const a2 = readyApplication(svc, c, "a2");
  const a3 = readyApplication(svc, c, "a3");
  assert.equal(svc.approveApplication(a1.id, { actorId: "rev1" }).status, "offered");
  assert.equal(svc.approveApplication(a2.id, { actorId: "rev1" }).status, "offered");
  const third = svc.approveApplication(a3.id, { actorId: "rev1" });
  assert.equal(third.status, "waitlisted");
  assert.equal(third.waitlistPosition, 1);
  assert.deepEqual(svc.getCycle(c.id).seats,
    { capacity: 2, allocated: 2, available: 0, offered: 2, accepted: 0, enrolled: 0, waitlisted: 1 });
  // Capacity cannot be cut below allocated seats.
  throws(() => svc.setCapacity(c.id, 1, { actorId: "admin1" }), "CAPACITY_BELOW_ALLOCATED");
  // Increasing capacity promotes the waitlist head immediately.
  const grown = svc.setCapacity(c.id, 3, { actorId: "admin1" });
  assert.deepEqual(grown.promotedApplicationIds, [a3.id]);
  assert.equal(svc.getApplication(a3.id, { applicantId: "a3" }).status, "offered");
});

test("decline / withdraw / revoke free the seat and promote FIFO head", () => {
  const { svc, advanceHours } = makeService();
  const c = openCycle(svc, { capacity: 1 });
  const a1 = readyApplication(svc, c, "a1");
  const a2 = readyApplication(svc, c, "a2");
  const a3 = readyApplication(svc, c, "a3");
  svc.approveApplication(a1.id, { actorId: "rev1" });
  advanceHours(1); svc.approveApplication(a2.id, { actorId: "rev1" });
  advanceHours(1); svc.approveApplication(a3.id, { actorId: "rev1" });
  assert.equal(svc.getApplication(a2.id, { applicantId: "a2" }).waitlistPosition, 1);
  assert.equal(svc.getApplication(a3.id, { applicantId: "a3" }).waitlistPosition, 2);
  svc.declineOffer(a1.id, { applicantId: "a1", reason: "chose another school" });
  assert.equal(svc.getApplication(a2.id, { applicantId: "a2" }).status, "offered");
  assert.equal(svc.getApplication(a3.id, { applicantId: "a3" }).waitlistPosition, 1);
  svc.acceptOffer(a2.id, { applicantId: "a2" });
  svc.withdrawApplication(a2.id, { applicantId: "a2" });
  assert.equal(svc.getApplication(a3.id, { applicantId: "a3" }).status, "offered");
  svc.revokeOffer(a3.id, { actorId: "rev1", reason: "forged transcript" });
  const a3After = svc.getApplication(a3.id, { applicantId: "a3" });
  assert.equal(a3After.status, "rejected");
  assert.equal(a3After.decisionReason, "forged transcript");
  assert.equal(svc.getCycle(c.id).seats.allocated, 0);
  const decisions = svc.listReviews(a2.id).map((r) => r.decision);
  assert.ok(decisions.includes("promoted_from_waitlist"));
});

test("offer expiry frees the seat, promotes waitlist, late accept fails honestly", () => {
  const { svc, advanceDays } = makeService();
  const c = openCycle(svc, { capacity: 1, offerValidityDays: 3 });
  const a1 = readyApplication(svc, c, "a1");
  const a2 = readyApplication(svc, c, "a2");
  svc.approveApplication(a1.id, { actorId: "rev1" });
  svc.approveApplication(a2.id, { actorId: "rev1" }); // waitlisted
  advanceDays(4);
  // A plain read reflects expiry and the promotion it caused.
  assert.equal(svc.getApplication(a1.id, { applicantId: "a1" }).status, "expired");
  assert.equal(svc.getApplication(a2.id, { applicantId: "a2" }).status, "offered");
  throws(() => svc.acceptOffer(a1.id, { applicantId: "a1" }), "INVALID_STATE");
  // Accepted offers do not expire.
  svc.acceptOffer(a2.id, { applicantId: "a2" });
  advanceDays(30);
  assert.equal(svc.getApplication(a2.id, { applicantId: "a2" }).status, "accepted");
});

test("merit ranking: score required, waitlist ordered by score, promotion follows", () => {
  const { svc } = makeService();
  const c = openCycle(svc, { capacity: 1, ranking: "merit" });
  const a1 = readyApplication(svc, c, "a1");
  const a2 = readyApplication(svc, c, "a2");
  const a3 = readyApplication(svc, c, "a3");
  throws(() => svc.approveApplication(a1.id, { actorId: "rev1" }), "SCORE_REQUIRED");
  svc.approveApplication(a1.id, { actorId: "rev1", score: 70 });
  svc.approveApplication(a2.id, { actorId: "rev1", score: 80 });
  svc.approveApplication(a3.id, { actorId: "rev1", score: 95 });
  assert.equal(svc.getApplication(a3.id, { applicantId: "a3" }).waitlistPosition, 1);
  assert.equal(svc.getApplication(a2.id, { applicantId: "a2" }).waitlistPosition, 2);
  svc.declineOffer(a1.id, { applicantId: "a1" });
  assert.equal(svc.getApplication(a3.id, { applicantId: "a3" }).status, "offered");
  throws(() => svc.approveApplication(a2.id, { actorId: "rev1", score: 101 }), "VALIDATION_FAILED");
});

test("review flow: assignment, start, reject with reason, self-review and staff gates", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const app = readyApplication(svc, c, "a1", { verify: false });
  throws(() => svc.startReview(app.id, { actorId: "stranger" }), "FORBIDDEN");
  throws(() => svc.startReview(app.id, { actorId: "a1" }), "FORBIDDEN"); // not staff at all
  throws(() => svc.assignReviewer(app.id, "a1", { actorId: "admin1" }), "SELF_REVIEW_FORBIDDEN");
  throws(() => svc.assignReviewer(app.id, "stranger", { actorId: "admin1" }), "FORBIDDEN");
  svc.assignReviewer(app.id, "rev1", { actorId: "admin1" });
  assert.equal(svc.startReview(app.id, { actorId: "rev1" }).status, "under_review");
  throws(() => svc.rejectApplication(app.id, { actorId: "rev1" }), "VALIDATION_FAILED"); // reason required
  const rejected = svc.rejectApplication(app.id, { actorId: "rev1", reason: "incomplete record", score: 40 });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.score, 40);
  // A staff member who is also an applicant cannot review their own file.
  const own = readyApplication(svc, c, "rev1", { verify: false });
  for (const key of ["transcript", "photo"]) svc.verifyDocument(own.id, key, { actorId: "admin1" });
  throws(() => svc.approveApplication(own.id, { actorId: "rev1" }), "SELF_REVIEW_FORBIDDEN");
  throws(() => svc.verifyDocument(own.id, "photo", { actorId: "rev1" }), "SELF_REVIEW_FORBIDDEN");
  assert.equal(svc.approveApplication(own.id, { actorId: "admin1" }).status, "offered");
});

test("applicant privacy: only owner and staff can read; only owner can act", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const app = readyApplication(svc, c, "a1");
  throws(() => svc.getApplication(app.id, { applicantId: "a2" }), "FORBIDDEN");
  throws(() => svc.getApplication(app.id, {}), "FORBIDDEN");
  assert.ok(svc.getApplication(app.id, { actorId: "rev1" }));
  throws(() => svc.withdrawApplication(app.id, { applicantId: "a2" }), "FORBIDDEN");
  throws(() => svc.uploadDocument(app.id, "extra_doc", { applicantId: "a2", fileRef: "f/x" }), "FORBIDDEN");
  throws(() => svc.listApplications(c.id, { actorId: "a1" }), "FORBIDDEN");
  // Extra documents are allowed but never satisfy a required slot.
  const extra = svc.uploadDocument(app.id, "extra_doc", { applicantId: "a1", fileRef: "f/x" });
  assert.equal(extra.required, false);
});

test("accept then enrol; enrolment without accepted offer is refused", () => {
  const { svc } = makeService();
  const c = openCycle(svc, { capacity: 1 });
  const a1 = readyApplication(svc, c, "a1");
  throws(() => svc.enrolApplication(a1.id, { applicantId: "a1" }), "INVALID_STATE");
  svc.approveApplication(a1.id, { actorId: "rev1" });
  throws(() => svc.enrolApplication(a1.id, { applicantId: "a1" }), "INVALID_STATE"); // offered != accepted
  svc.acceptOffer(a1.id, { applicantId: "a1" });
  assert.equal(svc.acceptOffer(a1.id, { applicantId: "a1" }).status, "accepted"); // idempotent
  const enrolled = svc.enrolApplication(a1.id, { applicantId: "a1" });
  assert.equal(enrolled.status, "enrolled");
  assert.ok(enrolled.enrolledAt);
  assert.equal(svc.getCycle(c.id).seats.enrolled, 1);
  throws(() => svc.withdrawApplication(a1.id, { applicantId: "a1" }), "INVALID_STATE");
  // Closing stops new applications but existing enrolment state stands;
  // archiving is allowed once nothing live remains besides enrolled.
  svc.closeCycle(c.id, { actorId: "admin1" });
  svc.archiveCycle(c.id, { actorId: "admin1" });
  assert.equal(svc.getApplication(a1.id, { applicantId: "a1" }).status, "enrolled");
});

test("closed cycle still reviews/offers existing applicants; archive blocked while live", () => {
  const { svc } = makeService();
  const c = openCycle(svc, { capacity: 1 });
  const a1 = readyApplication(svc, c, "a1");
  svc.closeCycle(c.id, { actorId: "admin1" });
  throws(() => svc.archiveCycle(c.id, { actorId: "admin1" }), "CYCLE_HAS_LIVE_APPLICATIONS");
  assert.equal(svc.approveApplication(a1.id, { actorId: "rev1" }).status, "offered");
  svc.acceptOffer(a1.id, { applicantId: "a1" });
  svc.enrolApplication(a1.id, { actorId: "admin1" });
  svc.archiveCycle(c.id, { actorId: "admin1" });
});

test("ranking/window freeze once applications are submitted", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  svc.updateCycle(c.id, { ranking: "merit" }, { actorId: "admin1" });
  svc.updateCycle(c.id, { ranking: "fifo", title: "Renamed" }, { actorId: "admin1" });
  readyApplication(svc, c, "a1");
  throws(() => svc.updateCycle(c.id, { ranking: "merit" }, { actorId: "admin1" }), "CYCLE_LOCKED");
  throws(() => svc.updateCycle(c.id, { capacity: 99 }, { actorId: "admin1" }), "VALIDATION_FAILED");
  assert.equal(svc.updateCycle(c.id, { title: "Still editable" }, { actorId: "admin1" }).title, "Still editable");
});

test("kill-switch: flags gate mutations, reads and expiry stay honest", () => {
  const { svc, advanceDays } = makeService();
  const c = openCycle(svc, { capacity: 1, offerValidityDays: 2 });
  const a1 = readyApplication(svc, c, "a1");
  const a2 = readyApplication(svc, c, "a2");
  svc.approveApplication(a1.id, { actorId: "rev1" });
  svc.approveApplication(a2.id, { actorId: "rev1" }); // waitlisted
  throws(() => svc.killSwitch.set("seats", false, { by: "ops" }), "REASON_REQUIRED");
  throws(() => svc.killSwitch.set("nope", false, { by: "ops", reason: "x" }), "UNKNOWN_FLAG");
  svc.killSwitch.set("seats", false, { by: "ops", reason: "seat audit" });
  advanceDays(3); // a1's offer expires; promotion is gated, seat stays empty
  assert.equal(svc.getApplication(a1.id, { applicantId: "a1" }).status, "expired");
  assert.equal(svc.getApplication(a2.id, { applicantId: "a2" }).status, "waitlisted");
  assert.equal(svc.getCycle(c.id).seats.available, 1);
  throws(() => svc.promoteWaitlist(c.id, { actorId: "admin1" }), "MODULE_DISABLED");
  throws(() => svc.setCapacity(c.id, 5, { actorId: "admin1" }), "MODULE_DISABLED");
  svc.killSwitch.set("seats", true, { by: "ops" });
  const promoted = svc.promoteWaitlist(c.id, { actorId: "admin1" });
  assert.deepEqual(promoted.promotedApplicationIds, [a2.id]);
  // Module off: mutations refused, reads fine.
  svc.killSwitch.set("module", false, { by: "ops", reason: "incident" });
  throws(() => svc.createApplication(c.id, { applicantId: "a9", fullName: "Z" }), "MODULE_DISABLED");
  throws(() => svc.acceptOffer(a2.id, { applicantId: "a2" }), "MODULE_DISABLED");
  assert.equal(svc.getApplication(a2.id, { applicantId: "a2" }).status, "offered");
  assert.equal(svc.summary(c.id).source, "recorded_applications_only");
  const snap = svc.killSwitch.snapshot();
  assert.equal(snap.history.length, 3);
  assert.equal(snap.flags.module, false);
});

test("summary counts recorded state only", () => {
  const { svc } = makeService();
  const c = openCycle(svc, { capacity: 1 });
  const a1 = readyApplication(svc, c, "a1");
  readyApplication(svc, c, "a2");
  svc.approveApplication(a1.id, { actorId: "rev1" });
  const s = svc.summary(c.id);
  assert.equal(s.applications, 2);
  assert.equal(s.byStatus.offered, 1);
  assert.equal(s.byStatus.submitted, 1);
  assert.equal(s.documentsByStatus.verified, 4);
  assert.equal(s.documentsByStatus.pending, 2); // optional recommendation x2
  assert.deepEqual(s.seats, { capacity: 1, allocated: 1, available: 0, offered: 1, accepted: 0, enrolled: 0, waitlisted: 0 });
  assert.ok(svc.listAudit().length > 0);
});
