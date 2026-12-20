/**
 * Wave 12 Dev2: admission HTTP routes — staff gates declared,
 * applicant authenticated/own-only, cycle institution forced to
 * the bound tenant, cross-tenant staff access is 404, sanitized
 * catalog, self-review refused. Gate enforcement itself is proven
 * over real HTTP in server/tests/education-wiring.test.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdmissionService, createAdmissionRoutes } from "../index.js";

function setup() {
  const svc = new AdmissionService({ now: () => "2026-12-20T10:00:00.000Z" });
  return { svc, routes: createAdmissionRoutes(svc) };
}
function handler(routes, method, pattern) {
  const route = routes.find((r) => r.method === method && r.path === pattern);
  assert.ok(route, `${method} ${pattern} exists`);
  return route;
}
const ctx = (over = {}) => ({
  accountId: "owner-1", tenantId: "tenant-1", tenantRole: "owner",
  permissions: ["tenant.admission.read", "tenant.admission.review",
    "tenant.admission.manage"],
  params: {}, query: {}, body: {}, headers: {}, ...over,
});
const reviewer = (over = {}) => ctx({
  accountId: "reviewer-1", tenantRole: "manager",
  permissions: ["tenant.admission.read", "tenant.admission.review"], ...over,
});
const applicant = (id = "applicant-1", over = {}) => ctx({
  accountId: id, tenantId: null, tenantRole: null, permissions: [], ...over,
});

async function openCycle(routes) {
  const cycle = await handler(routes, "POST", "/api/v1/admission/cycles")
    .handler(ctx({ body: {
      title: "Class 6 Admission 2026", program: "Class 6", capacity: 1,
      reviewerIds: ["reviewer-1"],
      requiredDocuments: [{ key: "transcript", label: "Transcript" }],
      institutionId: "victim-tenant", actorId: "spoofed",
    } }));
  assert.equal(cycle.body.institutionId, "tenant-1", "body institutionId ignored");
  assert.equal(cycle.body.createdBy, "owner-1", "body actorId ignored");
  await handler(routes, "POST", "/api/v1/admission/cycles/:id/open")
    .handler(ctx({ params: { id: cycle.body.id } }));
  return cycle.body.id;
}

test("route table: 30 routes, manage/review/authenticated gates only", () => {
  const { routes } = setup();
  assert.equal(routes.length, 30);
  for (const r of routes) {
    assert.match(r.permission,
      /^tenant\.admission\.(manage|review)$|^authenticated$/,
      `${r.method} ${r.path}`);
  }
});

test("catalog: open cycles sanitized, draft cycles invisible to applicants", async () => {
  const { routes } = setup();
  const draft = await handler(routes, "POST", "/api/v1/admission/cycles")
    .handler(ctx({ body: { title: "Draft cycle", capacity: 10 } }));
  const catalog = await handler(routes, "GET", "/api/v1/admission/cycles")
    .handler(applicant("applicant-1", { query: { institutionId: "tenant-1" } }));
  assert.deepEqual(catalog.body.cycles, [], "draft not in catalog");
  await assert.rejects(
    handler(routes, "GET", "/api/v1/admission/cycles/:id")
      .handler(applicant("applicant-1", { params: { id: draft.body.id } })),
    (err) => err.code === "CYCLE_NOT_FOUND" && err.status === 404);

  const cycleId = await openCycle(routes);
  const seen = await handler(routes, "GET", "/api/v1/admission/cycles/:id")
    .handler(applicant("applicant-1", { params: { id: cycleId } }));
  assert.equal(seen.status, 200);
  assert.ok(!("reviewerIds" in seen.body), "staff ids not in catalog view");
  assert.ok(!("createdBy" in seen.body));
  const staffSeen = await handler(routes, "GET", "/api/v1/admission/cycles/:id")
    .handler(reviewer({ params: { id: cycleId } }));
  assert.deepEqual(staffSeen.body.reviewerIds, ["reviewer-1"]);
});

test("applicant flow is own-only; staff review offers the seat", async () => {
  const { routes } = setup();
  const cycleId = await openCycle(routes);
  const app = await handler(routes, "POST", "/api/v1/admission/cycles/:id/applications")
    .handler(applicant("applicant-1", {
      params: { id: cycleId },
      body: { fullName: "Ayesha", applicantId: "victim-9" },
    }));
  assert.equal(app.status, 201);
  assert.equal(app.body.applicantId, "applicant-1", "body applicantId ignored");
  const appId = app.body.id;

  await assert.rejects(
    handler(routes, "GET", "/api/v1/admission/applications/:id")
      .handler(applicant("applicant-2", { params: { id: appId } })),
    (err) => err.code === "APPLICATION_NOT_FOUND");
  await assert.rejects(
    handler(routes, "POST", "/api/v1/admission/applications/:id/submit")
      .handler(applicant("applicant-2", { params: { id: appId } })),
    (err) => err.code === "FORBIDDEN", "service own-check");

  await handler(routes, "POST", "/api/v1/admission/applications/:id/documents/:key")
    .handler(applicant("applicant-1", {
      params: { id: appId, key: "transcript" }, body: { fileRef: "file-1" },
    }));
  await handler(routes, "POST", "/api/v1/admission/applications/:id/submit")
    .handler(applicant("applicant-1", { params: { id: appId } }));
  await handler(routes, "POST", "/api/v1/admission/applications/:id/start-review")
    .handler(reviewer({ params: { id: appId } }));
  await handler(routes, "POST", "/api/v1/admission/applications/:id/documents/:key/verify")
    .handler(reviewer({ params: { id: appId, key: "transcript" } }));
  const offered = await handler(routes, "POST", "/api/v1/admission/applications/:id/approve")
    .handler(reviewer({ params: { id: appId } }));
  assert.equal(offered.body.status, "offered");
  await handler(routes, "POST", "/api/v1/admission/applications/:id/accept-offer")
    .handler(applicant("applicant-1", { params: { id: appId } }));
  const enrolled = await handler(routes, "POST", "/api/v1/admission/applications/:id/enrol")
    .handler(applicant("applicant-1", { params: { id: appId } }));
  assert.equal(enrolled.body.status, "enrolled");
});

test("cross-tenant staff get 404; self-review refused", async () => {
  const { routes } = setup();
  const cycleId = await openCycle(routes);
  const app = await handler(routes, "POST", "/api/v1/admission/cycles/:id/applications")
    .handler(applicant("reviewer-1", {
      params: { id: cycleId }, body: { fullName: "Reviewer Self" },
    }));
  const otherTenant = (over = {}) => ctx({
    accountId: "owner-2", tenantId: "tenant-2", ...over,
  });
  await assert.rejects(
    handler(routes, "GET", "/api/v1/admission/cycles/:id/applications")
      .handler(otherTenant({ params: { id: cycleId } })),
    (err) => err.code === "CYCLE_NOT_FOUND");
  await assert.rejects(
    handler(routes, "POST", "/api/v1/admission/applications/:id/approve")
      .handler(otherTenant({ params: { id: app.body.id } })),
    (err) => err.code === "CYCLE_NOT_FOUND", "other tenant's application is hidden");

  // reviewer-1 applied to a cycle they review: no self-review.
  await handler(routes, "POST", "/api/v1/admission/applications/:id/documents/:key")
    .handler(applicant("reviewer-1", {
      params: { id: app.body.id, key: "transcript" }, body: { fileRef: "f" },
    }));
  await handler(routes, "POST", "/api/v1/admission/applications/:id/submit")
    .handler(applicant("reviewer-1", { params: { id: app.body.id } }));
  await assert.rejects(
    handler(routes, "POST", "/api/v1/admission/applications/:id/start-review")
      .handler(reviewer({ params: { id: app.body.id } })),
    (err) => err.code === "SELF_REVIEW_FORBIDDEN" && err.status === 403);
});
