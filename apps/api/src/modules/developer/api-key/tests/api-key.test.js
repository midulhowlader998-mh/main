import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiKeyService, API_KEY_SCOPES, API_KEY_ROUTES, apiKeyScreen,
  createApiKeyRoutes, errorMessages, ipAllowed, parseIpRule } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherTenant = { tenantId: "t2", actorId: "dev1", role: "developer" };
const member = { tenantId: "t1", actorId: "user1", role: "member" };
const secOp = { tenantId: "t1", actorId: "sec1", role: "security_operator", staffGrant: true };
const secNoGrant = { tenantId: "t1", actorId: "sec1", role: "security_operator" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin", staffGrant: true };
const adminNoGrant = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const T0 = Date.parse("2026-01-01T00:00:00Z");
const make = (opts = {}) => {
  let now = T0;
  const s = new ApiKeyService({ now: () => now, ...opts });
  return { s, advance: (ms) => { now += ms; } };
};
const base = (over = {}) => ({ name: "Server key", scopes: ["content.read"], ...over });
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test("create returns raw once, stores hash only, prefix from hash", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  assert.match(k.rawKey, /^main_test_[A-Za-z0-9_-]{43}$/);
  assert.equal(k.rawShownOnce, true);
  assert.equal(k.environment, "test");
  assert.equal(k.state, "active");
  const listed = s.listKeys(dev).keys[0];
  assert.equal(listed.rawKey, undefined);
  assert.equal(listed.keyHash, undefined);
  assert.ok(!k.rawKey.includes(k.prefix.slice("main_test_".length)));
  assert.ok(!JSON.stringify(s.usage).includes(k.rawKey));
  assert.ok(!JSON.stringify(s.auditTrail(secOp)).includes(k.rawKey));
});

test("authenticate succeeds for exact scope and records usage without secrets", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  const auth = s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test", endpoint: "content", ip: "203.0.113.9" });
  assert.equal(auth.keyId, k.keyId);
  assert.deepEqual(auth.scopes, ["content.read"]);
  const usage = s.usageFor(dev);
  assert.equal(usage.total, 1);
  assert.equal(usage.usage[0].outcome, "ok");
  assert.ok(!JSON.stringify(usage).includes(k.rawKey));
  assert.ok(!JSON.stringify(usage).includes("203.0.113.9"));
  assert.match(usage.usage[0].ipHash, /^[0-9a-f]{16}$/);
  assert.ok(s.getKey(dev, k.keyId).lastUsedAt);
});

test("scope catalog is closed: wildcard, billing, key-management rejected", async () => {
  const { s } = make();
  for (const scopes of [["*"], ["content.*"], ["billing.write"], ["keys.manage"],
    ["admin.all"], [], ["content.read", "content.read"], "content.read"])
    assert.equal(await acode(s.createKey(dev, base({ scopes }))), "INVALID_SCOPE", String(scopes));
  assert.equal(s.listKeys(dev).total, 0);
  assert.ok(!API_KEY_SCOPES.some((x) => x.includes("*") || x.startsWith("billing")));
});

test("wrong scope is SCOPE_DENIED and counts toward rate limit", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base({ rateLimit: { limit: 2, windowSec: 60 } }));
  const guess = () => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "orders.read", environment: "test" });
  assert.equal(code(guess), "SCOPE_DENIED");
  assert.equal(code(guess), "SCOPE_DENIED");
  // তৃতীয় ডাক — এমনকি ঠিক স্কোপেও — হার-সীমায় আটকায় (অনুমান গোনা হয়েছে)
  assert.equal(code(() => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" })), "RATE_LIMITED");
});

test("rate limit window recovers and carries retryAfterSec", async () => {
  const { s, advance } = make();
  const k = await s.createKey(dev, base({ rateLimit: { limit: 1, windowSec: 60 } }));
  const call = () => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" });
  call();
  let err; try { call(); } catch (e) { err = e; }
  assert.equal(err.code, "RATE_LIMITED");
  assert.equal(err.status, 429);
  assert.ok(err.details.retryAfterSec >= 1);
  advance(61000);
  assert.equal(call().keyId, k.keyId);
});

test("revoke is immediate and idempotent; revoked key generic error", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  assert.equal(s.revokeKey(dev, k.keyId).state, "revoked");
  assert.equal(s.revokeKey(dev, k.keyId).revoked, true);
  assert.equal(code(() => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" })), "INVALID_KEY");
});

test("expiry is mandatory and bounded; expired key generic error", async () => {
  const { s, advance } = make();
  assert.equal(await acode(s.createKey(dev, base({ expiresInDays: 0 }))), "VALIDATION");
  assert.equal(await acode(s.createKey(dev, base({ expiresInDays: 366 }))), "VALIDATION");
  assert.equal(await acode(s.createKey(dev, base({ expiresInDays: null }))), "VALIDATION");
  const k = await s.createKey(dev, base({ expiresInDays: 1 }));
  advance(86400000 + 1);
  assert.equal(s.getKey(dev, k.keyId).state, "expired");
  assert.equal(code(() => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" })), "INVALID_KEY");
});

test("rotation without overlap revokes old immediately, raw shown once", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  const r = await s.rotateKey(dev, k.keyId, {});
  assert.notEqual(r.rawKey, k.rawKey);
  assert.equal(r.rotatedFromId, k.keyId);
  assert.equal(r.oldKeyState, "revoked");
  assert.equal(code(() => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" })), "INVALID_KEY");
  assert.equal(s.authenticate(r.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" }).keyId, r.keyId);
  assert.equal(await acode(s.rotateKey(dev, k.keyId, {})), "INVALID_STATE");
});

test("rotation with overlap keeps old valid only during grace", async () => {
  const { s, advance } = make();
  const k = await s.createKey(dev, base());
  const r = await s.rotateKey(dev, k.keyId, { overlapSec: 3600 });
  assert.equal(r.oldKeyState, "rotating");
  assert.equal(s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" }).keyId, k.keyId);
  advance(3600001);
  assert.equal(s.getKey(dev, k.keyId).state, "rotated");
  assert.equal(code(() => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" })), "INVALID_KEY");
  assert.equal(await acode(s.rotateKey(dev, r.keyId, { overlapSec: 86401 })), "VALIDATION");
});

test("duplicate create/rotate idempotency never re-shows raw", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base({ idempotencyKey: "req-1" }));
  const dup = await s.createKey(dev, base({ idempotencyKey: "req-1" }));
  assert.equal(dup.keyId, k.keyId);
  assert.equal(dup.rawKey, null);
  assert.equal(dup.duplicate, true);
  const r = await s.rotateKey(dev, k.keyId, { idempotencyKey: "rot-1" });
  const rdup = await s.rotateKey(dev, k.keyId, { idempotencyKey: "rot-1" });
  assert.equal(rdup.keyId, r.keyId);
  assert.equal(rdup.rawKey, null);
  assert.equal(s.listKeys(dev).total, 2);
});

test("live key without activation port is honest 503 and creates nothing", async () => {
  const { s } = make();
  let err; try { await s.createKey(dev, base({ environment: "live" })); } catch (e) { err = e; }
  assert.equal(err.code, "PORT_UNBOUND");
  assert.equal(err.status, 503);
  assert.equal(s.listKeys(dev).total, 0);
  assert.equal(s.listKeys(dev).liveActivationBound, false);
  const t = await s.createKey(dev, base());
  assert.equal(t.environment, "test");
});

test("live key needs approval; approved live key separate from test", async () => {
  const denied = make({ liveActivationChecker: async () => ({ approved: false }) });
  assert.equal(await acode(denied.s.createKey(dev, base({ environment: "live" }))),
    "LIVE_NOT_APPROVED");
  assert.equal(denied.s.listKeys(dev).total, 0);
  const { s } = make({ liveActivationChecker: async () => ({ approved: true, ref: "act-1" }) });
  const live = await s.createKey(dev, base({ environment: "live" }));
  assert.match(live.rawKey, /^main_live_/);
  assert.equal(live.liveActivationRef, "act-1");
  assert.equal(s.authenticate(live.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "live" }).keyId, live.keyId);
  // লাইভ চাবি টেস্ট পরিবেশে ও টেস্ট চাবি লাইভ পরিবেশে চলবে না
  assert.equal(code(() => s.authenticate(live.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test" })), "INVALID_KEY");
  const tst = await s.createKey(dev, base());
  assert.equal(code(() => s.authenticate(tst.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "live" })), "INVALID_KEY");
  // লাইভ ঘূর্ণনেও আবার অনুমোদন লাগে
  const r = await s.rotateKey(dev, live.keyId, {});
  assert.match(r.rawKey, /^main_live_/);
});

test("IP allowlist: exact, CIDR v4/v6, outside and missing IP denied generically", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base({ ipAllowlist: ["203.0.113.0/24", "2001:db8::/32"] }));
  const call = (ip) => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test", ip });
  assert.equal(call("203.0.113.55").keyId, k.keyId);
  assert.equal(call("2001:db8:abcd::1").keyId, k.keyId);
  assert.equal(code(() => call("198.51.100.1")), "INVALID_KEY");
  assert.equal(code(() => call("2001:db9::1")), "INVALID_KEY");
  assert.equal(code(() => call(null)), "INVALID_KEY");
  assert.equal(code(() => call("not-an-ip")), "INVALID_KEY");
});

test("IP allowlist validation rejects garbage and universal ranges", async () => {
  const { s } = make();
  for (const ipAllowlist of [["999.1.1.1"], ["10.0.0.0/33"], ["0.0.0.0/0"], ["::/0"],
    ["example.com"], ["10.0.0.1", "10.0.0.1"], "10.0.0.1", Array(21).fill("10.0.0.1")])
    assert.equal(await acode(s.createKey(dev, base({ ipAllowlist }))), "INVALID_IP",
      JSON.stringify(ipAllowlist));
  assert.equal(parseIpRule("192.168.1.5").text, "192.168.1.5");
  assert.equal(ipAllowed("192.168.1.5", []), true);
  assert.equal(ipAllowed(null, []), true);
});

test("updateIpAllowlist owner-only and takes effect immediately", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  assert.equal(code(() => s.updateIpAllowlist(dev2, k.keyId, { ipAllowlist: [] })), "NOT_FOUND");
  const updated = s.updateIpAllowlist(dev, k.keyId, { ipAllowlist: ["203.0.113.7"] });
  assert.deepEqual(updated.ipAllowlist, ["203.0.113.7"]);
  assert.equal(code(() => s.authenticate(k.rawKey,
    { tenantId: "t1", scope: "content.read", environment: "test", ip: "198.51.100.2" })),
    "INVALID_KEY");
  s.revokeKey(dev, k.keyId);
  assert.equal(code(() => s.updateIpAllowlist(dev, k.keyId, { ipAllowlist: [] })), "INVALID_STATE");
});

test("tenant and developer isolation: lists, get, revoke, usage", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  assert.equal(s.listKeys(dev2).total, 0);
  assert.equal(s.listKeys(otherTenant).total, 0);
  assert.equal(code(() => s.getKey(dev2, k.keyId)), "NOT_FOUND");
  assert.equal(code(() => s.getKey(otherTenant, k.keyId)), "NOT_FOUND");
  assert.equal(code(() => s.revokeKey(dev2, k.keyId)), "NOT_FOUND");
  assert.equal(code(() => s.authenticate(k.rawKey,
    { tenantId: "t2", scope: "content.read", environment: "test" })), "INVALID_KEY");
  // ব্যর্থ চেষ্টার খাতা অন্য ভাড়াটের usage-এ যায় না
  assert.equal(s.usageFor(otherTenant).total, 0);
  assert.equal(s.usageFor(dev).total, 1);
});

test("roles: member cannot create; staff needs grant; staff cannot create/rotate for others", async () => {
  const { s } = make();
  assert.equal(await acode(s.createKey(member, base())), "FORBIDDEN");
  assert.equal(await acode(s.createKey(admin, base())), "FORBIDDEN");
  const k = await s.createKey(dev, base());
  assert.equal(code(() => s.listKeys(secNoGrant)), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(adminNoGrant)), "FORBIDDEN");
  assert.equal(code(() => s.stats(secNoGrant)), "FORBIDDEN");
  assert.equal(s.listKeys(secOp).total, 1);
  assert.equal(await acode(s.rotateKey(secOp, k.keyId, {})), "NOT_FOUND");
  assert.equal(s.revokeKey(secOp, k.keyId).revoked, true);
  assert.ok(s.auditTrail(admin).total >= 2);
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0); assert.equal(stats.revenue, 0); assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
});

test("key limit enforced; revoked keys free a slot", async () => {
  const { s } = make({ maxActiveKeysPerDeveloper: 2 });
  const a = await s.createKey(dev, base());
  await s.createKey(dev, base());
  assert.equal(await acode(s.createKey(dev, base())), "KEY_LIMIT");
  s.revokeKey(dev, a.keyId);
  assert.ok((await s.createKey(dev, base())).rawKey);
});

test("writes disabled: create/rotate blocked, revoke still works", async () => {
  const { s } = make();
  const k = await s.createKey(dev, base());
  s.writesEnabled = false;
  assert.equal(await acode(s.createKey(dev, base())), "MODULE_DISABLED");
  assert.equal(await acode(s.rotateKey(dev, k.keyId, {})), "MODULE_DISABLED");
  assert.equal(s.revokeKey(dev, k.keyId).revoked, true);
});

test("forbidden body fields rejected (tenant/role/hash/ip spoofing)", async () => {
  const { s } = make();
  for (const f of ["tenantId", "role", "keyHash", "rawKey", "staffGrant", "ip", "liveActivationRef"])
    assert.equal(await acode(s.createKey(dev, base({ [f]: "x" }))), "FORBIDDEN_FIELD", f);
  assert.equal(s.listKeys(dev).total, 0);
});

test("unknown-key flood is rate limited per tenant+IP", async () => {
  const { s } = make({ maxFailedAuthPerWindow: 3 });
  const guess = (ip) => s.authenticate("main_test_" + "A".repeat(43),
    { tenantId: "t1", scope: "content.read", environment: "test", ip });
  for (let i = 0; i < 3; i++) assert.equal(code(() => guess("203.0.113.1")), "INVALID_KEY");
  assert.equal(code(() => guess("203.0.113.1")), "RATE_LIMITED");
  assert.equal(code(() => guess("203.0.113.2")), "INVALID_KEY");
});

test("routes: create/list/authenticate/delete/screen/audit end to end", async () => {
  const { s } = make();
  const handle = createApiKeyRoutes(s);
  assert.equal(API_KEY_ROUTES.length, 12);
  const created = await handle({ method: "POST", path: "/api/developer/api-keys",
    actor: dev, body: base() });
  assert.equal(created.status, 201);
  const auth = await handle({ method: "POST", path: "/api/developer/api-keys/authenticate",
    actor: { tenantId: "t1" }, headers: { authorization: `Bearer ${created.body.rawKey}` },
    body: { scope: "content.read", environment: "test", endpoint: "content" },
    ip: "203.0.113.9" });
  assert.equal(auth.status, 200);
  assert.equal(auth.body.authenticated, true);
  const screen = await handle({ method: "GET", path: "/api/developer/api-keys/screen",
    actor: dev, query: { locale: "bn" } });
  assert.equal(screen.body.screen.keys.total, 1);
  assert.ok(!JSON.stringify(screen.body).includes(created.body.rawKey));
  const del = await handle({ method: "DELETE",
    path: `/api/developer/api-keys/${created.body.keyId}`, actor: dev });
  assert.equal(del.body.revoked, true);
  const audit = await handle({ method: "GET", path: "/api/admin/developer/api-keys/audit",
    actor: admin });
  assert.ok(audit.body.total >= 2);
  const live = await handle({ method: "POST", path: "/api/developer/api-keys",
    actor: dev, body: base({ environment: "live" }) });
  assert.equal(live.status, 503);
  assert.equal(live.body.error.code, "PORT_UNBOUND");
  assert.ok(live.body.error.messages.bn && live.body.error.messages.en);
  const missing = await handle({ method: "GET", path: "/api/nope", actor: dev });
  assert.equal(missing.status, 404);
});

test("screen: mobile-first, one toggle, honest empty, bn+en", () => {
  const empty = apiKeyScreen({ keys: [], role: "developer" }, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.keys.emptyLabel);
  assert.ok(empty.liveNotice.includes("টেস্ট"));
  const en = apiKeyScreen({ keys: [{ keyId: "k1", name: "<b>x</b>", prefix: "main_test_abcd1234",
    environment: "test", scopes: ["content.read"], state: "active", ipAllowlist: [],
    expiresAt: null, lastUsedAt: null }], role: "developer" }, "en");
  assert.equal(en.keys.cards[0].name, "&lt;b&gt;x&lt;/b&gt;");
  assert.equal(en.keys.cards[0].canRotate, true);
  assert.equal(en.keys.cards[0].ipLabel, "Any IP");
});

test("errors are bilingual for every code", () => {
  for (const c of ["VALIDATION", "INVALID_KEY", "SCOPE_DENIED", "INVALID_SCOPE",
    "INVALID_IP", "RATE_LIMITED", "PORT_UNBOUND", "LIVE_NOT_APPROVED", "MODULE_DISABLED"]) {
    const m = errorMessages(c);
    assert.ok(m.bn && m.en, c);
  }
});

test("migration has RLS, hash-only, scope catalog, live-ref check, down drops", () => {
  const sql = readFileSync(new URL("../migrations/0001_api_key.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_api_key.down.sql", import.meta.url), "utf8");
  for (const t of ["api_keys", "api_key_scopes", "api_key_usage", "api_key_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(!/raw_key|rawKey/.test(sql));
  assert.ok(sql.includes("live_activation_ref IS NOT NULL"));
  assert.ok(!sql.includes("'billing"));
  assert.ok(sql.includes("NOT applied to any live database"));
});
