// Steps 216-219 QA: design rules, core flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SectionService } from "../service.js";
import { createSectionRoutes } from "../routes.js";
import { screenForSections } from "../screen.js";

const admin = { accountId: "admin-1", tenantId: "t1", role: "admin" };
const teacher = { accountId: "teacher-1", tenantId: "t1", role: "teacher" };
const teacher2 = { accountId: "teacher-2", tenantId: "t1", role: "teacher" };
const student = { accountId: "student-1", tenantId: "t1", role: "student" };
const guardian = { accountId: "guardian-1", tenantId: "t1",
  role: "guardian", childIds: ["student-1"] };

const base = { tenantId: "t1", actor: admin, institutionId: "inst-1",
  classId: "class-6", code: "a", nameBn: "শাখা ক", nameEn: "Section A" };
const mkB = (s, extra = {}) => s.createSection({ ...base, code: "b",
  nameBn: "শাখা খ", nameEn: "Section B", ...extra });
const throws = (fn, code) =>
  assert.throws(fn, (e) => e.code === code, `expected ${code}`);

// ---- 217 core flow ------------------------------------------------------
test("217: create, read back, board order, search bn/en/code, paging", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  const b = mkB(s);
  assert.equal(a.ordinal, 1);
  assert.equal(b.ordinal, 2);
  assert.equal(a.primaryTeacherId, null); // teacherless is honest
  assert.equal(s.getSection({ tenantId: "t1", actor: admin,
    sectionId: a.id }).nameBn, "শাখা ক");
  const list = s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6" });
  assert.deepEqual(list.items.map((x) => x.code), ["a", "b"]);
  assert.equal(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6", query: "শাখা খ" }).total, 1);
  assert.equal(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6", query: "section a" }).total, 1);
  assert.equal(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6", limit: 1, offset: 1 }).items[0].code, "b");
});

test("217: classLookup port verifies class, institution, active state", () => {
  const classes = new Map([
    ["class-6", { id: "class-6", tenantId: "t1", institutionId: "inst-1",
      status: "active" }],
    ["class-old", { id: "class-old", tenantId: "t1",
      institutionId: "inst-1", status: "inactive" }],
  ]);
  const s = new SectionService({
    classLookup: (t, id) => classes.get(id) ?? null });
  assert.equal(s.createSection(base).code, "a");
  throws(() => s.createSection({ ...base, classId: "class-404",
    code: "x", nameBn: "অন্য", nameEn: "Other" }), "NOT_FOUND");
  throws(() => s.createSection({ ...base, institutionId: "inst-2",
    code: "x", nameBn: "অন্য", nameEn: "Other" }), "NOT_FOUND");
  throws(() => s.createSection({ ...base, classId: "class-old",
    code: "x", nameBn: "অন্য", nameEn: "Other" }), "CLASS_INACTIVE");
});

test("217: capacity, one-section-per-class, duplicate add, history", () => {
  const s = new SectionService();
  const a = s.createSection({ ...base, capacity: 2 });
  const b = mkB(s);
  const m1 = s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  assert.equal(m1.guardianNotice, "pending_host_delivery"); // minor default
  const dup = s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  assert.equal(dup.id, m1.id);
  assert.equal(dup.duplicate, true);
  throws(() => s.addMember({ tenantId: "t1", actor: admin,
    sectionId: b.id, accountId: "student-1" }), "ALREADY_ALLOCATED");
  s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-2", isMinor: false });
  throws(() => s.addMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, accountId: "student-3" }), "SECTION_FULL");
  const ended = s.endMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, membershipId: m1.id, reason: "বদলি" });
  assert.equal(ended.status, "ended");
  // Seat freed; rejoining the other section keeps the ended row.
  s.addMember({ tenantId: "t1", actor: admin, sectionId: b.id,
    accountId: "student-1" });
  const counts = s.counts({ tenantId: "t1", actor: admin,
    classId: "class-6" });
  assert.deepEqual(counts, { sections: 2, active: 2, inactive: 0,
    activeMembers: 2, endedMembers: 1, transfers: 0 });
});

test("217: balanced allocation fills least-full first, all-or-nothing", () => {
  const s = new SectionService();
  const a = s.createSection({ ...base, capacity: 3 });
  const b = mkB(s, { capacity: 3 });
  s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-0" });
  const placed = s.allocateStudents({ tenantId: "t1", actor: admin,
    classId: "class-6",
    studentIds: ["s-1", "s-2", "s-3", "s-4"] });
  // a had 1, b had 0 -> b, a, b, a
  assert.deepEqual(placed.map((m) => m.sectionId), [b.id, a.id, b.id, a.id]);
  assert.equal(s.getSection({ tenantId: "t1", actor: admin,
    sectionId: a.id }).activeMembers, 3);
  // One already-allocated student poisons the batch: nothing written.
  throws(() => s.allocateStudents({ tenantId: "t1", actor: admin,
    classId: "class-6", studentIds: ["s-9", "s-1"] }),
    "ALREADY_ALLOCATED");
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    classId: "class-6" }).activeMembers, 5);
  // Only one seat left (b): batch of two fails whole.
  throws(() => s.allocateStudents({ tenantId: "t1", actor: admin,
    classId: "class-6", studentIds: ["s-9", "s-10"] }), "SECTION_FULL");
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    classId: "class-6" }).activeMembers, 5);
});

test("217: transfer keeps linked history; teacher replace keeps history", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  const b = mkB(s);
  const m = s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  const moved = s.moveMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, membershipId: m.id, targetSectionId: b.id,
    reason: "অভিভাবকের আবেদন", idempotencyKey: "mv-1" });
  assert.equal(moved.sectionId, b.id);
  assert.equal(moved.previousSectionId, a.id);
  assert.ok(moved.transferId);
  const historyA = s.listMembers({ tenantId: "t1", actor: admin,
    sectionId: a.id, includeEnded: true });
  assert.equal(historyA.length, 1);
  assert.equal(historyA[0].status, "ended");
  assert.equal(historyA[0].transferId, moved.transferId);
  assert.equal(historyA[0].endReason, "অভিভাবকের আবেদন");
  // Idempotent replay returns the same joined row, no second transfer.
  const replay = s.moveMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, membershipId: m.id, targetSectionId: b.id,
    reason: "অভিভাবকের আবেদন", idempotencyKey: "mv-1" });
  assert.equal(replay.id, moved.id);
  assert.equal(replay.duplicate, true);
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    classId: "class-6" }).transfers, 1);
  // Primary teacher: assign, replace, assistant alongside.
  s.assignTeacher({ tenantId: "t1", actor: admin, sectionId: b.id,
    accountId: "teacher-1" });
  s.assignTeacher({ tenantId: "t1", actor: admin, sectionId: b.id,
    accountId: "teacher-2" });
  s.assignTeacher({ tenantId: "t1", actor: admin, sectionId: b.id,
    accountId: "teacher-1", role: "assistant" });
  const view = s.getSection({ tenantId: "t1", actor: admin,
    sectionId: b.id });
  assert.equal(view.primaryTeacherId, "teacher-2");
  assert.deepEqual(view.assistantTeacherIds, ["teacher-1"]);
  const teachers = s.listTeachers({ tenantId: "t1", actor: admin,
    sectionId: b.id, includeEnded: true });
  assert.equal(teachers.length, 3);
  assert.equal(teachers.filter((t) => t.status === "ended").length, 1);
});

test("217: reorder is a full permutation of active sections", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  const b = mkB(s);
  const c = s.createSection({ ...base, code: "c", nameBn: "শাখা গ",
    nameEn: "Section C" });
  const out = s.reorderSections({ tenantId: "t1", actor: admin,
    classId: "class-6", orderedIds: [c.id, a.id, b.id] });
  assert.deepEqual(out.map((x) => x.code), ["c", "a", "b"]);
  assert.deepEqual(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6" }).items.map((x) => x.code), ["c", "a", "b"]);
});

// ---- 218 screen / API ---------------------------------------------------
test("218: API create/list/screen bn+en, members, move, audit, 404/405", async () => {
  const s = new SectionService();
  const handle = createSectionRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/academic/sections", actor: admin, tenantId: "t1",
    body: { institutionId: "inst-1", classId: "class-6", code: "a",
      nameBn: "শাখা ক", nameEn: "Section A", capacity: 1,
      status: "inactive", tenantId: "evil", ordinal: 99 } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "active"); // payload dropped
  assert.equal(created.body.data.ordinal, 1);
  const aId = created.body.data.id;
  const b = await handle({ method: "POST", path: "/api/academic/sections",
    actor: admin, tenantId: "t1",
    body: { institutionId: "inst-1", classId: "class-6", code: "b",
      nameBn: "শাখা খ", nameEn: "Section B" } });
  const member = await handle({ method: "POST",
    path: `/api/academic/sections/${aId}/members`, actor: admin,
    tenantId: "t1", body: { accountId: "student-1" } });
  assert.equal(member.status, 201);
  const list = await handle({ method: "GET",
    path: "/api/academic/sections", actor: admin, tenantId: "t1",
    query: { classId: "class-6" } });
  assert.equal(list.status, 200);
  assert.match(list.body.screen, /শাখা ক/);
  assert.match(list.body.screen, /সক্রিয়/);
  assert.match(list.body.screen, /পূর্ণ/); // capacity 1, one member
  assert.match(list.body.screen, /শিক্ষক নির্ধারিত নয়/);
  assert.match(list.body.screen, /min-height:44px/);
  const listEn = await handle({ method: "GET",
    path: "/api/academic/sections", actor: admin, tenantId: "t1",
    query: { classId: "class-6", locale: "en" } });
  assert.match(listEn.body.screen, /Section A/);
  assert.match(listEn.body.screen, /Full/);
  const moved = await handle({ method: "POST",
    path: `/api/academic/sections/${aId}/members/${member.body.data.id}/move`,
    actor: admin, tenantId: "t1",
    body: { targetSectionId: b.body.data.id, reason: "সমতা" } });
  assert.equal(moved.status, 201);
  const audit = await handle({ method: "GET",
    path: `/api/academic/sections/${b.body.data.id}/audit`, actor: admin,
    tenantId: "t1" });
  assert.deepEqual(audit.body.data.map((x) => x.action),
    ["section.create", "section.member.move"]);
  const missing = await handle({ method: "GET", path: "/api/nope",
    actor: admin, tenantId: "t1" });
  assert.equal(missing.status, 404);
  const del = await handle({ method: "DELETE",
    path: `/api/academic/sections/${aId}`, actor: admin, tenantId: "t1" });
  assert.equal(del.status, 405); // no hard-delete path, even empty
});

test("218: empty screen is honest; names are HTML-escaped", () => {
  assert.match(screenForSections([], "bn"), /এখনো কোনো সেকশন নেই/);
  assert.match(screenForSections([], "en"), /No sections yet/);
  const html = screenForSections([{ id: "x1", code: "a", status: "active",
    nameBn: "<script>১</script>", nameEn: "<b>A</b>", capacity: null,
    activeMembers: 0, primaryTeacherId: null }], "bn");
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test("218: role-scoped visibility — teacher/student/guardian own only", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  const b = mkB(s);
  s.assignTeacher({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "teacher-1" });
  s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  s.addMember({ tenantId: "t1", actor: admin, sectionId: b.id,
    accountId: "student-2" });
  // Teacher sees own section and its member list, not the other section.
  assert.deepEqual(s.listSections({ tenantId: "t1", actor: teacher,
    classId: "class-6" }).items.map((x) => x.code), ["a"]);
  assert.equal(s.listMembers({ tenantId: "t1", actor: teacher,
    sectionId: a.id }).length, 1);
  throws(() => s.getSection({ tenantId: "t1", actor: teacher2,
    sectionId: a.id }), "NOT_FOUND");
  // Student sees own section, never the member list or other section.
  assert.deepEqual(s.listSections({ tenantId: "t1", actor: student,
    classId: "class-6" }).items.map((x) => x.code), ["a"]);
  throws(() => s.listMembers({ tenantId: "t1", actor: student,
    sectionId: a.id }), "FORBIDDEN");
  throws(() => s.getSection({ tenantId: "t1", actor: student,
    sectionId: b.id }), "NOT_FOUND");
  // Guardian sees own child's section only, no member list.
  assert.deepEqual(s.listSections({ tenantId: "t1", actor: guardian,
    classId: "class-6" }).items.map((x) => x.code), ["a"]);
  throws(() => s.listMembers({ tenantId: "t1", actor: guardian,
    sectionId: a.id }), "FORBIDDEN");
  throws(() => s.getSection({ tenantId: "t1", actor: guardian,
    sectionId: b.id }), "NOT_FOUND");
});

// ---- 219 edge cases -----------------------------------------------------
test("219: invalid input writes nothing", () => {
  const s = new SectionService();
  for (const bad of [
    { ...base, nameBn: "  " }, { ...base, nameEn: "" },
    { ...base, nameBn: "ক".repeat(121) },
    { ...base, code: "A" }, { ...base, code: "শাখা" },
    { ...base, capacity: 0 }, { ...base, capacity: 501 },
    { ...base, capacity: 2.5 }, { ...base, classId: "" },
  ]) throws(() => s.createSection(bad), "VALIDATION");
  assert.equal(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6" }).total, 0);
  throws(() => s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6", query: "x".repeat(101) }), "VALIDATION");
  throws(() => s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6", limit: 101 }), "VALIDATION");
});

test("219: uniqueness scope is (tenant, class), inactive included", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  throws(() => s.createSection({ ...base, nameBn: "অন্য",
    nameEn: "Other" }), "DUPLICATE_CODE");
  throws(() => s.createSection({ ...base, code: "z",
    nameEn: "Other" }), "DUPLICATE_NAME");
  throws(() => s.createSection({ ...base, code: "z", nameBn: "অন্য",
    nameEn: " section a " }), "DUPLICATE_NAME");
  // Same code/name in another class is fine.
  assert.equal(s.createSection({ ...base, classId: "class-7" }).code, "a");
  // Deactivated section still blocks its code in the same class.
  s.deactivateSection({ tenantId: "t1", actor: admin, sectionId: a.id });
  throws(() => s.createSection({ ...base, nameBn: "নতুন",
    nameEn: "New" }), "DUPLICATE_CODE");
});

test("219: idempotent create and conflicting replay", () => {
  const s = new SectionService();
  const first = s.createSection({ ...base, idempotencyKey: "k-1" });
  const again = s.createSection({ ...base, idempotencyKey: "k-1" });
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  throws(() => s.createSection({ ...base, code: "b", nameBn: "শাখা খ",
    nameEn: "Section B", idempotencyKey: "k-1" }),
    "IDEMPOTENCY_CONFLICT");
  assert.equal(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6" }).total, 1);
});

test("219: last seat — two requests, exactly one wins", () => {
  const s = new SectionService();
  const a = s.createSection({ ...base, capacity: 1 });
  const attempt = (id) => {
    try {
      s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
        accountId: id });
      return "ok";
    } catch (e) { return e.code; }
  };
  assert.deepEqual([attempt("student-1"), attempt("student-2")],
    ["ok", "SECTION_FULL"]);
  assert.equal(s.getSection({ tenantId: "t1", actor: admin,
    sectionId: a.id }).activeMembers, 1);
});

test("219: deactivate with members, inactive rules, reactivate order", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  const b = mkB(s);
  const m = s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  throws(() => s.deactivateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id }), "SECTION_HAS_MEMBERS");
  const off = s.deactivateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id, acknowledgeMembers: true, reason: "একীভূত" });
  assert.equal(off.status, "inactive");
  throws(() => s.addMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, accountId: "student-9" }), "SECTION_INACTIVE");
  throws(() => s.assignTeacher({ tenantId: "t1", actor: admin,
    sectionId: a.id, accountId: "teacher-1" }), "SECTION_INACTIVE");
  // Moving into an inactive section is blocked; out of it is allowed.
  const m2 = s.addMember({ tenantId: "t1", actor: admin, sectionId: b.id,
    accountId: "student-2" });
  throws(() => s.moveMember({ tenantId: "t1", actor: admin,
    sectionId: b.id, membershipId: m2.id, targetSectionId: a.id,
    reason: "চেষ্টা" }), "SECTION_INACTIVE");
  s.moveMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    membershipId: m.id, targetSectionId: b.id, reason: "একীভূত" });
  // Empty inactive section reactivates at the end (ordinal 1 was freed
  // only among active; b holds 2, so a returns after b if 1 conflicts —
  // here 1 is free, so it returns to 1).
  const back = s.reactivateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id });
  assert.equal(back.status, "active");
  assert.equal(back.ordinal, 1);
  // Deactivating an empty section needs no acknowledgement.
  const c = s.createSection({ ...base, code: "c", nameBn: "শাখা গ",
    nameEn: "Section C" });
  assert.equal(s.deactivateSection({ tenantId: "t1", actor: admin,
    sectionId: c.id }).status, "inactive");
});

test("219: structure lock, capacity floor, version conflict", () => {
  const s = new SectionService();
  const a = s.createSection({ ...base, capacity: 5 });
  // Before any member, code may change; class never may.
  const renamed = s.updateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id, code: "a1" });
  assert.equal(renamed.code, "a1");
  throws(() => s.updateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id, classId: "class-7" }), "STRUCTURE_LOCKED");
  s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-2" });
  throws(() => s.updateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id, code: "a2" }), "STRUCTURE_LOCKED");
  throws(() => s.updateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id, capacity: 1 }), "CAPACITY_BELOW_MEMBERS");
  const ok = s.updateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id, nameBn: "শাখা ক (নতুন)", capacity: 2,
    expectedVersion: renamed.version });
  assert.equal(ok.capacity, 2);
  throws(() => s.updateSection({ tenantId: "t1", actor: admin,
    sectionId: a.id, nameBn: "আবার", expectedVersion: renamed.version }),
    "VERSION_CONFLICT");
});

test("219: reorder conflicts leave order untouched", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  const b = mkB(s);
  for (const bad of [[a.id], [a.id, a.id], [a.id, "ghost"],
    [a.id, b.id, "extra"]])
    throws(() => s.reorderSections({ tenantId: "t1", actor: admin,
      classId: "class-6", orderedIds: bad }), "ORDER_CONFLICT");
  assert.deepEqual(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6" }).items.map((x) => x.code), ["a", "b"]);
});

test("219: move needs reason, same class, active membership", () => {
  const s = new SectionService();
  const a = s.createSection(base);
  const other = s.createSection({ ...base, classId: "class-7" });
  const m = s.addMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    accountId: "student-1" });
  throws(() => s.moveMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, membershipId: m.id, targetSectionId: other.id,
    reason: "অন্য ক্লাস" }), "NOT_FOUND"); // cross-class = not found
  const b = mkB(s);
  throws(() => s.moveMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, membershipId: m.id, targetSectionId: b.id }),
    "VALIDATION"); // no silent move: reason required
  throws(() => s.moveMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, membershipId: m.id, targetSectionId: a.id,
    reason: "একই" }), "VALIDATION");
  s.endMember({ tenantId: "t1", actor: admin, sectionId: a.id,
    membershipId: m.id, reason: "ছেড়ে গেছে" });
  throws(() => s.moveMember({ tenantId: "t1", actor: admin,
    sectionId: a.id, membershipId: m.id, targetSectionId: b.id,
    reason: "দেরি" }), "VALIDATION");
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    classId: "class-6" }).activeMembers, 0);
});

test("219: audit sink failure rolls the whole mutation back", () => {
  const s = new SectionService({
    auditSink: () => { throw new Error("down"); } });
  throws(() => s.createSection(base), "AUDIT_UNAVAILABLE");
  assert.equal(s.listSections({ tenantId: "t1", actor: admin,
    classId: "class-6" }).total, 0);
  assert.equal(s.audit.length, 0);
});

test("219: allocation batch validation (empty, dup, oversize, policy)", () => {
  const s = new SectionService();
  s.createSection(base);
  const alloc = (extra) => () => s.allocateStudents({ tenantId: "t1",
    actor: admin, classId: "class-6", ...extra });
  throws(alloc({ studentIds: [] }), "VALIDATION");
  throws(alloc({ studentIds: ["s-1", "s-1"] }), "VALIDATION");
  throws(alloc({ studentIds: Array.from({ length: 501 },
    (_, i) => `s-${i}`) }), "VALIDATION");
  throws(alloc({ studentIds: ["s-1"], policy: "random" }), "VALIDATION");
  throws(alloc({ studentIds: ["s-1"], minors: { "s-1": "yes" } }),
    "VALIDATION");
  assert.equal(s.counts({ tenantId: "t1", actor: admin,
    classId: "class-6" }).activeMembers, 0);
});
