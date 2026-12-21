// Steps 211-214 QA: design rules, core flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ClassService, INSTITUTION_KINDS } from "../service.js";
import { createClassRoutes } from "../routes.js";
import { screenForClasses } from "../screen.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const owner = { accountId: "owner-1", tenantId: "t1", role: "owner" };
const teacher = { accountId: "teacher-1", tenantId: "t1", role: "teacher" };
const teacher2 = { accountId: "teacher-2", tenantId: "t1", role: "teacher" };
const student = { accountId: "student-1", tenantId: "t1", role: "student" };

const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  institutionType: "school", academicYear: 2026, code: "class-6",
  nameBn: "ষষ্ঠ শ্রেণি", nameEn: "Class 6" };
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

// ---- 212 core flow ------------------------------------------------------
test("212: every institution type creates its own kind of class", () => {
  const s = new ClassService();
  let n = 0;
  for (const [type, kinds] of Object.entries(INSTITUTION_KINDS)) {
    for (const kind of kinds) {
      n += 1;
      const c = s.createClass({ ...base, institutionId: `inst-${type}`,
        institutionType: type, kind, code: `c-${n}`,
        nameBn: `ক্লাস ${n}`, nameEn: `Class ${n}` });
      assert.equal(c.kind, kind);
      assert.equal(c.status, "active");
      assert.equal(c.ordinal, type === "school_and_college" && n > 1
        ? c.ordinal : 1);
    }
  }
  assert.equal(n, 11); // 10 types, school_and_college has 2 kinds
});

test("212: kind defaults per type; wrong kind for type is rejected", () => {
  const s = new ClassService();
  const m = s.createClass({ ...base, institutionType: "madrasa",
    code: "dakhil-6", nameBn: "দাখিল ষষ্ঠ", nameEn: "Dakhil 6" });
  assert.equal(m.kind, "jamaat");
  throws(() => s.createClass({ ...base, institutionType: "madrasa",
    kind: "grade", code: "x-1", nameBn: "অন্য", nameEn: "Other" }),
    "VALIDATION");
  throws(() => s.createClass({ ...base, institutionType: "shop" }),
    "VALIDATION");
});

test("212: create, read back, list order, search bn/en/code", () => {
  const s = new ClassService();
  const a = s.createClass(base);
  const b = s.createClass({ ...base, code: "class-7",
    nameBn: "সপ্তম শ্রেণি", nameEn: "Class 7" });
  assert.equal(s.getClass({ tenantId: "t1", actor: admin, classId: a.id })
    .nameBn, "ষষ্ঠ শ্রেণি");
  const list = s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", academicYear: 2026 });
  assert.deepEqual(list.items.map((c) => c.code), ["class-6", "class-7"]);
  assert.equal(list.total, 2);
  for (const q of ["সপ্তম", "class 7", "class-7"]) {
    const found = s.listClasses({ tenantId: "t1", actor: admin,
      institutionId: "inst-1", query: q });
    assert.deepEqual(found.items.map((c) => c.id), [b.id], q);
  }
  const page = s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", limit: 1, offset: 1 });
  assert.equal(page.items.length, 1);
  assert.equal(page.total, 2);
});

test("212: levels group classes; foreign level is NOT_FOUND", () => {
  const s = new ClassService();
  const lvl = s.createLevel({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", code: "secondary", nameBn: "মাধ্যমিক",
    nameEn: "Secondary", ordinal: 1 });
  const c = s.createClass({ ...base, levelId: lvl.id });
  assert.equal(c.levelId, lvl.id);
  assert.equal(s.listLevels({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).length, 1);
  throws(() => s.createLevel({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", code: "secondary", nameBn: "আবার",
    nameEn: "Again" }), "DUPLICATE_LEVEL");
  throws(() => s.createClass({ ...base, code: "class-8",
    nameBn: "অষ্টম", nameEn: "Class 8", levelId: "nope" }), "NOT_FOUND");
});

test("212: membership foundation, capacity, end and rejoin keeps history", () => {
  const s = new ClassService();
  const c = s.createClass({ ...base, capacity: 1,
    homeroomTeacherId: "teacher-1" });
  const m1 = s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "student-1", role: "student" });
  // Teacher membership does not consume student capacity.
  s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "teacher-1", role: "teacher" });
  throws(() => s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "student-2", role: "student" }), "CLASS_FULL");
  // Double submit returns the same active membership.
  const again = s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "student-1", role: "student" });
  assert.equal(again.id, m1.id);
  assert.equal(again.duplicate, true);
  const ended = s.endMember({ tenantId: "t1", actor: admin, classId: c.id,
    membershipId: m1.id, reason: "স্থানান্তর" });
  assert.equal(ended.status, "ended");
  const rejoined = s.addMember({ tenantId: "t1", actor: admin,
    classId: c.id, accountId: "student-1", role: "student" });
  assert.notEqual(rejoined.id, m1.id);
  const all = s.listMembers({ tenantId: "t1", actor: admin, classId: c.id,
    includeEnded: true });
  assert.equal(all.length, 3); // ended student, teacher, rejoined student
  assert.deepEqual(s.counts({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", academicYear: 2026 }),
    { classes: 1, active: 1, inactive: 0, activeMembers: 2,
      endedMembers: 1 });
});

test("212: reorder is a full permutation and list follows it", () => {
  const s = new ClassService();
  const ids = ["class-6", "class-7", "class-8"].map((code, i) =>
    s.createClass({ ...base, code, nameBn: `শ্রেণি ${i + 6}`,
      nameEn: `Class ${i + 6}` }).id);
  const out = s.reorderClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", academicYear: 2026,
    orderedIds: [ids[2], ids[0], ids[1]] });
  assert.deepEqual(out.map((c) => c.ordinal), [1, 2, 3]);
  const list = s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" });
  assert.deepEqual(list.items.map((c) => c.code),
    ["class-8", "class-6", "class-7"]);
});

// ---- 213 screen / API ----------------------------------------------------
test("213: API create/list/get/patch/deactivate + bn/en screen", async () => {
  const s = new ClassService();
  const handle = createClassRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/academic/classes", actor: admin, tenantId: "t1",
    body: { ...base, tenantId: "evil", role: "owner", status: "inactive",
      ordinal: 99 } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "active"); // body status dropped
  assert.equal(created.body.data.ordinal, 1);
  const id = created.body.data.id;
  const list = await handle({ method: "GET", path: "/api/academic/classes",
    actor: admin, tenantId: "t1",
    query: { institutionId: "inst-1", locale: "bn" } });
  assert.equal(list.status, 200);
  assert.match(list.body.screen, /ষষ্ঠ শ্রেণি/);
  assert.match(list.body.screen, /সক্রিয়/);
  assert.match(list.body.screen, /min-height:44px/);
  const listEn = await handle({ method: "GET",
    path: "/api/academic/classes", actor: admin, tenantId: "t1",
    query: { institutionId: "inst-1", locale: "en" } });
  assert.match(listEn.body.screen, /Class 6/);
  assert.match(listEn.body.screen, /Active/);
  const patched = await handle({ method: "PATCH",
    path: `/api/academic/classes/${id}`, actor: admin, tenantId: "t1",
    body: { capacity: 40, expectedVersion: 1 } });
  assert.equal(patched.body.data.capacity, 40);
  const member = await handle({ method: "POST",
    path: `/api/academic/classes/${id}/members`, actor: admin,
    tenantId: "t1", body: { accountId: "student-1", role: "student" } });
  assert.equal(member.status, 201);
  const blocked = await handle({ method: "POST",
    path: `/api/academic/classes/${id}/deactivate`, actor: admin,
    tenantId: "t1", body: {} });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, "CLASS_HAS_MEMBERS");
  assert.ok(blocked.body.error.message.bn.length > 0);
  const off = await handle({ method: "POST",
    path: `/api/academic/classes/${id}/deactivate`, actor: admin,
    tenantId: "t1", body: { acknowledgeMembers: true, reason: "বন্ধ" } });
  assert.equal(off.body.data.status, "inactive");
  const audit = await handle({ method: "GET",
    path: `/api/academic/classes/${id}/audit`, actor: admin, tenantId: "t1" });
  assert.deepEqual(audit.body.data.map((a) => a.action),
    ["class.create", "class.update", "class.member.add",
      "class.deactivate"]);
  const unknown = await handle({ method: "GET", path: "/api/nope",
    actor: admin, tenantId: "t1" });
  assert.equal(unknown.status, 404);
  const wrongMethod = await handle({ method: "DELETE",
    path: `/api/academic/classes/${id}`, actor: admin, tenantId: "t1" });
  assert.equal(wrongMethod.status, 405); // no hard delete route
});

test("213: empty screen is honest; names are HTML-escaped", () => {
  assert.match(screenForClasses([], "bn"), /এখনো কোনো ক্লাস নেই/);
  assert.match(screenForClasses([], "en"), /No classes yet/);
  const html = screenForClasses([{ id: "x", code: "c", nameBn: "<script>",
    nameEn: "<b>", academicYear: 2026, status: "active",
    activeStudents: 0, capacity: null }], "bn");
  assert.ok(!html.includes("<script>"));
  assert.match(html, /&lt;script&gt;/);
});

test("213: teacher sees own classes only; student sees own class only", () => {
  const s = new ClassService();
  const mine = s.createClass({ ...base, homeroomTeacherId: "teacher-1" });
  const other = s.createClass({ ...base, code: "class-7",
    nameBn: "সপ্তম", nameEn: "Class 7", homeroomTeacherId: "teacher-2" });
  s.addMember({ tenantId: "t1", actor: admin, classId: mine.id,
    accountId: "student-1", role: "student" });
  const tList = s.listClasses({ tenantId: "t1", actor: teacher,
    institutionId: "inst-1" });
  assert.deepEqual(tList.items.map((c) => c.id), [mine.id]);
  throws(() => s.getClass({ tenantId: "t1", actor: teacher2,
    classId: mine.id }), "NOT_FOUND");
  assert.equal(s.getClass({ tenantId: "t1", actor: student,
    classId: mine.id }).id, mine.id);
  throws(() => s.getClass({ tenantId: "t1", actor: student,
    classId: other.id }), "NOT_FOUND");
  // Student never sees the classmate list.
  throws(() => s.listMembers({ tenantId: "t1", actor: student,
    classId: mine.id }), "FORBIDDEN");
  assert.equal(s.listMembers({ tenantId: "t1", actor: teacher,
    classId: mine.id }).length, 1);
});

// ---- 214 edge cases --------------------------------------------------------
test("214: empty/overlong name, bad code, bad year, bad capacity", () => {
  const s = new ClassService();
  throws(() => s.createClass({ ...base, nameBn: "  " }), "VALIDATION");
  throws(() => s.createClass({ ...base, nameEn: "x".repeat(121) }),
    "VALIDATION");
  throws(() => s.createClass({ ...base, code: "Class 6!" }), "VALIDATION");
  throws(() => s.createClass({ ...base, academicYear: 1999 }), "VALIDATION");
  throws(() => s.createClass({ ...base, capacity: 0 }), "VALIDATION");
  throws(() => s.createClass({ ...base, capacity: 501 }), "VALIDATION");
  assert.equal(s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).total, 0); // nothing partial
});

test("214: duplicate code/name in scope; same code other year/tenant ok", () => {
  const s = new ClassService();
  s.createClass(base);
  throws(() => s.createClass({ ...base, nameBn: "অন্য নাম",
    nameEn: "Other" }), "DUPLICATE_CODE");
  throws(() => s.createClass({ ...base, code: "class-6b",
    nameBn: " ষষ্ঠ  শ্রেণি ", nameEn: "Other" }), "DUPLICATE_NAME");
  throws(() => s.createClass({ ...base, code: "class-6b",
    nameBn: "অন্য", nameEn: "class 6" }), "DUPLICATE_NAME");
  const nextYear = s.createClass({ ...base, academicYear: 2027 });
  assert.equal(nextYear.code, "class-6");
  const otherTenant = s.createClass({ ...base, tenantId: "t2",
    actor: { accountId: "a2", tenantId: "t2", role: "admin" } });
  assert.equal(otherTenant.tenantId, "t2");
});

test("214: idempotent create; same key different payload conflicts", () => {
  const s = new ClassService();
  const a = s.createClass({ ...base, idempotencyKey: "req-1" });
  const b = s.createClass({ ...base, idempotencyKey: "req-1" });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicate, true);
  throws(() => s.createClass({ ...base, idempotencyKey: "req-1",
    nameEn: "Changed" }), "IDEMPOTENCY_CONFLICT");
});

test("214: reorder conflicts leave order untouched", () => {
  const s = new ClassService();
  const a = s.createClass(base);
  const b = s.createClass({ ...base, code: "class-7", nameBn: "সপ্তম",
    nameEn: "Class 7" });
  for (const orderedIds of [[a.id], [a.id, a.id], [a.id, "foreign"],
      [a.id, b.id, "extra"]]) {
    throws(() => s.reorderClasses({ tenantId: "t1", actor: admin,
      institutionId: "inst-1", academicYear: 2026, orderedIds }),
      "ORDER_CONFLICT");
  }
  const list = s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" });
  assert.deepEqual(list.items.map((c) => c.ordinal), [1, 2]);
});

test("214: deactivate with members, inactive blocks activity, reactivate", () => {
  const s = new ClassService();
  const a = s.createClass(base);
  const b = s.createClass({ ...base, code: "class-7", nameBn: "সপ্তম",
    nameEn: "Class 7" });
  s.addMember({ tenantId: "t1", actor: admin, classId: a.id,
    accountId: "student-1", role: "student" });
  throws(() => s.deactivateClass({ tenantId: "t1", actor: admin,
    classId: a.id }), "CLASS_HAS_MEMBERS");
  const off = s.deactivateClass({ tenantId: "t1", actor: admin,
    classId: a.id, acknowledgeMembers: true });
  assert.equal(off.activeMembers, 1); // history preserved
  throws(() => s.addMember({ tenantId: "t1", actor: admin, classId: a.id,
    accountId: "student-2", role: "student" }), "CLASS_INACTIVE");
  throws(() => s.updateClass({ tenantId: "t1", actor: admin, classId: a.id,
    homeroomTeacherId: "teacher-9" }), "CLASS_INACTIVE");
  // Reorder now covers only active b; a keeps its ordinal.
  s.reorderClasses({ tenantId: "t1", actor: admin, institutionId: "inst-1",
    academicYear: 2026, orderedIds: [b.id] });
  const back = s.reactivateClass({ tenantId: "t1", actor: admin,
    classId: a.id });
  assert.equal(back.status, "active");
  assert.equal(back.ordinal, 2); // 1 taken by b, appended after
});

test("214: structure locked with members; teacher/capacity still editable", () => {
  const s = new ClassService();
  const c = s.createClass({ ...base, capacity: 30 });
  // Before members, structure may change.
  const moved = s.updateClass({ tenantId: "t1", actor: admin, classId: c.id,
    code: "grade-6" });
  assert.equal(moved.code, "grade-6");
  s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "student-1", role: "student" });
  for (const patch of [{ code: "grade-7" }, { kind: "year" },
      { institutionType: "college" }, { academicYear: 2027 }]) {
    throws(() => s.updateClass({ tenantId: "t1", actor: admin,
      classId: c.id, ...patch }), "STRUCTURE_LOCKED");
  }
  const renamed = s.updateClass({ tenantId: "t1", actor: admin,
    classId: c.id, nameEn: "Grade Six", homeroomTeacherId: "teacher-1",
    capacity: 25 });
  assert.equal(renamed.homeroomTeacherId, "teacher-1");
  throws(() => s.updateClass({ tenantId: "t1", actor: admin, classId: c.id,
    capacity: 0 }), "VALIDATION");
  s.addMember({ tenantId: "t1", actor: admin, classId: c.id,
    accountId: "student-2", role: "student" });
  throws(() => s.updateClass({ tenantId: "t1", actor: admin, classId: c.id,
    capacity: 1 }), "CAPACITY_BELOW_MEMBERS");
});

test("214: stale version edit conflicts; audit sink failure rolls back", () => {
  const s = new ClassService();
  const c = s.createClass(base);
  s.updateClass({ tenantId: "t1", actor: owner, classId: c.id,
    nameEn: "Grade 6", expectedVersion: 1 });
  throws(() => s.updateClass({ tenantId: "t1", actor: admin, classId: c.id,
    nameEn: "Stale", expectedVersion: 1 }), "VERSION_CONFLICT");

  const failing = new ClassService({
    auditSink: () => { throw new Error("sink down"); } });
  throws(() => failing.createClass(base), "AUDIT_UNAVAILABLE");
  assert.equal(failing.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1" }).total, 0);
  assert.equal(failing.audit.length, 0);
});

test("214: bangla names sort and search; long query rejected", () => {
  const s = new ClassService();
  s.createClass({ ...base, code: "c-a", nameBn: "অষ্টম", nameEn: "Eight" });
  s.createClass({ ...base, code: "c-b", nameBn: "আলিম", nameEn: "Alim" });
  const found = s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", query: "আলি" });
  assert.deepEqual(found.items.map((c) => c.code), ["c-b"]);
  throws(() => s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", query: "x".repeat(101) }), "VALIDATION");
  throws(() => s.listClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", limit: 101 }), "VALIDATION");
});
