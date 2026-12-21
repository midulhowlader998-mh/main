// Steps 281-284 QA: architect rules, core flow, screen/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChildSafetyService } from "../service.js";
import { createChildSafetyRoutes } from "../routes.js";

const T0 = Date.UTC(2026, 11, 21);
const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const safety = { tenantId: "t1", userId: "safe1", role: "safety_officer" };
const safety2 = { tenantId: "t1", userId: "safe2", role: "safety_officer" };
const guardian = { tenantId: "t1", userId: "guard1", role: "guardian" };
const childActor = { tenantId: "t1", userId: "child1", role: "student" };
const teacher = { tenantId: "t1", userId: "teach1", role: "teacher", teacherOfChildIds: ["child1"] };

function setup(opts = {}) {
  const svc = new ChildSafetyService({ now: () => T0, ...opts });
  svc.registerChild(admin, {
    childUserId: "child1", institutionId: "inst1", institutionType: "school",
    classId: "class6", displayNameBn: "রাফি <b>", displayNameEn: "Rafi", birthYear: 2014,
  });
  return svc;
}
function verifiedGuardian(svc) {
  const link = svc.requestGuardianLink(guardian, {
    childUserId: "child1", relation: "mother", evidenceRef: "evidence://doc1",
  });
  svc.decideGuardianLink(admin, link.id, { decision: "verified" });
  return link;
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return "NO_ERROR";
};

test("282 core flow: register -> pending link grants nothing -> verified guardian -> report -> action -> closed, counts match", () => {
  const svc = setup();
  const link = svc.requestGuardianLink(guardian, {
    childUserId: "child1", relation: "mother", evidenceRef: "evidence://doc1",
  });
  assert.equal(link.status, "pending");
  assert.equal(code(() => svc.getChild(guardian, "child1")), "NOT_FOUND");
  svc.decideGuardianLink(safety, link.id, { decision: "verified" });
  const view = svc.getChild(guardian, "child1");
  assert.equal(view.ageBand, "under_13");
  assert.equal(view.verifiedGuardianCount, 1);
  assert.ok(!JSON.stringify(view).includes("2014"), "birth year never serialised");
  assert.ok(!JSON.stringify(view).includes("evidence://"), "evidence ref hidden from guardian");

  const report = svc.fileReport(teacher, {
    institutionId: "inst1", category: "bullying", severity: "medium",
    description: "বারবার উৎপীড়নের ঘটনা দেখা গেছে।", childUserId: "child1",
    subjectUserId: "student9", evidenceRefs: ["evidence://clip1"],
  });
  assert.equal(report.status, "submitted");
  svc.transitionReport(safety, report.id, { to: "triaged" });
  svc.transitionReport(safety, report.id, { to: "investigating" });
  const action = svc.recordAction(safety, report.id, {
    type: "guardian_notification", note: "অভিভাবককে জানানো হবে।",
  });
  assert.equal(action.effect, "recorded");
  svc.transitionReport(safety, report.id, { to: "action_taken" });
  svc.transitionReport(safety, report.id, { to: "closed" });
  const guardianReport = svc.getReport(guardian, report.id);
  assert.equal(guardianReport.status, "closed");
  assert.deepEqual(guardianReport.actionTypes, ["guardian_notification"]);
  assert.ok(!JSON.stringify(guardianReport).includes("teach1"), "reporter hidden");
  assert.ok(!JSON.stringify(guardianReport).includes("evidence://"));
  const notes = svc.listNotifications(guardian);
  assert.ok(notes.length >= 2 && notes.every((n) => n.status === "pending_provider"),
    "notification is an honest pending intent, never claimed sent");
  assert.deepEqual(svc.counts(), {
    children: 1, guardianLinks: 1, reports: 1, actions: 1,
    notifications: notes.length, audit: svc.counts().audit,
  });
  const stats = svc.stats(admin);
  assert.equal(stats.reportsByStatus.closed, 1);
  assert.equal(stats.verifiedGuardianLinks, 1);
});

test("282 contact rules: teacher institution channel allowed, private direct denied for every adult, verified guardian channel allowed", () => {
  const svc = setup();
  verifiedGuardian(svc);
  assert.equal(svc.authorizeContact(teacher,
    { childUserId: "child1", channel: "institution_channel" }).allowed, true);
  assert.equal(svc.authorizeContact(teacher,
    { childUserId: "child1", channel: "guardian_copied_message" }).allowed, true);
  for (const adult of [teacher, admin, safety, guardian]) {
    const d = svc.authorizeContact(adult,
      { childUserId: "child1", channel: "private_direct_message" });
    assert.equal(d.allowed, false);
    assert.equal(d.code, "PRIVATE_CONTACT_FORBIDDEN");
  }
  assert.equal(svc.authorizeContact(guardian,
    { childUserId: "child1", channel: "guardian_channel" }).allowed, true);
  const stranger = { tenantId: "t1", userId: "adult9", role: "teacher", teacherOfChildIds: [] };
  assert.equal(svc.authorizeContact(stranger,
    { childUserId: "child1", channel: "institution_channel" }).allowed, false);
  assert.equal(svc.stats(admin).deniedContactAttempts, 5, "denied attempts audited");
});

test("283 API/screen: whitelist drops location/photo/role, bn+en screens escaped, honest empty, no DELETE", async () => {
  const svc = new ChildSafetyService({ now: () => T0 });
  const handle = createChildSafetyRoutes(svc);
  const created = await handle({
    method: "POST", path: "/api/child-safety/children", actor: admin,
    body: {
      childUserId: "child1", institutionId: "inst1", institutionType: "madrasa",
      displayNameBn: "রাফি <script>", displayNameEn: "Rafi", birthYear: 2014,
      location: "23.7,90.4", photoUrl: "x.jpg", dateOfBirth: "2014-01-01",
      role: "owner", tenantId: "other", status: "adult",
    },
  });
  assert.equal(created.status, 201);
  const raw = JSON.stringify(created.body);
  for (const leak of ["23.7", "photoUrl", "2014-01-01", "\"birthYear\""])
    assert.ok(!raw.includes(leak), `dropped: ${leak}`);
  assert.equal(created.body.data.status, "child");
  const bn = await handle({
    method: "GET", path: "/api/child-safety/children", actor: admin,
    query: { format: "screen", locale: "bn" },
  });
  assert.ok(bn.body.html.includes("১৩ বছরের নিচে") && bn.body.html.includes("44px"));
  assert.ok(bn.body.html.includes("&lt;script&gt;") && !bn.body.html.includes("<script>"));
  const en = await handle({
    method: "GET", path: "/api/child-safety/reports", actor: safety,
    query: { format: "screen", locale: "en" },
  });
  assert.ok(en.body.html.includes("No reports are waiting"));
  const form = await handle({
    method: "GET", path: "/api/child-safety/report-form/screen", actor: childActor,
    query: { locale: "bn" },
  });
  assert.ok(form.body.html.includes("প্রমাণ না থাকলেও"));
  const del = await handle({
    method: "DELETE", path: "/api/child-safety/reports/abc", actor: admin,
  });
  assert.equal(del.status, 405, "reports cannot be deleted/suppressed");
  const unknown = await handle({
    method: "GET", path: "/api/child-safety/children/nope", actor: admin,
  });
  assert.equal(unknown.status, 404);
});

test("284 edges: severity floor, serious report without evidence accepted, duplicate incident linked not rejected", () => {
  const svc = setup();
  const r1 = svc.fileReport(childActor, {
    institutionId: "inst1", category: "grooming_concern", severity: "low",
    description: "অপরিচিত প্রাপ্তবয়স্ক গোপনে যোগাযোগ চাইছে।",
    childUserId: "child1", incidentKey: "incident-1",
  });
  assert.equal(r1.severity, "critical", "understated severity raised to floor");
  assert.equal(r1.evidenceMissing, true, "accepted without evidence, honestly flagged");
  const r2 = svc.fileReport(teacher, {
    institutionId: "inst1", category: "grooming_concern", severity: "high",
    description: "একই ঘটনার আরেকটি প্রতিবেদন।", childUserId: "child1",
    incidentKey: "incident-1",
  });
  assert.equal(svc.getReport(safety, r1.id).relatedReportCount, 1);
  assert.equal(svc.listReports(safety)[0].severity, "critical", "urgent first");
  assert.equal(r2.severity, "critical");
});

test("284 edges: idempotent report/link, version conflict, invalid transition, dismissal needs reason + second reviewer", () => {
  const svc = setup();
  const link = svc.requestGuardianLink(guardian, {
    childUserId: "child1", relation: "mother", evidenceRef: "e1", idempotencyKey: "k1",
  });
  const dup = svc.requestGuardianLink(guardian, {
    childUserId: "child1", relation: "mother", evidenceRef: "e1", idempotencyKey: "k1",
  });
  assert.equal(dup.duplicate, true);
  assert.equal(svc.counts().guardianLinks, 1);
  assert.equal(code(() => svc.requestGuardianLink(guardian, {
    childUserId: "child1", relation: "father", evidenceRef: "e2", idempotencyKey: "k1",
  })), "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => svc.decideGuardianLink(admin, link.id,
    { decision: "verified", expectedVersion: 99 })), "VERSION_CONFLICT");

  const report = svc.fileReport(teacher, {
    institutionId: "inst1", category: "inappropriate_behaviour", severity: "low",
    description: "অনুপযুক্ত আচরণের অভিযোগ।", childUserId: "child1",
  });
  assert.equal(report.severity, "high");
  assert.equal(code(() => svc.transitionReport(safety, report.id, { to: "closed" })),
    "INVALID_TRANSITION");
  assert.equal(code(() => svc.transitionReport(safety, report.id, { to: "dismissed" })),
    "REASON_REQUIRED");
  assert.equal(code(() => svc.transitionReport(safety, report.id,
    { to: "dismissed", reason: "প্রমাণ মেলেনি।" })), "SECOND_REVIEWER_REQUIRED");
  assert.equal(code(() => svc.transitionReport(safety, report.id,
    { to: "dismissed", reason: "প্রমাণ মেলেনি।", confirmedBy: "safe1" })),
    "SECOND_REVIEWER_REQUIRED");
  const dismissed = svc.transitionReport(safety, report.id,
    { to: "dismissed", reason: "প্রমাণ মেলেনি।", confirmedBy: "safe2" });
  assert.equal(dismissed.outcome, "unfounded");
  // Reporter can appeal a dismissal; queue reopens.
  const appealed = svc.transitionReport(teacher, report.id,
    { to: "appealed", reason: "নতুন তথ্য আছে।" });
  assert.equal(appealed.status, "appealed");
  svc.transitionReport(safety2, report.id, { to: "investigating" });
});

test("284 edges: guardian change (revoke + new), adult transition expires links and guardian access ends", () => {
  let now = Date.UTC(2025, 0, 1);
  const svc = new ChildSafetyService({ now: () => now });
  svc.registerChild(admin, {
    childUserId: "child1", institutionId: "inst1", institutionType: "coaching",
    displayNameBn: "সারা", displayNameEn: "Sara", birthYear: 2008,
  });
  const link = verifiedGuardian(svc);
  assert.ok(svc.getChild(guardian, "child1"));
  assert.equal(code(() => svc.transitionToAdult(admin, "child1")), "NOT_ADULT_YET");
  svc.revokeGuardianLink(guardian, link.id);
  assert.equal(code(() => svc.getChild(guardian, "child1")), "NOT_FOUND");
  const link2 = svc.requestGuardianLink(guardian, {
    childUserId: "child1", relation: "mother", evidenceRef: "e-new",
  });
  svc.decideGuardianLink(admin, link2.id, { decision: "verified" });
  now = Date.UTC(2026, 6, 1); // age 18 by birth year
  assert.equal(code(() => svc.getChild(guardian, "child1")), "NOT_FOUND",
    "guardian access ends at 18 even before transition is recorded");
  const adult = svc.transitionToAdult(admin, "child1");
  assert.equal(adult.status, "adult");
  assert.equal(svc.listGuardianLinks(admin)[1].status, "expired_adult");
});

test("284 edges: audit-sink failure rolls back; invalid child age/type writes nothing", () => {
  const failing = new ChildSafetyService({
    now: () => T0, auditSink: () => { throw new Error("down"); },
  });
  assert.equal(code(() => failing.registerChild(admin, {
    childUserId: "c1", institutionId: "i1", institutionType: "school",
    displayNameBn: "ক", displayNameEn: "K", birthYear: 2014,
  })), "AUDIT_UNAVAILABLE");
  assert.equal(failing.counts().children, 0);
  const svc2 = new ChildSafetyService({ now: () => T0 });
  assert.equal(code(() => svc2.registerChild(admin, {
    childUserId: "c1", institutionId: "i1", institutionType: "school",
    displayNameBn: "ক", displayNameEn: "K", birthYear: 2005,
  })), "NOT_A_CHILD");
  assert.equal(code(() => svc2.registerChild(admin, {
    childUserId: "c1", institutionId: "i1", institutionType: "spaceship",
    displayNameBn: "ক", displayNameEn: "K", birthYear: 2014,
  })), "VALIDATION");
  assert.equal(svc2.counts().children, 0);
});
