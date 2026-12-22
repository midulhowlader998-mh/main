import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiKeyService, redactForLog, createApiKeyRoutes } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const secOp = { tenantId: "t1", actorId: "sec1", role: "security_operator", staffGrant: true };
const T0 = Date.parse("2026-01-01T00:00:00Z");
const make = (opts = {}) => {
  let now = T0;
  const s = new ApiKeyService({ now: () => now, ...opts });
  return { s, advance: (ms) => { now += ms; } };
};
const base = (over = {}) => ({ name: "Server key", scopes: ["content.read"], ...over });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const auth = (s, raw, over = {}) => s.authenticate(raw,
  { tenantId: "t1", scope: "content.read", environment: "test", ...over });

test("all invalid-key reasons collapse to one generic error", async () => {
  const { s, advance } = make();
  const k = await s.createKey(dev, base({ expiresInDays: 1, ipAllowlist: ["203.0.113.7"] }));
  const cases = [
    () => auth(s, "main_test_" + "B".repeat(43)),                    // unknown
    () => auth(s, k.rawKey.slice(0, -1) + "x", { ip: "203.0.113.7" }), // tampered
    () => auth(s, k.rawKey, { tenantId: "t2", ip: "203.0.113.7" }),  // cross-tenant
    () => auth(s, k.rawKey, { environment: "live", ip: "203.0.113.7" }), // env
    () => auth(s, k.rawKey, { ip: "198.51.100.1" }),                  // IP
    () => auth(s, null), () => auth(s, ""), () => auth(s, "password123"),
    () => auth(s, k.rawKey, { scope: "billing.write", ip: "203.0.113.7" }),
    () => auth(s, k.rawKey, { scope: "*", ip: "203.0.113.7" }),
  ];
  for (const fn of cases) assert.equal(code(fn), "INVALID_KEY");
  advance(86400001);
  assert.equal(code(() => auth(s, k.rawKey, { ip: "203.0.113.7" })), "INVALID_KEY"); // expired
  const k2 = await s.createKey(dev, base());
  s.revokeKey(dev, k2.keyId);
  assert.equal(code(() => auth(s, k2.rawKey)), "INVALID_KEY"); // revoked
  // আসল কারণ অডিটে আছে, বাইরে নয়
  const reasons = s.auditTrail(secOp).audit.map((r) => r.outcome);
  for (const r of ["mismatch", "cross_tenant", "environment", "ip_not_allowed", "expired", "revoked"])
    assert.ok(reasons.includes(r), r);
});

test("raw key and hash never appear in list/usage/audit/screen/routes errors", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  auth(s, k.rawKey, { ip: "203.0.113.9" });
  const handle = createApiKeyRoutes(s);
  const screen = await handle({ method: "GET", path: "/api/developer/api-keys/screen", actor: dev });
  const blob = JSON.stringify([s.listKeys(dev), s.usageFor(dev), s.auditTrail(secOp),
    s.stats(secOp), screen.body]);
  assert.ok(!blob.includes(k.rawKey));
  assert.ok(!/[0-9a-f]{64}/.test(blob));
  assert.ok(!blob.includes("203.0.113.9"));
});

test("redactForLog strips raw keys and secret-named fields", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  const out = redactForLog({ note: `key is ${k.rawKey}`, apiKey: k.rawKey,
    nested: { authorization: `Bearer ${k.rawKey}` }, ok: "fine" }, [k.rawKey]);
  assert.ok(!JSON.stringify(out).includes(k.rawKey));
  assert.equal(out.ok, "fine");
});

test("prefix reveals no secret material", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  const secretPart = k.rawKey.slice("main_test_".length);
  assert.ok(!secretPart.startsWith(k.prefix.slice("main_test_".length)));
  assert.equal(k.prefix.length, "main_test_".length + 8);
});

test("key cannot escalate: no scope grants key creation or billing", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base({
    scopes: ["identity.read", "site.read", "content.read", "content.write",
      "orders.read", "customers.read", "analytics.read", "webhooks.manage"] }));
  for (const scope of ["keys.manage", "billing.write", "billing.read", "*"])
    assert.equal(code(() => auth(s, k.rawKey, { scope })), "INVALID_KEY", scope);
});

test("staff without grant and forged roles get nothing", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  for (const actor of [
    { tenantId: "t1", actorId: "x", role: "super_admin" },
    { tenantId: "t1", actorId: "x", role: "security_operator", staffGrant: "yes" },
    { tenantId: "t1", actorId: "x", role: "admin", staffGrant: true },
    { tenantId: "t1", actorId: "x", role: "developer", staffGrant: true },
    null, {},
  ]) {
    assert.ok(["FORBIDDEN", "NOT_FOUND"].includes(code(() => s.auditTrail(actor))), JSON.stringify(actor));
    assert.ok(["FORBIDDEN", "NOT_FOUND"].includes(code(() => s.stats(actor))), JSON.stringify(actor));
  }
  // staffGrant থাকলেও অন্য ডেভেলপার নিজের নয় এমন চাবি ঘোরাতে পারে না
  assert.equal(code(() => s.revokeKey(
    { tenantId: "t1", actorId: "dev2", role: "developer", staffGrant: true }, k.keyId)), "NOT_FOUND");
});

test("live activation checker failure modes never mint a key", async () => {
  for (const checker of [null, async () => null, async () => ({}),
    async () => ({ approved: true }), async () => { throw new Error("down"); }]) {
    const { s } = make({ liveActivationChecker: checker });
    let err; try { await s.createKey(dev, base({ environment: "live" })); } catch (e) { err = e; }
    assert.ok(["PORT_UNBOUND", "LIVE_NOT_APPROVED"].includes(err.code), err.code);
    assert.equal(s.listKeys(dev).total, 0);
  }
});

test("rotation grace does not extend past expiry or scope/IP limits", async () => {
  const { s, advance } = make();
  const k = await s.createKey(dev, base({ expiresInDays: 1, ipAllowlist: ["203.0.113.7"] }));
  await s.rotateKey(dev, k.keyId, { overlapSec: 86400 });
  assert.equal(code(() => auth(s, k.rawKey, { ip: "198.51.100.1" })), "INVALID_KEY");
  assert.equal(code(() => auth(s, k.rawKey, { ip: "203.0.113.7", scope: "orders.read" })),
    "SCOPE_DENIED");
  advance(86400001);
  assert.equal(code(() => auth(s, k.rawKey, { ip: "203.0.113.7" })), "INVALID_KEY");
});

test("oversized and malformed inputs rejected, not truncated", async () => {
  const { s } = make();
  const attempts = [
    base({ name: "x".repeat(81) }), base({ name: "<script>" }),
    base({ rateLimit: { limit: 10001 } }), base({ rateLimit: { windowSec: 86401 } }),
    base({ environment: "prod" }), base({ expiresInDays: 1.5 }),
  ];
  for (const body of attempts) {
    let err; try { await s.createKey(dev, body); } catch (e) { err = e; }
    assert.ok(err, JSON.stringify(body));
  }
  assert.equal(s.listKeys(dev).total, 0);
  assert.equal(code(() => auth(s, "main_test_" + "A".repeat(500))), "INVALID_KEY");
});

test("usage/audit caps drop oldest and report dropped count honestly", async () => {
  const { s } = make({ maxUsageRows: 3, maxAuditRows: 3 });
  const k = await s.createKey(dev, base());
  for (let i = 0; i < 5; i++) auth(s, k.rawKey);
  assert.equal(s.usageFor(dev).total, 3);
  assert.ok(s.usageFor(dev).dropped >= 2);
});
