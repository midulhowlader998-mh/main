/**
 * Wave 12 Dev2: institution HTTP routes — dotted gates declared,
 * session-forced actor/tenant, owner/admin writes, member reads,
 * duplicate onboarding replay, no idempotency internals leaked.
 * Gate enforcement itself is proven over real HTTP in
 * server/tests/education-wiring.test.js; here handlers are called
 * with the ctx the wiring layer builds.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionService, createInstitutionRoutes } from "../index.js";

function setup() {
  const svc = new InstitutionService({ now: () => "2026-12-20T10:00:00.000Z" });
  const routes = createInstitutionRoutes(svc);
  return { svc, routes };
}

/** Find a route by method + pattern, call it with params filled. */
function handler(routes, method, pattern) {
  const route = routes.find((r) => r.method === method && r.path === pattern);
  assert.ok(route, `${method} ${pattern} exists`);
  return route;
}
const ctx = (over = {}) => ({
  accountId: "owner-1", tenantId: "tenant-1", tenantRole: "owner",
  permissions: ["tenant.institution.read", "tenant.institution.manage"],
  params: {}, query: {}, body: {}, headers: {}, ...over,
});
const member = (over = {}) => ctx({
  accountId: "member-1", tenantRole: "member",
  permissions: ["tenant.institution.read"], ...over,
});

test("route table: 14 routes, only institution read/manage gates", () => {
  const { routes } = setup();
  assert.equal(routes.length, 14);
  for (const r of routes) {
    assert.match(r.permission, /^tenant\.institution\.(read|manage)$/,
      `${r.method} ${r.path}`);
    assert.ok(r.path.startsWith("/api/v1/institution"), r.path);
  }
  const manage = routes.filter((r) => r.permission.endsWith(".manage"));
  assert.ok(manage.every((r) => r.method !== "GET" || r.path.endsWith("/audit")),
    "only the audit read is manage-gated");
});

test("onboard forces tenant/actor from ctx; body spoofing is ignored", async () => {
  const { routes } = setup();
  const onboard = handler(routes, "POST", "/api/v1/institution/onboarding");
  const res = await onboard.handler(ctx({
    body: {
      type: "school", name: "Dhaka School", academicYear: 2026,
      idempotencyKey: "onboard-key-1",
      tenantId: "victim-tenant", actor: { accountId: "x", role: "owner" },
      tenantRole: "owner", isOps: true,
    },
  }));
  assert.equal(res.status, 201);
  assert.equal(res.body.institution.tenantId, "tenant-1");
  assert.equal(res.body.institution.createdBy, "owner-1");
  assert.ok(res.body.counts.classes > 0);
  assert.ok(!("idempotencyKey" in res.body.institution), "key never returned");
  assert.ok(!("fingerprint" in res.body.institution), "fingerprint never returned");

  const replay = await onboard.handler(ctx({
    body: { type: "school", name: "Dhaka School", academicYear: 2026,
      idempotencyKey: "onboard-key-1" },
  }));
  assert.equal(replay.status, 200, "duplicate replay is 200");
  assert.equal(replay.body.duplicate, true);
});

test("member reads structure but cannot write or read audit", async () => {
  const { routes } = setup();
  await handler(routes, "POST", "/api/v1/institution/onboarding").handler(ctx({
    body: { type: "college", name: "City College", academicYear: 2026,
      idempotencyKey: "onboard-key-2" },
  }));
  const summary = await handler(routes, "GET", "/api/v1/institution/summary")
    .handler(member());
  assert.equal(summary.status, 200);
  assert.ok(summary.body.counts.classes > 0);
  const classes = await handler(routes, "GET", "/api/v1/institution/classes")
    .handler(member());
  assert.ok(classes.body.classes.length > 0);

  // Even if a member reached the handler, the service role check
  // (membership-derived) refuses the write.
  await assert.rejects(
    handler(routes, "POST", "/api/v1/institution/classes").handler(member({
      body: { code: "class-11", nameEn: "Class 11", tenantRole: "owner" },
    })),
    (err) => err.code === "FORBIDDEN" && err.status === 403 && Boolean(err.messageBn));
  await assert.rejects(
    handler(routes, "GET", "/api/v1/institution/audit").handler(member()),
    (err) => err.code === "FORBIDDEN");
  const audit = await handler(routes, "GET", "/api/v1/institution/audit").handler(ctx());
  assert.equal(audit.status, 200);
  assert.ok(audit.body.audit.length >= 1);
});

test("cross-tenant class id is 404; missing tenantRole fails closed", async () => {
  const { routes } = setup();
  const made = await handler(routes, "POST", "/api/v1/institution/onboarding")
    .handler(ctx({ body: { type: "school", name: "A School", academicYear: 2026,
      idempotencyKey: "onboard-key-3" } }));
  const classId = made.body.classes[0].id;
  await assert.rejects(
    handler(routes, "GET", "/api/v1/institution/classes/:id").handler(ctx({
      tenantId: "tenant-2", accountId: "owner-2", params: { id: classId },
    })),
    (err) => err.code === "NOT_FOUND" && err.status === 404);
  await assert.rejects(
    handler(routes, "GET", "/api/v1/institution").handler(ctx({ tenantRole: null })),
    (err) => err.status === 400, "no membership role, no access");
});
