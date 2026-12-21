import test from "node:test";
import assert from "node:assert/strict";
import { SubdomainService } from "../service.js";
import { MemorySubdomainStore } from "../memory-store.js";
import { createReservedChecker } from "../reserved-adapter.js";
import { parseHostHeader, normalizeRootDomain } from "../host.js";
import { subdomainRoutes } from "../routes.js";
import {
  AVAILABILITY_MESSAGES, ERROR_MESSAGES, SETTINGS_LABELS,
} from "../messages.js";
import { DomainsStore } from "../../store.js";
import { KillSwitch } from "../../kill-switch.js";

let seq = 0;
const key = () => `key-${++seq}-abcdefghijklmnop`;
const members = new Map([
  ["owner-a", new Set(["tenant-a"])],
  ["admin-a", new Set(["tenant-a"])],
  ["owner-b", new Set(["tenant-b"])],
]);

function makeService(overrides = {}) {
  const domainsStore = overrides.domainsStore ?? new DomainsStore();
  const service = new SubdomainService({
    store: new MemorySubdomainStore(domainsStore),
    authorize: ({ actorAccountId, tenantId }) =>
      members.get(actorAccountId)?.has(tenantId) === true,
    reservedChecker: createReservedChecker(
      () => [...domainsStore.dynamicReserved.keys()]),
    rootDomain: "example.com",
    systemPanels: ["student", "ops", "developer"],
    now: overrides.now ?? (() => new Date("2026-12-21T00:00:00Z")),
    ...overrides.service,
  });
  return { service, domainsStore };
}

const rejectsCode = async (promise, code) => {
  await assert.rejects(promise, (err) => err.code === code);
};

test("ports are required: no authorize/reservedChecker, no service", () => {
  assert.throws(() => new SubdomainService({
    reservedChecker: () => ({ reserved: false }),
  }), TypeError);
  assert.throws(() => new SubdomainService({
    authorize: () => true,
  }), TypeError);
});

test("claim: owner claims, case folds, duplicate and replay are honest", async () => {
  const { service } = makeService();
  const k = key();
  const first = await service.claim("owner-a", "tenant-a",
    { slug: "Alpha-School", idempotencyKey: k });
  assert.equal(first.slug, "alpha-school");
  assert.equal(first.fqdn, "alpha-school.example.com");
  assert.equal(first.dnsState, "wildcard_dns_unproven");
  assert.equal(first.servableViaDns, false);
  assert.equal(first.replayed, false);
  const replay = await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: k });
  assert.equal(replay.replayed, true);
  assert.equal(replay.slug, "alpha-school");
  const duplicate = await service.claim("admin-a", "tenant-a",
    { slug: "ALPHA-SCHOOL", idempotencyKey: key() });
  assert.equal(duplicate.duplicate, true);
  await rejectsCode(service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: k.replace("key", "zzz") === k
      ? key() : k, locale: "xx" }), "VALIDATION_ERROR");
  await rejectsCode(service.claim("owner-a", "tenant-a",
    { slug: "other-name", idempotencyKey: k }), "IDEMPOTENCY_CONFLICT");
});

test("authorization: non-member and unknown tenant get the same denial", async () => {
  const { service } = makeService();
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  for (const [actor, tenant] of [["owner-b", "tenant-a"],
    ["owner-b", "tenant-ghost"], ["nobody", "tenant-a"]]) {
    await rejectsCode(service.getCurrent(actor, tenant),
      "SUBDOMAIN_FORBIDDEN");
    await rejectsCode(service.rename(actor, tenant,
      { newSlug: "stolen-name", idempotencyKey: key() }),
      "SUBDOMAIN_FORBIDDEN");
    await rejectsCode(service.release(actor, tenant,
      { slug: "alpha-school", idempotencyKey: key() }),
      "SUBDOMAIN_FORBIDDEN");
    await rejectsCode(service.checkAvailability(actor, tenant,
      { slug: "beta-school" }), "SUBDOMAIN_FORBIDDEN");
  }
  const current = await service.getCurrent("owner-a", "tenant-a");
  assert.equal(current.current.slug, "alpha-school");
});

test("mass assignment and unknown fields are rejected, name not reflected", async () => {
  const { service } = makeService();
  for (const extra of [{ tenantId: "tenant-b" }, { actorId: "owner-b" },
    { role: "owner" }, { status: "active" }, { evilField: 1 }]) {
    await assert.rejects(
      service.claim("owner-a", "tenant-a",
        { slug: "alpha-school", idempotencyKey: key(), ...extra }),
      (err) => err.code === "VALIDATION_ERROR" &&
        !err.message.includes(Object.keys(extra)[0]));
  }
});

test("name shape: empty, hyphens, numeric, unicode, underscore rejected", async () => {
  const { service } = makeService();
  for (const slug of ["", "ab", "-alpha", "alpha-", "al--pha", "al pha",
    "al_pha", "al.pha", "স্কুল", "alpha😀", "a".repeat(41)]) {
    const view = await service.checkAvailability("owner-a", "tenant-a",
      { slug });
    assert.equal(view.status, "invalid", slug);
    await rejectsCode(service.claim("owner-a", "tenant-a",
      { slug, idempotencyKey: key() }), "VALIDATION_ERROR");
  }
  const numeric = await service.checkAvailability("owner-a", "tenant-a",
    { slug: "12345" });
  assert.equal(numeric.status, "reserved");
});

test("reserved names blocked via the 46-50 interface, fail closed on outage", async () => {
  const { service } = makeService();
  for (const slug of ["admin", "official-school", "adm1n", "student"]) {
    const view = await service.checkAvailability("owner-a", "tenant-a",
      { slug });
    assert.equal(view.status, "reserved", slug);
    assert.equal(view.matched, undefined);
    await rejectsCode(service.claim("owner-a", "tenant-a",
      { slug, idempotencyKey: key() }), "NAME_RESERVED");
  }
  const broken = makeService({ service: {
    reservedChecker: () => { throw new Error("down"); },
  } }).service;
  await rejectsCode(broken.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() }),
    "RESERVED_CHECK_UNAVAILABLE");
  const malformed = makeService({ service: {
    reservedChecker: () => ({ reserved: "no" }),
  } }).service;
  await rejectsCode(malformed.checkAvailability("owner-a", "tenant-a",
    { slug: "alpha-school" }), "RESERVED_CHECK_UNAVAILABLE");
});

test("availability: available/yours/taken/reuse_banned without leaks", async () => {
  const { service } = makeService();
  let view = await service.checkAvailability("owner-a", "tenant-a",
    { slug: "alpha-school" });
  assert.equal(view.status, "available");
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  view = await service.checkAvailability("owner-a", "tenant-a",
    { slug: "alpha-school" });
  assert.equal(view.status, "yours");
  view = await service.checkAvailability("owner-b", "tenant-b",
    { slug: "alpha-school" });
  assert.equal(view.status, "taken");
  assert.equal(view.tenantId, undefined);
  await service.release("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  view = await service.checkAvailability("owner-b", "tenant-b",
    { slug: "alpha-school" });
  assert.equal(view.status, "reuse_banned");
  assert.equal(view.reuseBanUntil, undefined);
  // Original tenant may reclaim inside the ban.
  const reclaim = await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  assert.equal(reclaim.status, "active");
});

test("rename tombstones old, failed rename keeps old address intact", async () => {
  const { service, domainsStore } = makeService();
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  await service.claim("owner-b", "tenant-b",
    { slug: "beta-school", idempotencyKey: key() });
  await rejectsCode(service.rename("owner-a", "tenant-a",
    { newSlug: "beta-school", idempotencyKey: key() }), "SLUG_TAKEN");
  await rejectsCode(service.rename("owner-a", "tenant-a",
    { newSlug: "admin", idempotencyKey: key() }), "NAME_RESERVED");
  let current = await service.getCurrent("owner-a", "tenant-a");
  assert.equal(current.current.slug, "alpha-school");
  const renamed = await service.rename("owner-a", "tenant-a",
    { newSlug: "alpha-college", idempotencyKey: key() });
  assert.equal(renamed.previousSlug, "alpha-school");
  assert.equal(domainsStore.slugs.get("alpha-school").status, "released");
  const gone = await service.resolveRequestHost(
    { host: "alpha-school.example.com" });
  assert.equal(gone.kind, "gone");
  assert.equal(gone.tenantId, null);
  assert.equal(gone.servable, false);
  current = await service.getCurrent("owner-a", "tenant-a");
  assert.equal(current.current.slug, "alpha-college");
  const noop = await service.rename("owner-a", "tenant-a",
    { newSlug: "ALPHA-COLLEGE", idempotencyKey: key() });
  assert.equal(noop.duplicate, true);
});

test("concurrent claims of one name: exactly one tenant wins", async () => {
  const { service } = makeService();
  const results = await Promise.allSettled([
    service.claim("owner-a", "tenant-a",
      { slug: "race-school", idempotencyKey: key() }),
    service.claim("owner-b", "tenant-b",
      { slug: "race-school", idempotencyKey: key() }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const loser = results.find((r) => r.status === "rejected");
  assert.equal(loser.reason.code, "SLUG_TAKEN");
});

test("concurrent same-key twins join one result, budget spent once", async () => {
  const { service } = makeService({ service: {
    config: { mutationLimit: 1 },
  } });
  const k = key();
  const [a, b] = await Promise.all([
    service.claim("owner-a", "tenant-a",
      { slug: "twin-school", idempotencyKey: k }),
    service.claim("owner-a", "tenant-a",
      { slug: "twin-school", idempotencyKey: k }),
  ]);
  assert.equal(a.slug, "twin-school");
  assert.equal(b.slug, "twin-school");
});

test("rate limits: check burst and mutation burst cannot pass", async () => {
  const { service } = makeService({ service: {
    config: { checkLimit: 3, mutationLimit: 2 },
  } });
  const checks = await Promise.allSettled(Array.from({ length: 10 },
    (_, i) => service.checkAvailability("owner-a", "tenant-a",
      { slug: `probe-${i}-school` })));
  assert.equal(checks.filter((r) => r.status === "fulfilled").length, 3);
  assert.equal(checks.filter((r) => r.status === "rejected" &&
    r.reason.code === "SUBDOMAIN_RATE_LIMITED").length, 7);
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  await service.rename("owner-a", "tenant-a",
    { newSlug: "alpha-college", idempotencyKey: key() });
  await rejectsCode(service.rename("owner-a", "tenant-a",
    { newSlug: "alpha-uni", idempotencyKey: key() }),
    "SUBDOMAIN_RATE_LIMITED");
});

test("rename cap stops name-burning churn", async () => {
  const { service } = makeService({ service: {
    config: { renameCap: 2, mutationLimit: 50 },
  } });
  await service.claim("owner-a", "tenant-a",
    { slug: "churn-one", idempotencyKey: key() });
  await service.rename("owner-a", "tenant-a",
    { newSlug: "churn-two", idempotencyKey: key() });
  await service.rename("owner-a", "tenant-a",
    { newSlug: "churn-three", idempotencyKey: key() });
  await rejectsCode(service.rename("owner-a", "tenant-a",
    { newSlug: "churn-four", idempotencyKey: key() }),
    "RENAME_LIMIT_EXCEEDED");
  const current = await service.getCurrent("owner-a", "tenant-a");
  assert.equal(current.current.slug, "churn-three");
});

test("kill-switch gates claim/rename/resolution, never release/read", async () => {
  const killSwitch = new KillSwitch();
  const { service } = makeService({ service: { killSwitch } });
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  killSwitch.set("slugClaim", false, { by: "ops", reason: "incident" });
  killSwitch.set("resolution", false, { by: "ops", reason: "incident" });
  await rejectsCode(service.rename("owner-a", "tenant-a",
    { newSlug: "alpha-college", idempotencyKey: key() }),
    "SUBDOMAIN_DISABLED");
  const resolved = await service.resolveRequestHost(
    { host: "alpha-school.example.com" });
  assert.equal(resolved.kind, "disabled");
  assert.equal(resolved.servable, false);
  const released = await service.release("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  assert.equal(released.status, "released");
  const current = await service.getCurrent("owner-a", "tenant-a");
  assert.equal(current.current, null);
});

test("host resolution: root, system exact-only, tenant, unknown, foreign", async () => {
  const { service } = makeService();
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  const cases = [
    ["example.com", "platform_root", true],
    ["www.example.com", "platform_root", true],
    ["EXAMPLE.COM:443", "platform_root", true],
    ["student.example.com", "system", true],
    ["ops.example.com.", "system", true],
    ["alpha-school.example.com", "tenant", true],
    ["ALPHA-SCHOOL.example.com:8443", "tenant", true],
    ["official-school.example.com", "not_found", false],
    ["admln.example.com", "not_found", false],
    ["unknown-school.example.com", "not_found", false],
    ["a.b.example.com", "invalid_host", false],
    ["alpha-school.evil.com", "not_found", false],
    ["alpha-school.example.com.evil.com", "not_found", false],
    ["", "invalid_host", false],
    [undefined, "invalid_host", false],
  ];
  for (const [host, kind, servable] of cases) {
    const ctx = await service.resolveRequestHost({ host });
    assert.equal(ctx.kind, kind, String(host));
    assert.equal(ctx.servable, servable, String(host));
    assert.equal(ctx.cacheControl, "private, no-store");
    assert.equal(ctx.vary, "Host");
    assert.equal(ctx.cookieScope, "host-only");
    if (kind !== "tenant") assert.equal(ctx.tenantId, null, String(host));
  }
  const tenant = await service.resolveRequestHost(
    { host: "alpha-school.example.com" });
  assert.equal(tenant.tenantId, "tenant-a");
  assert.equal(tenant.servableViaDns, false); // DNS unproven, honest
});

test("forged forwarded host cannot switch tenant by default", async () => {
  const { service } = makeService();
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  await service.claim("owner-b", "tenant-b",
    { slug: "beta-school", idempotencyKey: key() });
  const ctx = await service.resolveRequestHost({
    host: "beta-school.example.com",
    forwardedHost: "alpha-school.example.com",
  });
  assert.equal(ctx.tenantId, "tenant-b");
  const trusted = makeService({ service: { trustForwardedHost: true } })
    .service;
  // Same store truth is not shared here; classification only.
  const list = await trusted.resolveRequestHost({
    host: "example.com",
    forwardedHost: "alpha-school.example.com, evil.com",
  });
  assert.equal(list.kind, "invalid_host");
});

test("session tenant must match host tenant, root sets no tenant", async () => {
  const { service } = makeService();
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  await rejectsCode(service.resolveRequestHost(
    { host: "alpha-school.example.com" }, { sessionTenantId: "tenant-b" }),
    "TENANT_HOST_MISMATCH");
  const ok = await service.resolveRequestHost(
    { host: "alpha-school.example.com" }, { sessionTenantId: "tenant-a" });
  assert.equal(ok.tenantId, "tenant-a");
  const root = await service.resolveRequestHost(
    { host: "example.com" }, { sessionTenantId: "tenant-a" });
  assert.equal(root.tenantId, null);
});

test("host header strictness: ports, userinfo, underscore, controls", () => {
  for (const bad of ["a.com:80:90", "a.com:http", "a.com:0", "a.com:65536",
    "user@a.com", "a_b.com", "a com", "a.com/path", "[::1]", "a..com",
    ".a.com", "a.com..", "স্কুল.com", "a.com\\@evil.com", "-a.com"]) {
    assert.equal(parseHostHeader(bad), null, bad);
  }
  assert.equal(parseHostHeader("Alpha-School.Example.COM:443"),
    "alpha-school.example.com");
  assert.equal(parseHostHeader("example.com."), "example.com");
});

test("root domain config: invalid fails loud, absent is honest", async () => {
  assert.throws(() => normalizeRootDomain("localhost"), TypeError);
  assert.throws(() => normalizeRootDomain("127.0.0.1"), TypeError);
  assert.throws(() => normalizeRootDomain("example"), TypeError);
  assert.equal(normalizeRootDomain(null), null);
  assert.equal(normalizeRootDomain("localhost",
    { allowLocalhostRoot: true }), "localhost");
  const { service } = makeService({ service: { rootDomain: null } });
  const claimed = await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  assert.equal(claimed.fqdn, null);
  assert.equal(claimed.dnsState, "root_domain_not_configured");
  const ctx = await service.resolveRequestHost(
    { host: "alpha-school.example.com" });
  assert.equal(ctx.kind, "not_configured");
  assert.equal(ctx.servable, false);
});

test("settings view: empty state, actions, bn/en parity, DNS honesty", async () => {
  const { service } = makeService();
  const empty = await service.settingsView("owner-a", "tenant-a",
    { locale: "bn" });
  assert.equal(empty.current, null);
  assert.ok(empty.emptyState.length > 0);
  assert.equal(empty.actions.claim.enabled, true);
  assert.equal(empty.actions.rename.enabled, false);
  assert.equal(empty.field.suffix, ".example.com");
  assert.equal(empty.field.autoCapitalize, "none");
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  const en = await service.settingsView("owner-a", "tenant-a",
    { locale: "en" });
  assert.equal(en.current.slug, "alpha-school");
  assert.equal(en.actions.claim.enabled, false);
  assert.equal(en.actions.rename.enabled, true);
  assert.equal(en.actions.release.enabled, true);
  assert.match(en.dnsNote, /not live yet/);
  await rejectsCode(service.settingsView("owner-a", "tenant-a",
    { locale: "fr" }), "VALIDATION_ERROR");
  for (const map of [AVAILABILITY_MESSAGES, ERROR_MESSAGES,
    SETTINGS_LABELS]) {
    for (const [k, v] of Object.entries(map)) {
      assert.ok(v.bn && v.en && v.bn !== v.en, k);
    }
  }
});

test("suggestions are actually available and budget-capped", async () => {
  const { service } = makeService();
  await service.claim("owner-b", "tenant-b",
    { slug: "gamma-school", idempotencyKey: key() });
  const { suggestions } = await service.suggest("owner-a", "tenant-a",
    { base: "Gamma School", limit: 3 });
  assert.ok(suggestions.length >= 1 && suggestions.length <= 3);
  assert.ok(!suggestions.includes("gamma-school"));
  for (const s of suggestions) {
    const view = await service.checkAvailability("owner-a", "tenant-a",
      { slug: s });
    assert.equal(view.status, "available", s);
  }
});

test("audit records mutations in the shared domains audit log", async () => {
  const { service, domainsStore } = makeService();
  await service.claim("owner-a", "tenant-a",
    { slug: "alpha-school", idempotencyKey: key() });
  await service.rename("owner-a", "tenant-a",
    { newSlug: "alpha-college", idempotencyKey: key() });
  const actions = domainsStore.audit.map((a) => a.action);
  assert.deepEqual(actions, ["slug.claimed", "slug.renamed"]);
  assert.equal(domainsStore.audit[1].detail.previousSlug, "alpha-school");
});

test("routes: session context required, header key wins, statuses", async () => {
  const { service } = makeService();
  const routes = subdomainRoutes(service);
  const byPath = (method, path) =>
    routes.find((r) => r.method === method && r.path === path);
  await rejectsCode(byPath("POST", "/api/v1/domains/slug").handler(
    { accountId: "owner-a", body: { slug: "alpha-school" } }),
    "VALIDATION_ERROR");
  const created = await byPath("POST", "/api/v1/domains/slug").handler({
    accountId: "owner-a", tenantId: "tenant-a",
    headers: { "idempotency-key": key() },
    body: { slug: "alpha-school", idempotencyKey: "short" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.slug, "alpha-school");
  const check = await byPath("GET", "/api/v1/domains/slug/check").handler({
    accountId: "owner-b", tenantId: "tenant-b",
    query: { slug: "alpha-school" },
  });
  assert.equal(check.body.status, "taken");
  const settings = await byPath("GET",
    "/api/v1/domains/slug/settings").handler({
    accountId: "owner-a", tenantId: "tenant-a", query: { locale: "en" },
  });
  assert.equal(settings.body.current.slug, "alpha-school");
});
