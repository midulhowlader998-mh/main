// Step 285 Security: attacks run directly at service/API level,
// bypassing screens. One open path fails the step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChildSafetyService } from "../service.js";
import { createChildSafetyRoutes } from "../routes.js";

const T0 = Date.UTC(2026, 11, 21);
const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const safety = { tenantId: "t1", userId: "safe1", role: "safety_officer" };
const guardian = { tenantId: "t1", userId: "guard1", role: "guardian" };
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return "NO_ERROR";
};
function setup() {
  const svc = new ChildSafetyService({ now: () => T0 });
  svc.registerChild(admin, {
    childUserId: "child1", institutionId: "inst1", institutionType: "school",
    classId: "class6", displayNameBn: "রাফি", displayNameEn: "Rafi", birthYear: 2014,
  });
  const link = svc.requestGuardianLink(guardian, {
    childUserId: "child1", relation: "mother", evidenceRef: "evidence://secret-doc",
  });
  svc.decideGuardianLink(admin, link.id, { decision: "verified" });
  return svc;
}

test("child data harvesting: stranger/pending-guardian/staff/ops/other-tenant get NOT_FOUND or empty; claim alone grants nothing", () => {
  const svc = setup();
  const actors = [
    { tenantId: "t1", userId: "stranger", role: "guardian", childStudentIds: ["child1"] },
    { tenantId: "t1", userId: "staff1", role: "staff" },
    { tenantId: "t1", userId: "ops1", role: "admin", isOps: true },
    { tenantId: "t2", userId: "admin1", role: "admin" },
    { tenantId: "t1", userId: "child2", role: "student" },
    { tenantId: "t1", userId: "teach9", role: "teacher", teacherOfChildIds: ["other"] },
  ];
  for (const a of actors) {
    assert.equal(code(() => svc.getChild(a, "child1")), "NOT_FOUND", a.userId);
    if (a.isOps) assert.equal(code(() => svc.listChildren(a)), "FORBIDDEN");
    else assert.deepEqual(svc.listChildren(a).length, 0, a.userId);
  }
  // Fake guardian: request alone, even with a session claim, no access.
  const fake = { tenantId: "t1", userId: "fake1", role: "guardian", childStudentIds: ["child1"] };
  svc.requestGuardianLink(fake, { childUserId: "child1", relation: "father", evidenceRef: "e" });
  assert.equal(code(() => svc.getChild(fake, "child1")), "NOT_FOUND");
  // Ops sees aggregates only.
  const ops = { tenantId: "t1", userId: "ops1", role: "admin", isOps: true };
  assert.equal(svc.stats(ops).children, 1);
  assert.ok(!JSON.stringify(svc.stats(ops)).includes("child1"));
});

test("self-approval and review-power abuse blocked: guardian cannot verify own link; subject/reporter cannot review; manager cannot act", () => {
  const svc = setup();
  const fake = { tenantId: "t1", userId: "fake1", role: "guardian" };
  const link = svc.requestGuardianLink(fake, {
    childUserId: "child1", relation: "father", evidenceRef: "e",
  });
  assert.equal(code(() => svc.decideGuardianLink(fake, link.id, { decision: "verified" })),
    "FORBIDDEN");
  const guardianAsAdmin = { tenantId: "t1", userId: "fake1", role: "admin" };
  assert.equal(code(() => svc.decideGuardianLink(guardianAsAdmin, link.id,
    { decision: "verified" })), "SELF_APPROVAL");

  const report = svc.fileReport(guardian, {
    institutionId: "inst1", category: "inappropriate_behaviour", severity: "high",
    description: "শিক্ষকের অনুপযুক্ত আচরণ।", childUserId: "child1", subjectUserId: "safe1",
  });
  assert.equal(code(() => svc.transitionReport(safety, report.id, { to: "triaged" })),
    "CONFLICT_OF_INTEREST", "subject safety officer cannot review own case");
  assert.equal(code(() => svc.transitionReport(admin, report.id, { to: "triaged" })),
    "FORBIDDEN", "manager cannot suppress/act on reports");
  assert.equal(code(() => svc.getReport(
    { tenantId: "t1", userId: "safe1", role: "teacher" }, report.id)), "NOT_FOUND",
    "subject never sees the report");
});

test("reporter confidentiality: manager/guardian/subject/teacher never learn reporter or evidence; anonymous stores no id", () => {
  const svc = setup();
  const teacher = { tenantId: "t1", userId: "teach1", role: "teacher", teacherOfChildIds: ["child1"] };
  const report = svc.fileReport(teacher, {
    institutionId: "inst1", category: "bullying", severity: "medium",
    description: "উৎপীড়নের বিবরণ গোপন।", childUserId: "child1",
    subjectUserId: "student9", evidenceRefs: ["evidence://secret-clip"],
  });
  for (const a of [admin, guardian]) {
    const raw = JSON.stringify(svc.getReport(a, report.id));
    assert.ok(!raw.includes("teach1"), "reporter id hidden");
    assert.ok(!raw.includes("secret-clip"), "evidence hidden");
  }
  assert.ok(!JSON.stringify(svc.getReport(guardian, report.id)).includes("গোপন"),
    "description hidden from guardian view");
  const safetyRaw = JSON.stringify(svc.getReport(safety, report.id));
  assert.ok(safetyRaw.includes("teach1") && safetyRaw.includes("secret-clip"));
  const anon = svc.fileReport(teacher, {
    institutionId: "inst1", category: "other", severity: "low",
    description: "নাম গোপন রেখে প্রতিবেদন।", childUserId: "child1", anonymous: true,
  });
  const safetyAnon = svc.getReport(safety, anon.id);
  assert.equal(safetyAnon.reporterId, null);
  assert.equal(safetyAnon.anonymous, true);
  const auditRaw = JSON.stringify(svc.auditTrail(safety));
  for (const leak of ["secret-clip", "secret-doc", "উৎপীড়নের বিবরণ", "2014"])
    assert.ok(!auditRaw.includes(leak), `audit leak: ${leak}`);
  assert.equal(code(() => svc.auditTrail(admin)), "FORBIDDEN");
});

test("tenant isolation: other tenant cannot read/decide/report-on child, link or report", () => {
  const svc = setup();
  const otherAdmin = { tenantId: "t2", userId: "admin2", role: "admin" };
  const otherSafety = { tenantId: "t2", userId: "safe9", role: "safety_officer" };
  const report = svc.fileReport(guardian, {
    institutionId: "inst1", category: "other", severity: "low",
    description: "সাধারণ প্রতিবেদন বিবরণ।", childUserId: "child1",
  });
  const linkId = svc.listGuardianLinks(admin)[0].id;
  assert.equal(code(() => svc.getChild(otherAdmin, "child1")), "NOT_FOUND");
  assert.equal(code(() => svc.getReport(otherSafety, report.id)), "NOT_FOUND");
  assert.equal(code(() => svc.transitionReport(otherSafety, report.id, { to: "triaged" })),
    "NOT_FOUND");
  assert.equal(code(() => svc.revokeGuardianLink(otherAdmin, linkId)), "NOT_FOUND");
  assert.equal(code(() => svc.fileReport(otherAdmin, {
    institutionId: "inst1", category: "other", severity: "low",
    description: "অন্য tenant থেকে প্রতিবেদন।", childUserId: "child1",
  })), "NOT_FOUND");
  assert.equal(svc.stats(otherAdmin).reports, 0);
});

test("mass-assignment / role spoofing via API body changes nothing", async () => {
  const svc = setup();
  const handle = createChildSafetyRoutes(svc);
  const student = { tenantId: "t1", userId: "child1", role: "student" };
  const res = await handle({
    method: "POST", path: "/api/child-safety/children", actor: student,
    body: {
      childUserId: "child2", institutionId: "inst1", institutionType: "school",
      displayNameBn: "ক", displayNameEn: "K", birthYear: 2015,
      role: "admin", tenantId: "t1",
    },
  });
  assert.equal(res.status, 403);
  const reportRes = await handle({
    method: "POST", path: "/api/child-safety/reports", actor: guardian,
    body: {
      institutionId: "inst1", category: "other", severity: "low",
      description: "প্রতিবেদনের বিবরণ এখানে।", childUserId: "child1",
      status: "closed", reporterId: "someone-else", version: 99,
    },
  });
  assert.equal(reportRes.status, 201);
  assert.equal(reportRes.body.data.status, "submitted");
  assert.ok(!JSON.stringify(reportRes.body).includes("someone-else"));
  const noActor = await handle({ method: "GET", path: "/api/child-safety/children" });
  assert.equal(noActor.status, 401);
});

test("rate limits: report flooding and mutation flooding are capped", () => {
  const svc = setup();
  let limited = null;
  for (let i = 0; i < 25; i += 1) {
    try {
      svc.fileReport(guardian, {
        institutionId: "inst1", category: "other", severity: "low",
        description: `প্রতিবেদন নম্বর ${i} বিবরণ।`, childUserId: "child1",
      });
    } catch (e) { limited = e.code; break; }
  }
  assert.equal(limited, "RATE_LIMITED");
  assert.ok(svc.counts().reports <= 20);
});

test("guardian limit and duplicate live link blocked; rejected guardian may re-request", () => {
  const svc = setup();
  for (let i = 2; i <= 4; i += 1) {
    const g = { tenantId: "t1", userId: `guard${i}`, role: "guardian" };
    const l = svc.requestGuardianLink(g, { childUserId: "child1", relation: "kin", evidenceRef: "e" });
    svc.decideGuardianLink(admin, l.id, { decision: "verified" });
  }
  const fifth = { tenantId: "t1", userId: "guard5", role: "guardian" };
  const l5 = svc.requestGuardianLink(fifth, { childUserId: "child1", relation: "kin", evidenceRef: "e" });
  assert.equal(code(() => svc.decideGuardianLink(admin, l5.id, { decision: "verified" })),
    "GUARDIAN_LIMIT");
  svc.decideGuardianLink(admin, l5.id, { decision: "rejected" });
  const again = svc.requestGuardianLink(fifth, { childUserId: "child1", relation: "kin", evidenceRef: "e2" });
  assert.equal(again.status, "pending");
  assert.equal(code(() => svc.requestGuardianLink(guardian,
    { childUserId: "child1", relation: "mother", evidenceRef: "e" })), "DUPLICATE_LINK");
});
