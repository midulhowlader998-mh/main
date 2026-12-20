import { test } from "node:test";
import assert from "node:assert/strict";
import { validateManifest, DeveloperRegistry, revenueSplit, satisfies, compareSemver,
  createApiKey, verifyApiKey, revokeApiKey, signWebhook, verifyWebhook,
  createHostApi, runWithTimeout, WindowQuota } from "../index.js";

const manifest = (over = {}) => ({ kind: "plugin", slug: "quiz-maker", name: "Quiz Maker",
  version: "1.0.0", entry: "dist/index.js", permissions: ["content.read"], ...over });

test("manifest: valid passes, reserved slug / bad permission / traversal fail", () => {
  assert.equal(validateManifest(manifest()).ok, true);
  assert.equal(validateManifest(manifest({ slug: "admin" })).ok, false);
  assert.equal(validateManifest(manifest({ permissions: ["root"] })).ok, false);
  assert.equal(validateManifest(manifest({ entry: "../evil.js" })).ok, false);
  assert.equal(validateManifest(manifest({ permissions: ["network.fetch"] })).ok, false);
  assert.equal(validateManifest(manifest({ permissions: ["network.fetch"], networkHosts: ["*.example.com"] })).ok, false);
  assert.equal(validateManifest(manifest({ permissions: ["network.fetch"], networkHosts: ["api.example.com"] })).ok, true);
  assert.equal(validateManifest(manifest({ price: { amountMinor: 10.5, currency: "BDT" } })).ok, false);
  assert.equal(validateManifest(null).ok, false);
});
test("semver compare and ranges", () => {
  assert.ok(compareSemver("1.0.0-alpha", "1.0.0") < 0);
  assert.ok(satisfies("1.4.2", "^1.2.0")); assert.ok(!satisfies("2.0.0", "^1.2.0"));
  assert.ok(satisfies("0.2.9", "^0.2.3")); assert.ok(!satisfies("0.3.0", "^0.2.3"));
  assert.ok(satisfies("1.2.9", "~1.2.3")); assert.ok(!satisfies("1.3.0", "~1.2.3"));
  assert.ok(satisfies("1.5.0", ">=1.0.0 <2.0.0")); assert.ok(satisfies("9.9.9", "*"));
});
test("registry full lifecycle: submit, no self-review, approve, publish, yank fallback, rollback", () => {
  const r = new DeveloperRegistry();
  r.registerDeveloper({ id: "d1", name: "Dev One", email: "d1@example.com" });
  r.createListing("d1", manifest());
  assert.equal(r.canInstall("quiz-maker"), false);
  assert.throws(() => r.publish("d1", "quiz-maker", "1.0.0"), /only approved/);
  assert.throws(() => r.review("quiz-maker", "1.0.0", { reviewerId: "d1", decision: "approved" }), /own submission/);
  assert.throws(() => r.review("quiz-maker", "1.0.0", { reviewerId: "ops", decision: "rejected" }), /reason/);
  r.review("quiz-maker", "1.0.0", { reviewerId: "ops", decision: "approved" });
  r.publish("d1", "quiz-maker", "1.0.0");
  assert.equal(r.canInstall("quiz-maker"), true);
  assert.throws(() => r.submitVersion("d1", "quiz-maker", manifest()), /already exists|must exceed/);
  assert.throws(() => r.submitVersion("other", "quiz-maker", manifest({ version: "1.1.0" })), /not the listing owner/);
  r.submitVersion("d1", "quiz-maker", manifest({ version: "1.1.0" }));
  r.review("quiz-maker", "1.1.0", { reviewerId: "ops", decision: "approved" });
  r.publish("d1", "quiz-maker", "1.1.0");
  assert.equal(r.getListing("quiz-maker").currentVersion, "1.1.0");
  r.yank("quiz-maker", "1.1.0", { by: "ops", reason: "security" });
  assert.equal(r.getListing("quiz-maker").currentVersion, "1.0.0");
  assert.throws(() => r.rollback("d1", "quiz-maker", "1.1.0"), /published/);
});
test("revenue split is exact integer arithmetic", () => {
  assert.deepEqual(revenueSplit(10000, 2000), { platformMinor: 2000, developerMinor: 8000 });
  const s = revenueSplit(999, 3333);
  assert.equal(s.platformMinor + s.developerMinor, 999);
  assert.throws(() => revenueSplit(-1, 2000));
});
test("api keys: only hash stored, scope/expiry/revoke enforced", () => {
  const { key, record } = createApiKey({ scopes: ["listings.read"], expiresAt: "2030-01-01T00:00:00Z" });
  assert.ok(!JSON.stringify(record).includes(key));
  assert.equal(verifyApiKey(key, record, { scope: "listings.read" }).ok, true);
  assert.equal(verifyApiKey(key, record, { scope: "listings.write" }).reason, "scope");
  assert.equal(verifyApiKey(key + "x", record).ok, false);
  assert.equal(verifyApiKey(key, record, { now: new Date("2031-01-01") }).reason, "expired");
  revokeApiKey(record);
  assert.equal(verifyApiKey(key, record).reason, "revoked");
});
test("webhook signature, tamper and replay window", () => {
  const { header, body } = signWebhook("test-only-webhook-secret-0123456789abcdef", { event: "published" }, 1000);
  assert.equal(verifyWebhook("test-only-webhook-secret-0123456789abcdef", body, header, { nowSec: 1100 }).ok, true);
  assert.equal(verifyWebhook("test-only-webhook-secret-0123456789abcdef", body + " ", header, { nowSec: 1100 }).ok, false);
  assert.equal(verifyWebhook("test-only-webhook-secret-0123456789abcdef", body, header, { nowSec: 2000 }).reason, "stale");
  assert.equal(verifyWebhook("test-only-wrong-secret-0123456789abcdef", body, header, { nowSec: 1100 }).ok, false);
});
test("sandbox capability gate, timeout, quota", async () => {
  const api = createHostApi({ permissions: ["content.read"], handlers: {
    "content.read": async () => "ok", "mail.send": async () => "sent" } });
  assert.equal(await api["content.read"](), "ok");
  await assert.rejects(() => api["mail.send"](), /missing permission/);
  await assert.rejects(() => runWithTimeout(() => new Promise((r) => setTimeout(r, 50)), 5), /exceeded/);
  let t = 0; const q = new WindowQuota({ limit: 2, windowMs: 1000, now: () => t });
  assert.ok(q.tryConsume("a") && q.tryConsume("a") && !q.tryConsume("a"));
  t = 1001; assert.ok(q.tryConsume("a"));
});

test("SEC-26: empty/short webhook secret never signs or verifies", () => {
  for (const weak of ["", "x", "x".repeat(31)]) {
    assert.throws(() => signWebhook(weak, { a: 1 }, 1000), (e) => e.code === "WEAK_WEBHOOK_SECRET");
    assert.equal(verifyWebhook(weak, "{}", "t=1000,v1=" + "0".repeat(64), { nowSec: 1000 }).reason, "weak_secret");
  }
  const secret = "test-only-webhook-secret-0123456789abcdef";
  const { header, body } = signWebhook(secret, { a: 1 }, 1000);
  assert.equal(verifyWebhook(secret, body, header.replace(/^t=\d+,/, ""), { nowSec: 1000 }).reason, "malformed");
});
test("SEC-26: api-key wildcard scopes rejected at create and never honored at verify", () => {
  for (const scopes of [["*"], ["listings.*"], ["listings"], ["Listings.Read"], ["listings.read", "listings.read"], "listings.read"])
    assert.throws(() => createApiKey({ scopes }), (e) => e.code === "INVALID_SCOPE", JSON.stringify(scopes));
  assert.throws(() => createApiKey({ scopes: ["unknown.read"], allowedScopes: ["listings.read"] }),
    (e) => e.code === "INVALID_SCOPE");
  const { key, record } = createApiKey({ scopes: ["listings.read"] });
  // Legacy/imported record carrying "*": grants nothing beyond exact match.
  const legacy = { ...record, scopes: ["*"] };
  assert.equal(verifyApiKey(key, legacy, { scope: "listings.write" }).reason, "scope");
  // Prefix must not expose secret material.
  assert.equal(record.prefix.length, 17);
  assert.ok(!key.startsWith(record.prefix));
  assert.ok(!record.prefix.slice(9).split("").every((c, i) => key[9 + i] === c) || record.prefix !== key.slice(0, 17));
  assert.throws(() => createApiKey({ scopes: [], expiresAt: "not-a-date" }), (e) => e.code === "INVALID_EXPIRY");
  assert.equal(verifyApiKey(key, { ...record, expiresAt: "not-a-date" }).reason, "expired");
});
test("SEC-27: host-api permissions frozen at creation; quota map bounded", async () => {
  const perms = ["content.read"];
  const api = createHostApi({ permissions: perms, handlers: {
    "content.read": async () => "ok", "mail.send": async () => "sent" } });
  perms.push("mail.send"); // mutation after creation must not grant
  assert.equal(await api["content.read"](), "ok");
  await assert.rejects(() => api["mail.send"](), /missing permission/);
  let t = 0;
  const q = new WindowQuota({ limit: 5, windowMs: 1000, maxKeys: 3, now: () => t });
  for (const k of ["a", "b", "c", "d", "e"]) assert.ok(q.tryConsume(k));
  assert.ok(q.hits.size <= 3, `hits bounded, got ${q.hits.size}`);
  t = 2000;
  assert.ok(q.tryConsume("z"));
  assert.ok(q.hits.size <= 3);
});
