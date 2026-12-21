/**
 * Step 250 (admission security): every attack runs directly at the
 * service/API layer, bypassing any screen. Other people's applications,
 * seat-rule bypass, child document leaks, guardian impersonation and
 * fake-data enrolment must all fail.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdmissionService, createAdmissionRoutes } from "../index.js";

let seq = 0;
function makeService() {
  const svc = new AdmissionService({
    now: () => "2026-01-01T10:00:00.000Z",
    idGen: (p) => `${p}_${++seq}`,
  });
  const c = svc.createCycle({ actorId: "admin1", institutionId: "inst1",
    title: "ভর্তি", capacity: 1, institutionType: "school",
    sections: [{ sectionId: "sec-a", label: "ক", capacity: 1 }],
    reviewerIds: ["rev1"],
    requiredDocuments: [{ key: "birth_certificate", label: "জন্ম নিবন্ধন" }] });
  svc.openCycle(c.id, { actorId: "admin1" });
  return { svc, cycle: svc.getCycle(c.id) };
}
const throws = (fn, code) => assert.throws(fn, (e) => e.code === code, code);
const GUARDIAN = { guardianId: "guardian-1", name: "মা", relation: "মা",
  phone: "01000000000" };
function readyMinor(svc, cycle, applicantId) {
  const app = svc.createApplication(cycle.id, { applicantId, fullName: applicantId,
    dateOfBirth: "2014-06-15", guardian: GUARDIAN, preferredSectionId: "sec-a" });
  svc.uploadDocument(app.id, "birth_certificate",
    { applicantId, fileRef: `files/${applicantId}/bc.pdf` });
  svc.recordGuardianConsent(app.id, { guardianId: "guardian-1" });
  svc.submitApplication(app.id, { applicantId });
  svc.verifyDocument(app.id, "birth_certificate", { actorId: "rev1" });
  return app;
}

test("other applicant / other guardian cannot read, consent, or act", () => {
  const { svc, cycle } = makeService();
  const app = readyMinor(svc, cycle, "a1");
  throws(() => svc.getApplication(app.id, { applicantId: "a2" }), "FORBIDDEN");
  throws(() => svc.listDocuments(app.id, { applicantId: "a2" }), "FORBIDDEN");
  throws(() => svc.guardianView(app.id, { guardianId: "guardian-2" }),
    "APPLICATION_NOT_FOUND");
  throws(() => svc.guardianView(app.id, { guardianId: "a1" }),
    "APPLICATION_NOT_FOUND");
  throws(() => svc.withdrawApplication(app.id, { applicantId: "guardian-1" }),
    "FORBIDDEN");
  throws(() => svc.updateApplication(app.id, { fullName: "Hijack" },
    { applicantId: "guardian-1" }), "FORBIDDEN");
  // Guardian view carries no child document reference or contact data.
  const view = JSON.stringify(svc.guardianView(app.id, { guardianId: "guardian-1" }));
  assert.equal(view.includes("files/"), false);
  assert.equal(view.includes("01000000000"), false);
});

test("seat rule cannot be bypassed: full cycle waitlists, section ceiling holds, force fields ignored", async () => {
  const { svc, cycle } = makeService();
  const a1 = readyMinor(svc, cycle, "a1");
  const a2 = readyMinor(svc, cycle, "a2");
  assert.equal(svc.approveApplication(a1.id, { actorId: "rev1" }).status, "offered");
  const second = svc.approveApplication(a2.id, { actorId: "rev1" });
  assert.equal(second.status, "waitlisted");
  assert.equal(second.sectionId, null);
  assert.equal(svc.getCycle(cycle.id).seats.allocated, 1);
  // Direct API attack with force/status/capacity in the body.
  const routes = createAdmissionRoutes(svc);
  const approve = routes.find((r) => r.method === "POST" &&
    r.path === "/api/v1/admission/applications/:id/approve");
  const res = await approve.handler({ accountId: "rev1", tenantId: "inst1",
    tenantRole: "manager", permissions: ["tenant.admission.review"],
    params: { id: a2.id }, query: {},
    body: { force: true, status: "enrolled", capacity: 99, sectionId: "sec-a" } });
  assert.equal(res.body.status, "waitlisted");
  assert.equal(svc.getCycle(cycle.id).capacity, 1);
  throws(() => svc.assignSection(a2.id, "sec-a", { actorId: "rev1" }), "INVALID_STATE");
  throws(() => svc.enrolApplication(a2.id, { applicantId: "a2" }), "INVALID_STATE");
});

test("guardian impersonation and fake consent fail at service and route layer", async () => {
  const { svc, cycle } = makeService();
  const app = svc.createApplication(cycle.id, { applicantId: "a1", fullName: "A",
    dateOfBirth: "2014-06-15",
    guardian: { ...GUARDIAN, consentGiven: true, guardianConsentAt: "2026-01-01" } });
  const created = svc.getApplication(app.id, { applicantId: "a1" });
  assert.equal(created.guardianConsentAt, null, "declared consent is not consent");
  assert.equal("consentGiven" in created.guardian, false);
  svc.uploadDocument(app.id, "birth_certificate",
    { applicantId: "a1", fileRef: "files/a1/bc.pdf" });
  throws(() => svc.submitApplication(app.id, { applicantId: "a1" }),
    "GUARDIAN_CONSENT_REQUIRED");
  const routes = createAdmissionRoutes(svc);
  const consent = routes.find((r) => r.path.endsWith("/guardian-consent"));
  await assert.rejects(consent.handler({ accountId: "a1", tenantId: null,
    tenantRole: null, permissions: [], params: { id: app.id }, query: {},
    body: { guardianId: "guardian-1" } }), (e) => e.status === 403);
  // Staff cannot consent on the guardian's behalf either.
  throws(() => svc.recordGuardianConsent(app.id, { guardianId: "admin1" }), "FORBIDDEN");
  throws(() => svc.recordGuardianConsent(app.id, { guardianId: "rev1" }), "FORBIDDEN");
});

test("cross-tenant staff get 404 on new routes; non-staff cannot list decisions/allocations", async () => {
  const { svc, cycle } = makeService();
  const app = readyMinor(svc, cycle, "a1");
  svc.approveApplication(app.id, { actorId: "rev1" });
  const routes = createAdmissionRoutes(svc);
  const call = (method, path, ctx) => routes
    .find((r) => r.method === method && r.path === path).handler(ctx);
  const foreign = { accountId: "rev1", tenantId: "inst2", tenantRole: "owner",
    permissions: ["tenant.admission.manage", "tenant.admission.review",
      "tenant.admission.read"], query: {}, body: {} };
  await assert.rejects(call("GET", "/api/v1/admission/cycles/:id/decisions",
    { ...foreign, params: { id: cycle.id } }), (e) => e.status === 404);
  await assert.rejects(call("GET", "/api/v1/admission/cycles/:id/seat-allocations",
    { ...foreign, params: { id: cycle.id } }), (e) => e.status === 404);
  await assert.rejects(call("POST", "/api/v1/admission/applications/:id/assign-section",
    { ...foreign, params: { id: app.id }, body: { sectionId: "sec-a" } }),
    (e) => e.status === 404);
  throws(() => svc.listDecisions(cycle.id, { actorId: "a1" }), "FORBIDDEN");
  throws(() => svc.listSeatAllocations(cycle.id, { actorId: "guardian-1" }), "FORBIDDEN");
  throws(() => svc.assignSection(app.id, "sec-a", { actorId: "a1" }), "FORBIDDEN");
  throws(() => svc.assignSection(app.id, "sec-a", { actorId: "guardian-1" }), "FORBIDDEN");
});

test("mass assignment: status/section/consent/capacity in create bodies are ignored", () => {
  const { svc, cycle } = makeService();
  const app = svc.createApplication(cycle.id, { applicantId: "a1", fullName: "A",
    status: "enrolled", sectionId: "sec-a", guardianConsentAt: "2026-01-01",
    score: 100, institutionId: "inst2" });
  assert.equal(app.status, "draft");
  assert.equal(app.sectionId, null);
  assert.equal(app.guardianConsentAt, null);
  assert.equal(app.score, null);
});

test("audit and decision history are append-only from outside; order is provable", () => {
  const { svc, cycle } = makeService();
  const app = readyMinor(svc, cycle, "a1");
  svc.approveApplication(app.id, { actorId: "rev1" });
  const audit = svc.listAudit();
  audit[0].action = "tampered";
  audit.length = 0;
  assert.ok(svc.listAudit().length > 0);
  assert.notEqual(svc.listAudit()[0].action, "tampered");
  const decisions = svc.listDecisions(cycle.id, { actorId: "admin1" });
  decisions[0].decision = "rejected";
  assert.equal(svc.listDecisions(cycle.id, { actorId: "admin1" })[0].decision,
    "approved_offered");
  const actions = svc.listAudit().map((a) => a.action);
  assert.ok(actions.indexOf("application.guardian_consent") <
    actions.indexOf("application.submitted"));
  assert.ok(actions.indexOf("application.submitted") <
    actions.indexOf("application.offered"));
});

test("rate limit on new write paths; window is per actor", () => {
  const { svc, cycle } = makeService();
  for (let i = 0; i < 120; i += 1) {
    const app = svc.createApplication(cycle.id,
      { applicantId: "spammer", fullName: "S", idempotencyKey: `k-${i}` })
      ;
    svc.withdrawApplication(app.id, { applicantId: "spammer" });
  }
  throws(() => svc.createApplication(cycle.id,
    { applicantId: "spammer", fullName: "S", idempotencyKey: "k-121" }),
    "RATE_LIMITED");
  const other = svc.createApplication(cycle.id,
    { applicantId: "a9", fullName: "Fine" });
  assert.equal(other.status, "draft");
});

test("rejection reason reaches applicant and guardian; re-application after rejection works", () => {
  const { svc, cycle } = makeService();
  const app = readyMinor(svc, cycle, "a1");
  svc.rejectApplication(app.id, { actorId: "rev1", reason: "আসন সীমিত, মেধাক্রমে পিছিয়ে" });
  assert.equal(svc.getApplication(app.id, { applicantId: "a1" }).decisionReason,
    "আসন সীমিত, মেধাক্রমে পিছিয়ে");
  assert.equal(svc.guardianView(app.id, { guardianId: "guardian-1" }).decisionReason,
    "আসন সীমিত, মেধাক্রমে পিছিয়ে");
  const again = readyMinor(svc, cycle, "a1");
  assert.notEqual(again.id, app.id);
  assert.equal(svc.approveApplication(again.id, { actorId: "rev1" }).status, "offered");
  const s = svc.summary(cycle.id);
  assert.equal(s.applications, 2);
  assert.equal(s.byStatus.rejected, 1);
  assert.equal(s.byStatus.offered, 1);
});
