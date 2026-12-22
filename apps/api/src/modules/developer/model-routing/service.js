// ধাপ ৬৩১–৬৩৫ মডেল রাউটিং সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা:
// পর্দা ও পথ এই চুক্তি মানে। বিদ্যমান মডিউল ছোঁয়া হয়নি।
//
// ভিত্তি:
// - মডেলের তথ্য ঘোষিত; অজানা মান null। বেঞ্চমার্ক/মান-স্কোরের
//   ক্ষেত্রই নেই, পাঠালে প্রত্যাখ্যান — বানানো মান বসে না।
// - নিয়ম না মিললে অনুমানে ডাক নয়; দ্বন্দ্বে সৎ ত্রুটি।
// - সরবরাহকারী-অবস্থা পোর্ট অসংযুক্ত/অবোধ্য হলে unknown,
//   কখনো ভুয়া healthy নয়। down বাদ, degraded/unknown লেখা থাকে।
// - ভাড়াটে-বদল শুধু সংকীর্ণ করে; রাউটিংয়েও ছেদ নেওয়া হয়।
// - child/teen/unknown বয়সে শুধু শিশু-নিরাপদ ঘোষিত মডেল।
import { fail, skipReasonMessages } from "./errors.js";

export const ROUTING_ROLES = Object.freeze(
  ["super_admin", "tenant_admin", "developer", "member"]);
export const AGE_CLASSES = Object.freeze(["child", "teen", "adult", "unknown"]);
export const TASK_TYPES = Object.freeze(["chat", "summarize", "translate",
  "code", "classify", "extract", "embed", "moderate", "describe_image",
  "transcribe"]);
export const MODEL_CAPABILITIES = Object.freeze(["chat", "reasoning", "code",
  "summarize", "translate", "classification", "extraction", "embedding",
  "moderation", "vision", "audio_input", "audio_output", "image_generation",
  "tool_use", "streaming"]);
export const MODALITIES = Object.freeze(["text", "image", "audio", "video", "file"]);
export const COST_TIERS = Object.freeze(["economy", "standard", "premium"]);
export const DIFFICULTIES = Object.freeze(["simple", "standard", "complex"]);
const TIER_RANK = { economy: 1, standard: 2, premium: 3 };
const HEALTH_STATES = ["healthy", "degraded", "down", "unknown"];
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "ageClass", "age_class", "isAdmin", "superAdmin", "benchmark", "benchmarks",
  "benchmarkScore", "qualityScore", "score", "rating", "health",
  "providerHealth", "healthy", "childSafeOverride"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const LANG_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const subset = (v, allowed, { min = 0, max = 50 } = {}) =>
  Array.isArray(v) && v.length >= min && v.length <= max
  && new Set(v).size === v.length && v.every((x) => allowed.includes(x));
const langOrNull = (v) => v == null || (typeof v === "string" && LANG_RE.test(v));
const tierOrNull = (v) => v == null || COST_TIERS.includes(v);
const intOrNull = (v, lo, hi) =>
  v == null || (Number.isSafeInteger(v) && v >= lo && v <= hi);

export class ModelRoutingService {
  constructor({ writesEnabled = true, providerHealth = null,
    maxModelsPerTenant = 500, maxRulesPerTenant = 500,
    maxOverridesPerTenant = 500, maxDecisionRows = 5000,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.providerHealth = providerHealth; // অসংযুক্ত = অবস্থা unknown
    this.maxModelsPerTenant = maxModelsPerTenant;
    this.maxRulesPerTenant = maxRulesPerTenant;
    this.maxOverridesPerTenant = maxOverridesPerTenant;
    this.maxDecisionRows = maxDecisionRows; this.maxAuditRows = maxAuditRows;
    this.models = new Map();    // `${tenantId}\0${id}` -> model
    this.rules = new Map();     // `${tenantId}\0${id}` -> rule
    this.overrides = new Map(); // `${tenantId}\0${id}` -> override
    this.decisions = []; this.decisionsDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.byIdempotency = new Map();
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "") || !ROUTING_ROLES.includes(actor.role))
      fail("FORBIDDEN", 403);
    const ageClass = AGE_CLASSES.includes(actor.ageClass) ? actor.ageClass : "unknown";
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role, ageClass };
  }
  #body(body, extraForbidden = []) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of [...FORBIDDEN_BODY, ...extraForbidden])
      if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, tenantId, actorId, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #tenantRows(map, tenantId) {
    return [...map.values()].filter((r) => r.tenantId === tenantId);
  }
  #restrictive(a) { return a.ageClass !== "adult"; }

  // ---- মডেল নিবন্ধন ----
  #validateModel(tenantId, body, existing = null) {
    const m = { ...(existing ?? {}), ...body, tenantId };
    if (!ID_RE.test(m.id ?? "") || !ID_RE.test(m.providerId ?? "")) fail("VALIDATION");
    const nameBn = cleanText(m.nameBn, 120), nameEn = cleanText(m.nameEn, 120);
    if (!nameBn || !nameEn) fail("VALIDATION");
    if (!subset(m.capabilities, MODEL_CAPABILITIES, { min: 1 })) fail("VALIDATION");
    if (!subset(m.inputModalities, MODALITIES, { min: 1 })) fail("VALIDATION");
    if (!subset(m.outputModalities, MODALITIES, { min: 1 })) fail("VALIDATION");
    if (!Array.isArray(m.languages) || m.languages.length < 1
      || m.languages.length > 100 || new Set(m.languages).size !== m.languages.length
      || m.languages.some((l) => typeof l !== "string" || !LANG_RE.test(l)))
      fail("VALIDATION");
    if (!intOrNull(m.contextTokens ?? null, 1, 100_000_000)) fail("VALIDATION");
    if (!tierOrNull(m.costTier ?? null)) fail("VALIDATION");
    // দাম: জোড়া অথবা দুটোই null (অজানা)। একটা ছাড়া আরেকটা নয়।
    const price = m.pricePerMillionTokensMinor ?? null;
    const currency = m.currency ?? null;
    if ((price === null) !== (currency === null)) fail("VALIDATION");
    if (price !== null && (!Number.isSafeInteger(price) || price < 0
      || !/^[A-Z]{3}$/.test(currency))) fail("VALIDATION");
    if (typeof (m.childSafe ?? false) !== "boolean"
      || typeof (m.enabled ?? true) !== "boolean") fail("VALIDATION");
    return { tenantId, id: m.id, providerId: m.providerId, nameBn, nameEn,
      capabilities: [...m.capabilities], inputModalities: [...m.inputModalities],
      outputModalities: [...m.outputModalities], languages: [...m.languages],
      contextTokens: m.contextTokens ?? null, costTier: m.costTier ?? null,
      pricePerMillionTokensMinor: price, currency,
      childSafe: m.childSafe ?? false, enabled: m.enabled ?? true };
  }
  #publicModel(m) {
    return { id: m.id, providerId: m.providerId, nameBn: m.nameBn, nameEn: m.nameEn,
      capabilities: [...m.capabilities], inputModalities: [...m.inputModalities],
      outputModalities: [...m.outputModalities], languages: [...m.languages],
      contextTokens: m.contextTokens, costTier: m.costTier,
      pricePerMillionTokensMinor: m.pricePerMillionTokensMinor,
      currency: m.currency, childSafe: m.childSafe, enabled: m.enabled,
      health: "unknown" }; // তালিকায় অবস্থা দাবি নয়; রাউট সিদ্ধান্তেই আসল অবস্থা
  }
  registerModel(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const model = this.#validateModel(a.tenantId, body);
    const key = `${a.tenantId}\0${model.id}`;
    if (this.models.has(key)) fail("MODEL_EXISTS", 409);
    if (this.#tenantRows(this.models, a.tenantId).length >= this.maxModelsPerTenant)
      fail("LIMIT_REACHED", 409);
    this.models.set(key, model);
    this.#audit(a.tenantId, a.actorId, "model.register", model.id, "ok");
    return this.#publicModel(model);
  }
  updateModel(actor, modelId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const key = `${a.tenantId}\0${modelId}`;
    const existing = this.models.get(key);
    if (!existing) fail("NOT_FOUND", 404);
    if (body.id != null && body.id !== modelId) fail("VALIDATION");
    const model = this.#validateModel(a.tenantId, { ...body, id: modelId }, existing);
    this.models.set(key, model);
    this.#audit(a.tenantId, a.actorId, "model.update", modelId, "ok");
    return this.#publicModel(model);
  }
  setModelEnabled(actor, modelId, enabled) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (enabled) this.#writable(); // বন্ধ করা নিরাপত্তা পথ, সবসময় চলবে
    const model = this.models.get(`${a.tenantId}\0${modelId}`);
    if (!model) fail("NOT_FOUND", 404);
    model.enabled = enabled === true;
    this.#audit(a.tenantId, a.actorId,
      model.enabled ? "model.enable" : "model.disable", modelId, "ok");
    return this.#publicModel(model);
  }
  listModels(actor) {
    const a = this.#actor(actor);
    let rows = this.#tenantRows(this.models, a.tenantId);
    if (this.#restrictive(a)) rows = rows.filter((m) => m.childSafe);
    rows.sort((x, y) => x.id < y.id ? -1 : 1);
    return { models: rows.map((m) => this.#publicModel(m)), total: rows.length };
  }
  getModel(actor, modelId) {
    const a = this.#actor(actor);
    const m = this.models.get(`${a.tenantId}\0${modelId}`);
    if (!m || (this.#restrictive(a) && !m.childSafe)) fail("NOT_FOUND", 404);
    return this.#publicModel(m);
  }

  // ---- প্ল্যাটফর্ম নিয়ম ----
  #validateRule(tenantId, body, existing = null) {
    const r = { ...(existing ?? {}), ...body, tenantId };
    if (!ID_RE.test(r.id ?? "")) fail("VALIDATION");
    if (r.taskType != null && !TASK_TYPES.includes(r.taskType)) fail("VALIDATION");
    if (!langOrNull(r.language ?? null)) fail("VALIDATION");
    if (!Number.isSafeInteger(r.priority ?? 0)
      || (r.priority ?? 0) < -1000 || (r.priority ?? 0) > 1000) fail("VALIDATION");
    if (!tierOrNull(r.maxCostTier ?? null)) fail("VALIDATION");
    if (!intOrNull(r.minContextTokens ?? null, 1, 100_000_000)) fail("VALIDATION");
    if (!subset(r.requiredCapabilities ?? [], MODEL_CAPABILITIES)) fail("VALIDATION");
    if (!Array.isArray(r.modelChain) || r.modelChain.length < 1
      || r.modelChain.length > 20
      || new Set(r.modelChain).size !== r.modelChain.length
      || r.modelChain.some((id) => !ID_RE.test(id ?? ""))) fail("VALIDATION");
    for (const id of r.modelChain)
      if (!this.models.has(`${tenantId}\0${id}`)) fail("UNKNOWN_MODEL");
    if (typeof (r.enabled ?? true) !== "boolean") fail("VALIDATION");
    return { tenantId, id: r.id, taskType: r.taskType ?? null,
      language: r.language ?? null, priority: r.priority ?? 0,
      maxCostTier: r.maxCostTier ?? null,
      minContextTokens: r.minContextTokens ?? null,
      requiredCapabilities: [...(r.requiredCapabilities ?? [])],
      modelChain: [...r.modelChain], enabled: r.enabled ?? true };
  }
  #publicRule(r) {
    return { id: r.id, taskType: r.taskType, language: r.language,
      priority: r.priority, maxCostTier: r.maxCostTier,
      minContextTokens: r.minContextTokens,
      requiredCapabilities: [...r.requiredCapabilities],
      modelChain: [...r.modelChain], enabled: r.enabled };
  }
  createRule(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["pricePerMillionTokensMinor", "currency"]); this.#writable();
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rule = this.#validateRule(a.tenantId, body);
    const key = `${a.tenantId}\0${rule.id}`;
    if (this.rules.has(key)) fail("RULE_EXISTS", 409);
    if (this.#tenantRows(this.rules, a.tenantId).length >= this.maxRulesPerTenant)
      fail("LIMIT_REACHED", 409);
    this.rules.set(key, rule);
    this.#audit(a.tenantId, a.actorId, "rule.create", rule.id, "ok");
    return this.#publicRule(rule);
  }
  updateRule(actor, ruleId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["pricePerMillionTokensMinor", "currency"]); this.#writable();
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const key = `${a.tenantId}\0${ruleId}`;
    const existing = this.rules.get(key);
    if (!existing) fail("NOT_FOUND", 404);
    if (body.id != null && body.id !== ruleId) fail("VALIDATION");
    const rule = this.#validateRule(a.tenantId, { ...body, id: ruleId }, existing);
    this.rules.set(key, rule);
    this.#audit(a.tenantId, a.actorId, "rule.update", ruleId, "ok");
    return this.#publicRule(rule);
  }
  setRuleEnabled(actor, ruleId, enabled) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (enabled) this.#writable();
    const rule = this.rules.get(`${a.tenantId}\0${ruleId}`);
    if (!rule) fail("NOT_FOUND", 404);
    rule.enabled = enabled === true;
    this.#audit(a.tenantId, a.actorId,
      rule.enabled ? "rule.enable" : "rule.disable", ruleId, "ok");
    return this.#publicRule(rule);
  }
  listRules(actor) {
    const a = this.#actor(actor);
    const rows = this.#tenantRows(this.rules, a.tenantId)
      .sort((x, y) => y.priority - x.priority || (x.id < y.id ? -1 : 1));
    return { rules: rows.map((r) => this.#publicRule(r)), total: rows.length };
  }

  // ---- ভাড়াটে-বদল (শুধু সংকীর্ণ) ----
  #compatible(rule, matcher) {
    return (rule.taskType == null || matcher.taskType == null
        || rule.taskType === matcher.taskType)
      && (rule.language == null || matcher.language == null
        || rule.language === matcher.language);
  }
  #validateOverride(tenantId, body, existing = null) {
    const o = { ...(existing ?? {}), ...body, tenantId };
    if (!ID_RE.test(o.id ?? "")) fail("VALIDATION");
    if (o.taskType != null && !TASK_TYPES.includes(o.taskType)) fail("VALIDATION");
    if (!langOrNull(o.language ?? null)) fail("VALIDATION");
    if (!tierOrNull(o.maxCostTier ?? null)) fail("VALIDATION");
    const allowed = o.allowedModelIds ?? null;
    const denied = o.deniedModelIds ?? [];
    const idList = (v) => Array.isArray(v) && v.length <= 50
      && new Set(v).size === v.length && v.every((id) => ID_RE.test(id ?? ""));
    if ((allowed !== null && !idList(allowed)) || !idList(denied)) fail("VALIDATION");
    for (const id of [...(allowed ?? []), ...denied])
      if (!this.models.has(`${tenantId}\0${id}`)) fail("UNKNOWN_MODEL");
    if (typeof (o.enabled ?? true) !== "boolean") fail("VALIDATION");
    // উপসেট যাচাই: অনুমোদিত মডেল সক্রিয় ও মিলে-যাওয়া সক্রিয়
    // প্ল্যাটফর্ম নিয়মের শৃঙ্খলে থাকতে হবে; ছাদ বাড়ানো যাবে না।
    const matcher = { taskType: o.taskType ?? null, language: o.language ?? null };
    const platform = this.#tenantRows(this.rules, tenantId)
      .filter((r) => r.enabled && this.#compatible(r, matcher));
    if (allowed !== null) for (const id of allowed) {
      const model = this.models.get(`${tenantId}\0${id}`);
      if (!model.enabled || !platform.some((r) => r.modelChain.includes(id)))
        fail("OVERRIDE_NOT_SUBSET", 422);
    }
    if (o.maxCostTier != null) for (const r of platform)
      if (r.maxCostTier != null
        && TIER_RANK[o.maxCostTier] > TIER_RANK[r.maxCostTier])
        fail("OVERRIDE_NOT_SUBSET", 422);
    return { tenantId, id: o.id, taskType: matcher.taskType,
      language: matcher.language, maxCostTier: o.maxCostTier ?? null,
      allowedModelIds: allowed === null ? null : [...allowed],
      deniedModelIds: [...denied], enabled: o.enabled ?? true };
  }
  #publicOverride(o) {
    return { id: o.id, taskType: o.taskType, language: o.language,
      maxCostTier: o.maxCostTier,
      allowedModelIds: o.allowedModelIds === null ? null : [...o.allowedModelIds],
      deniedModelIds: [...o.deniedModelIds], enabled: o.enabled };
  }
  #overrideActor(a) {
    if (a.role !== "tenant_admin" && a.role !== "super_admin") fail("FORBIDDEN", 403);
  }
  createOverride(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["pricePerMillionTokensMinor", "currency", "childSafe",
      "enabledModelIds"]); this.#writable(); this.#overrideActor(a);
    const override = this.#validateOverride(a.tenantId, body);
    const key = `${a.tenantId}\0${override.id}`;
    if (this.overrides.has(key)) fail("OVERRIDE_EXISTS", 409);
    if (this.#tenantRows(this.overrides, a.tenantId).length
      >= this.maxOverridesPerTenant) fail("LIMIT_REACHED", 409);
    this.overrides.set(key, override);
    this.#audit(a.tenantId, a.actorId, "override.create", override.id, "ok");
    return this.#publicOverride(override);
  }
  updateOverride(actor, overrideId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["pricePerMillionTokensMinor", "currency", "childSafe",
      "enabledModelIds"]); this.#writable(); this.#overrideActor(a);
    const key = `${a.tenantId}\0${overrideId}`;
    const existing = this.overrides.get(key);
    if (!existing) fail("NOT_FOUND", 404);
    if (body.id != null && body.id !== overrideId) fail("VALIDATION");
    const override = this.#validateOverride(
      a.tenantId, { ...body, id: overrideId }, existing);
    this.overrides.set(key, override);
    this.#audit(a.tenantId, a.actorId, "override.update", overrideId, "ok");
    return this.#publicOverride(override);
  }
  setOverrideEnabled(actor, overrideId, enabled) {
    const a = this.#actor(actor); this.#overrideActor(a);
    if (enabled) this.#writable();
    const override = this.overrides.get(`${a.tenantId}\0${overrideId}`);
    if (!override) fail("NOT_FOUND", 404);
    override.enabled = enabled === true;
    this.#audit(a.tenantId, a.actorId,
      override.enabled ? "override.enable" : "override.disable", overrideId, "ok");
    return this.#publicOverride(override);
  }
  listOverrides(actor) {
    const a = this.#actor(actor); this.#overrideActor(a);
    const rows = this.#tenantRows(this.overrides, a.tenantId)
      .sort((x, y) => x.id < y.id ? -1 : 1);
    return { overrides: rows.map((o) => this.#publicOverride(o)),
      total: rows.length };
  }

  // ---- রাউট সিদ্ধান্ত ----
  async #health(model) {
    if (typeof this.providerHealth !== "function") return "unknown";
    try {
      const r = await this.providerHealth(
        { providerId: model.providerId, modelId: model.id });
      return HEALTH_STATES.includes(r?.status) ? r.status : "unknown";
    } catch { return "unknown"; } // ব্যর্থ পোর্ট = অজানা, ভুয়া সুস্থ নয়
  }
  async #decide(a, body, simulated) {
    this.#body(body, ["pricePerMillionTokensMinor", "currency", "modelId",
      "modelChain", "preferredModelId"]);
    if (!TASK_TYPES.includes(body.taskType)) fail("VALIDATION");
    if (typeof body.language !== "string" || !LANG_RE.test(body.language))
      fail("VALIDATION");
    const difficulty = body.difficulty ?? "standard";
    if (!DIFFICULTIES.includes(difficulty)) fail("VALIDATION");
    const inputModalities = body.inputModalities ?? ["text"];
    const outputModalities = body.outputModalities ?? ["text"];
    if (!subset(inputModalities, MODALITIES, { min: 1 })
      || !subset(outputModalities, MODALITIES, { min: 1 })) fail("VALIDATION");
    if (!intOrNull(body.estimatedTokens ?? null, 1, 100_000_000)) fail("VALIDATION");
    if (!tierOrNull(body.maxCostTier ?? null)) fail("VALIDATION");
    if (!subset(body.requiredCapabilities ?? [], MODEL_CAPABILITIES))
      fail("VALIDATION");
    const childSafeRequired = this.#restrictive(a)
      || body.childSafeRequired === true;
    const required = new Set(body.requiredCapabilities ?? []);
    if (difficulty === "complex") required.add("reasoning");

    const matching = this.#tenantRows(this.rules, a.tenantId).filter((r) =>
      r.enabled && (r.taskType == null || r.taskType === body.taskType)
      && (r.language == null || r.language === body.language));
    const deny = (code, status, details) => {
      this.#audit(a.tenantId, a.actorId,
        simulated ? "route.simulate" : "route.decision", null, code);
      fail(code, status, details);
    };
    if (!matching.length) deny("NO_ROUTE", 422);
    const specificity = (r) => (r.taskType ? 2 : 0) + (r.language ? 1 : 0);
    matching.sort((x, y) => y.priority - x.priority
      || specificity(y) - specificity(x) || (x.id < y.id ? -1 : 1));
    const top = matching[0];
    const tied = matching.filter((r) => r.priority === top.priority
      && specificity(r) === specificity(top));
    const sameShape = (r) => JSON.stringify([r.modelChain, r.maxCostTier,
      r.minContextTokens, [...r.requiredCapabilities].sort()])
      === JSON.stringify([top.modelChain, top.maxCostTier,
        top.minContextTokens, [...top.requiredCapabilities].sort()]);
    if (tied.some((r) => !sameShape(r)))
      deny("ROUTE_CONFLICT", 409, { ruleIds: tied.map((r) => r.id) });
    for (const c of top.requiredCapabilities) required.add(c);

    // ভাড়াটে-বদল: সব মিলে-যাওয়া বদলের ছেদ — শুধু সংকীর্ণ হয়।
    const applied = this.#tenantRows(this.overrides, a.tenantId).filter((o) =>
      o.enabled && (o.taskType == null || o.taskType === body.taskType)
      && (o.language == null || o.language === body.language));
    const deniedIds = new Set(applied.flatMap((o) => o.deniedModelIds));
    const allowLists = applied.filter((o) => o.allowedModelIds !== null)
      .map((o) => new Set(o.allowedModelIds));
    const ceilings = [body.maxCostTier, top.maxCostTier,
      ...applied.map((o) => o.maxCostTier)].filter(Boolean)
      .map((t) => TIER_RANK[t]);
    const ceiling = ceilings.length ? Math.min(...ceilings) : null;
    const contextNeed = Math.max(body.estimatedTokens ?? 0,
      top.minContextTokens ?? 0) || null;

    const skipped = [], passed = [];
    for (const modelId of top.modelChain) {
      const model = this.models.get(`${a.tenantId}\0${modelId}`);
      const skip = (reason) => skipped.push(
        { modelId, reason, messages: skipReasonMessages(reason) });
      if (!model || !model.enabled) { skip("model_disabled"); continue; }
      if ([...required].some((c) => !model.capabilities.includes(c))) {
        skip("capability_missing"); continue; }
      if (inputModalities.some((m) => !model.inputModalities.includes(m))
        || outputModalities.some((m) => !model.outputModalities.includes(m))) {
        skip("modality_missing"); continue; }
      if (!model.languages.includes(body.language)) {
        skip("language_not_declared"); continue; }
      if (contextNeed !== null && model.contextTokens === null) {
        skip("context_unknown"); continue; }
      if (contextNeed !== null && model.contextTokens < contextNeed) {
        skip("context_too_small"); continue; }
      if (ceiling !== null && model.costTier === null) {
        skip("cost_tier_unknown"); continue; }
      if (ceiling !== null && TIER_RANK[model.costTier] > ceiling) {
        skip("cost_tier_above_ceiling"); continue; }
      if (childSafeRequired && !model.childSafe) {
        skip("not_child_safe"); continue; }
      if (deniedIds.has(modelId)) { skip("tenant_denied"); continue; }
      if (allowLists.some((s) => !s.has(modelId))) {
        skip("tenant_not_allowed"); continue; }
      const health = await this.#health(model);
      if (health === "down") { skip("provider_down"); continue; }
      passed.push({ model, health });
    }
    if (!passed.length) deny("NO_ELIGIBLE_MODEL", 503, { skipped });
    const [chosen, ...rest] = passed;
    return { a, simulated, taskType: body.taskType, language: body.language,
      difficulty, ruleId: top.id, duplicateRuleIds: tied.slice(1).map((r) => r.id),
      overrideIds: applied.map((o) => o.id),
      modelId: chosen.model.id, providerId: chosen.model.providerId,
      fallbackChain: rest.map((p) => p.model.id),
      health: Object.fromEntries(passed.map((p) => [p.model.id, p.health])),
      healthUnknown: passed.some((p) => p.health === "unknown"),
      childSafeRequired, costTier: chosen.model.costTier,
      pricePerMillionTokensMinor: chosen.model.pricePerMillionTokensMinor,
      currency: chosen.model.currency, skipped };
  }
  #publicDecision(d) {
    const { a, ...rest } = d;
    return { ...rest, fallbackChain: [...d.fallbackChain],
      health: { ...d.health }, skipped: d.skipped.map((s) => ({ ...s })) };
  }
  async simulate(actor, body = {}) {
    const a = this.#actor(actor);
    const d = await this.#decide(a, body, true);
    this.#audit(a.tenantId, a.actorId, "route.simulate", d.modelId, "ok");
    return { ...this.#publicDecision(d), decisionId: null, simulated: true,
      duplicate: false };
  }
  async route(actor, body = {}) {
    const a = this.#actor(actor);
    const idem = body?.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body?.idempotencyKey != null && !idem) fail("VALIDATION");
    const idemKey = idem ? `${a.tenantId}\0${a.actorId}\0${idem}` : null;
    if (idemKey && this.byIdempotency.has(idemKey)) {
      const prior = this.byIdempotency.get(idemKey);
      // একই চাবিতে ভিন্ন অনুরোধ: পুরোনো সিদ্ধান্ত চুপচাপ ফেরত নয়।
      if (prior.taskType !== body.taskType || prior.language !== body.language
        || prior.difficulty !== (body.difficulty ?? "standard"))
        fail("VALIDATION");
      return { ...this.#publicDecision(prior), duplicate: true };
    }
    const d = await this.#decide(a, body, false);
    const record = { ...d, decisionId: `mr_dec_${++this.seq}`,
      tenantId: a.tenantId, actorId: a.actorId, simulated: false,
      duplicate: false };
    this.decisions.push(record);
    if (this.decisions.length > this.maxDecisionRows) {
      this.decisions.splice(0, this.decisions.length - this.maxDecisionRows);
      this.decisionsDropped += 1;
    }
    if (idemKey) this.byIdempotency.set(idemKey, record);
    this.#audit(a.tenantId, a.actorId, "route.decision", record.modelId, "ok");
    return this.#publicDecision(record);
  }
  listDecisions(actor) {
    const a = this.#actor(actor);
    const rows = this.decisions.filter((d) => d.tenantId === a.tenantId
      && (a.role === "super_admin" || a.role === "tenant_admin"
        || d.actorId === a.actorId));
    return { decisions: rows.map((d) => this.#publicDecision(d)),
      total: rows.length, dropped: this.decisionsDropped };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows.map((r) => ({ ...r })), total: rows.length,
      dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const models = this.#tenantRows(this.models, a.tenantId);
    return { tenantId: a.tenantId,
      models: models.length,
      enabledModels: models.filter((m) => m.enabled).length,
      childSafeModels: models.filter((m) => m.childSafe).length,
      rules: this.#tenantRows(this.rules, a.tenantId).length,
      overrides: this.#tenantRows(this.overrides, a.tenantId).length,
      decisions: this.decisions.filter((d) => d.tenantId === a.tenantId).length,
      healthPortBound: typeof this.providerHealth === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
