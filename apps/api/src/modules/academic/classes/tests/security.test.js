// Step 215 Security: attacks run directly at service/API level,
// bypassing any screen hiding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ClassService } from "../service.js";
import { createClassRoutes } from "../routes.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  institutionType: "school", academicYear: 2026, code: "class-6",
  nameBn: "ষষ্ঠ শ্রেণি", nameEn: "Class 6" };
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

test("215: cross-tenant read/write/member/audit are all NOT_FOUND", () => {
  const s = new ClassService();
  const c = s.createClass(base);
  const foreign = { accountId: "admin-2", tenantId: "t2", role: "admin" };
  throws(() => s.getClass({ tenantId: "t2", actor: foreign, classId: c.id }),
    "NOT_FOUND");
  // Even claiming the victim tenant with a foreign session fails.
  throws(() => s.getClass({ tenantId: "t1", actor: foreign, classId: c.id }),
    "NOT_FOUND");
  throws(() => s.updateClass({ tenantId: "t2", actor: foreign,
    classId: c.id, nameEn: "Hacked" }), "NOT_FOUND");
  throws(() => s.deactivateClass({ tenantId: "t2", actor: foreign,
    classId: c.id, acknowledgeMembers: true }), "NOT_FOUND");
  throws(() => s.addMember({ tenantId: "t2", actor: foreign, classId: c.id,
    accountId: "student-x", role: "student" }), "NOT_FOUND");
  throws(() => s.auditForClass({ tenantId: "t2", actor: foreign,
    classId: c.id }), "NOT_FOUND");
  const list = s.listClasses({ tenantId: "t2", actor: foreign,
    institutionId: "inst-1" });
  assert.equal(list.total, 0);
  assert.equal(s.getClass({ tenantId: "t1", actor: admin, classId: c.id })
    .nameEn, "Class 6");
});

test("215: role without manage permission cannot create/change/delete", async () => {
  const s = new ClassService();
  const c = s.createClass(base);
  for (const role of ["teacher", "student", "guardian", "staff", "viewer"]) {
    const actor = { accountId: `${role}-1`, tenantId: "t1", role };
    throws(() => s.createClass({ ...base, actor, code: `c-${role}`,
      nameBn: `নাম ${role}`, nameEn: `Name ${role}` }), "FORBIDDEN");
    throws(() => s.updateClass({ tenantId: "t1", actor, classId: c.id,
      nameEn: "X" }), "FORBIDDEN");
    throws(() => s.deactivateClass({ tenantId: "t1", actor, classId: c.id,
      acknowledgeMembers: true }), "FORBIDDEN");
    throws(() => s.addMember({ tenantId: "t1", actor, classId: c.id,
      accountId: "student-9", role: "student" }), "FORBIDDEN");
  }
  // No actor at all.
  throws(() => s.createClass({ ...base, actor: null, code: "c-none",
    nameBn: "নেই", nameEn: "None" }), "UNAUTHENTICATED");
  const handle = createClassRoutes(s);
  const res = await handle({ method: "POST", path: "/api/academic/classes",
    actor: null, tenantId: "t1", body: { ...base } });
  assert.equal(res.status, 401);
});

test("215: body role/tenant/status injection is dropped at the API", async () => {
  const s = new ClassService();
  const handle = createClassRoutes(s);
  const student = { accountId: "student-1", tenantId: "t1", role: "student" };
  const res = await handle({ method: "POST", path: "/api/academic/classes",
    actor: student, tenantId: "t1",
    body: { ...base, role: "admin", tenantId: "t1", isOps: true } });
  assert.equal(res.status, 403);
  const ok = await handle({ method: "POST", path: "/api/academic/classes",
    actor: admin, tenantId: "t1",
    body: { ...base, status: "inactive", version: 99, ordinal: 99,
      createdBy: "someone-else" } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.status, "active");
  assert.equal(ok.body.data.version, 1);
  assert.equal(ok.body.data.ordinal, 1);
  assert.equal(ok.body.data.createdBy, "admin-1");
});

test("215: ops can read for support but can never mutate", () => {
  const s = new ClassService();
  const c = s.createClass(base);
  const ops = { accountId: "ops-1", tenantId: "t1", role: "admin",
    isOps: true };
  assert.equal(s.getClass({ tenantId: "t1", actor: ops, classId: c.id }).id,
    c.id);
  throws(() => s.createClass({ ...base, actor: ops, code: "c-ops",
    nameBn: "অপস", nameEn: "Ops" }), "FORBIDDEN");
  throws(() => s.deactivateClass({ tenantId: "t1", actor: ops,
    classId: c.id, acknowledgeMembers: true }), "FORBIDDEN");
});

test("215: code guessing finds nothing; ids are unguessable UUIDs", async () => {
  const s = new ClassService();
  const c = s.createClass(base);
  assert.match(c.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const handle = createClassRoutes(s);
  // Guessing by code instead of id: not a route to data.
  const byCode = await handle({ method: "GET",
    path: "/api/academic/classes/class-6", actor: admin, tenantId: "t1" });
  assert.equal(byCode.status, 404);
  throws(() => s.getClass({ tenantId: "t1", actor: admin,
    classId: "class-6" }), "NOT_FOUND");
});

test("215: inactive class cannot gain members or a new teacher", () => {
  const s = new ClassService();
  const c = s.createClass(base);
  s.deactivateClass({ tenantId: "t1", actor: admin, classId: c.id });
  throws(() => s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "student-1", role: "student" }), "CLASS_INACTIVE");
  throws(() => s.updateClass({ tenantId: "t1", actor: admin, classId: c.id,
    homeroomTeacherId: "teacher-1" }), "CLASS_INACTIVE");
  // History/audit still readable by admin after deactivation.
  assert.equal(s.auditForClass({ tenantId: "t1", actor: admin,
    classId: c.id }).length, 2);
});

test("215: audit records actor and action, carries no payload secrets", () => {
  const s = new ClassService();
  const c = s.createClass({ ...base, idempotencyKey: "secret-key-1" });
  s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "student-1", role: "student" });
  const audit = s.auditForClass({ tenantId: "t1", actor: admin,
    classId: c.id });
  assert.deepEqual(audit.map((a) => [a.actorId, a.action]),
    [["admin-1", "class.create"], ["admin-1", "class.member.add"]]);
  assert.ok(!JSON.stringify(audit).includes("secret-key-1"));
  assert.ok(!JSON.stringify(c).includes("secret-key-1"));
  // Students/teachers cannot read the audit trail.
  throws(() => s.auditForClass({ tenantId: "t1",
    actor: { accountId: "student-1", tenantId: "t1", role: "student" },
    classId: c.id }), "FORBIDDEN");
});

test("215: mutation rate limit stops bulk abuse", () => {
  let t = new Date("2026-12-21T00:00:00Z");
  const s = new ClassService({ now: () => t });
  for (let i = 0; i < 120; i += 1) {
    s.createClass({ ...base, code: `c-${i}`, nameBn: `ক্লাস ${i}`,
      nameEn: `Class ${i}` });
  }
  throws(() => s.createClass({ ...base, code: "c-over", nameBn: "বেশি",
    nameEn: "Over" }), "RATE_LIMITED");
  t = new Date(t.getTime() + 61_000);
  assert.equal(s.createClass({ ...base, code: "c-over", nameBn: "বেশি",
    nameEn: "Over" }).code, "c-over");
});

test("215: search input is literal text, not a pattern", () => {
  const s = new ClassService();
  s.createClass(base);
  for (const q of [".*", "class-6|class-7", "%", "' OR 1=1 --"]) {
    const found = s.listClasses({ tenantId: "t1", actor: admin,
      institutionId: "inst-1", query: q });
    assert.equal(found.total, 0, q);
  }
});

test("215: membership of another class cannot be ended via this class", () => {
  const s = new ClassService();
  const a = s.createClass(base);
  const b = s.createClass({ ...base, code: "class-7", nameBn: "সপ্তম",
    nameEn: "Class 7" });
  const m = s.addMember({ tenantId: "t1", actor: admin, classId: a.id,
    accountId: "student-1", role: "student" });
  throws(() => s.endMember({ tenantId: "t1", actor: admin, classId: b.id,
    membershipId: m.id }), "NOT_FOUND");
  assert.equal(s.listMembers({ tenantId: "t1", actor: admin, classId: a.id })
    .length, 1);
});
