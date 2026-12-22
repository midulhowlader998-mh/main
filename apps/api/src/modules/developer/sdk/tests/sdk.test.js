import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SdkService, SDK_SCOPES, checkCompatibility, redactForLog,
  createSdkClient, createMockTransport, signSdkWebhook, verifySdkWebhook,
  sdkScreen, createSdkRoutes, SDK_ROUTES, errorMessages } from "../index.js";
import { runQuickstart } from "../examples/quickstart.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const maintainer = { tenantId: "t1", actorId: "doc1", role: "docs_maintainer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const mk = (opts = {}) => new SdkService(opts);
const keyOf = (s, over = {}) => s.createKey(dev,
  { name: "আমার অ্যাপ", scopes: ["identity.read", "site.read", "content.read"], ...over });

test("চাবি: কাঁচা শুধু একবার, সংরক্ষণে হ্যাশ, তালিকায় কাঁচা/হ্যাশ নেই", () => {
  const s = mk(); const created = keyOf(s);
  assert.ok(created.rawKey.startsWith("main_sdk_"));
  const stored = JSON.stringify([...s.keys.values()]);
  assert.ok(!stored.includes(created.rawKey));
  const listed = s.listKeys(dev);
  assert.equal(listed.total, 1);
  assert.ok(!JSON.stringify(listed).includes(created.rawKey));
  assert.ok(!("keyHash" in listed.keys[0]));
  assert.ok(!created.rawKey.startsWith(listed.keys[0].prefix.slice(0, 17))
    || listed.keys[0].prefix !== created.rawKey.slice(0, 17));
});

test("মূল প্রবাহ: পরিচয়, সাইট, বিষয়বস্তু আসল পোর্ট থেকে", async () => {
  const s = mk({
    siteInfoProvider: async ({ tenantId }) => ({ tenantId, name: "সাইট" }),
    contentReader: async ({ tenantId, contentId }) =>
      contentId === "c1" ? { tenantId, id: "c1", title: "পাঠ" } : null,
    capabilityHandlers: { "site.health": async () => ({ ok: true }) },
  });
  const { rawKey } = s.createKey(dev, { name: "k",
    scopes: ["identity.read", "site.read", "content.read", "capability.invoke"] });
  assert.equal(s.whoami(rawKey, "t1").developerId, "dev1");
  assert.equal((await s.siteInfo(rawKey, "t1")).name, "সাইট");
  assert.equal((await s.readContent(rawKey, "t1", "c1")).title, "পাঠ");
  await assert.rejects(() => s.readContent(rawKey, "t1", "nope"),
    (e) => e.code === "NOT_FOUND");
  assert.deepEqual(await s.invokeCapability(rawKey, "t1", "site.health"), { ok: true });
  assert.equal(s.usageFor(dev).total, 5);
});

test("অসংযুক্ত পোর্টে সৎ ত্রুটি, ভুয়া সাফল্য নয়", async () => {
  const s = mk(); const { rawKey } = keyOf(s);
  await assert.rejects(() => s.siteInfo(rawKey, "t1"), (e) => e.code === "PORT_UNBOUND");
  await assert.rejects(() => s.readContent(rawKey, "t1", "c1"),
    (e) => e.code === "PORT_UNBOUND");
});

test("স্কোপ: ওয়াইল্ডকার্ড/অজানা/দ্বৈত প্রত্যাখ্যান, হুবহু মিল ছাড়া নয়", () => {
  const s = mk();
  for (const scopes of [["*"], ["content.*"], ["admin.all"], [], ["site.read", "site.read"], "site.read"])
    assert.throws(() => s.createKey(dev, { name: "k", scopes }),
      (e) => e.code === "INVALID_SCOPE", JSON.stringify(scopes));
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["identity.read"] });
  assert.throws(() => s.authenticate(rawKey,
    { tenantId: "t1", scope: "content.read", endpoint: "content" }),
    (e) => e.code === "SCOPE_DENIED" && e.status === 403);
  assert.equal(SDK_SCOPES.length, 5);
});

test("হার-সীমা: সীমা পেরোলে 429, জানালা সরলে আবার চলে", () => {
  let now = 1_000_000;
  const s = mk({ now: () => now });
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["identity.read"],
    rateLimit: { limit: 2, windowSec: 60 } });
  s.whoami(rawKey, "t1"); s.whoami(rawKey, "t1");
  assert.throws(() => s.whoami(rawKey, "t1"),
    (e) => e.code === "RATE_LIMITED" && e.status === 429 && e.details.retryAfterSec >= 1);
  now += 61_000;
  assert.equal(s.whoami(rawKey, "t1").developerId, "dev1");
  assert.throws(() => s.createKey(dev, { name: "k", scopes: ["identity.read"],
    rateLimit: { limit: 0, windowSec: 60 } }), (e) => e.code === "VALIDATION");
});

test("দ্বৈত জমা: একই idempotency-তে একই চাবি, কাঁচা দ্বিতীয়বার নয়", () => {
  const s = mk();
  const first = keyOf(s, { idempotencyKey: "abc" });
  const second = keyOf(s, { idempotencyKey: "abc" });
  assert.equal(second.keyId, first.keyId);
  assert.equal(second.rawKey, null); assert.equal(second.duplicate, true);
  assert.equal(s.listKeys(dev).total, 1);
});

test("সংস্করণ: খসড়া→অনুমোদন→প্রকাশ, নিজের অনুমোদন নয়, yank", () => {
  const s = mk();
  s.draftRelease(maintainer, { version: "1.1.0", changelogBn: "নতুন", changelogEn: "New" });
  assert.equal(s.listReleases(dev).total, 0); // খসড়া ডেভেলপার দেখেন না
  assert.throws(() => s.publishRelease(maintainer, "1.1.0"),
    (e) => e.code === "INVALID_STATE");
  assert.throws(() => s.approveRelease(
    { tenantId: "t1", actorId: "doc1", role: "reviewer" }, "1.1.0"),
    (e) => e.code === "SELF_REVIEW");
  s.approveRelease(reviewer, "1.1.0");
  s.publishRelease(maintainer, "1.1.0");
  assert.equal(s.listReleases(dev).total, 1);
  assert.throws(() => s.draftRelease(maintainer,
    { version: "1.1.0", changelogBn: "x", changelogEn: "x" }),
    (e) => e.code === "RELEASE_EXISTS");
  assert.throws(() => s.draftRelease(dev,
    { version: "1.2.0", changelogBn: "x", changelogEn: "x" }),
    (e) => e.code === "FORBIDDEN");
  s.yankRelease(reviewer, "1.1.0", "ত্রুটি");
  assert.equal(s.listReleases(dev).releases[0].state, "yanked");
});

test("সামঞ্জস্য: একই বড় সংস্করণ চলে, ভাঙন-বদলে সৎ ত্রুটি", () => {
  assert.equal(checkCompatibility("1.0.0", "1.2.0").ok, true);
  assert.equal(checkCompatibility("1.0.0", "1.2.0").deprecated, true);
  assert.equal(checkCompatibility("1.0.0", "2.0.0").code, "VERSION_INCOMPATIBLE");
  assert.throws(() => checkCompatibility("v1"), (e) => e.code === "INVALID_VERSION");
});

test("ক্লায়েন্ট: অনুকরণে প্রবাহ, GET পুনঃচেষ্টা, POST পুনঃচেষ্টা নয়", async () => {
  let getCalls = 0, postCalls = 0;
  const transport = createMockTransport({
    "GET /api/developer/sdk/whoami": () => (++getCalls < 3
      ? { status: 503, json: { error: { code: "PORT_UNBOUND" } } }
      : { json: { developerId: "dev1" } }),
    "POST /api/developer/sdk/capabilities/site.health": () => {
      postCalls++; return { status: 503, json: { error: { code: "PORT_UNBOUND" } } };
    },
  });
  const client = createSdkClient({ baseUrl: "https://api.example.invalid",
    apiKey: "main_sdk_test-only-key-value", tenantId: "t1", transport });
  assert.equal((await client.whoami()).developerId, "dev1");
  assert.equal(getCalls, 3);
  await assert.rejects(() => client.invokeCapability("site.health"),
    (e) => e.code === "PORT_UNBOUND" && e.messages.bn.length > 0);
  assert.equal(postCalls, 1);
  assert.ok(transport.calls.every((c) => c.hasAuth));
  assert.ok(!JSON.stringify(transport.calls).includes("main_sdk_test-only"));
});

test("ক্লায়েন্ট প্রান্তিক: অনিরাপদ ঠিকানা, অর্ধেক উত্তর, ভুল পথ-মান", async () => {
  assert.throws(() => createSdkClient({ baseUrl: "http://evil.example",
    apiKey: "main_sdk_x", tenantId: "t1" }), (e) => e.code === "INSECURE_BASE_URL");
  const bad = createSdkClient({ baseUrl: "https://api.example.invalid",
    apiKey: "main_sdk_test-only-key-value", tenantId: "t1", maxRetries: 0,
    transport: async () => ({ status: 200, headers: {}, json: null }) });
  await assert.rejects(() => bad.whoami(), (e) => e.code === "MALFORMED_RESPONSE");
  await assert.rejects(() => bad.readContent("../secret"),
    (e) => e.code === "VALIDATION");
});

test("ওয়েবহুক: সই যাচাই, বদলানো দেহ ও পুরোনো বার্তা প্রত্যাখ্যান", () => {
  const secret = "test-only-webhook-secret-0123456789abcd";
  const { header, body } = signSdkWebhook(secret, { event: "x" }, 1000);
  assert.equal(verifySdkWebhook(secret, body, header, { nowSec: 1100 }).ok, true);
  assert.equal(verifySdkWebhook(secret, body + " ", header, { nowSec: 1100 }).reason, "mismatch");
  assert.equal(verifySdkWebhook(secret, body, header, { nowSec: 5000 }).reason, "stale");
  assert.equal(verifySdkWebhook("short", body, header, { nowSec: 1100 }).reason, "weak_secret");
  assert.throws(() => signSdkWebhook("x".repeat(40), {}, 1000),
    (e) => e.code === "WEAK_SECRET");
});

test("পর্দা: সৎ খালি, এক ভাষা-বদল, উপসর্গ মাত্র, ভূমিকা অনুযায়ী বোতাম", () => {
  const empty = sdkScreen({ keys: [], releases: [], role: "developer" }, "bn");
  assert.ok(empty.keys.emptyLabel); assert.equal(empty.languageToggle.count, 1);
  const en = sdkScreen({ role: "reviewer",
    keys: [{ keyId: "k1", name: "<b>x</b>", prefix: "main_sdk_abcd1234",
      scopes: ["site.read"], revoked: false }],
    releases: [{ version: "1.0.0", state: "published", breaking: false,
      changelogBn: "বাংলা", changelogEn: "English" }] }, "en");
  assert.equal(en.keys.cards[0].name, "&lt;b&gt;x&lt;/b&gt;");
  assert.equal(en.keys.cards[0].canRevoke, false);
  assert.equal(en.canApproveRelease, true);
  assert.equal(en.releases.cards[0].changelog, "English");
});

test("পথ: পুরো প্রবাহ পথ-কারখানা দিয়ে, ত্রুটিতে বাংলা-ইংরেজি", async () => {
  const s = mk({ siteInfoProvider: async () => ({ name: "সাইট" }) });
  const handle = createSdkRoutes(s);
  const created = await handle({ method: "POST", path: "/api/developer/sdk/keys",
    actor: dev, body: { name: "k", scopes: ["identity.read", "site.read"] } });
  assert.equal(created.status, 201);
  const raw = created.body.rawKey;
  const me = await handle({ method: "GET", path: "/api/developer/sdk/whoami",
    actor: dev, headers: { authorization: `Bearer ${raw}` } });
  assert.equal(me.body.developerId, "dev1");
  const denied = await handle({ method: "GET", path: "/api/developer/sdk/whoami",
    actor: dev, headers: { authorization: "Bearer main_sdk_wrong" } });
  assert.equal(denied.status, 401);
  assert.ok(denied.body.error.messages.bn && denied.body.error.messages.en);
  assert.ok(!JSON.stringify(denied).includes(raw));
  const screen = await handle({ method: "GET", path: "/api/developer/sdk/screen",
    actor: dev, query: { locale: "en" } });
  assert.equal(screen.body.screen.locale, "en");
  assert.equal(SDK_ROUTES.length, 16);
});

test("উদাহরণ প্রকল্প সত্যিকারে চলে (অনুকরণ বলে চিহ্নিত)", async () => {
  const out = await runQuickstart();
  assert.equal(out.mock, true); assert.equal(out.me.developerId, "dev-example");
});

test("মাইগ্রেশন: কাঁচা চাবির কলাম নেই, স্কোপ-তালিকা ও RLS আছে", () => {
  const sql = readFileSync(new URL("../migrations/0001_sdk.sql", import.meta.url), "utf8");
  assert.ok(!/raw_key|api_key text|secret text/.test(sql));
  assert.ok(sql.includes("key_hash") && sql.includes("FORCE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("capability.invoke"));
  for (const code of ["INVALID_KEY", "SCOPE_DENIED", "RATE_LIMITED", "PORT_UNBOUND"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0, code);
  }
});

test("লগ-ছাঁটাই: গোপন ক্ষেত্র ও কাঁচা চাবি মুছে যায়", () => {
  const raw = "main_sdk_abcdefghijklmnopqrstuvwxyz";
  const out = redactForLog({ authorization: `Bearer ${raw}`, note: `key ${raw}`,
    nested: { apiKey: raw, ok: 1 } }, [raw]);
  assert.ok(!JSON.stringify(out).includes(raw));
  assert.equal(out.nested.ok, 1);
});

test("পরিসংখ্যান সৎ: গ্রাহক ০, আয় ০, পাইলট ০", () => {
  const s = mk(); keyOf(s);
  const st = s.stats(admin);
  assert.deepEqual([st.customers, st.revenue, st.pilot], [0, 0, 0]);
  assert.equal(st.activeKeys, 1);
  assert.throws(() => s.stats(dev), (e) => e.code === "FORBIDDEN");
});
