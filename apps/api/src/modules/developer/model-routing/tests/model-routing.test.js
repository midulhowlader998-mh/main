import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ModelRoutingService, createModelRoutingRoutes,
  MODEL_ROUTING_ROUTES, modelRoutingScreen, errorMessages }
  from "../index.js";

const admin = { tenantId: "t1", actorId: "root1", role: "super_admin", ageClass: "adult" };
const tenantAdmin = { tenantId: "t1", actorId: "ta1", role: "tenant_admin", ageClass: "adult" };
const member = { tenantId: "t1", actorId: "u1", role: "member", ageClass: "adult" };
const child = { tenantId: "t1", actorId: "kid1", role: "member", ageClass: "child" };
const model = (over = {}) => ({ id: "cheap-bn", providerId: "prov-a",
  nameBn: "সস্তা মডেল", nameEn: "Cheap model",
  capabilities: ["chat", "summarize"], inputModalities: ["text"],
  outputModalities: ["text"], languages: ["bn", "en"], contextTokens: 8000,
  costTier: "economy", childSafe: true, ...over });
const strong = () => model({ id: "strong", providerId: "prov-b",
  nameBn: "শক্ত মডেল", nameEn: "Strong model",
  capabilities: ["chat", "reasoning", "code", "summarize"],
  contextTokens: 128000, costTier: "premium", childSafe: false,
  pricePerMillionTokensMinor: 500, currency: "BDT" });
function seeded(opts = {}) {
  const s = new ModelRoutingService(opts);
  s.registerModel(admin, model());
  s.registerModel(admin, strong());
  s.registerModel(admin, model({ id: "en-only", languages: ["en"],
    costTier: "standard", childSafe: false }));
  s.createRule(admin, { id: "chat-bn", taskType: "chat", language: "bn",
    priority: 10, modelChain: ["cheap-bn", "strong"] });
  return s;
}
const chatBn = { taskType: "chat", language: "bn" };

test("নিবন্ধন: অজানা দাম null, ঘোষিত দাম জোড়াসহ, তালিকায় অবস্থা unknown", () => {
  const s = seeded();
  const { models, total } = s.listModels(admin);
  assert.equal(total, 3);
  const cheap = models.find((m) => m.id === "cheap-bn");
  assert.equal(cheap.pricePerMillionTokensMinor, null);
  assert.equal(cheap.currency, null);
  assert.equal(cheap.health, "unknown");
  const st = models.find((m) => m.id === "strong");
  assert.equal(st.pricePerMillionTokensMinor, 500);
  assert.equal(st.currency, "BDT");
});

test("বেন্চমার্ক/স্কোর ক্ষেত্র প্রত্যাখ্যান, বানানো মান বসে না", () => {
  const s = new ModelRoutingService();
  for (const f of ["benchmarkScore", "qualityScore", "benchmark", "rating"])
    assert.throws(() => s.registerModel(admin, model({ [f]: 99 })),
      (e) => e.code === "FORBIDDEN_FIELD", f);
  assert.equal(s.listModels(admin).total, 0);
});

test("দাম জোড়া ছাড়া নয়; অজানা প্রসঙ্গ/স্তর null চলবে", () => {
  const s = new ModelRoutingService();
  assert.throws(() => s.registerModel(admin,
    model({ pricePerMillionTokensMinor: 10 })), (e) => e.code === "VALIDATION");
  assert.throws(() => s.registerModel(admin, model({ currency: "BDT" })),
    (e) => e.code === "VALIDATION");
  const m = s.registerModel(admin,
    model({ contextTokens: null, costTier: null }));
  assert.equal(m.contextTokens, null); assert.equal(m.costTier, null);
});

test("মূল প্রবাহ: সহজ বাংলা কাজ সস্তা মডেলে, বিকল্প-শৃঙ্খল ও কারণসহ সিদ্ধান্ত", async () => {
  const s = seeded();
  const d = await s.route(member, chatBn);
  assert.equal(d.modelId, "cheap-bn");
  assert.deepEqual(d.fallbackChain, ["strong"]);
  assert.equal(d.ruleId, "chat-bn");
  assert.equal(d.healthUnknown, true); // পোর্ট অসংযুক্ত = অজানা, ভুয়া সুস্থ নয়
  assert.deepEqual(d.health, { "cheap-bn": "unknown", "strong": "unknown" });
  assert.equal(d.pricePerMillionTokensMinor, null);
  assert.ok(d.decisionId);
  assert.equal(s.listDecisions(member).total, 1);
});

test("কঠিন কাজে reasoning আবশ্যক: সস্তা বাদ, শক্ত মডেল নির্বাচিত", async () => {
  const s = seeded();
  const d = await s.route(member, { ...chatBn, difficulty: "complex" });
  assert.equal(d.modelId, "strong");
  assert.equal(d.skipped[0].modelId, "cheap-bn");
  assert.equal(d.skipped[0].reason, "capability_missing");
  assert.ok(d.skipped[0].messages.bn && d.skipped[0].messages.en);
});

test("নিয়ম না মিললে NO_ROUTE, অনুমানে ডাক নয়; প্রত্যাখ্যান অডিটে", async () => {
  const s = seeded();
  await assert.rejects(() => s.route(member, { taskType: "code", language: "bn" }),
    (e) => e.code === "NO_ROUTE" && e.status === 422);
  assert.equal(s.listDecisions(member).total, 0);
  const audit = s.auditTrail(admin).audit;
  assert.ok(audit.some((r) => r.action === "route.decision" && r.outcome === "NO_ROUTE"));
});

test("বাংলা কাজে বাংলা-অঘোষিত মডেল বাদ; কেউ না থাকলে সৎ ত্রুটি", async () => {
  const s = new ModelRoutingService();
  s.registerModel(admin, model({ id: "en-only", languages: ["en"] }));
  s.createRule(admin, { id: "r1", taskType: "chat", modelChain: ["en-only"] });
  await assert.rejects(() => s.route(member, chatBn), (e) =>
    e.code === "NO_ELIGIBLE_MODEL"
    && e.details.skipped[0].reason === "language_not_declared");
});

test("খরচের ছাদ: নিয়মের ছাদে দামি মডেল বাদ, অনুরোধের ছাদ আরও সংকীর্ণ", async () => {
  const s = seeded();
  s.createRule(admin, { id: "sum", taskType: "summarize", priority: 5,
    maxCostTier: "economy", modelChain: ["strong", "cheap-bn"] });
  const d = await s.route(member, { taskType: "summarize", language: "bn" });
  assert.equal(d.modelId, "cheap-bn");
  assert.equal(d.skipped[0].reason, "cost_tier_above_ceiling");
  await assert.rejects(() => s.route(member,
    { ...chatBn, difficulty: "complex", maxCostTier: "economy" }),
    (e) => e.code === "NO_ELIGIBLE_MODEL");
});

test("অজানা খরচের স্তর ছাদের সঙ্গে মেলানো যায় না; ছাদ না থাকলে চলে", async () => {
  const s = new ModelRoutingService();
  s.registerModel(admin, model({ costTier: null }));
  s.createRule(admin, { id: "r1", taskType: "chat", modelChain: ["cheap-bn"] });
  await assert.rejects(() => s.route(member,
    { ...chatBn, maxCostTier: "premium" }),
    (e) => e.details.skipped[0].reason === "cost_tier_unknown");
  const d = await s.route(member, chatBn);
  assert.equal(d.costTier, null);
});

test("প্রসঙ্গ: ছোট প্রসঙ্গ বাদ, অজানা প্রসঙ্গ দৈর্ঘ্য দিলে যাচাই-অযোগ্য", async () => {
  const s = seeded();
  const d = await s.route(member, { ...chatBn, estimatedTokens: 50000 });
  assert.equal(d.modelId, "strong");
  assert.equal(d.skipped[0].reason, "context_too_small");
  const s2 = new ModelRoutingService();
  s2.registerModel(admin, model({ contextTokens: null }));
  s2.createRule(admin, { id: "r1", taskType: "chat", modelChain: ["cheap-bn"] });
  await assert.rejects(() => s2.route(member, { ...chatBn, estimatedTokens: 10 }),
    (e) => e.details.skipped[0].reason === "context_unknown");
  assert.equal((await s2.route(member, chatBn)).modelId, "cheap-bn");
});

test("মাধ্যম ও সক্ষমতা মিল না হলে বাদ", async () => {
  const s = seeded();
  await assert.rejects(() => s.route(member,
    { ...chatBn, inputModalities: ["image"] }),
    (e) => e.code === "NO_ELIGIBLE_MODEL"
      && e.details.skipped.every((x) => x.reason === "modality_missing"));
});

test("সরবরাহকারী down হলে পরের বিকল্প; সব down হলে সৎ ত্রুটি", async () => {
  const s = seeded({ providerHealth: async ({ modelId }) =>
    ({ status: modelId === "cheap-bn" ? "down" : "healthy" }) });
  const d = await s.route(member, chatBn);
  assert.equal(d.modelId, "strong");
  assert.equal(d.skipped[0].reason, "provider_down");
  assert.equal(d.health.strong, "healthy");
  const s2 = seeded({ providerHealth: async () => ({ status: "down" }) });
  await assert.rejects(() => s2.route(member, chatBn),
    (e) => e.code === "NO_ELIGIBLE_MODEL");
});

test("অবোধ্য/ব্যর্থ অবস্থা-পোর্টে unknown, কখনো healthy নয়; degraded লেখা থাকে", async () => {
  for (const port of [async () => ({ status: "great" }),
    async () => { throw new Error("boom"); }, async () => null]) {
    const s = seeded({ providerHealth: port });
    const d = await s.route(member, chatBn);
    assert.equal(d.health["cheap-bn"], "unknown");
    assert.equal(d.healthUnknown, true);
  }
  const s = seeded({ providerHealth: async () => ({ status: "degraded" }) });
  const d = await s.route(member, chatBn);
  assert.equal(d.modelId, "cheap-bn");
  assert.equal(d.health["cheap-bn"], "degraded");
});

test("অগ্রাধিকার ও নির্দিষ্টতা: নির্দিষ্ট নিয়ম সাধারণের ওপরে", async () => {
  const s = seeded();
  s.createRule(admin, { id: "any", priority: 10, modelChain: ["strong"] });
  const d = await s.route(member, chatBn);
  assert.equal(d.ruleId, "chat-bn");
  s.createRule(admin, { id: "urgent", taskType: "chat", language: "bn",
    priority: 20, modelChain: ["strong"] });
  assert.equal((await s.route(member, chatBn)).ruleId, "urgent");
});

test("সমান অগ্রাধিকারের দ্বন্দ্বে ROUTE_CONFLICT; হুবহু একই নিয়মে দ্বন্দ্ব নয়", async () => {
  const s = seeded();
  s.createRule(admin, { id: "chat-bn-2", taskType: "chat", language: "bn",
    priority: 10, modelChain: ["strong"] });
  await assert.rejects(() => s.route(member, chatBn),
    (e) => e.code === "ROUTE_CONFLICT" && e.details.ruleIds.length === 2);
  const s2 = seeded();
  s2.createRule(admin, { id: "chat-bn-copy", taskType: "chat", language: "bn",
    priority: 10, modelChain: ["cheap-bn", "strong"] });
  const d = await s2.route(member, chatBn);
  assert.equal(d.modelId, "cheap-bn");
  assert.deepEqual(d.duplicateRuleIds, ["chat-bn-copy"]);
});

test("সব মডেল বন্ধ হলে NO_ELIGIBLE_MODEL; বন্ধ মডেল শৃঙ্খলে বাদ", async () => {
  const s = seeded();
  s.setModelEnabled(admin, "cheap-bn", false);
  assert.equal((await s.route(member, chatBn)).modelId, "strong");
  s.setModelEnabled(admin, "strong", false);
  await assert.rejects(() => s.route(member, chatBn), (e) =>
    e.code === "NO_ELIGIBLE_MODEL"
    && e.details.skipped.every((x) => x.reason === "model_disabled"));
});

test("ভাড়াটে-বদল সংকীর্ণ করে: নিষেধ ও অনুমোদিত তালিকা ও ছাদ", async () => {
  const s = seeded();
  s.createOverride(tenantAdmin, { id: "o1", taskType: "chat",
    deniedModelIds: ["cheap-bn"] });
  const d = await s.route(member, chatBn);
  assert.equal(d.modelId, "strong");
  assert.equal(d.skipped[0].reason, "tenant_denied");
  const s2 = seeded();
  s2.createOverride(tenantAdmin, { id: "o1",
    allowedModelIds: ["cheap-bn"], maxCostTier: "economy" });
  const d2 = await s2.route(member, chatBn);
  assert.equal(d2.modelId, "cheap-bn");
  assert.deepEqual(d2.fallbackChain, []);
});

test("ভাড়াটে-বদল উপসেটের বাইরে নয়: শৃঙ্খলের বাইরের/বন্ধ মডেল ও ছাদ-বাড়ানো প্রত্যাখ্যান", () => {
  const s = seeded();
  assert.throws(() => s.createOverride(tenantAdmin,
    { id: "o1", allowedModelIds: ["en-only"] }),
    (e) => e.code === "OVERRIDE_NOT_SUBSET");
  s.setModelEnabled(admin, "strong", false);
  assert.throws(() => s.createOverride(tenantAdmin,
    { id: "o2", allowedModelIds: ["strong"] }),
    (e) => e.code === "OVERRIDE_NOT_SUBSET");
  const s2 = seeded();
  s2.createRule(admin, { id: "sum", taskType: "summarize",
    maxCostTier: "economy", modelChain: ["cheap-bn"] });
  assert.throws(() => s2.createOverride(tenantAdmin,
    { id: "o3", taskType: "summarize", maxCostTier: "premium" }),
    (e) => e.code === "OVERRIDE_NOT_SUBSET");
});

test("পরে প্ল্যাটফর্ম নিয়ম সংকীর্ণ হলে পুরোনো বদল প্রসারিত করতে পারে না", async () => {
  const s = seeded();
  s.createOverride(tenantAdmin, { id: "o1", allowedModelIds: ["cheap-bn", "strong"] });
  s.updateRule(admin, "chat-bn", { modelChain: ["cheap-bn"] });
  const d = await s.route(member, chatBn);
  assert.equal(d.modelId, "cheap-bn");
  assert.deepEqual(d.fallbackChain, []);
});

test("simulate সিদ্ধান্ত সংরক্ষণ করে না, অডিটে চিহ্ন থাকে", async () => {
  const s = seeded();
  const d = await s.simulate(member, chatBn);
  assert.equal(d.simulated, true); assert.equal(d.decisionId, null);
  assert.equal(s.listDecisions(member).total, 0);
  assert.ok(s.auditTrail(admin).audit
    .some((r) => r.action === "route.simulate" && r.outcome === "ok"));
});

test("দ্বৈত জমায় একই সিদ্ধান্ত, দ্বিতীয় অডিট নয়", async () => {
  const s = seeded();
  const a = await s.route(member, { ...chatBn, idempotencyKey: "k1" });
  const b = await s.route(member, { ...chatBn, idempotencyKey: "k1" });
  assert.equal(b.decisionId, a.decisionId); assert.equal(b.duplicate, true);
  assert.equal(s.listDecisions(member).total, 1);
  await assert.rejects(() => s.route(member,
    { taskType: "summarize", language: "bn", idempotencyKey: "k1" }),
    (e) => e.code === "VALIDATION");
});

test("পর্দা: মোবাইল-প্রথম, একটিমাত্র বদল, অজানা মান সৎ, বাংলা-ইংরেজি মিল", async () => {
  const s = seeded();
  const d = await s.route(member, chatBn);
  const data = { models: s.listModels(admin).models,
    rules: s.listRules(admin).rules, overrides: [], decision: d, role: "member" };
  const bn = modelRoutingScreen(data, "bn");
  const en = modelRoutingScreen(data, "en");
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.models.total, en.models.total);
  assert.equal(bn.models.cards.find((c) => c.id === "cheap-bn").priceLabel, "জানা নেই");
  assert.equal(en.models.cards.find((c) => c.id === "cheap-bn").priceLabel, "Unknown");
  assert.ok(bn.decision.card.healthUnknownLabel.includes("জানা নেই"));
  const empty = modelRoutingScreen({}, "bn");
  assert.ok(empty.models.emptyLabel && empty.rules.emptyLabel
    && empty.decision.emptyLabel);
});

test("পথ: পুরো প্রবাহ, ত্রুটিতে বাংলা-ইংরেজি ও পর্দা", async () => {
  const s = new ModelRoutingService();
  const handle = createModelRoutingRoutes(s);
  let r = await handle({ method: "POST", actor: admin,
    path: "/api/developer/model-routing/models", body: model() });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", actor: admin,
    path: "/api/developer/model-routing/rules",
    body: { id: "r1", taskType: "chat", language: "bn", modelChain: ["cheap-bn"] } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", actor: member,
    path: "/api/developer/model-routing/route", body: chatBn });
  assert.equal(r.status, 200); assert.equal(r.body.modelId, "cheap-bn");
  r = await handle({ method: "GET", actor: member,
    path: "/api/developer/model-routing/screen", query: { locale: "en" } });
  assert.equal(r.body.screen.locale, "en");
  assert.equal(r.body.screen.languageToggle.count, 1);
  r = await handle({ method: "POST", actor: member,
    path: "/api/developer/model-routing/route",
    body: { taskType: "code", language: "bn" } });
  assert.equal(r.status, 422); assert.equal(r.body.error.code, "NO_ROUTE");
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
  assert.equal(r.body.screen.state, "error");
  assert.equal(MODEL_ROUTING_ROUTES.length, 22);
});

test("ত্রুটি-বার্তা সব কোডে বাংলা ও ইংরেজি", () => {
  for (const code of ["VALIDATION", "NO_ROUTE", "NO_ELIGIBLE_MODEL",
    "ROUTE_CONFLICT", "OVERRIDE_NOT_SUBSET", "MODULE_DISABLED"])
    assert.ok(errorMessages(code).bn && errorMessages(code).en, code);
});

test("মাইগ্রেশন: RLS+FORCE, down, বেঞ্চমার্ক কলাম নেই, দাম-জোড়া বাধা", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_model_routing.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_model_routing.down.sql", import.meta.url), "utf8");
  for (const t of ["ai_models", "ai_routing_rules", "ai_tenant_overrides",
    "ai_route_decisions", "ai_routing_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(!/(benchmark|quality_score)\w*\s+(text|integer|numeric|bigint)/.test(sql));
  assert.ok(sql.includes("price_per_million_tokens_minor IS NULL"));
  assert.ok(sql.includes("NOT applied to any live database"));
});
