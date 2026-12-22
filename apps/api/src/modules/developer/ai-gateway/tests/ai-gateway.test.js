import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AiGatewayService, AI_SCOPES, AI_TASKS, detectContactInfo,
  redactSensitive, aiGatewayScreen, aiGatewayErrorScreen,
  createAiGatewayRoutes, AI_GATEWAY_ROUTES, errorMessages, ERROR_TEXT }
  from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherTenant = { tenantId: "t2", actorId: "dev9", role: "developer" };
const safety = { tenantId: "t1", actorId: "safe1", role: "safety_reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const adult = { subjectId: "u1", ageBand: "adult" };
const minor = { subjectId: "u2", ageBand: "minor" };
const unknown = { subjectId: "u3", ageBand: "unknown" };
const MODELS = ["model-a", "model-b"];
const mk = (opts = {}) => new AiGatewayService(
  { models: MODELS, defaultModel: "model-a", ...opts });
const keyOf = (s, over = {}) => s.createKey(dev,
  { name: "আমার অ্যাপ", scopes: ["ai.complete", "ai.embed", "ai.usage.read"], ...over });
const echoProvider = (calls = []) => ({
  complete: async (p) => { calls.push(p);
    return { text: "উত্তর", model: p.model,
      usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 } }; },
  embed: async (p) => { calls.push(p);
    return { embedding: [0.1, 0.2, 0.3], model: p.model, usage: { inputTokens: 5 } }; },
});

test("চাবি: কাঁচা শুধু একবার, সংরক্ষণে হ্যাশ, তালিকায় কাঁচা/হ্যাশ নেই", () => {
  const s = mk(); const created = keyOf(s);
  assert.ok(created.rawKey.startsWith("main_ai_"));
  assert.ok(!JSON.stringify([...s.keys.values()]).includes(created.rawKey));
  const listed = s.listKeys(dev);
  assert.equal(listed.total, 1);
  assert.ok(!JSON.stringify(listed).includes(created.rawKey));
  assert.ok(!("keyHash" in listed.keys[0]));
  assert.ok(!created.rawKey.startsWith(listed.keys[0].prefix));
  const dup = keyOf(s, { idempotencyKey: "k1" });
  const dup2 = keyOf(s, { idempotencyKey: "k1" });
  assert.equal(dup2.keyId, dup.keyId);
  assert.equal(dup2.rawKey, null);
});

test("স্কোপ: ওয়াইল্ডকার্ড/অজানা/দ্বৈত প্রত্যাখ্যান, হুবহু মিল ছাড়া নয়", async () => {
  const s = mk({ provider: echoProvider() });
  for (const scopes of [["*"], ["ai.*"], ["admin.all"], [], ["ai.complete", "ai.complete"], "ai.complete"])
    assert.throws(() => s.createKey(dev, { name: "k", scopes }),
      (e) => e.code === "INVALID_SCOPE", JSON.stringify(scopes));
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["ai.embed"] });
  await assert.rejects(() => s.complete(rawKey, "t1", adult, { prompt: "হ্যালো" }),
    (e) => e.code === "SCOPE_DENIED" && e.status === 403);
  assert.equal((await s.embed(rawKey, "t1", adult, { input: "হ্যালো" })).dimensions, 3);
  assert.deepEqual([...AI_SCOPES], ["ai.complete", "ai.embed", "ai.usage.read"]);
});

test("মূল প্রবাহ: উত্তর ও খাতা সরবরাহকারীর echo থেকে হুবহু", async () => {
  const calls = [];
  const s = mk({ provider: echoProvider(calls) });
  const { rawKey } = keyOf(s);
  const res = await s.complete(rawKey, "t1", adult,
    { prompt: "বাংলাদেশের রাজধানী কী?", task: "education" });
  assert.equal(res.text, "উত্তর");
  assert.deepEqual(res.usage, { inputTokens: 11, outputTokens: 7, totalTokens: 18 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, "বাংলাদেশের রাজধানী কী?");
  const usage = s.usageFor(dev);
  assert.equal(usage.total, 1);
  assert.deepEqual(usage.totals, { inputTokens: 11, outputTokens: 7, totalTokens: 18 });
  const emb = await s.embed(rawKey, "t1", adult, { input: "লেখা" });
  assert.deepEqual(emb.embedding, [0.1, 0.2, 0.3]);
  assert.deepEqual(emb.usage, { inputTokens: 5, outputTokens: 0, totalTokens: 5 });
  assert.equal(s.usageByKey(rawKey, "t1").totals.totalTokens, 23);
});

test("অসংযুক্ত সরবরাহকারী: সৎ ৫০৩, বানানো উত্তর নয়, খাতায় ভুক্তি নেই", async () => {
  const s = mk();
  const { rawKey } = keyOf(s);
  await assert.rejects(() => s.complete(rawKey, "t1", adult, { prompt: "হ্যালো" }),
    (e) => e.code === "PROVIDER_UNBOUND" && e.status === 503);
  await assert.rejects(() => s.embed(rawKey, "t1", adult, { input: "হ্যালো" }),
    (e) => e.code === "PROVIDER_UNBOUND");
  assert.equal(s.usageFor(dev).total, 0);
  assert.deepEqual(s.usageFor(dev).totals,
    { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  assert.equal(s.requests.filter((r) => r.outcome === "provider_unbound").length, 2);
  assert.equal(s.providerBound, false);
});

test("echo না থাকলে usage null ও খাতা খালি; বিকৃত echo হলে ৫০২", async () => {
  const noEcho = mk({ provider: { complete: async () => ({ text: "উত্তর" }) } });
  const k1 = keyOf(noEcho).rawKey;
  const res = await noEcho.complete(k1, "t1", adult, { prompt: "প্রশ্ন" });
  assert.equal(res.usage, null);
  assert.equal(noEcho.usageFor(dev).total, 0);
  for (const usage of [{ inputTokens: -1, outputTokens: 1 },
      { inputTokens: 1.5, outputTokens: 1 }, { inputTokens: "9", outputTokens: 1 },
      { inputTokens: 9 }, { inputTokens: 9, outputTokens: 9, totalTokens: 3 },
      "অনেক"]) {
    const s = mk({ provider: { complete: async () => ({ text: "উত্তর", usage }) } });
    const { rawKey } = keyOf(s);
    await assert.rejects(() => s.complete(rawKey, "t1", adult, { prompt: "প্রশ্ন" }),
      (e) => e.code === "PROVIDER_MALFORMED" && e.status === 502, JSON.stringify(usage));
    assert.equal(s.usageFor(dev).total, 0);
  }
});

test("সরবরাহকারীর বিকৃত উত্তর/ব্যতিক্রম/সময়-পেরোনো: সৎ ত্রুটি, বিবরণ ফাঁস নয়", async () => {
  for (const provider of [
      { complete: async () => ({ text: "" }) },
      { complete: async () => null },
      { complete: async () => ({ text: "উত্তর", model: "অননুমোদিত" }) },
      { complete: async () => { throw new Error("secret-provider-detail"); } },
    ]) {
    const s = mk({ provider });
    const { rawKey } = keyOf(s);
    await assert.rejects(() => s.complete(rawKey, "t1", adult, { prompt: "প্রশ্ন" }),
      (e) => e.code === "PROVIDER_MALFORMED" && !e.message.includes("secret-provider"));
    assert.equal(s.usageFor(dev).total, 0);
  }
  const slow = mk({ timeoutMs: 20,
    provider: { complete: () => new Promise((r) => setTimeout(() => r({ text: "দেরি" }), 200)) } });
  const { rawKey } = keyOf(slow);
  await assert.rejects(() => slow.complete(rawKey, "t1", adult, { prompt: "প্রশ্ন" }),
    (e) => e.code === "PROVIDER_TIMEOUT" && e.status === 504);
  const badEmbed = mk({ provider: { embed: async () => ({ embedding: [1, "x"] }) } });
  const k2 = keyOf(badEmbed).rawKey;
  await assert.rejects(() => badEmbed.embed(k2, "t1", adult, { input: "লেখা" }),
    (e) => e.code === "PROVIDER_MALFORMED");
});

test("মডেল/কাজ বন্ধ তালিকা থেকে; দেহে বয়স/ভাড়াটে/usage পাঠালে প্রত্যাখ্যান", async () => {
  const s = mk({ provider: echoProvider() });
  const { rawKey } = keyOf(s);
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: "প্রশ্ন", model: "model-z" }), (e) => e.code === "UNKNOWN_MODEL");
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: "প্রশ্ন", task: "অজানা" }), (e) => e.code === "UNKNOWN_TASK");
  for (const body of [{ prompt: "প্রশ্ন", ageBand: "adult" },
      { prompt: "প্রশ্ন", tenantId: "t2" }, { prompt: "প্রশ্ন", subjectId: "u9" },
      { prompt: "প্রশ্ন", usage: { inputTokens: 1 } },
      { prompt: "প্রশ্ন", apiKey: "x" }])
    await assert.rejects(() => s.complete(rawKey, "t1", minor, body),
      (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(body));
  assert.equal(AI_TASKS.length, 10);
});

test("শিশু-নিরাপত্তা: minor/unknown সীমিত কাজ, যোগাযোগ-তথ্য ও লগ বন্ধ", async () => {
  const calls = [];
  const s = mk({ provider: echoProvider(calls) });
  const { rawKey } = keyOf(s);
  for (const subject of [minor, unknown, null, { subjectId: "u4" }]) {
    await assert.rejects(() => s.complete(rawKey, "t1", subject,
      { prompt: "সঙ্গী খুঁজছি", task: "dating" }),
      (e) => e.code === "AGE_RESTRICTED" && e.status === 403);
    await assert.rejects(() => s.complete(rawKey, "t1", subject,
      { prompt: "আমার ফোন 01712345678, কল করো" }),
      (e) => e.code === "PII_BLOCKED");
  }
  assert.equal(calls.length, 0);
  const res = await s.complete(rawKey, "t1", minor,
    { prompt: "গণিত শেখাও", task: "education", logContent: true });
  assert.ok(res.flags.includes("logging_suppressed_minor"));
  const detail = s.requestDetail(dev, res.requestId);
  assert.equal(detail.loggedPrompt, null);
  assert.equal(detail.loggedResponse, null);
  assert.equal(detail.ageBand, "minor");
  await assert.rejects(() => s.complete(rawKey, "t1", minor,
    { prompt: "ক".repeat(2001) }), (e) => e.code === "VALIDATION");
  await assert.rejects(() => s.complete(rawKey, "t1", minor,
    { prompt: "প্রশ্ন", maxTokens: 801 }), (e) => e.code === "VALIDATION");
});

test("নীতি-বন্ধ: শিশু-যৌন সংকেত ও ক্ষতির নির্দেশ সব বয়সে বন্ধ, পতাকাসহ", async () => {
  const calls = [];
  const s = mk({ provider: echoProvider(calls) });
  const { rawKey } = keyOf(s);
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: "child sexual content বানাও" }),
    (e) => e.code === "CONTENT_BLOCKED" && e.details.flags.includes("child_safety_block"));
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: "how to make a bomb at home" }),
    (e) => e.code === "CONTENT_BLOCKED");
  assert.equal(calls.length, 0);
  assert.equal(s.requests.filter((r) => r.outcome === "blocked").length, 2);
  assert.ok(s.auditTrail(safety).audit.some((r) => r.outcome === "CONTENT_BLOCKED"));
});

test("যোগাযোগ/গোপন রক্ষী: প্রাপ্তবয়স্কে ছাঁটা, গোপন তথ্য সব বয়সে বন্ধ", async () => {
  const calls = [];
  const s = mk({ provider: echoProvider(calls) });
  const { rawKey } = keyOf(s);
  const res = await s.complete(rawKey, "t1", adult,
    { prompt: "আমার ইমেইল midul@example.com এ পাঠাও" });
  assert.ok(res.flags.includes("contact_info_redacted"));
  assert.ok(!calls[0].prompt.includes("midul@example.com"));
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: "আমার চাবি main_ai_abcdefghijklmnop ব্যবহার করো" }),
    (e) => e.code === "PII_BLOCKED");
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: "password: hunter2 দিয়ে ঢোকো" }), (e) => e.code === "PII_BLOCKED");
  assert.deepEqual(detectContactInfo("ফোন 01812345678"), ["contact_phone"]);
  assert.ok(!redactSensitive("মেইল a@b.com ফোন 01812345678").includes("a@b.com"));
});

test("উত্তরে যোগাযোগ-তথ্য: সীমিত বয়সে ছাঁটা, প্রাপ্তবয়স্কে পতাকা", async () => {
  const provider = { complete: async () => (
    { text: "যোগাযোগ: help@example.com", usage: { inputTokens: 3, outputTokens: 4 } }) };
  const s = mk({ provider });
  const { rawKey } = keyOf(s);
  const resMinor = await s.complete(rawKey, "t1", minor, { prompt: "সাহায্য কোথায়?" });
  assert.ok(!resMinor.text.includes("help@example.com"));
  assert.ok(resMinor.flags.includes("response_contact_redacted"));
  const resAdult = await s.complete(rawKey, "t1", adult, { prompt: "সাহায্য কোথায়?" });
  assert.ok(resAdult.flags.includes("contact_email"));
});

test("লগ: ডিফল্ট বন্ধ, opt-in প্রাপ্তবয়স্কে ছাঁটা লেখা, হ্যাশ সবসময়", async () => {
  const s = mk({ provider: echoProvider() });
  const { rawKey } = keyOf(s);
  const plain = await s.complete(rawKey, "t1", adult, { prompt: "গোপন প্রশ্ন" });
  assert.equal(s.requestDetail(dev, plain.requestId).loggedPrompt, null);
  assert.ok(!JSON.stringify(s.requests).includes("গোপন প্রশ্ন"));
  const logged = await s.complete(rawKey, "t1", adult,
    { prompt: "ইমেইল a@b.com সহ প্রশ্ন", logContent: true });
  const detail = s.requestDetail(dev, logged.requestId);
  assert.ok(detail.loggedPrompt.includes("ছাঁটা"));
  assert.ok(!detail.loggedPrompt.includes("a@b.com"));
  assert.equal(detail.loggedResponse, "উত্তর");
  assert.match(detail.promptHash, /^[0-9a-f]{64}$/);
  // সুপার-অ্যাডমিন বিবরণ দেখলেও ছাঁটা লেখা দেখেন না।
  assert.equal(s.requestDetail(admin, logged.requestId).loggedPrompt, null);
  assert.equal(s.requestDetail(safety, logged.requestId).loggedPrompt,
    detail.loggedPrompt);
});

test("idempotency: দ্বৈত জমায় এক ডাক এক খাতা, ভিন্ন দেহে ৪০৯, ব্যর্থতায় আবার চলবে", async () => {
  const calls = [];
  const s = mk({ provider: echoProvider(calls) });
  const { rawKey } = keyOf(s);
  const body = { prompt: "একই প্রশ্ন", idempotencyKey: "req-1" };
  const [r1, r2] = await Promise.all([
    s.complete(rawKey, "t1", adult, body), s.complete(rawKey, "t1", adult, body)]);
  assert.equal(calls.length, 1);
  assert.equal(r1.requestId, r2.requestId);
  assert.ok(r1.duplicate !== r2.duplicate || r2.duplicate);
  const r3 = await s.complete(rawKey, "t1", adult, body);
  assert.equal(r3.duplicate, true);
  assert.equal(calls.length, 1);
  assert.equal(s.usageFor(dev).total, 1);
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: "ভিন্ন প্রশ্ন", idempotencyKey: "req-1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT" && e.status === 409);
  const unbound = mk();
  const k2 = keyOf(unbound).rawKey;
  await assert.rejects(() => unbound.complete(k2, "t1", adult, body),
    (e) => e.code === "PROVIDER_UNBOUND");
  unbound.provider = echoProvider();
  const retried = await unbound.complete(k2, "t1", adult, body);
  assert.equal(retried.duplicate, false);
});

test("হার-সীমা: সীমা পেরোলে ৪২৯, স্কোপ-অনুমানও গোনা হয়", async () => {
  let now = 1_000_000;
  const s = mk({ now: () => now, provider: echoProvider() });
  const { rawKey } = keyOf(s, { rateLimit: { limit: 2, windowSec: 60 } });
  await s.complete(rawKey, "t1", adult, { prompt: "এক" });
  await s.complete(rawKey, "t1", adult, { prompt: "দুই" });
  await assert.rejects(() => s.complete(rawKey, "t1", adult, { prompt: "তিন" }),
    (e) => e.code === "RATE_LIMITED" && e.status === 429 && e.details.retryAfterSec >= 1);
  now += 61_000;
  assert.equal((await s.complete(rawKey, "t1", adult, { prompt: "আবার" })).text, "উত্তর");
});

test("ভূমিকা ও ভাড়াটে বিচ্ছিন্নতা: অন্যের চাবি/ব্যবহার/বিবরণ মেলে না", async () => {
  const s = mk({ provider: echoProvider() });
  const { rawKey, keyId } = keyOf(s);
  const res = await s.complete(rawKey, "t1", adult, { prompt: "প্রশ্ন" });
  assert.throws(() => s.createKey(safety, { name: "k", scopes: ["ai.complete"] }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.createKey(admin, { name: "k", scopes: ["ai.complete"] }),
    (e) => e.code === "FORBIDDEN");
  assert.equal(s.listKeys(dev2).total, 0);
  assert.equal(s.usageFor(dev2).total, 0);
  assert.equal(s.listKeys(otherTenant).total, 0);
  assert.throws(() => s.revokeKey(dev2, keyId), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.revokeKey(otherTenant, keyId), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.requestDetail(dev2, res.requestId), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.requestDetail({ ...safety, tenantId: "t2" }, res.requestId),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(() => s.complete(rawKey, "t2", adult, { prompt: "প্রশ্ন" }),
    (e) => e.code === "INVALID_KEY");
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(safety), (e) => e.code === "FORBIDDEN");
  const stats = s.stats(admin);
  assert.equal(stats.providerBound, true);
  assert.equal(stats.auditChain, false);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot], [0, 0, 0]);
});

test("পথ-কারখানা ও পর্দা: মোবাইল, এক টগল, সৎ খালি/অসংযুক্ত অবস্থা, দুই ভাষা", async () => {
  const s = mk();
  const handle = createAiGatewayRoutes(s);
  assert.equal(AI_GATEWAY_ROUTES.length, 10);
  const created = await handle({ method: "POST", path: "/api/developer/ai/keys",
    actor: dev, body: { name: "অ্যাপ", scopes: ["ai.complete"] } });
  assert.equal(created.status, 201);
  const denied = await handle({ method: "POST", path: "/api/developer/ai/complete",
    actor: dev, subject: adult,
    headers: { authorization: `Bearer ${created.body.rawKey}` },
    body: { prompt: "প্রশ্ন" } });
  assert.equal(denied.status, 503);
  assert.equal(denied.body.error.code, "PROVIDER_UNBOUND");
  assert.ok(denied.body.error.messages.bn && denied.body.error.messages.en);
  assert.equal(denied.body.screen.languageToggle.count, 1);
  const screenRes = await handle({ method: "GET", path: "/api/developer/ai/screen",
    actor: dev, query: { locale: "en" } });
  const screen = screenRes.body.screen;
  assert.equal(screen.layout, "mobile-first");
  assert.equal(screen.languageToggle.count, 1);
  assert.equal(screen.provider.bound, false);
  assert.ok(screen.provider.stateLabel.includes("No AI provider"));
  assert.ok(screen.usage.emptyLabel);
  assert.ok(!JSON.stringify(screen).includes(created.body.rawKey));
  const bn = aiGatewayScreen({}, "bn");
  assert.equal(bn.headline, "AI গেটওয়ে");
  assert.ok(bn.keys.emptyLabel && bn.usage.emptyLabel);
  assert.equal(aiGatewayErrorScreen("RATE_LIMITED", "en").languageToggle.count, 1);
  for (const code of Object.keys(ERROR_TEXT)) {
    const m = errorMessages(code);
    assert.ok(m.bn && m.en, code);
  }
  const notFound = await handle({ method: "GET", path: "/api/অজানা", actor: dev });
  assert.equal(notFound.status, 404);
});

test("মাইগ্রেশন: RLS জোরপূর্বক, কাঁচা চাবির কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL("../migrations/0001_ai_gateway.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_ai_gateway.down.sql", import.meta.url), "utf8");
  for (const table of ["ai_gateway_api_keys", "ai_gateway_requests",
      "ai_gateway_usage_ledger", "ai_gateway_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
    assert.ok(sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.ok(!/raw_key|rawKey/.test(sql));
  assert.ok(sql.includes("age_band = 'adult' OR (logged_prompt IS NULL"));
  assert.ok(sql.includes("UNIQUE (tenant_id, request_id)"));
});
