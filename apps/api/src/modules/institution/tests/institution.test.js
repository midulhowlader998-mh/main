import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionService, INSTITUTION_TYPES, TEMPLATES } from "../index.js";

let seq = 0;
const make = (opts = {}) => new InstitutionService({
  now: () => "2026-01-01T10:00:00.000Z", idGen: (p) => `${p}_${++seq}`, ...opts,
});
const owner = (tenantId = "t1") => ({ accountId: "owner1", tenantId, role: "owner" });
const onboard = (svc, over = {}) => svc.onboard({
  tenantId: "t1", actor: owner(), idempotencyKey: "onboard-key-1",
  type: "school", name: "Demo School", academicYear: 2026, ...over,
});

// ---- every type auto-creates classes/sections/subjects/terms ----
test("all 10 institution types onboard with full auto-created structure", () => {
  assert.equal(INSTITUTION_TYPES.length, 10);
  for (const type of INSTITUTION_TYPES) {
    const svc = make();
    const r = onboard(svc, {
      type,
      ...(type === "custom" ? { customClasses: [{ code: "level-1", nameEn: "Level 1",
        sections: ["A", "B"], subjects: [{ code: "math", nameEn: "Math" }] }] } : {}),
    });
    assert.ok(r.counts.classes >= 1, `${type} classes`);
    assert.ok(r.counts.sections >= r.counts.classes, `${type} sections`);
    assert.ok(r.counts.subjects >= 1, `${type} subjects`);
    assert.ok(r.counts.classSubjects >= 1, `${type} links`);
    assert.ok(r.counts.terms >= 1, `${type} terms`);
    assert.equal(r.duplicate, false);
    for (const c of r.classes) assert.ok(c.sections.length >= 1, `${type}/${c.code} has a section`);
    // terms ordered, non-overlapping, inside a 12-month span
    for (let i = 1; i < r.terms.length; i++) assert.ok(r.terms[i].startsOn > r.terms[i - 1].endsOn, type);
  }
});

test("type structures: college=HSC years+streams, madrasa=ebtedayee..kamil, university dept×sem, polytechnic tech×8sem, coaching batches", () => {
  const college = onboard(make(), { type: "college" });
  assert.deepEqual(college.classes.map((c) => c.code), ["class-11", "class-12"]);
  assert.deepEqual(college.classes[0].sections.map((s) => s.name),
    ["Science", "Humanities", "Business Studies"]);
  // group subjects are section-linked, common subjects class-linked
  assert.ok(college.classes[0].subjects.some((s) => s.subjectCode === "bangla"));
  assert.ok(college.classes[0].sectionSubjects.some((s) => s.subjectCode === "physics"));
  assert.ok(!college.classes[0].sectionSubjects.some((s) => s.subjectCode === "bangla"));

  const madrasa = onboard(make(), { type: "madrasa" });
  const codes = madrasa.classes.map((c) => c.code);
  for (const c of ["ebtedayee-1", "dakhil-10", "alim-1", "fazil-3", "kamil-2"]) assert.ok(codes.includes(c), c);
  assert.ok(madrasa.classes[0].subjects.some((s) => s.subjectCode === "arabic"));

  const uni = onboard(make(), { type: "university", selectedUnitCodes: ["cse", "bba"] });
  assert.equal(uni.counts.classes, 16); // 2 depts × 4 years × 2 semesters
  assert.ok(uni.classes.some((c) => c.code === "cse-y4s2" && c.unitCode === "cse"));
  assert.equal(uni.terms[0].nameEn, "Semester 1");

  const poly = onboard(make(), { type: "polytechnic", selectedUnitCodes: ["computer"] });
  assert.equal(poly.counts.classes, 8);
  assert.ok(poly.classes.some((c) => c.code === "computer-sem8"));

  const coaching = onboard(make(), { type: "coaching" });
  const cc = coaching.classes.map((c) => c.code);
  for (const c of ["batch-6", "batch-ssc", "batch-hsc", "batch-admission", "batch-job"]) assert.ok(cc.includes(c), c);
  assert.deepEqual(coaching.classes[0].sections.map((s) => s.name), ["Morning", "Evening"]);

  const sc = onboard(make(), { type: "school_and_college" });
  assert.equal(sc.counts.classes, 7); // 6,7,8,9,10,11,12
  const kg = onboard(make(), { type: "kindergarten" });
  assert.deepEqual(kg.classes.map((c) => c.code), ["play", "nursery", "kg"]);
});

// ---- selection & overrides ----
test("admin selection: subset of classes, section count/names, subjectsMode none, term override", () => {
  const svc = make();
  const r = onboard(svc, { selectedClassCodes: ["class-6", "class-9"], sectionsPerClass: 3,
    terms: { count: 2, names: ["First", "Final"] } });
  assert.deepEqual(r.classes.map((c) => c.code), ["class-6", "class-9"]);
  assert.deepEqual(r.classes[0].sections.map((s) => s.name), ["A", "B", "C"]);
  assert.deepEqual(r.terms.map((t) => t.nameEn), ["First", "Final"]);

  const none = onboard(make(), { subjectsMode: "none" });
  assert.equal(none.counts.subjects, 0); assert.equal(none.counts.classSubjects, 0);
  assert.ok(none.counts.classes > 0);

  const named = onboard(make(), { type: "primary_school", sectionNames: ["Red", "Green"] });
  assert.deepEqual(named.classes[0].sections.map((s) => s.name), ["Red", "Green"]);

  const dated = onboard(make(), { terms: { count: 2, dates: [
    { startsOn: "2026-01-01", endsOn: "2026-06-30" },
    { startsOn: "2026-07-01", endsOn: "2026-12-31" }] } });
  assert.equal(dated.terms[1].endsOn, "2026-12-31");
});

test("preview counts exactly match onboard counts and commit nothing", () => {
  const svc = make();
  const input = { type: "college", name: "Demo College", academicYear: 2026 };
  const preview = svc.previewOnboarding(input);
  assert.throws(() => svc.getInstitution({ tenantId: "t1", actor: owner() }), (e) => e.code === "NOT_FOUND");
  const r = svc.onboard({ tenantId: "t1", actor: owner(), idempotencyKey: "onboard-key-1", ...input });
  assert.deepEqual(r.counts, preview.counts);
});

test("validation rejects unknown type/class/unit, bad eiin, overlapping terms, custom without classes", () => {
  const svc = make();
  assert.throws(() => onboard(svc, { type: "shop" }), (e) => e.code === "INVALID_TYPE");
  assert.throws(() => onboard(svc, { selectedClassCodes: ["class-99"] }), /unknown class codes/);
  assert.throws(() => onboard(svc, { type: "university", selectedUnitCodes: ["astrology"] }), /unknown department/);
  assert.throws(() => onboard(svc, { eiin: "12ab" }), /eiin/);
  assert.throws(() => onboard(svc, { type: "custom" }), /customClasses/);
  assert.throws(() => onboard(svc, { terms: { count: 2, dates: [
    { startsOn: "2026-01-01", endsOn: "2026-07-01" },
    { startsOn: "2026-06-01", endsOn: "2026-12-31" }] } }), /non-overlapping/);
  assert.throws(() => onboard(svc, { sectionNames: ["A"], sectionsPerClass: 2 }), /not both/);
  assert.throws(() => onboard(svc, { sectionsPerClass: 0 }), /sectionsPerClass/);
  // failed onboarding is atomic: nothing was created, retry can succeed
  assert.throws(() => svc.getInstitution({ tenantId: "t1", actor: owner() }), (e) => e.code === "NOT_FOUND");
  assert.ok(onboard(svc).counts.classes > 0);
});

// ---- idempotency ----
test("onboarding idempotent by key; conflict and re-onboard rejected", () => {
  const svc = make();
  const first = onboard(svc);
  const again = onboard(svc);
  assert.equal(again.duplicate, true);
  assert.deepEqual(again.counts, first.counts);
  assert.throws(() => onboard(svc, { name: "Other School" }), (e) => e.code === "IDEMPOTENCY_CONFLICT");
  assert.throws(() => onboard(svc, { idempotencyKey: "onboard-key-2" }), (e) => e.code === "ALREADY_ONBOARDED");
});

// ---- tenant isolation ----
test("tenant isolation: cross-tenant read/write/get-by-id is NOT_FOUND, lists never leak", () => {
  const svc = make();
  const a = onboard(svc);
  const b = svc.onboard({ tenantId: "t2", actor: owner("t2"), idempotencyKey: "onboard-key-9",
    type: "college", name: "Other College", academicYear: 2026 });
  const intruder = owner("t2"); // admin of t2, probing t1
  for (const fn of [
    () => svc.getInstitution({ tenantId: "t1", actor: intruder }),
    () => svc.summary({ tenantId: "t1", actor: intruder }),
    () => svc.listClasses({ tenantId: "t1", actor: intruder }),
    () => svc.listSubjects({ tenantId: "t1", actor: intruder }),
    () => svc.listTerms({ tenantId: "t1", actor: intruder }),
    () => svc.getClass({ tenantId: "t2", actor: intruder, classId: a.classes[0].id }),
    () => svc.addSection({ tenantId: "t1", actor: intruder, classId: a.classes[0].id, name: "X" }),
    () => svc.addClass({ tenantId: "t1", actor: intruder, code: "hack", nameEn: "Hack" }),
    () => svc.archiveClass({ tenantId: "t1", actor: intruder, classId: a.classes[0].id }),
    () => svc.onboard({ tenantId: "t1", actor: intruder, idempotencyKey: "onboard-key-3",
      type: "school", name: "Hijack", academicYear: 2026 }),
  ]) assert.throws(fn, (e) => e.code === "NOT_FOUND");
  // same class code in two tenants is fine; t2 list contains only t2 rows
  assert.ok(svc.listClasses({ tenantId: "t2", actor: intruder }).every((c) => c.tenantId === "t2"));
  assert.equal(svc.summary({ tenantId: "t1", actor: owner() }).counts.classes, a.counts.classes);
  assert.notEqual(a.institution.id, b.institution.id);
});

test("roles: member/viewer/manager read-only, owner/admin write, ops read-only", () => {
  const svc = make(); onboard(svc);
  for (const role of ["member", "viewer", "manager"]) {
    const actor = { accountId: "u1", tenantId: "t1", role };
    assert.ok(svc.listClasses({ tenantId: "t1", actor }).length > 0, role);
    assert.throws(() => svc.addClass({ tenantId: "t1", actor, code: "x-1", nameEn: "X" }),
      (e) => e.code === "FORBIDDEN", role);
    assert.throws(() => svc.auditLog({ tenantId: "t1", actor }), (e) => e.code === "FORBIDDEN", role);
  }
  const ops = { accountId: "ops1", tenantId: "ops", isOps: true };
  assert.ok(svc.summary({ tenantId: "t1", actor: ops }).counts.classes > 0);
  assert.throws(() => svc.addClass({ tenantId: "t1", actor: ops, code: "x-1", nameEn: "X" }),
    (e) => e.code === "FORBIDDEN");
  const svc2 = make();
  assert.throws(() => svc2.onboard({ tenantId: "t1", actor: { accountId: "u1", tenantId: "t1", role: "member" },
    idempotencyKey: "onboard-key-1", type: "school", name: "Demo", academicYear: 2026 }),
    (e) => e.code === "FORBIDDEN");
});

// ---- post-onboarding structure edits ----
test("add class/section/subject/term with tenant-scoped uniqueness; archive cascades", () => {
  const svc = make(); const r = onboard(svc, { type: "primary_school" });
  const cls = svc.addClass({ tenantId: "t1", actor: owner(), code: "class-6", nameEn: "Class 6",
    sections: ["A"], subjects: [{ code: "math", nameEn: "Mathematics" }] });
  assert.equal(cls.sections.length, 1); assert.equal(cls.subjects.length, 1);
  assert.throws(() => svc.addClass({ tenantId: "t1", actor: owner(), code: "class-6", nameEn: "Dup" }),
    (e) => e.code === "DUPLICATE");
  const sec = svc.addSection({ tenantId: "t1", actor: owner(), classId: cls.id, name: "B" });
  assert.throws(() => svc.addSection({ tenantId: "t1", actor: owner(), classId: cls.id, name: "b" }),
    (e) => e.code === "DUPLICATE");
  svc.addSubjectToClass({ tenantId: "t1", actor: owner(), classId: cls.id, sectionId: sec.id,
    code: "art", nameEn: "Art", kind: "optional" });
  assert.throws(() => svc.addSubjectToClass({ tenantId: "t1", actor: owner(), classId: cls.id,
    sectionId: sec.id, code: "art", nameEn: "Art" }), (e) => e.code === "DUPLICATE");
  // section from another class/tenant cannot be linked
  assert.throws(() => svc.addSubjectToClass({ tenantId: "t1", actor: owner(),
    classId: r.classes[0].id, sectionId: sec.id, code: "music", nameEn: "Music" }),
    (e) => e.code === "NOT_FOUND");

  const term = svc.addTerm({ tenantId: "t1", actor: owner(), nameEn: "Extra", academicYear: 2027,
    startsOn: "2027-01-01", endsOn: "2027-06-30" });
  assert.equal(term.code, "term-1");
  assert.throws(() => svc.addTerm({ tenantId: "t1", actor: owner(), nameEn: "Overlap",
    academicYear: 2027, startsOn: "2027-06-01", endsOn: "2027-12-31" }), /overlaps/);

  const archived = svc.archiveClass({ tenantId: "t1", actor: owner(), classId: cls.id });
  assert.equal(archived.status, "archived");
  assert.ok(archived.sections.every((s) => s.status === "archived"));
  assert.ok(!svc.listClasses({ tenantId: "t1", actor: owner() }).some((c) => c.id === cls.id));
  assert.throws(() => svc.addSection({ tenantId: "t1", actor: owner(), classId: cls.id, name: "C" }),
    (e) => e.code === "INVALID_STATE");
  assert.ok(svc.auditLog({ tenantId: "t1", actor: owner() }).length >= 5);
});

// ---- kill-switch ----
test("kill-switch blocks onboarding/mutations, reads stay, disable needs actor+reason", () => {
  const svc = make(); onboard(svc);
  assert.throws(() => svc.killSwitch.set("onboarding", false, { by: "ops1" }), (e) => e.code === "REASON_REQUIRED");
  assert.throws(() => svc.killSwitch.set("bogus", false, { by: "ops1", reason: "x" }), (e) => e.code === "UNKNOWN_FLAG");
  svc.killSwitch.set("structureMutation", false, { by: "ops1", reason: "maintenance" });
  assert.throws(() => svc.addClass({ tenantId: "t1", actor: owner(), code: "x-1", nameEn: "X" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.ok(svc.listClasses({ tenantId: "t1", actor: owner() }).length > 0); // reads stay
  svc.killSwitch.set("module", false, { by: "ops1", reason: "incident" });
  const svc2 = make(); svc2.killSwitch.set("onboarding", false, { by: "ops1", reason: "freeze" });
  assert.throws(() => onboard(svc2), (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.killSwitch.snapshot().history.length, 2);
});

test("templates cover exactly the institution types", () => {
  assert.deepEqual(Object.keys(TEMPLATES).sort(), [...INSTITUTION_TYPES].sort());
});
