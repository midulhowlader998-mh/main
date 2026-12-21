/**
 * Steps 246-250 (admission): institution type, guardian consent for a
 * minor, age eligibility, class-section allocation with its own seat
 * ceiling, decision/seat-allocation counts, idempotent application
 * creation, and bn/en screens. Existing behaviour is covered by
 * admission.test.js / routes.test.js; attacks live in security.test.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdmissionService, createAdmissionRoutes,
  screenForApplication, screenForGuardian, screenForReviewQueue } from "../index.js";

let seq = 0;
function makeService() {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new AdmissionService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
  });
  return { svc, advanceDays: (d) => { clock += d * 86400000; } };
}
const throws = (fn, code) => assert.throws(fn, (e) => e.code === code, code);
const GUARDIAN = { guardianId: "guardian-1", name: "রহিমা বেগম", relation: "মা",
  phone: "01000000000", email: "guardian@example.com" };

function openCycle(svc, over = {}) {
  const c = svc.createCycle({ actorId: "admin1", institutionId: "inst1",
    title: "ষষ্ঠ শ্রেণি ভর্তি ২০২৬", program: "Class 6", capacity: 2,
    institutionType: "school", classId: "class-6", reviewerIds: ["rev1"],
    sections: [{ sectionId: "sec-a", label: "ক", capacity: 1 },
               { sectionId: "sec-b", label: "খ", capacity: 1 }],
    requiredDocuments: [{ key: "birth_certificate", label: "জন্ম নিবন্ধন" }],
    ...over });
  svc.openCycle(c.id, { actorId: "admin1" });
  return svc.getCycle(c.id);
}
function minorApplication(svc, cycle, applicantId, over = {}) {
  const app = svc.createApplication(cycle.id, { applicantId,
    fullName: `শিক্ষার্থী ${applicantId}`, dateOfBirth: "2014-06-15",
    guardian: GUARDIAN, preferredSectionId: "sec-a", ...over });
  svc.uploadDocument(app.id, "birth_certificate",
    { applicantId, fileRef: `files/${applicantId}/bc.pdf` });
  return app;
}
function readyMinor(svc, cycle, applicantId, over = {}) {
  const app = minorApplication(svc, cycle, applicantId, over);
  svc.recordGuardianConsent(app.id, { guardianId: "guardian-1" });
  svc.submitApplication(app.id, { applicantId });
  svc.verifyDocument(app.id, "birth_certificate", { actorId: "rev1" });
  return svc.getApplication(app.id, { applicantId });
}

test("247 main flow: minor + guardian consent + section allocation + enrol, counts reconcile", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  assert.equal(c.institutionType, "school");
  const a1 = readyMinor(svc, c, "a1");
  const offered = svc.approveApplication(a1.id, { actorId: "rev1" });
  assert.equal(offered.status, "offered");
  assert.equal(offered.sectionId, "sec-a", "preferred section honoured at offer");
  svc.acceptOffer(a1.id, { applicantId: "a1" });
  const enrolled = svc.enrolApplication(a1.id, { applicantId: "a1" });
  assert.equal(enrolled.status, "enrolled");
  assert.equal(enrolled.sectionId, "sec-a");
  const alloc = svc.listSeatAllocations(c.id, { actorId: "rev1" });
  assert.deepEqual(alloc.sections.map((x) => [x.sectionId, x.allocated, x.available]),
    [["sec-a", 1, 0], ["sec-b", 0, 1]]);
  assert.equal(alloc.allocations.length, 1);
  const s = svc.summary(c.id);
  assert.equal(s.seatAllocations.assignedToSection, 1);
  assert.deepEqual(s.seatAllocations.bySection, { "sec-a": 1, "sec-b": 0 });
  assert.ok(s.decisions >= 1);
  const decisions = svc.listDecisions(c.id, { actorId: "admin1" });
  assert.deepEqual(decisions.map((d) => d.decision), ["approved_offered"]);
});

test("246/249 guardian gate: minor cannot submit without the declared guardian's own consent", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const noGuardian = svc.createApplication(c.id, { applicantId: "a1",
    fullName: "A", dateOfBirth: "2014-06-15" });
  svc.uploadDocument(noGuardian.id, "birth_certificate",
    { applicantId: "a1", fileRef: "files/a1/bc.pdf" });
  throws(() => svc.submitApplication(noGuardian.id, { applicantId: "a1" }),
    "GUARDIAN_CONSENT_REQUIRED");
  const app = minorApplication(svc, c, "a2");
  throws(() => svc.submitApplication(app.id, { applicantId: "a2" }),
    "GUARDIAN_CONSENT_REQUIRED");
  // Applicant naming the guardian is not consent; only guardian's call is.
  throws(() => svc.recordGuardianConsent(app.id, { guardianId: "a2" }), "FORBIDDEN");
  throws(() => svc.recordGuardianConsent(app.id, { guardianId: "guardian-2" }), "FORBIDDEN");
  const consented = svc.recordGuardianConsent(app.id, { guardianId: "guardian-1" });
  assert.equal(consented.guardianConsentBy, "guardian-1");
  assert.ok(consented.guardianConsentAt);
  assert.equal(svc.submitApplication(app.id, { applicantId: "a2" }).status, "submitted");
  // Changing the guardian after consent clears the old consent.
  const app2 = minorApplication(svc, c, "a3");
  svc.recordGuardianConsent(app2.id, { guardianId: "guardian-1" });
  const changed = svc.updateApplication(app2.id,
    { guardian: { ...GUARDIAN, guardianId: "guardian-9" } }, { applicantId: "a3" });
  assert.equal(changed.guardianConsentAt, null);
  throws(() => svc.submitApplication(app2.id, { applicantId: "a3" }),
    "GUARDIAN_CONSENT_REQUIRED");
  // Declared minor stays minor even with an adult date of birth.
  const declared = svc.createApplication(c.id, { applicantId: "a4", fullName: "D",
    dateOfBirth: "2000-01-01", isMinor: true });
  svc.uploadDocument(declared.id, "birth_certificate",
    { applicantId: "a4", fileRef: "files/a4/bc.pdf" });
  throws(() => svc.submitApplication(declared.id, { applicantId: "a4" }),
    "GUARDIAN_CONSENT_REQUIRED");
});

test("249 age eligibility: bounds enforced at submit, missing DOB is honest failure", () => {
  const { svc } = makeService();
  const c = openCycle(svc, { eligibility: { minAgeYears: 10, maxAgeYears: 13 } });
  const tooYoung = minorApplication(svc, c, "a1", { dateOfBirth: "2019-06-15" });
  svc.recordGuardianConsent(tooYoung.id, { guardianId: "guardian-1" });
  throws(() => svc.submitApplication(tooYoung.id, { applicantId: "a1" }), "NOT_ELIGIBLE");
  const noDob = svc.createApplication(c.id, { applicantId: "a2", fullName: "B" });
  svc.uploadDocument(noDob.id, "birth_certificate",
    { applicantId: "a2", fileRef: "files/a2/bc.pdf" });
  throws(() => svc.submitApplication(noDob.id, { applicantId: "a2" }),
    "ELIGIBILITY_UNVERIFIED");
  const ok = readyMinor(svc, c, "a3"); // 11 years old at the fixed clock
  assert.equal(ok.status, "submitted");
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1",
    title: "X", capacity: 1, eligibility: { minAgeYears: 13, maxAgeYears: 10 } }),
    "VALIDATION_FAILED");
  throws(() => svc.createApplication(c.id, { applicantId: "a9", fullName: "Z",
    dateOfBirth: "2030-01-01" }), "VALIDATION_FAILED");
});

test("249 section ceiling: last section seat, full preferred section, change with reason, enrol gate", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const a1 = readyMinor(svc, c, "a1");
  const a2 = readyMinor(svc, c, "a2"); // also prefers sec-a (capacity 1)
  assert.equal(svc.approveApplication(a1.id, { actorId: "rev1" }).sectionId, "sec-a");
  const second = svc.approveApplication(a2.id, { actorId: "rev1" });
  assert.equal(second.status, "offered", "cycle seat still offered");
  assert.equal(second.sectionId, null, "full preferred section is not over-allocated");
  throws(() => svc.assignSection(a2.id, "sec-a", { actorId: "rev1" }), "SECTION_FULL");
  svc.acceptOffer(a2.id, { applicantId: "a2" });
  throws(() => svc.enrolApplication(a2.id, { applicantId: "a2" }), "SECTION_NOT_ASSIGNED");
  assert.equal(svc.assignSection(a2.id, "sec-b", { actorId: "rev1" }).sectionId, "sec-b");
  assert.equal(svc.enrolApplication(a2.id, { applicantId: "a2" }).status, "enrolled");
  // Section change after enrolment needs a reason and frees the old seat;
  // sec-a is full (a1), so the change is refused until a1 leaves it.
  throws(() => svc.assignSection(a2.id, "sec-a", { actorId: "rev1" }), "VALIDATION_FAILED");
  throws(() => svc.assignSection(a2.id, "sec-a",
    { actorId: "rev1", reason: "অভিভাবকের অনুরোধ" }), "SECTION_FULL");
});

test("249 section change frees old seat and is written to decision history", () => {
  const { svc } = makeService();
  const c = openCycle(svc, { capacity: 3,
    sections: [{ sectionId: "sec-a", label: "ক", capacity: 1 },
               { sectionId: "sec-b", label: "খ", capacity: 2 }] });
  const a1 = readyMinor(svc, c, "a1");
  svc.approveApplication(a1.id, { actorId: "rev1" });
  const moved = svc.assignSection(a1.id, "sec-b",
    { actorId: "rev1", reason: "বন্ধুর সঙ্গে একই সেকশন" });
  assert.equal(moved.sectionId, "sec-b");
  const alloc = svc.listSeatAllocations(c.id, { actorId: "admin1" });
  assert.deepEqual(alloc.sections.map((x) => [x.sectionId, x.allocated]),
    [["sec-a", 0], ["sec-b", 1]]);
  const decisions = svc.listDecisions(c.id, { actorId: "admin1" });
  const change = decisions.find((d) => d.decision === "section_changed");
  assert.equal(change.reason, "বন্ধুর সঙ্গে একই সেকশন");
  // Withdrawal frees both the cycle seat and the section seat.
  svc.withdrawApplication(a1.id, { applicantId: "a1", reason: "অন্য স্কুলে ভর্তি" });
  const after = svc.listSeatAllocations(c.id, { actorId: "admin1" });
  assert.equal(after.seats.allocated, 0);
  assert.deepEqual(after.sections.map((x) => x.allocated), [0, 0]);
  assert.equal(after.allocations.length, 0);
});

test("249 cycle shape: institution types, section sum, freeze after submission, capacity floor", () => {
  const { svc } = makeService();
  for (const institutionType of
    ["school", "college", "madrasa", "university", "polytechnic", "coaching"]) {
    const c = svc.createCycle({ actorId: "admin1", institutionId: "inst1",
      title: institutionType, capacity: 1, institutionType });
    assert.equal(c.institutionType, institutionType);
  }
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1",
    title: "X", capacity: 1, institutionType: "kindergarten" }), "VALIDATION_FAILED");
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1",
    title: "X", capacity: 1,
    sections: [{ sectionId: "s1", capacity: 1 }, { sectionId: "s2", capacity: 1 }] }),
    "VALIDATION_FAILED");
  throws(() => svc.createCycle({ actorId: "admin1", institutionId: "inst1",
    title: "X", capacity: 2,
    sections: [{ sectionId: "s1", capacity: 1 }, { sectionId: "s1", capacity: 1 }] }),
    "VALIDATION_FAILED");
  const c = openCycle(svc);
  throws(() => svc.setCapacity(c.id, 1, { actorId: "admin1" }),
    "CAPACITY_BELOW_ALLOCATED"); // sections promise 2
  readyMinor(svc, c, "a1");
  throws(() => svc.updateCycle(c.id,
    { sections: [{ sectionId: "sec-a", capacity: 2 }] }, { actorId: "admin1" }),
    "CYCLE_LOCKED");
  throws(() => svc.updateCycle(c.id,
    { eligibility: { minAgeYears: 9 } }, { actorId: "admin1" }), "CYCLE_LOCKED");
  throws(() => svc.createApplication(c.id, { applicantId: "a9", fullName: "Z",
    preferredSectionId: "sec-zzz" }), "VALIDATION_FAILED");
});

test("249 idempotent application creation: same key+data returns same, different data conflicts", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const body = { applicantId: "a1", fullName: "A", idempotencyKey: "key-1" };
  const first = svc.createApplication(c.id, body);
  const again = svc.createApplication(c.id, body);
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(svc.summary(c.id).applications, 1);
  throws(() => svc.createApplication(c.id,
    { ...body, fullName: "Different" }), "IDEMPOTENCY_CONFLICT");
  assert.equal(JSON.stringify(first).includes("key-1"), false, "key never leaks");
  assert.equal(JSON.stringify(svc.listAudit()).includes("key-1"), false);
});

test("248 guardian view + screens: bn/en, honest empty, no document/contact leak, escaped", () => {
  const { svc } = makeService();
  const c = openCycle(svc);
  const a1 = readyMinor(svc, c, "a1", { fullName: "<script>x</script>" });
  svc.approveApplication(a1.id, { actorId: "rev1" });
  const view = svc.guardianView(a1.id, { guardianId: "guardian-1" });
  assert.equal(view.status, "offered");
  assert.equal(view.sectionId, "sec-a");
  const flat = JSON.stringify(view);
  for (const secret of ["files/", "01000000000", "guardian@example.com", "answers"])
    assert.equal(flat.includes(secret), false, `guardian view leaks ${secret}`);
  const bn = screenForGuardian(view, "bn");
  assert.match(bn, /আসন প্রস্তাবিত/);
  assert.match(bn, /সেকশন: sec-a/);
  assert.equal(bn.includes("<script>"), false, "name is escaped");
  assert.match(screenForGuardian(view, "en"), /Seat offered/);
  assert.match(screenForGuardian(null, "bn"), /এখনো কোনো আবেদন নেই/);
  const own = svc.getApplication(a1.id, { applicantId: "a1" });
  assert.match(screenForApplication(own, "bn"), /জন্ম নিবন্ধন/);
  assert.match(screenForApplication(own, "en"), /Verified/);
  const queue = svc.listApplications(c.id, { actorId: "rev1" });
  assert.match(screenForReviewQueue(queue, "bn"), /পর্যালোচনা-সারি/);
  assert.match(screenForReviewQueue([], "en"), /No applications yet/);
  assert.match(bn, /min-height:44px/);
});

test("248 routes: guardian consent/view, assign-section, decisions, seat-allocations", async () => {
  const { svc } = makeService();
  const routes = createAdmissionRoutes(svc);
  const handler = (method, path) => {
    const r = routes.find((x) => x.method === method && x.path === path);
    assert.ok(r, `${method} ${path}`);
    return r.handler;
  };
  const owner = { accountId: "admin1", tenantId: "inst1", tenantRole: "owner",
    permissions: ["tenant.admission.manage", "tenant.admission.review",
      "tenant.admission.read"], params: {}, query: {}, body: {} };
  const cycle = await handler("POST", "/api/v1/admission/cycles")({ ...owner, body: {
    title: "ভর্তি", capacity: 1, institutionType: "madrasa", classId: "class-6",
    sections: [{ sectionId: "sec-a", label: "ক", capacity: 1 }],
    requiredDocuments: [{ key: "birth_certificate", label: "জন্ম নিবন্ধন" }],
    reviewerIds: ["rev1"] } });
  assert.equal(cycle.body.institutionType, "madrasa");
  await handler("POST", "/api/v1/admission/cycles/:id/open")(
    { ...owner, params: { id: cycle.body.id } });
  const applicant = { accountId: "a1", tenantId: null, tenantRole: null,
    permissions: [], params: {}, query: {}, body: {} };
  const app = await handler("POST", "/api/v1/admission/cycles/:id/applications")(
    { ...applicant, params: { id: cycle.body.id }, body: {
      fullName: "শিক্ষার্থী", dateOfBirth: "2014-06-15", guardian: GUARDIAN,
      preferredSectionId: "sec-a", guardianId: "spoofed" } });
  // Body guardianId spoof gains nothing: consent needs the guardian session.
  await assert.rejects(
    handler("POST", "/api/v1/admission/applications/:id/guardian-consent")(
      { ...applicant, params: { id: app.body.id }, body: { guardianId: "guardian-1" } }),
    (e) => e.status === 403);
  const guardianCtx = { ...applicant, accountId: "guardian-1" };
  const consented = await handler(
    "POST", "/api/v1/admission/applications/:id/guardian-consent")(
    { ...guardianCtx, params: { id: app.body.id } });
  assert.equal(consented.body.guardianConsentBy, "guardian-1");
  const view = await handler("GET", "/api/v1/admission/applications/:id/guardian-view")(
    { ...guardianCtx, params: { id: app.body.id } });
  assert.equal(view.body.status, "draft");
  await handler("POST", "/api/v1/admission/applications/:id/documents/:key")(
    { ...applicant, params: { id: app.body.id, key: "birth_certificate" },
      body: { fileRef: "files/a1/bc.pdf" } });
  await handler("POST", "/api/v1/admission/applications/:id/submit")(
    { ...applicant, params: { id: app.body.id } });
  const reviewer = { ...owner, accountId: "rev1", tenantRole: "manager",
    permissions: ["tenant.admission.review", "tenant.admission.read"] };
  await handler("POST", "/api/v1/admission/applications/:id/documents/:key/verify")(
    { ...reviewer, params: { id: app.body.id, key: "birth_certificate" } });
  await handler("POST", "/api/v1/admission/applications/:id/approve")(
    { ...reviewer, params: { id: app.body.id } });
  const decisions = await handler("GET", "/api/v1/admission/cycles/:id/decisions")(
    { ...reviewer, params: { id: cycle.body.id } });
  assert.deepEqual(decisions.body.decisions.map((d) => d.decision), ["approved_offered"]);
  const alloc = await handler("GET", "/api/v1/admission/cycles/:id/seat-allocations")(
    { ...reviewer, params: { id: cycle.body.id } });
  assert.equal(alloc.body.sections[0].allocated, 1);
  const assigned = await handler(
    "POST", "/api/v1/admission/applications/:id/assign-section")(
    { ...reviewer, params: { id: app.body.id }, body: { sectionId: "sec-a" } });
  assert.equal(assigned.body.sectionId, "sec-a");
});
