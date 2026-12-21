// Step 220 Security: attacker-eye checks, direct service/API level,
// screen bypassed. Child-data limits are the centre of this topic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SectionService } from "../service.js";
import { createSectionRoutes } from "../routes.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const admin2 = { accountId: "admin-2", tenantId: "t2", role: "admin" };
const staff = { accountId: "staff-1", tenantId: "t1", role: "staff" };
const ops = { accountId: "ops-1", tenantId: "t1", role: "admin",
  isOps: true };
const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  classId: "class-6", code: "a", nameBn: "শাখা ক", nameEn: "Section A" };
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

function seeded() {
  const s = new SectionService();
  const a = s.createSection(base);
  const b = s.createSection({ ...base, code: "b", nameBn: "শাখা খ",
    nameEn: "Section B" });
  const m = s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  return { s, a, b, m };
}

test("220: cross-tenant read/write/move/audit are all NOT_FOUND", () => {
  const { s, a, b, m } = seeded();
  throws(() => s.getSection({ tenantId: "t2", actor: admin2,
    sectionId: a.id }), "NOT_FOUND");
  // Claiming the victim tenant with a t2 session is still not found.
  throws(() => s.getSection({ tenantId: "t1", actor: admin2,
    sectionId: a.id }), "NOT_FOUND");
  throws(() => s.updateSection({ tenantId: "t2", actor: admin2,
    sectionId: a.id, nameBn: "হ্যাক" }), "NOT_FOUND");
  throws(() => s.deactivateSection({ tenantId: "t2", actor: admin2,
    sectionId: a.id, acknowledgeMembers: true }), "NOT_FOUND");
  throws(() => s.addMember({ tenantId: "t2", actor: admin2,
    sectionId: a.id, accountId: "student-9" }), "NOT_FOUND");
  throws(() => s.moveMember({ tenantId: "t2", actor: admin2,
    sectionId: a.id, membershipId: m.id, targetSectionId: b.id,
    reason: "চুরি" }), "NOT_FOUND");
  throws(() => s.auditForSection({ tenantId: "t2", actor: admin2,
    sectionId: a.id }), "NOT_FOUND");
  assert.equal(s.listSections({ tenantId: "t2", actor: admin2,
    classId: "class-6" }).total, 0);
  // Victim data untouched.
  assert.equal(s.getSection({ tenantId: "t1", actor: admin,
    sectionId: a.id }).activeMembers, 1);
});

test("220: non-manager roles cannot mutate; no actor is 401", () => {
  const { s, a, b, m } = seeded();
  for (const role of ["teacher", "student", "guardian", "staff",
    "viewer"]) {
    const actor = { accountId: `${role}-1`, tenantId: "t1", role,
      childIds: ["student-1"] };
    throws(() => s.createSection({ ...base, actor, code: "z",
      nameBn: "অন্য", nameEn: "Other" }), "FORBIDDEN");
    throws(() => s.updateSection({ tenantId: "t1", actor,
      sectionId: a.id, nameBn: "হ্যাক" }), "FORBIDDEN");
    throws(() => s.addMember({ tenantId: "t1", actor, sectionId: a.id,
      accountId: "student-9" }), "FORBIDDEN");
    throws(() => s.moveMember({ tenantId: "t1", actor, sectionId: a.id,
      membershipId: m.id, targetSectionId: b.id, reason: "জোর" }),
      "FORBIDDEN");
    throws(() => s.assignTeacher({ tenantId: "t1", actor,
      sectionId: a.id, accountId: "teacher-9" }), "FORBIDDEN");
    throws(() => s.allocateStudents({ tenantId: "t1", actor,
      classId: "class-6", studentIds: ["student-9"] }), "FORBIDDEN");
  }
  throws(() => s.createSection({ ...base, actor: null }),
    "UNAUTHENTICATED");
  throws(() => s.getSection({ tenantId: "t1", actor: null,
    sectionId: a.id }), "UNAUTHENTICATED");
});

test("220: child-data limit — member list is managers + own teacher", () => {
  const { s, a } = seeded();
  s.assignTeacher({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "teacher-1" });
  const own = { accountId: "teacher-1", tenantId: "t1", role: "teacher" };
  const other = { accountId: "teacher-2", tenantId: "t1",
    role: "teacher" };
  assert.equal(s.listMembers({ tenantId: "t1", actor: own,
    sectionId: a.id }).length, 1);
  throws(() => s.listMembers({ tenantId: "t1", actor: other,
    sectionId: a.id }), "NOT_FOUND"); // section itself invisible
  // Staff and ops see metadata, never the child list.
  assert.equal(s.getSection({ tenantId: "t1", actor: staff,
    sectionId: a.id }).activeMembers, 1);
  throws(() => s.listMembers({ tenantId: "t1", actor: staff,
    sectionId: a.id }), "FORBIDDEN");
  throws(() => s.listMembers({ tenantId: "t1", actor: ops,
    sectionId: a.id }), "FORBIDDEN");
  // Guardian with a forged childIds payload field gains nothing:
  // childIds only ever comes from the host session actor.
  const forged = { accountId: "guardian-9", tenantId: "t1",
    role: "guardian", childIds: [] };
  throws(() => s.getSection({ tenantId: "t1", actor: forged,
    sectionId: a.id }), "NOT_FOUND");
});

test("220: teacher role cannot be abused across sections", () => {
  const { s, a, b } = seeded();
  s.assignTeacher({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "teacher-1" });
  const teacher = { accountId: "teacher-1", tenantId: "t1",
    role: "teacher" };
  throws(() => s.getSection({ tenantId: "t1", actor: teacher,
    sectionId: b.id }), "NOT_FOUND");
  throws(() => s.listTeachers({ tenantId: "t1", actor: teacher,
    sectionId: b.id }), "NOT_FOUND");
  // Ended teacher assignment loses visibility immediately.
  const row = s.listTeachers({ tenantId: "t1", actor: admin,
    sectionId: a.id })[0];
  s.endTeacher({ tenantId: "t1", actor: admin, sectionId: a.id,
    teacherId: row.id });
  throws(() => s.getSection({ tenantId: "t1", actor: teacher,
    sectionId: a.id }), "NOT_FOUND");
});

test("220: mass-assignment and role forgery via API body fail", async () => {
  const s = new SectionService();
  const handle = createSectionRoutes(s);
  const student = { accountId: "student-1", tenantId: "t1",
    role: "student" };
  const forged = await handle({ method: "POST",
    path: "/api/academic/sections", actor: student, tenantId: "t1",
    body: { institutionId: "inst-1", classId: "class-6", code: "a",
      nameBn: "শাখা ক", nameEn: "Section A", role: "admin",
      isOps: true, tenantId: "t1" } });
  assert.equal(forged.status, 403);
  const ok = await handle({ method: "POST",
    path: "/api/academic/sections", actor: admin, tenantId: "t1",
    body: { institutionId: "inst-1", classId: "class-6", code: "a",
      nameBn: "শাখা ক", nameEn: "Section A", status: "inactive",
      version: 99, ordinal: 42, createdBy: "evil",
      childIds: ["student-1"] } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.status, "active");
  assert.equal(ok.body.data.version, 1);
  assert.equal(ok.body.data.ordinal, 1);
  assert.equal(ok.body.data.createdBy, "admin-1");
  assert.equal(ok.body.data.childIds, undefined);
});

test("220: code guessing finds nothing; search input is literal", async () => {
  const { s, a } = seeded();
  const handle = createSectionRoutes(s);
  const byCode = await handle({ method: "GET",
    path: "/api/academic/sections/a", actor: admin, tenantId: "t1" });
  assert.equal(byCode.status, 404); // no lookup-by-code endpoint
  assert.match(a.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  for (const q of ["%", "_", "' OR 1=1 --", ".*"])
    assert.equal(s.listSections({ tenantId: "t1", actor: admin,
      classId: "class-6", query: q }).total, 0);
});

test("220: ops reads metadata/audit, never mutates", () => {
  const { s, a } = seeded();
  assert.equal(s.getSection({ tenantId: "t1", actor: ops,
    sectionId: a.id }).code, "a");
  assert.ok(s.auditForSection({ tenantId: "t1", actor: ops,
    sectionId: a.id }).length >= 2);
  throws(() => s.createSection({ ...base, actor: ops, code: "z",
    nameBn: "অন্য", nameEn: "Other" }), "FORBIDDEN");
  throws(() => s.deactivateSection({ tenantId: "t1", actor: ops,
    sectionId: a.id, acknowledgeMembers: true }), "FORBIDDEN");
});

test("220: audit records who/what; keys and secrets never leak", () => {
  const s = new SectionService();
  const a = s.createSection({ ...base, idempotencyKey: "secret-key-1" });
  s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  const audit = s.auditForSection({ tenantId: "t1", actor: admin,
    sectionId: a.id });
  assert.deepEqual(audit.map((x) => x.action),
    ["section.create", "section.member.add"]);
  assert.ok(audit.every((x) => x.actorId === "admin-1"));
  assert.doesNotMatch(JSON.stringify(audit), /secret-key-1/);
  assert.equal(audit[1].detail.guardianNotice, "pending_host_delivery");
  // Audit read is managers/ops only.
  const teacher = { accountId: "teacher-1", tenantId: "t1",
    role: "teacher" };
  throws(() => s.auditForSection({ tenantId: "t1", actor: teacher,
    sectionId: a.id }), "FORBIDDEN");
});

test("220: ending another section's member/teacher is NOT_FOUND", () => {
  const { s, a, b, m } = seeded();
  throws(() => s.endMember({ tenantId: "t1", actor: admin,
    sectionId: b.id, membershipId: m.id, reason: "ভুল" }), "NOT_FOUND");
  const t = s.assignTeacher({ tenantId: "t1", actor: admin,
    sectionId: a.id, accountId: "teacher-1" });
  throws(() => s.endTeacher({ tenantId: "t1", actor: admin,
    sectionId: b.id, teacherId: t.id }), "NOT_FOUND");
  assert.equal(s.listMembers({ tenantId: "t1", actor: admin,
    sectionId: a.id }).length, 1);
  assert.equal(s.listTeachers({ tenantId: "t1", actor: admin,
    sectionId: a.id }).length, 1);
});

test("220: mutation rate limit per actor, window recovers", () => {
  let now = new Date("2026-12-21T00:00:00Z");
  const s = new SectionService({ now: () => now });
  for (let i = 0; i < 120; i += 1)
    s.createSection({ ...base, classId: `class-${i}` });
  throws(() => s.createSection({ ...base, classId: "class-x" }),
    "RATE_LIMITED");
  now = new Date(now.getTime() + 61_000);
  assert.equal(s.createSection({ ...base, classId: "class-x" }).code, "a");
});
