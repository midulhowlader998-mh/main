import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createApp, configFromEnv } from "../app.js";
import {
  RateLimiter, normalizeRateLimitConfig, strictRateLimitBucket,
  strictBucketLimits, createPostgresRateLimitStore, DEFAULT_RATE_LIMIT,
} from "../rate-limit.js";

/**
 * Wave 21 (SEC-15 tail): strict buckets for SSO token/introspect,
 * webhooks and slug/domain claims (previously global-only), plus a
 * shared counter store so multi-instance limits do not multiply.
 */

test("classifier: sso/webhook/slug/auth buckets, everything else global-only", () => {
  const cases = [
    ["POST", "/api/v1/sso/token", "sso"],
    ["POST", "/api/v1/sso/introspect", "sso"],
    ["POST", "/api/v1/sso/revoke", "sso"],
    ["GET", "/api/v1/sso/token", null],
    ["POST", "/api/v1/sso/clients", null],
    ["POST", "/api/v1/billing/webhooks/stripe", "webhook"],
    ["POST", "/api/v1/payments/webhooks/gw1", "webhook"],
    ["GET", "/api/v1/payments/webhooks/gw1", null],
    ["POST", "/api/v1/tenants", "slug"],
    ["POST", "/api/v1/domains/slug", "slug"],
    ["PATCH", "/api/v1/domains/slug", "slug"],
    ["DELETE", "/api/v1/domains/slug", "slug"],
    ["POST", "/api/v1/domains/custom", "slug"],
    ["GET", "/api/v1/domains/slug/check", "slug"],
    ["GET", "/api/v1/domains/slug/suggestions", "slug"],
    ["GET", "/api/v1/domains/slug", null],
    ["POST", "/api/v1/auth/login", "auth"],
    ["POST", "/api/v1/community/groups/g1/join", "auth"],
    ["GET", "/api/v1/courses", null],
    ["POST", "/api/v1/courses", null],
  ];
  for (const [method, path, bucket] of cases) {
    assert.equal(strictRateLimitBucket(method, path)?.bucket ?? null, bucket,
      `${method} ${path}`);
  }
  // Webhook sub-bucket separates providers.
  assert.equal(
    strictRateLimitBucket("POST", "/api/v1/payments/webhooks/gw1").keySuffix,
    ":payments/gw1");
  assert.notEqual(
    strictRateLimitBucket("POST", "/api/v1/payments/webhooks/gw1").keySuffix,
    strictRateLimitBucket("POST", "/api/v1/payments/webhooks/gw2").keySuffix);
  // Defaults are stricter than global for credential-shaped buckets.
  assert.ok(DEFAULT_RATE_LIMIT.ssoMax < DEFAULT_RATE_LIMIT.max);
  assert.ok(DEFAULT_RATE_LIMIT.slugMax < DEFAULT_RATE_LIMIT.max);
  assert.deepEqual(strictBucketLimits(normalizeRateLimitConfig(), "sso"),
    { max: 60, windowMs: 900_000 });
  assert.throws(() => strictBucketLimits(normalizeRateLimitConfig(), "nope"),
    /unknown strict/);
  assert.throws(() => normalizeRateLimitConfig({ ssoMax: 0 }), /ssoMax/);
  assert.throws(() => normalizeRateLimitConfig({ store: {} }), /store/);
  const env = configFromEnv({ RATE_LIMIT_SSO_MAX: "7", RATE_LIMIT_SLUG_MAX: "9" });
  assert.equal(env.rateLimit.ssoMax, 7);
  assert.equal(env.rateLimit.slugMax, 9);
  assert.equal(env.rateLimit.webhookMax, 300);
});

async function withApp(rateLimit, fn) {
  const app = await createApp({ rateLimit, session: { secure: false } });
  const { port } = await app.start(0);
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await app.close(); }
}
const post = (base, path) => fetch(`${base}${path}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: "{}",
});

test("HTTP: sso, webhook (per provider) and slug buckets trip at their own limits", async () => {
  await withApp({
    max: 1000, windowMs: 60_000,
    ssoMax: 2, ssoWindowMs: 60_000,
    webhookMax: 2, webhookWindowMs: 60_000,
    slugMax: 2, slugWindowMs: 60_000,
  }, async (base) => {
    // SSO token: 2 counted (404/501 from unmounted route is fine —
    // the bucket counts before routing), 3rd is 429 with sso limit.
    assert.notEqual((await post(base, "/api/v1/sso/token")).status, 429);
    assert.notEqual((await post(base, "/api/v1/sso/introspect")).status, 429);
    const ssoLimited = await post(base, "/api/v1/sso/token");
    assert.equal(ssoLimited.status, 429);
    assert.equal(ssoLimited.headers.get("ratelimit-limit"), "2");
    assert.ok(Number(ssoLimited.headers.get("retry-after")) >= 1);
    // Webhook: gw1 exhausts its own sub-bucket, gw2 still has room.
    assert.notEqual((await post(base, "/api/v1/payments/webhooks/gw1")).status, 429);
    assert.notEqual((await post(base, "/api/v1/payments/webhooks/gw1")).status, 429);
    assert.equal((await post(base, "/api/v1/payments/webhooks/gw1")).status, 429);
    assert.notEqual((await post(base, "/api/v1/payments/webhooks/gw2")).status, 429);
    // Slug claim + enumeration share the slug bucket.
    assert.notEqual((await post(base, "/api/v1/tenants")).status, 429);
    assert.notEqual((await fetch(`${base}/api/v1/domains/slug/check?slug=abc`)).status, 429);
    assert.equal((await post(base, "/api/v1/domains/slug")).status, 429);
    // Global headroom remains for ordinary routes.
    assert.equal((await fetch(`${base}/`)).status, 200);
  });
});

test("shared store: two limiter instances count as one; failure fails closed", async () => {
  const counts = new Map();
  const store = {
    async hit(key, { max, windowMs, now }) {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return {
        allowed: count <= max, remaining: Math.max(0, max - count),
        resetAt: now + windowMs, retryAfterMs: count <= max ? 0 : windowMs,
      };
    },
  };
  const a = new RateLimiter({ store });
  const b = new RateLimiter({ store });
  assert.equal(a.shared, true);
  assert.equal((await a.checkAsync("global:1.2.3.4", { max: 2, windowMs: 1000 })).allowed, true);
  assert.equal((await b.checkAsync("global:1.2.3.4", { max: 2, windowMs: 1000 })).allowed, true);
  // Third hit on either instance trips the shared limit of 2.
  assert.equal((await a.checkAsync("global:1.2.3.4", { max: 2, windowMs: 1000 })).allowed, false);
  // No store: checkAsync is exactly the in-memory check.
  const local = new RateLimiter({ now: () => 0 });
  assert.equal(local.shared, false);
  assert.equal((await local.checkAsync("k", { max: 1, windowMs: 100 })).allowed, true);
  assert.equal((await local.checkAsync("k", { max: 1, windowMs: 100 })).allowed, false);
  assert.throws(() => new RateLimiter({ store: {} }), /hit/);

  // HTTP: a throwing store refuses 503, never silently unlimits.
  await withApp({
    max: 100, store: { async hit() { throw new Error("db down"); } },
  }, async (base) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error.code, "RATE_LIMIT_UNAVAILABLE");
    // Liveness probe stays exempt even when the store is down.
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test("postgres store: atomic upsert, hashed keys, aligned window, prune", async () => {
  const calls = [];
  let count = 0;
  const adapter = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith("DELETE")) return { rows: [{ bucket_key: "x" }] };
      count += 1;
      return { rows: [{ hit_count: Math.min(count, params[3]) }] };
    },
  };
  const store = createPostgresRateLimitStore(adapter);
  const now = 1_700_000_000_123;
  const r1 = await store.hit("global:203.0.113.9", { max: 2, windowMs: 60_000, now });
  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 1);
  assert.equal(r1.resetAt, Math.floor(now / 60_000) * 60_000 + 60_000);
  await store.hit("global:203.0.113.9", { max: 2, windowMs: 60_000, now });
  const r3 = await store.hit("global:203.0.113.9", { max: 2, windowMs: 60_000, now });
  assert.equal(r3.allowed, false);
  assert.equal(r3.remaining, 0);
  assert.ok(r3.retryAfterMs > 0);
  const insert = calls[0];
  assert.match(insert.sql, /INSERT INTO rate_limit_buckets/);
  assert.match(insert.sql, /ON CONFLICT \(bucket_key, window_start\)/);
  assert.match(insert.sql, /LEAST\(rate_limit_buckets\.hit_count \+ \$5, \$4\)/);
  // Raw IP never reaches the DB; the key is its SHA-256.
  assert.equal(insert.params[0],
    createHash("sha256").update("global:203.0.113.9").digest("hex"));
  assert.ok(!JSON.stringify(calls).includes("203.0.113.9"));
  assert.equal(insert.params[3], 3); // counter capped at max+cost
  assert.equal(insert.params[4], 1); // default cost
  assert.equal(await store.prune(now), 1);
  assert.throws(() => createPostgresRateLimitStore(null), /adapter/);
  assert.throws(() => createPostgresRateLimitStore(adapter, { table: "x; DROP" }),
    /table name/);
});
