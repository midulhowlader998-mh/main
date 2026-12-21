/**
 * Steps 41-45 subdomain host wiring: route wrapping, host binding,
 * reserved fail-closed, per-IP bucket, error mapping, shared slug
 * truth with DomainsService. Handler-level (no HTTP server): the
 * coordinator mount + app.js result.headers application are NOT
 * proven here, and neither are live DNS/TLS or PostgreSQL —
 * dnsState must stay honest in every answer below.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSubdomainWiring, REPLACED_SLUG_ROUTES, subdomainHttpError,
} from "../wiring-steps-0041-0045.js";
import { DomainsService } from "../../modules/domains/service.js";
import { SubdomainError } from
  "../../modules/domains/subdomain/errors.js";

const OWNERS = { "acct-1": "tenant-1", "acct-2": "tenant-2" };
const authorize = ({ actorAccountId, tenantId }) =>
  OWNERS[actorAccountId] === tenantId;

function wiring(extra = {}) {
  const domains = new DomainsService({ rootDomain: "example.com" });
  const w = createSubdomainWiring({ authorize, domains, ...extra });
  const route = (method, path) =>
    w.routes.find((r) => r.method === method && r.path === path);
  const ctx = (over = {}) => ({
    accountId: "acct-1",
    tenantId: "tenant-1",
    params: {}, query: {}, body: {},
    headers: { host: "example.com" },
    ip: "203.0.113.7",
    ...over,
  });
  return { w, domains, route, ctx };
}

const KEY = "key-0000000000000001";

test("route table replaces old slug paths 1:1 plus settings", () => {
  const { w } = wiring();
  const table = w.routes.map((r) => `${r.method} ${r.path} ${r.permission}`);
  assert.deepEqual(table, [
    "GET /api/v1/domains/slug/check authenticated",
    "GET /api/v1/domains/slug/suggestions authenticated",
    "GET /api/v1/domains/slug tenant.profile.read",
    "GET /api/v1/domains/slug/settings tenant.profile.read",
    "POST /api/v1/domains/slug tenant.settings.update",
    "PATCH /api/v1/domains/slug tenant.settings.update",
    "DELETE /api/v1/domains/slug tenant.settings.update",
  ]);
  for (const replaced of REPLACED_SLUG_ROUTES) {
    assert.ok(table.some((t) => t.startsWith(`${replaced} `)), replaced);
  }
});

test("authorize is required; reservedChecker null refused; store+db ambiguous", () => {
  assert.throws(() => createSubdomainWiring({}), TypeError);
  assert.throws(
    () => createSubdomainWiring({ authorize, reservedChecker: null }),
    TypeError);
  assert.throws(
    () => createSubdomainWiring({ authorize, store: {}, db: {} }),
    TypeError);
});

test("claim -> current -> rename -> release over shared DomainsStore", async () => {
  const { domains, route, ctx } = wiring();
  const claimed = await route("POST", "/api/v1/domains/slug").handler(
    ctx({ body: { slug: "Green-School", idempotencyKey: KEY } }));
  assert.equal(claimed.status, 201);
  assert.equal(claimed.body.slug, "green-school");
  assert.equal(claimed.body.dnsState, "wildcard_dns_unproven");
  assert.equal(claimed.body.servableViaDns, false);
  assert.equal(claimed.headers["cache-control"], "private, no-store");
  assert.equal(claimed.headers.vary, "Host");
  // One slug truth: the old service sees the same record.
  assert.equal(domains.getTenantSlug("tenant-1")?.slug, "green-school");

  const current = await route("GET", "/api/v1/domains/slug").handler(ctx());
  assert.equal(current.body.current.slug, "green-school");

  const renamed = await route("PATCH", "/api/v1/domains/slug").handler(
    ctx({ body: { newSlug: "blue-school", idempotencyKey: "key-0000000000000002" } }));
  assert.equal(renamed.status, 200);
  assert.equal(domains.getTenantSlug("tenant-1")?.slug, "blue-school");

  const released = await route("DELETE", "/api/v1/domains/slug").handler(
    ctx({ body: { slug: "blue-school", idempotencyKey: "key-0000000000000003" } }));
  assert.equal(released.status, 200);
  assert.equal(domains.getTenantSlug("tenant-1"), null);
});

test("idempotency: header key wins, replay is 200, conflict is 409", async () => {
  const { route, ctx } = wiring();
  const post = route("POST", "/api/v1/domains/slug");
  const first = await post.handler(ctx({
    headers: { host: "example.com", "Idempotency-Key": KEY },
    body: { slug: "green-school" },
  }));
  assert.equal(first.status, 201);
  const replay = await post.handler(ctx({
    headers: { host: "example.com", "idempotency-key": KEY },
    body: { slug: "green-school" },
  }));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replayed, true);
  await assert.rejects(
    post.handler(ctx({ body: { slug: "other-school", idempotencyKey: KEY } })),
    (err) => err.status === 409 && err.code === "IDEMPOTENCY_CONFLICT");
});

test("other tenant / unknown tenant / mass assignment fail closed", async () => {
  const { route, ctx } = wiring();
  const post = route("POST", "/api/v1/domains/slug");
  // acct-2 session bound to tenant-1: authorize denies.
  await assert.rejects(
    post.handler(ctx({ accountId: "acct-2",
      body: { slug: "green-school", idempotencyKey: KEY } })),
    (err) => err.status === 403 && err.code === "SUBDOMAIN_FORBIDDEN" &&
      /[ঀ-৿]/.test(err.messageBn));
  // Body-supplied tenant is rejected, field name not reflected.
  await assert.rejects(
    post.handler(ctx({ body: { slug: "green-school",
      idempotencyKey: KEY, tenantId: "tenant-2" } })),
    (err) => err.status === 400 && err.code === "VALIDATION_ERROR" &&
      !JSON.stringify(err.details ?? {}).includes("tenantId"));
  // No session tenant at all: honest validation error, no body tenant.
  await assert.rejects(
    post.handler(ctx({ tenantId: null, sessionTenantId: null,
      body: { slug: "green-school", idempotencyKey: KEY } })),
    (err) => err.status === 400);
});

test("sessionTenantId ctx shape is accepted", async () => {
  const { route, ctx } = wiring();
  const res = await route("GET", "/api/v1/domains/slug/check").handler(
    ctx({ tenantId: undefined, sessionTenantId: "tenant-1",
      query: { slug: "green-school" } }));
  assert.equal(res.body.status, "available");
});

test("reserved: default adapter blocks system names; checker failure is 503", async () => {
  const { route, ctx } = wiring();
  const check = await route("GET", "/api/v1/domains/slug/check").handler(
    ctx({ query: { slug: "admin" } }));
  assert.equal(check.body.status, "reserved");
  assert.equal(check.body.matched, undefined);

  const broken = wiring({
    reservedChecker: () => { throw new Error("46-50 service down"); },
  });
  await assert.rejects(
    broken.route("POST", "/api/v1/domains/slug").handler(
      broken.ctx({ body: { slug: "green-school", idempotencyKey: KEY } })),
    (err) => err.status === 503 &&
      err.code === "RESERVED_CHECK_UNAVAILABLE");
  const malformed = wiring({ reservedChecker: () => ({ reserved: "no" }) });
  await assert.rejects(
    malformed.route("POST", "/api/v1/domains/slug").handler(
      malformed.ctx({ body: { slug: "green-school", idempotencyKey: KEY } })),
    (err) => err.status === 503);
});

test("host binding: mismatch 403, forged forwarded host ignored by default", async () => {
  const { w, route, ctx } = wiring();
  await route("POST", "/api/v1/domains/slug").handler(
    ctx({ body: { slug: "green-school", idempotencyKey: KEY } }));
  // Own tenant host: fine. Other session on this host: mismatch.
  const own = await w.resolveHost(
    { headers: { host: "green-school.example.com" },
      sessionTenantId: "tenant-1" });
  assert.equal(own.kind, "tenant");
  assert.equal(own.tenantId, "tenant-1");
  assert.equal(own.servableViaDns, false); // DNS unproven, honest
  await assert.rejects(
    w.resolveHost({ headers: { host: "green-school.example.com" },
      sessionTenantId: "tenant-2" }),
    (err) => err.status === 403 && err.code === "TENANT_HOST_MISMATCH");
  // Forged X-Forwarded-Host cannot move the tenant context.
  const forged = await w.resolveHost({
    headers: { host: "example.com",
      "x-forwarded-host": "green-school.example.com" },
    sessionTenantId: "tenant-2",
  });
  assert.equal(forged.kind, "platform_root");
  assert.equal(forged.tenantId, null);
  // Management route on the other tenant's host is refused too.
  await assert.rejects(
    route("GET", "/api/v1/domains/slug").handler(ctx({
      accountId: "acct-2", tenantId: "tenant-2",
      headers: { host: "green-school.example.com" },
    })),
    (err) => err.code === "TENANT_HOST_MISMATCH");
});

test("strict host enforcement: invalid/unknown/gone/lookalike hosts refused", async () => {
  const { route, ctx } = wiring();
  const get = route("GET", "/api/v1/domains/slug");
  await assert.rejects(
    get.handler(ctx({ headers: { host: "bad_host.example.com" } })),
    (err) => err.status === 400 && err.code === "INVALID_HOST");
  await assert.rejects(
    get.handler(ctx({ headers: { host: "nope.example.com" } })),
    (err) => err.status === 404 && err.code === "HOST_NOT_FOUND");
  await assert.rejects(
    get.handler(ctx({ headers: { host: "official-school.example.com" } })),
    (err) => err.status === 404); // reserved-lookalike is never system
  await assert.rejects(
    get.handler(ctx({ headers: { host: "foreign.example.org" } })),
    (err) => err.status === 404);
  // www/root/system-exact are servable contexts.
  const { w } = wiring({ systemPanels: ["ops"] });
  assert.equal((await w.resolveHost(
    { headers: { host: "www.example.com" } })).kind, "platform_root");
  assert.equal((await w.resolveHost(
    { headers: { host: "ops.example.com" } })).kind, "system");
  assert.equal((await w.resolveHost(
    { headers: { host: "admln.example.com" } })).kind, "not_found");
});

test("trustForwardedHost: single value honoured, comma list invalid", async () => {
  const { w } = wiring({ trustForwardedHost: true });
  const ok = await w.resolveHost({ headers: {
    host: "internal:8080", "x-forwarded-host": "example.com" } });
  assert.equal(ok.kind, "platform_root");
  const bad = await w.resolveHost({ headers: {
    host: "internal:8080",
    "x-forwarded-host": "evil.example.com, example.com" } });
  assert.equal(bad.kind, "invalid_host");
});

test("no root domain: management works, DNS state honest, host not_configured", async () => {
  const domains = new DomainsService({});
  const w = createSubdomainWiring({ authorize, domains });
  const post = w.routes.find((r) => r.method === "POST");
  const res = await post.handler({
    accountId: "acct-1", tenantId: "tenant-1", query: {}, params: {},
    body: { slug: "green-school", idempotencyKey: KEY },
    headers: { host: "127.0.0.1:3000" }, ip: "203.0.113.7",
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.dnsState, "root_domain_not_configured");
  assert.equal(res.body.fqdn, null);
  assert.equal(res.body.servableViaDns, false);
  const host = await w.resolveHost({ headers: { host: "anything.test" } });
  assert.equal(host.kind, "not_configured");
  assert.equal(host.servable, false);
});

test("per-IP bucket limits enumeration and mutations, with retry-after", async () => {
  const { route, ctx } = wiring({
    ipRateLimit: { checkMax: 2, mutationMax: 1 },
  });
  const check = route("GET", "/api/v1/domains/slug/check");
  await check.handler(ctx({ query: { slug: "aaa-school" } }));
  await check.handler(ctx({ query: { slug: "bbb-school" } }));
  await assert.rejects(
    check.handler(ctx({ query: { slug: "ccc-school" } })),
    (err) => err.status === 429 &&
      err.code === "SUBDOMAIN_RATE_LIMITED" &&
      Number(err.headers["retry-after"]) >= 1 &&
      err.headers["cache-control"] === "private, no-store");
  // A different IP is a different bucket.
  const other = await check.handler(
    ctx({ ip: "198.51.100.9", query: { slug: "ccc-school" } }));
  assert.equal(other.status, 200);
  const post = route("POST", "/api/v1/domains/slug");
  await post.handler(ctx({ body: { slug: "green-school",
    idempotencyKey: KEY } }));
  await assert.rejects(
    post.handler(ctx({ body: { slug: "blue-school",
      idempotencyKey: "key-0000000000000002" } })),
    (err) => err.status === 429);
});

test("service budget error maps to 429 with retry-after header", async () => {
  const { route, ctx } = wiring({
    ipRateLimit: false, config: { checkLimit: 1 },
  });
  const check = route("GET", "/api/v1/domains/slug/check");
  await check.handler(ctx({ query: { slug: "aaa-school" } }));
  await assert.rejects(
    check.handler(ctx({ query: { slug: "bbb-school" } })),
    (err) => err.status === 429 &&
      Number(err.headers["retry-after"]) >= 1);
});

test("settings view and audit hook pass through wiring", async () => {
  const events = [];
  const { route, ctx } = wiring({
    auditHook: (e) => events.push(e.kind),
  });
  await route("POST", "/api/v1/domains/slug").handler(
    ctx({ body: { slug: "green-school", idempotencyKey: KEY } }));
  assert.deepEqual(events, ["claim"]);
  const settings = await route("GET", "/api/v1/domains/slug/settings")
    .handler(ctx({ query: { locale: "bn" } }));
  assert.equal(settings.status, 200);
  assert.equal(settings.body.dnsState, "wildcard_dns_unproven");
});

test("subdomainHttpError: unknown errors pass through untouched", () => {
  const boom = new Error("boom");
  assert.equal(subdomainHttpError(boom), boom);
  const mapped = subdomainHttpError(
    new SubdomainError("SLUG_TAKEN", "taken"));
  assert.equal(mapped.status, 409);
  assert.equal(mapped.code, "SLUG_TAKEN");
  assert.ok(/[ঀ-৿]/.test(mapped.messageBn));
  assert.equal(mapped.headers.vary, "Host");
});
