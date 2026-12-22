import { test } from "node:test";
import assert from "node:assert/strict";
import { AiGatewayService, createAiGatewayRoutes } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const adult = { subjectId: "u1", ageBand: "adult" };
const minor = { subjectId: "u2", ageBand: "minor" };
const mk = (opts = {}) => new AiGatewayService(
  { models: ["model-a"], defaultModel: "model-a", ...opts });
const provider = { complete: async () => (
  { text: "উত্তর", usage: { inputTokens: 2, outputTokens: 2 } }) };

test("চাবি অনুমান: ভুল/বাতিল/মেয়াদোত্তীর্ণ/অন্য ভাড়াটে — একই সাধারণ ত্রুটি", async () => {
  let now = 1_000_000;
  const s = mk({ now: () => now, provider });
  const { rawKey, keyId } = s.createKey(dev,
    { name: "k", scopes: ["ai.complete"], expiresAt: new Date(now + 1000).toISOString() });
  for (const [key, tenant] of [["main_ai_ভুলচাবি", "t1"], [rawKey, "t2"],
      ["", "t1"], [null, "t1"], [rawKey, ""]])
    await assert.rejects(() => s.complete(key, tenant, adult, { prompt: "প্রশ্ন" }),
      (e) => e.code === "INVALID_KEY" && e.status === 401);
  now += 2000;
  await assert.rejects(() => s.complete(rawKey, "t1", adult, { prompt: "প্রশ্ন" }),
    (e) => e.code === "INVALID_KEY");
  const second = s.createKey(dev, { name: "k2", scopes: ["ai.complete"] });
  s.revokeKey(admin, second.keyId);
  await assert.rejects(() => s.complete(second.rawKey, "t1", adult, { prompt: "প্রশ্ন" }),
    (e) => e.code === "INVALID_KEY");
  assert.ok(keyId);
  // আসল কারণ শুধু অডিটে, তাও নিজের ভাড়াটেতে।
  const outcomes = s.auditTrail(admin).audit.map((r) => r.outcome);
  assert.ok(outcomes.includes("cross_tenant") && outcomes.includes("expired")
    && outcomes.includes("revoked"));
  assert.equal(s.auditTrail({ ...admin, tenantId: "t2" }).total, 0);
});

test("গোপন তথ্য লগ/অডিট/পর্দা/ত্রুটিতে নেই", async () => {
  const s = mk({ provider });
  const handle = createAiGatewayRoutes(s);
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["ai.complete"] });
  await s.complete(rawKey, "t1", adult,
    { prompt: "ইমেইল a@b.com, ফোন 01812345678", logContent: true });
  await assert.rejects(() => s.complete(rawKey, "t1", adult,
    { prompt: `চাবি ${rawKey}` }), (e) => e.code === "PII_BLOCKED");
  const screen = await handle({ method: "GET", path: "/api/developer/ai/screen", actor: dev });
  const surfaces = JSON.stringify({ requests: s.requests, ledger: s.ledger,
    audit: s.audit, screen: screen.body, keys: s.listKeys(dev) });
  assert.ok(!surfaces.includes(rawKey));
  assert.ok(!surfaces.includes("a@b.com"));
  assert.ok(!surfaces.includes("01812345678"));
});

test("বয়স এড়ানো যায় না: দেহে adult দাবি, বিষয় অনুপস্থিত, ভুল বন্ধনী — সব সীমিত", async () => {
  const s = mk({ provider });
  const handle = createAiGatewayRoutes(s);
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["ai.complete"] });
  const headers = { authorization: `Bearer ${rawKey}` };
  const claimed = await handle({ method: "POST", path: "/api/developer/ai/complete",
    actor: dev, subject: minor, headers,
    body: { prompt: "সঙ্গী", task: "dating", ageBand: "adult" } });
  assert.equal(claimed.status, 400);
  assert.equal(claimed.body.error.code, "FORBIDDEN_FIELD");
  for (const subject of [null, {}, { subjectId: "u9", ageBand: "ADULT" },
      { subjectId: "u9", ageBand: "18+" }]) {
    const res = await handle({ method: "POST", path: "/api/developer/ai/complete",
      actor: dev, subject, headers, body: { prompt: "বাজি", task: "gambling" } });
    assert.equal(res.status, 403, JSON.stringify(subject));
    assert.equal(res.body.error.code, "AGE_RESTRICTED");
  }
});

test("খরচ-চুরি: অন্যের চাবি/খাতা, usage বানানো, দ্বৈত খাতা — কোনোটিই নয়", async () => {
  let calls = 0;
  const s = mk({ provider: { complete: async () => { calls += 1;
    return { text: "উত্তর", usage: { inputTokens: 4, outputTokens: 6 } }; } } });
  const mine = s.createKey(dev, { name: "k", scopes: ["ai.complete", "ai.usage.read"] });
  const body = { prompt: "প্রশ্ন", idempotencyKey: "একবার" };
  await s.complete(mine.rawKey, "t1", adult, body);
  await s.complete(mine.rawKey, "t1", adult, body);
  assert.equal(calls, 1);
  assert.equal(s.usageFor(dev).totals.totalTokens, 10);
  await assert.rejects(() => s.complete(mine.rawKey, "t1", adult,
    { prompt: "প্রশ্ন", usage: { inputTokens: 0, outputTokens: 0 } }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.usageFor(dev).totals.totalTokens, 10);
});

test("মডিউল বন্ধ: নতুন ডাক/চাবি বন্ধ, বাতিল তবু চলে", async () => {
  const s = mk({ provider, writesEnabled: false });
  assert.throws(() => s.createKey(dev, { name: "k", scopes: ["ai.complete"] }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  const open = mk({ provider });
  const { rawKey, keyId } = open.createKey(dev, { name: "k", scopes: ["ai.complete"] });
  open.writesEnabled = false;
  await assert.rejects(() => open.complete(rawKey, "t1", adult, { prompt: "প্রশ্ন" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(open.revokeKey(dev, keyId).revoked, true);
});

test("প্রান্তিক ইনপুট: খালি/অতিলম্বা প্রম্পট, ভুল তাপমাত্রা/টোকেন সীমা", async () => {
  const s = mk({ provider });
  const { rawKey } = s.createKey(dev, { name: "k", scopes: ["ai.complete"] });
  for (const body of [{ prompt: "" }, { prompt: "   " }, { prompt: 42 },
      { prompt: "ক".repeat(8001) }, { prompt: "প্রশ্ন", maxTokens: 0 },
      { prompt: "প্রশ্ন", maxTokens: 2001 }, { prompt: "প্রশ্ন", temperature: 3 },
      { prompt: "প্রশ্ন", temperature: "গরম" }, null, []])
    await assert.rejects(() => s.complete(rawKey, "t1", adult, body),
      (e) => ["VALIDATION", "FORBIDDEN_FIELD"].includes(e.code), JSON.stringify(body));
  assert.equal(s.usageFor(dev).total, 0);
});
