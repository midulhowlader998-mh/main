import { test } from "node:test";
import assert from "node:assert/strict";
import { SdkService, createSdkRoutes } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const otherDev = { tenantId: "t1", actorId: "dev2", role: "developer" };
const crossTenant = { tenantId: "t2", actorId: "dev1", role: "developer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const crossAdmin = { tenantId: "t2", actorId: "root1", role: "super_admin" };
const ALL = ["identity.read", "site.read", "content.read", "capability.invoke", "webhook.verify"];

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ভাড়াটে চাবি/তালিকা/অডিট/পরিসংখ্যান পায় না", () => {
  const s = new SdkService();
  const { rawKey, keyId } = s.createKey(dev, { name: "k", scopes: ALL });
  // একই সাধারণ ত্রুটি: অস্তিত্ব ফাঁস নয়, আসল কারণ শুধু অডিটে।
  assert.throws(() => s.whoami(rawKey, "t2"),
    (e) => e.code === "INVALID_KEY" && e.status === 401);
  assert.equal(s.listKeys(crossTenant).total, 0);
  assert.throws(() => s.revokeKey(crossAdmin, keyId), (e) => e.code === "NOT_FOUND");
  assert.equal(s.auditTrail(crossAdmin).total, 0);
  assert.equal(s.stats(crossAdmin).activeKeys, 0);
  assert.equal(s.usageFor(crossTenant).total, 0);
  const audit = s.auditTrail(admin);
  assert.ok(audit.audit.some((r) => r.outcome === "cross_tenant"));
  assert.ok(!JSON.stringify(audit).includes(rawKey));
  // নিজের ভাড়াটেতে এখনো চলে: বিচ্ছিন্নতা সফল পথ ভাঙেনি।
  assert.equal(s.whoami(rawKey, "t1").developerId, "dev1");
});

test("ভূমিকা সীমা: অন্য ডেভেলপার/পর্যালোচক চাবি বানাতে বা বাতিল করতে পারে না", () => {
  const s = new SdkService();
  const { keyId } = s.createKey(dev, { name: "k", scopes: ALL });
  for (const actor of [otherDev,
    { tenantId: "t1", actorId: "rev1", role: "reviewer" },
    { tenantId: "t1", actorId: "doc1", role: "docs_maintainer" }])
    assert.throws(() => s.revokeKey(actor, keyId), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.createKey(admin, { name: "k", scopes: ALL }),
    (e) => e.code === "FORBIDDEN"); // সুপার-অ্যাডমিনও অন্যের নামে চাবি বানায় না
  assert.equal(s.listKeys(otherDev).total, 0);
});

test("দেহে ভাড়াটে/ভূমিকা/হ্যাশ বসালে প্রত্যাখ্যান", () => {
  const s = new SdkService();
  for (const body of [{ tenantId: "t2" }, { role: "super_admin" },
    { developerId: "dev2" }, { keyHash: "0".repeat(64) }])
    assert.throws(() => s.createKey(dev, { name: "k", scopes: ALL, ...body }),
      (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(body));
  assert.equal(s.listKeys(dev).total, 0);
});

test("মেয়াদোত্তীর্ণ ও বাতিল চাবি একই সাধারণ ত্রুটি দেয়", () => {
  let now = 1_000_000;
  const s = new SdkService({ now: () => now });
  const a = s.createKey(dev, { name: "a", scopes: ALL,
    expiresAt: new Date(now + 1000).toISOString() });
  now += 2000;
  assert.throws(() => s.whoami(a.rawKey, "t1"), (e) => e.code === "INVALID_KEY");
  const b = s.createKey(dev, { name: "b", scopes: ALL });
  s.revokeKey(dev, b.keyId);
  assert.throws(() => s.whoami(b.rawKey, "t1"), (e) => e.code === "INVALID_KEY");
  assert.throws(() => s.whoami("main_sdk_" + "x".repeat(43), "t1"),
    (e) => e.code === "INVALID_KEY");
  assert.throws(() => s.whoami(null, "t1"), (e) => e.code === "INVALID_KEY");
});

test("ব্যবহার ও অডিট খাতায় গোপন তথ্য কখনো নয়", async () => {
  const s = new SdkService({
    contentReader: async () => ({ tenantId: "t1", id: "c1", apiKey: "main_sdk_leak" }),
  });
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ALL });
  s.whoami(rawKey, "t1");
  const item = await s.readContent(rawKey, "t1", "c1");
  assert.ok(!JSON.stringify(item).includes("main_sdk_leak"));
  const logs = JSON.stringify([s.usageFor(dev), s.auditTrail(admin), s.listKeys(dev)]);
  assert.ok(!logs.includes(rawKey));
});

test("পোর্ট অন্য ভাড়াটের তথ্য দিলেও বাইরে যায় না", async () => {
  const s = new SdkService({
    contentReader: async () => ({ tenantId: "t2", id: "c1", title: "অন্যের" }),
  });
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ALL });
  await assert.rejects(() => s.readContent(rawKey, "t1", "c1"),
    (e) => e.code === "NOT_FOUND");
});

test("ক্ষমতা: তালিকার বাইরের নাম ও দেহে ভাড়াটে প্রত্যাখ্যান", async () => {
  const s = new SdkService({
    capabilityHandlers: { "site.health": async ({ payload }) => payload } });
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ALL });
  await assert.rejects(() => s.invokeCapability(rawKey, "t1", "admin.wipe"),
    (e) => e.code === "VALIDATION");
  await assert.rejects(() => s.invokeCapability(rawKey, "t1", "site.health",
    { tenantId: "t2" }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("হার-সীমা স্কোপ-অনুমানেও প্রযোজ্য", () => {
  const s = new SdkService();
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["identity.read"],
    rateLimit: { limit: 2, windowSec: 60 } });
  for (let i = 0; i < 2; i++)
    assert.throws(() => s.authenticate(rawKey,
      { tenantId: "t1", scope: "content.read", endpoint: "content" }),
      (e) => e.code === "SCOPE_DENIED");
  assert.throws(() => s.whoami(rawKey, "t1"), (e) => e.code === "RATE_LIMITED");
});

test("চাবির সীমা ও লেখা-বন্ধ অবস্থায় বাতিল তবু চলে", () => {
  const s = new SdkService({ maxActiveKeysPerDeveloper: 1 });
  const { keyId } = s.createKey(dev, { name: "k", scopes: ALL });
  assert.throws(() => s.createKey(dev, { name: "k2", scopes: ALL }),
    (e) => e.code === "KEY_LIMIT");
  const off = new SdkService({ writesEnabled: false });
  assert.throws(() => off.createKey(dev, { name: "k", scopes: ALL }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.revokeKey(dev, keyId).revoked, true);
});

test("পথে অন্য ভাড়াটের প্রসঙ্গে চাবি চলবে না, বার্তা দুই ভাষায়", async () => {
  const s = new SdkService();
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ALL });
  const handle = createSdkRoutes(s);
  const out = await handle({ method: "GET", path: "/api/developer/sdk/whoami",
    actor: crossTenant, headers: { authorization: `Bearer ${rawKey}` } });
  assert.equal(out.status, 401);
  assert.ok(out.body.error.messages.bn && out.body.error.messages.en);
  assert.ok(!JSON.stringify(out).includes(rawKey));
});
