// Steps 141-145: rate limit. QA (142-144) + Security (145) in one
// file; security tests are labelled SEC. Counts in docs/qa +
// docs/security steps-0141-0145.
import test from "node:test";
import assert from "node:assert/strict";
import { RateLimitService, classify, uploadCost } from "../service.js";
import { createRateLimitRoutes, createRateLimitMiddleware } from "../routes.js";

const admin = { accountId: "admin1", tenantId: null, role: "platform_admin" };
const member = (id = "u1", tenantId = "t1") =>
  ({ accountId: id, tenantId, role: "member" });
function svc(opts = {}) {
  let now = 1_700_000_000_000;
  const s = new RateLimitService({ now: () => now, ...opts });
  return { s, advance: (ms) => { now += ms; } };
}
async function small(s, cat, limit, extra = {}) {
  await s.patchRule(admin, cat, { limit, ipLimit: 1000, tenantLimit: 1000, ...extra });
}
const denied = (p) => assert.rejects(p, (e) => e.code === "RATE_LIMITED" &&
  e.statusCode === 429 && e.details.retryAfterSeconds >= 1);

// ---- 142 main flow ----
test("142: under limit passes with headers, over limit honest 429, window expiry frees (no permanent block)", async () => {
  const { s, advance } = svc(); await small(s, "search", 3);
  for (let i = 0; i < 3; i++) {
    const r = await s.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" });
    assert.equal(r.allowed, true); assert.ok(r.headers["ratelimit-limit"]);
  }
  await denied(s.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" }));
  advance(60_001);
  assert.equal((await s.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" })).allowed, true);
});

test("142: denied hits do not extend the window", async () => {
  const { s, advance } = svc(); await small(s, "search", 1);
  const req = () => s.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" });
  await req(); advance(50_000); await denied(req()); advance(10_001);
  assert.equal((await req()).allowed, true);
});

test("142: classify routes sensitive paths stricter; health/OPTIONS exempt", async () => {
  assert.equal(classify("POST", "/api/v1/auth/login"), "login");
  assert.equal(classify("GET", "/api/search?q=x"), "search");
  assert.equal(classify("POST", "/api/files/upload"), "upload");
  assert.equal(classify("POST", "/api/payments/checkout"), "payment");
  assert.equal(classify("GET", "/api/courses"), "general");
  assert.equal(classify("GET", "/health"), null);
  assert.equal(classify("OPTIONS", "/api/search"), null);
  const { s } = svc();
  for (let i = 0; i < 50; i++) {
    assert.equal((await s.check({ method: "GET", path: "/health" })).exempt, true);
  }
  const rules = Object.fromEntries(s.listRules(admin).rules.map((r) => [r.id, r]));
  assert.ok(rules.login.limit < rules.general.limit);
  assert.ok(rules.payment.limit < rules.general.limit);
});

test("142: repeated denials create one deduplicated abuse event + alert, hashed only", async () => {
  const { s } = svc(); await small(s, "login", 1);
  const req = () => s.check({ method: "POST", path: "/api/v1/auth/login",
    subjectKey: "victim@example.com", ip: "9.9.9.9" });
  await req();
  for (let i = 0; i < 5; i++) await denied(req());
  const { abuseEvents, audit } = s.listRules(admin);
  assert.equal(abuseEvents.length, 1);
  assert.equal(abuseEvents[0].alert, true);
  assert.match(abuseEvents[0].subjectHash, /^[0-9a-f]{64}$/);
  const blob = JSON.stringify({ abuseEvents, audit });
  assert.ok(!blob.includes("victim@example.com") && !blob.includes("9.9.9.9"));
});

// ---- 143 screen/API ----
test("143: admin GET lists rules + bn/en screen; PATCH applies immediately", async () => {
  const { s } = svc(); const handle = createRateLimitRoutes(s);
  const got = await handle({ method: "GET", path: "/api/admin/rate-limits", actor: admin });
  assert.equal(got.status, 200); assert.equal(got.body.rules.length, 5);
  assert.equal(got.body.screen.minTouchTargetPx, 44);
  assert.ok(got.body.screen.labels.bn && got.body.screen.labels.en);
  assert.ok(got.body.screen.rules.find((r) => r.id === "login").sensitiveLabel);
  const en = await handle({ method: "GET", path: "/api/admin/rate-limits",
    actor: admin, query: { locale: "en" } });
  assert.equal(en.body.screen.label, "Rate-limit rules");
  await small(s, "search", 1);
  const req = () => s.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" });
  await req(); await denied(req());
  const patched = await handle({ method: "PATCH",
    path: "/api/admin/rate-limits/search", actor: admin, body: { limit: 5 } });
  assert.equal(patched.status, 200); assert.equal(patched.body.rule.version, 3);
  assert.equal((await req()).allowed, true); // raised: free at once
});

test("143: lowering a limit bites on the next request (counts kept)", async () => {
  const { s } = svc(); await small(s, "search", 10);
  const req = () => s.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" });
  await req(); await req(); await req();
  await s.patchRule(admin, "search", { limit: 3 });
  await denied(req());
});

test("143: middleware denial carries bn/en message, Retry-After, user screen; allowed carries headers", async () => {
  const { s } = svc(); await small(s, "payment", 1);
  const mw = createRateLimitMiddleware(s);
  const req = { method: "POST", path: "/api/payments/checkout", actor: member(), ip: "1.2.3.4" };
  const ok = await mw(req); assert.equal(ok.allowed, true);
  assert.ok(ok.headers["ratelimit-remaining"] !== undefined);
  const no = await mw(req);
  assert.equal(no.allowed, false); assert.equal(no.status, 429);
  assert.ok(Number(no.headers["retry-after"]) >= 1);
  assert.ok(no.body.error.messages.bn && no.body.error.messages.en);
  assert.equal(no.body.screen.state, "rate_limited");
  assert.ok(no.body.screen.notPermanentLabel.labels.bn);
  assert.ok(!JSON.stringify(no.body).includes("t1")); // no tenant leak
});

test("143: unknown path 404, wrong method 405, unknown rule 404", async () => {
  const { s } = svc(); const handle = createRateLimitRoutes(s);
  assert.equal((await handle({ method: "GET", path: "/api/admin/nope", actor: admin })).status, 404);
  assert.equal((await handle({ method: "DELETE", path: "/api/admin/rate-limits", actor: admin })).status, 405);
  assert.equal((await handle({ method: "PATCH", path: "/api/admin/rate-limits/nope",
    actor: admin, body: { limit: 5 } })).status, 404);
});

// ---- 144 edge cases ----
test("144: many members of one institution behind one NAT are not one user", async () => {
  const { s } = svc();
  await s.patchRule(admin, "search", { limit: 2, ipLimit: 100, tenantLimit: 1000 });
  for (let u = 0; u < 20; u++) {
    for (let i = 0; i < 2; i++) {
      assert.equal((await s.check({ method: "GET", path: "/api/search",
        actor: member(`u${u}`), ip: "5.5.5.5" })).allowed, true);
    }
  }
  // ...but the abuser among them is still bounded personally.
  await denied(s.check({ method: "GET", path: "/api/search", actor: member("u0"), ip: "5.5.5.5" }));
  assert.equal((await s.check({ method: "GET", path: "/api/search",
    actor: member("u99"), ip: "5.5.5.5" })).allowed, true);
});

test("144: exactly at the boundary: limit-th passes, limit+1-th denied", async () => {
  const { s } = svc(); await small(s, "general", 5);
  const req = () => s.check({ method: "GET", path: "/api/courses", actor: member(), ip: "1.2.3.4" });
  for (let i = 0; i < 5; i++) assert.equal((await req()).allowed, true);
  await denied(req());
});

test("144: counting store unavailable fails closed 503, never silent allow", async () => {
  const broken = { async hit() { throw new Error("down"); } };
  const { s } = svc({ store: broken });
  await assert.rejects(
    s.check({ method: "POST", path: "/api/v1/auth/login", subjectKey: "a@b.c", ip: "1.2.3.4" }),
    (e) => e.code === "RATE_LIMIT_UNAVAILABLE" && e.statusCode === 503);
  await assert.rejects(
    s.check({ method: "GET", path: "/api/courses", actor: member(), ip: "1.2.3.4" }),
    (e) => e.code === "RATE_LIMIT_UNAVAILABLE");
  const malformed = { async hit() { return { nope: true }; } };
  const { s: s2 } = svc({ store: malformed });
  await assert.rejects(s2.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" }),
    (e) => e.code === "RATE_LIMIT_UNAVAILABLE");
});

test("144: shared store counts across instances (two services, one store)", async () => {
  const shared = new Map();
  const store = { async hit(key, { max, windowMs, now, cost }) {
    let b = shared.get(key);
    if (!b || b.resetAt <= now) { b = { count: 0, resetAt: now + windowMs }; shared.set(key, b); }
    if (b.count > 0 && b.count + cost > max) {
      return { allowed: false, remaining: 0, resetAt: b.resetAt, retryAfterMs: b.resetAt - now };
    }
    b.count += cost;
    return { allowed: true, remaining: Math.max(0, max - b.count), resetAt: b.resetAt };
  } };
  const now = () => 1_700_000_000_000;
  const a = new RateLimitService({ now, store });
  const b = new RateLimitService({ now, store });
  await small(a, "search", 2); await small(b, "search", 2);
  const req = (s) => s.check({ method: "GET", path: "/api/search", actor: member(), ip: "1.2.3.4" });
  await req(a); await req(b); await denied(req(a));
  assert.match([...shared.keys()][0], /^[0-9a-f]{64}$/); // hashed keys only
});

test("144: legitimate large upload allowed once from empty bucket, cost capped", async () => {
  assert.equal(uploadCost(0), 1);
  assert.equal(uploadCost(500 * 1024 * 1024), 10);
  const { s } = svc(); await small(s, "upload", 5); // cost 10 > limit 5
  const req = () => s.check({ method: "POST", path: "/api/files/upload",
    actor: member(), ip: "1.2.3.4", costBytes: 500 * 1024 * 1024 });
  assert.equal((await req()).allowed, true);   // not blocked forever
  await denied(req());                          // but counted in full
});

test("144: rule patch validation bounds; sensitive cannot be disabled; version conflict 409", async () => {
  const { s } = svc();
  for (const body of [{ limit: 0 }, { limit: 100_001 }, { limit: 1.5 },
    { windowMs: 10 }, { windowMs: 999_999_999 }, { enabled: "no" },
    { hacker: 1 }, { limit: "5" }]) {
    await assert.rejects(s.patchRule(admin, "search", body),
      (e) => e.code === "VALIDATION_FAILED");
  }
  await assert.rejects(s.patchRule(admin, "login", { enabled: false }),
    (e) => e.code === "VALIDATION_FAILED");
  const ok = await s.patchRule(admin, "general", { enabled: false });
  assert.equal(ok.enabled, false);
  assert.equal((await s.check({ method: "GET", path: "/api/courses",
    actor: member(), ip: "1.2.3.4" })).disabled, true);
  await assert.rejects(
    s.patchRule(admin, "search", { limit: 9, expectedVersion: 99 }),
    (e) => e.code === "VERSION_CONFLICT" && e.statusCode === 409);
});

test("144: audit failure blocks the rule change (no unaudited change)", async () => {
  const { s } = svc({ auditPort: { async record() { throw new Error("x"); } } });
  await assert.rejects(s.patchRule(admin, "search", { limit: 999 }),
    (e) => e.code === "RATE_LIMIT_UNAVAILABLE");
  assert.equal(s.listRules(admin).rules.find((r) => r.id === "search").limit, 60);
});

test("144: bucket map is size-capped under rotating identities", async () => {
  const { s } = svc({ maxKeys: 50 });
  for (let i = 0; i < 300; i++) {
    await s.check({ method: "GET", path: "/api/search",
      actor: member(`rot${i}`, `t${i}`), ip: `10.0.${i % 250}.${i % 250}` });
  }
  assert.ok(s.bucketCount <= 60, `buckets=${s.bucketCount}`);
});

// ---- 145 Security ----
test("SEC: only platform_admin reads/patches rules; member, tenant owner, anon refused; body role ignored", async () => {
  const { s } = svc(); const handle = createRateLimitRoutes(s);
  for (const actor of [member(), { accountId: "o1", tenantId: "t1", role: "tenant_owner" }]) {
    assert.equal((await handle({ method: "GET", path: "/api/admin/rate-limits", actor })).status, 403);
    assert.equal((await handle({ method: "PATCH", path: "/api/admin/rate-limits/login",
      actor, body: { limit: 99999, role: "platform_admin" } })).status, 403);
  }
  assert.equal((await handle({ method: "GET", path: "/api/admin/rate-limits", actor: null })).status, 401);
  assert.equal(s.listRules(admin).rules.find((r) => r.id === "login").limit, 10);
});

test("SEC: identity rotation still hits address + tenant buckets", async () => {
  const { s } = svc();
  await s.patchRule(admin, "search", { limit: 100, ipLimit: 5, tenantLimit: 1000 });
  for (let i = 0; i < 5; i++) {
    await s.check({ method: "GET", path: "/api/search",
      actor: member(`fresh${i}`), ip: "7.7.7.7" });
  }
  await denied(s.check({ method: "GET", path: "/api/search",
    actor: member("fresh-new"), ip: "7.7.7.7" }));
  // Tenant bucket: rotating users + addresses inside one tenant.
  const { s: s2 } = svc();
  await s2.patchRule(admin, "search", { limit: 100, ipLimit: 1000, tenantLimit: 4 });
  for (let i = 0; i < 4; i++) {
    await s2.check({ method: "GET", path: "/api/search",
      actor: member(`x${i}`, "tenantA"), ip: `8.8.8.${i}` });
  }
  await denied(s2.check({ method: "GET", path: "/api/search",
    actor: member("x-new", "tenantA"), ip: "8.8.9.9" }));
  // Another tenant is unaffected.
  assert.equal((await s2.check({ method: "GET", path: "/api/search",
    actor: member("y1", "tenantB"), ip: "8.8.9.9" })).allowed, true);
});

test("SEC: login password guessing trips per-subject across addresses and per-address across subjects", async () => {
  const { s } = svc();
  await s.patchRule(admin, "login", { limit: 3, ipLimit: 1000, tenantLimit: 1000 });
  for (let i = 0; i < 3; i++) {
    await s.check({ method: "POST", path: "/api/v1/auth/login",
      subjectKey: "Victim@Example.com", ip: `6.6.6.${i}` });
  }
  await denied(s.check({ method: "POST", path: "/api/v1/auth/login",
    subjectKey: "victim@example.com", ip: "6.6.7.7" }));
  const { s: s2 } = svc();
  await s2.patchRule(admin, "login", { limit: 1000, ipLimit: 3, tenantLimit: 1000 });
  for (let i = 0; i < 3; i++) {
    await s2.check({ method: "POST", path: "/api/v1/auth/login",
      subjectKey: `user${i}@example.com`, ip: "6.6.6.6" });
  }
  await denied(s2.check({ method: "POST", path: "/api/v1/auth/login",
    subjectKey: "another@example.com", ip: "6.6.6.6" }));
});

test("SEC: spoofed X-Forwarded-For and identity headers do not mint fresh buckets", async () => {
  const { s } = svc(); // trustProxy off by default
  await s.patchRule(admin, "search", { limit: 100, ipLimit: 2, tenantLimit: 1000 });
  for (let i = 0; i < 2; i++) {
    await s.check({ method: "GET", path: "/api/search", actor: member(`a${i}`),
      ip: "3.3.3.3", headers: { "x-forwarded-for": `1.1.1.${i}`,
        "x-user-id": `spoof${i}`, "x-tenant-id": "other" } });
  }
  await denied(s.check({ method: "GET", path: "/api/search", actor: member("a9"),
    ip: "3.3.3.3", headers: { "x-forwarded-for": "1.1.1.99" } }));
});

test("SEC: search flooding bounded; denial leaks no dimension, key, IP or other tenant", async () => {
  const { s } = svc(); await small(s, "search", 2);
  const mw = createRateLimitMiddleware(s);
  const req = { method: "GET", path: "/api/search?q=secret-query",
    actor: member(), ip: "4.4.4.4" };
  await mw(req); await mw(req);
  const no = await mw(req);
  assert.equal(no.status, 429);
  const blob = JSON.stringify(no);
  for (const leak of ["4.4.4.4", "secret-query", "dimension", "bucket",
    "subjectHash", "u1", "t1"]) {
    assert.ok(!blob.includes(leak), `leaked ${leak}`);
  }
});

test("SEC: invalid category/cost rejected, not silently unlimited", async () => {
  const { s } = svc();
  await assert.rejects(s.check({ category: "unlimited", actor: member(), ip: "1.2.3.4" }),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(s.check({ method: "POST", path: "/api/files/upload",
    actor: member(), ip: "1.2.3.4", cost: -5 }),
    (e) => e.code === "VALIDATION_FAILED");
});
