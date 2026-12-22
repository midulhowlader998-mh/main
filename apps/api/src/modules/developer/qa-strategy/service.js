// ধাপ ৭২৬–৭৩০ QA কৌশল সেবা-স্তর। পরীক্ষা-পরিকল্পনা, ক্ষেত্র,
// ঘোষণামূলক কভারেজ ম্যাট্রিক্স, প্রবেশ/প্রস্থান গেট, ত্রুটির
// গুরুত্ব-নীতি ও চার-চোখ সাইন-অফ।
//
// সৎ সীমানা:
// - এখানে কোনো পরীক্ষা চালানো হয় না। ক্ষেত্রের শুরু
//   not_executed; ফল লেখা যায় শুধু চালানোর পোর্ট প্রমাণ-ছাপসহ
//   যাচাই করলে। পোর্ট অসংযুক্ত হলে সৎ ৫০৩, ক্ষেত্র অচালিতই
//   থাকে — প্রমাণ ছাড়া পাসের কোনো পথ নেই।
// - ঘোষিত কভারেজ আর চালানো কভারেজ আলাদা সংখ্যা; ক্ষেত্র
//   যোগ করলেই চালানো হয়েছে বলা হয় না।
// - আসল ব্যবহারকারীর তথ্য ও production পরিবেশ নিষিদ্ধ;
//   শুধু কৃত্রিম তথ্য, local/ci/staging।
// - প্রমাণের বিষয়বস্তু সংরক্ষিত নয়; শুধু নির্দেশ ও ছাপ।
//   নোটে গোপন-আকার ছাঁটা থাকে।
import { createHash, randomUUID } from "node:crypto";
import { fail, severityMessages, caseStatusMessages,
  planStateMessages } from "./errors.js";
import { ROLES, PLAN_STATES, RISK_LEVELS, CASE_KINDS, CASE_LEVELS,
  CASE_LOCALES, CASE_VIEWPORTS, RESULT_KINDS, SEVERITIES,
  ENVIRONMENTS, ENTRY_CRITERIA, LIMITS, computeCoverage,
  evaluateEntryGate, evaluateExitGate, qaPolicy } from "./policy.js";

export { ROLES, PLAN_STATES, RISK_LEVELS, CASE_KINDS, CASE_LEVELS,
  SEVERITIES };

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "ownerId", "creatorId", "state", "status", "approved",
  "approvedBy", "approverId", "signOff", "signedOffBy", "coverage",
  "executed", "passed", "verified", "evidenceHash", "evidenceContent",
  "realUserData", "productionData", "customerData", "isAdmin",
  "superAdmin", "auditChain", "writesEnabled", "killSwitch",
  "script", "html", "password", "secret", "token"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SECRET_RES = [
  /\bsk-[A-Za-z0-9_-]{16,}/g, /\bghp_[A-Za-z0-9]{20,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g, /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
  /(?:api[-_ ]?key|password|secret|token|পাসওয়ার্ড)\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
];
export const countSecrets = (text) => SECRET_RES.reduce((n, re) => {
  re.lastIndex = 0; return n + (String(text).match(re) ?? []).length;
}, 0);
export const redactSecrets = (text) => SECRET_RES.reduce((out, re) => {
  re.lastIndex = 0; return out.replace(re, "[গোপন ছাঁটা]");
}, String(text));

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v, min, max) => typeof v === "string"
  && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
const hashText = (t) => createHash("sha256").update(t).digest("hex");

function assertNoDangerousKeys(value, depth = 0) {
  if (depth > 6) fail("VALIDATION");
  if (Array.isArray(value)) {
    for (const v of value) assertNoDangerousKeys(v, depth + 1);
    return;
  }
  if (isObj(value)) for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD");
    assertNoDangerousKeys(v, depth + 1);
  }
}
const enumList = (v, allowed, min = 1) => Array.isArray(v)
  && v.length >= min && v.length <= allowed.length
  && new Set(v).size === v.length
  && v.every((x) => allowed.includes(x));

export class QaStrategyService {
  // executionPort: { verify({tenantId, planSlug, caseKey, result,
  //   evidenceRef, executorId}) -> {verified:true, evidenceHash} }
  // অসংযুক্ত (null) হলে ফল লেখা সৎ ৫০৩; ভুয়া পাস নয়।
  constructor({ now = () => new Date().toISOString(),
    idGen = () => randomUUID(), writesEnabled = true,
    killSwitch = null, executionPort = null,
    rateLimit = { limit: 240, windowSec: 60 } } = {}) {
    this.now = now; this.idGen = idGen;
    this.writesEnabled = writesEnabled; this.killSwitch = killSwitch;
    this.executionPort = executionPort; this.rateLimit = rateLimit;
    this.plans = new Map();   // `${tenantId}:${slug}` -> plan
    this.cases = new Map();   // `${tenantId}:${slug}:${caseKey}` -> case
    this.defects = new Map(); // defectId -> defect
    this.results = [];        // ফলের ইতিহাস (প্রমাণ-ছাপসহ)
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.hits = new Map(); this.idempotency = new Map();
  }
  get executionBound() {
    return Boolean(this.executionPort
      && typeof this.executionPort.verify === "function");
  }
  #actor(actor) {
    if (!actor || !KEY_RE.test(actor.tenantId ?? "")
      || !KEY_RE.test(actor.actorId ?? "") || !ROLES.includes(actor.role))
      fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
  }
  #body(body, allowed) {
    if (!isObj(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    assertNoDangerousKeys(body);
    for (const k of Object.keys(body))
      if (!allowed.includes(k)) fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("qa_strategy") !== true; }
      catch { return true; }
    }
    return false;
  }
  #writes() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  #log(actor, action, detail = {}) {
    this.audit.push({ seq: ++this.seq, at: this.now(),
      tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role, action, ...detail });
    if (this.audit.length > LIMITS.maxAuditRows) {
      this.audit.splice(0, this.audit.length - LIMITS.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #rateCheck(actor) {
    const key = `${actor.tenantId}\0${actor.actorId}`;
    const cutoff = Date.parse(this.now())
      - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? [])
      .filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) fail("RATE_LIMITED", 429);
    hits.push(Date.parse(this.now()));
    this.hits.set(key, hits);
  }
  #idem(actor, body, produce, scope = "") {
    if (body.idempotencyKey === undefined) return produce();
    if (!isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    const key = `${actor.tenantId}:${actor.actorId}:${scope}:${body.idempotencyKey}`;
    const hash = hashText(JSON.stringify(body));
    const prior = this.idempotency.get(key);
    if (prior) {
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return structuredClone(prior.result);
    }
    const result = produce();
    if (this.idempotency.size >= LIMITS.maxIdempotencyEntries)
      this.idempotency.delete(this.idempotency.keys().next().value);
    this.idempotency.set(key, { hash, result: structuredClone(result) });
    return result;
  }
  #plan(actor, slug) {
    const p = this.plans.get(`${actor.tenantId}:${slug}`);
    if (!p) fail("NOT_FOUND", 404);
    return p;
  }
  #casesOf(plan) {
    return [...this.cases.values()]
      .filter((c) => c.tenantId === plan.tenantId
        && c.planSlug === plan.slug)
      .sort((a, b) => a.caseKey.localeCompare(b.caseKey));
  }
  #defectsOf(plan) {
    return [...this.defects.values()]
      .filter((d) => d.tenantId === plan.tenantId
        && d.planSlug === plan.slug)
      .sort((a, b) => a.seq - b.seq);
  }
  #planView(p) {
    const cases = this.#casesOf(p);
    const defects = this.#defectsOf(p);
    return {
      slug: p.slug, titleBn: p.titleBn, titleEn: p.titleEn,
      moduleSlug: p.moduleSlug, riskLevel: p.riskLevel,
      state: p.state, stateMessages: planStateMessages(p.state),
      flows: [...p.flows], environments: [...p.environments],
      dataPolicy: p.dataPolicy, entryCriteria: { ...p.entryCriteria },
      creatorId: p.creatorId, revision: p.revision,
      review: structuredClone(p.review),
      signOff: structuredClone(p.signOff),
      caseCount: cases.length, defectCount: defects.length,
      coverage: computeCoverage(p, cases),
      entryGate: evaluateEntryGate(p, cases),
      exitGate: (() => { const g = evaluateExitGate(p, cases, defects);
        const { coverage, entry, ...rest } = g; return rest; })(),
      executionBound: this.executionBound,
    };
  }
  #caseView(c) {
    return { caseKey: c.caseKey, planSlug: c.planSlug,
      titleBn: c.titleBn, titleEn: c.titleEn, flow: c.flow,
      kind: c.kind, level: c.level, locales: [...c.locales],
      viewports: [...c.viewports], rolesTested: [...c.rolesTested],
      expectedBn: c.expectedBn, expectedEn: c.expectedEn,
      mandatory: c.mandatory, status: c.status,
      statusMessages: caseStatusMessages(c.status),
      lastResult: structuredClone(c.lastResult) };
  }
  #defectView(d) {
    return { defectId: d.defectId, planSlug: d.planSlug,
      caseKey: d.caseKey, severity: d.severity,
      severityMessages: severityMessages(d.severity),
      titleBn: d.titleBn, titleEn: d.titleEn, note: d.note,
      state: d.state, creatorId: d.creatorId, auto: d.auto,
      fixedBy: d.fixedBy, verifiedBy: d.verifiedBy,
      waivedBy: d.waivedBy, decisionNote: d.decisionNote };
  }
  #validatePlanFields(body, base = {}) {
    const v = { ...base, ...body };
    if (!SLUG_RE.test(v.slug ?? "") || !isText(v.titleBn, 2, 160)
      || !isText(v.titleEn, 2, 160) || !SLUG_RE.test(v.moduleSlug ?? "")
      || !RISK_LEVELS.includes(v.riskLevel)) fail("VALIDATION");
    if (countSecrets(v.titleBn) || countSecrets(v.titleEn))
      fail("VALIDATION");
    if (v.dataPolicy !== undefined && v.dataPolicy !== "synthetic_only")
      fail("REAL_DATA_FORBIDDEN", 422);
    if (!Array.isArray(v.environments) || !v.environments.length)
      fail("VALIDATION");
    if (v.environments.includes("production"))
      fail("PRODUCTION_ENV_FORBIDDEN", 422);
    if (!enumList(v.environments, ENVIRONMENTS)) fail("VALIDATION");
    if (!Array.isArray(v.flows) || !v.flows.length
      || v.flows.length > LIMITS.maxFlowsPerPlan
      || new Set(v.flows).size !== v.flows.length
      || !v.flows.every((f) => SLUG_RE.test(f))) fail("VALIDATION");
    if (!isObj(v.entryCriteria)) fail("VALIDATION");
    for (const k of Object.keys(v.entryCriteria))
      if (!ENTRY_CRITERIA.includes(k)
        || typeof v.entryCriteria[k] !== "boolean") fail("VALIDATION");
    return v;
  }

  policy(actor) {
    this.#actor(actor);
    return { ...qaPolicy(), executionBound: this.executionBound,
      auditChain: false };
  }

  createPlan(actor, body = {}) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#body(body, ["slug", "titleBn", "titleEn", "moduleSlug",
      "riskLevel", "flows", "environments", "dataPolicy",
      "entryCriteria", "idempotencyKey"]);
    this.#writes(); this.#rateCheck(actor);
    const v = this.#validatePlanFields(body);
    return this.#idem(actor, body, () => {
      const key = `${actor.tenantId}:${v.slug}`;
      if (this.plans.has(key)) fail("DUPLICATE_PLAN", 409);
      const mine = [...this.plans.values()]
        .filter((p) => p.tenantId === actor.tenantId).length;
      if (mine >= LIMITS.maxPlansPerTenant) fail("LIMIT_REACHED", 409);
      const p = { slug: v.slug, tenantId: actor.tenantId,
        creatorId: actor.actorId, titleBn: v.titleBn.trim(),
        titleEn: v.titleEn.trim(), moduleSlug: v.moduleSlug,
        riskLevel: v.riskLevel, flows: [...v.flows],
        environments: [...v.environments],
        dataPolicy: "synthetic_only",
        entryCriteria: Object.fromEntries(ENTRY_CRITERIA
          .map((k) => [k, v.entryCriteria[k] === true])),
        state: "draft", revision: 1, review: null, signOff: null };
      this.plans.set(key, p);
      this.#log(actor, "plan.created", { slug: p.slug });
      return this.#planView(p);
    });
  }
  updatePlan(actor, slug, body = {}) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#body(body, ["titleBn", "titleEn", "moduleSlug", "riskLevel",
      "flows", "environments", "dataPolicy", "entryCriteria"]);
    this.#writes();
    const p = this.#plan(actor, slug);
    if (p.creatorId !== actor.actorId && actor.role !== "super_admin")
      fail("NOT_FOUND", 404);
    if (!["draft", "rejected"].includes(p.state))
      fail("INVALID_STATE", 409);
    const v = this.#validatePlanFields(body, p);
    // ক্ষেত্রে ব্যবহৃত প্রবাহ সরানো যাবে না।
    const usedFlows = new Set(this.#casesOf(p).map((c) => c.flow));
    if ([...usedFlows].some((f) => !v.flows.includes(f)))
      fail("VALIDATION");
    p.titleBn = v.titleBn.trim(); p.titleEn = v.titleEn.trim();
    p.moduleSlug = v.moduleSlug; p.riskLevel = v.riskLevel;
    p.flows = [...v.flows]; p.environments = [...v.environments];
    p.entryCriteria = Object.fromEntries(ENTRY_CRITERIA
      .map((k) => [k, v.entryCriteria[k] === true]));
    p.revision += 1;
    if (p.state === "rejected") { p.state = "draft"; p.review = null; }
    this.#log(actor, "plan.updated", { slug, revision: p.revision });
    return this.#planView(p);
  }
  listPlans(actor, { state = null, moduleSlug = null } = {}) {
    this.#actor(actor);
    const plans = [...this.plans.values()]
      .filter((p) => p.tenantId === actor.tenantId)
      .filter((p) => !state || p.state === state)
      .filter((p) => !moduleSlug || p.moduleSlug === moduleSlug)
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((p) => this.#planView(p));
    return { plans, total: plans.length,
      executionBound: this.executionBound };
  }
  planDetail(actor, slug) {
    this.#actor(actor);
    return this.#planView(this.#plan(actor, slug));
  }

  addCase(actor, slug, body = {}) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#body(body, ["caseKey", "titleBn", "titleEn", "flow", "kind",
      "level", "locales", "viewports", "rolesTested", "expectedBn",
      "expectedEn", "mandatory", "idempotencyKey"]);
    this.#writes(); this.#rateCheck(actor);
    const p = this.#plan(actor, slug);
    if (!["draft", "rejected"].includes(p.state))
      fail("INVALID_STATE", 409);
    if (!KEY_RE.test(body.caseKey ?? "") || !isText(body.titleBn, 2, 200)
      || !isText(body.titleEn, 2, 200)
      || !p.flows.includes(body.flow)
      || !CASE_KINDS.includes(body.kind)
      || !CASE_LEVELS.includes(body.level)
      || !enumList(body.locales, CASE_LOCALES)
      || !enumList(body.viewports, CASE_VIEWPORTS)
      || !Array.isArray(body.rolesTested) || !body.rolesTested.length
      || body.rolesTested.length > 12
      || !body.rolesTested.every((r) => KEY_RE.test(r))
      || !isText(body.expectedBn, 2, 500)
      || !isText(body.expectedEn, 2, 500)
      || (body.mandatory !== undefined
        && typeof body.mandatory !== "boolean")) fail("VALIDATION");
    if (countSecrets(body.titleBn) || countSecrets(body.titleEn)
      || countSecrets(body.expectedBn) || countSecrets(body.expectedEn))
      fail("VALIDATION");
    return this.#idem(actor, body, () => {
      const key = `${actor.tenantId}:${slug}:${body.caseKey}`;
      if (this.cases.has(key)) fail("DUPLICATE_CASE", 409);
      if (this.#casesOf(p).length >= LIMITS.maxCasesPerPlan)
        fail("LIMIT_REACHED", 409);
      const c = { caseKey: body.caseKey, planSlug: slug,
        tenantId: actor.tenantId, creatorId: actor.actorId,
        titleBn: body.titleBn.trim(), titleEn: body.titleEn.trim(),
        flow: body.flow, kind: body.kind, level: body.level,
        locales: [...body.locales], viewports: [...body.viewports],
        rolesTested: [...new Set(body.rolesTested)],
        expectedBn: body.expectedBn.trim(),
        expectedEn: body.expectedEn.trim(),
        mandatory: body.mandatory !== false,
        status: "not_executed", lastResult: null };
      this.cases.set(key, c);
      this.#log(actor, "case.added", { slug, caseKey: c.caseKey });
      return this.#caseView(c);
    }, `case:${slug}`);
  }
  listCases(actor, slug) {
    this.#actor(actor);
    const p = this.#plan(actor, slug);
    const cases = this.#casesOf(p).map((c) => this.#caseView(c));
    return { cases, total: cases.length,
      coverage: computeCoverage(p, this.#casesOf(p)) };
  }
  removeCase(actor, slug, caseKey) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#writes();
    const p = this.#plan(actor, slug);
    if (!["draft", "rejected"].includes(p.state))
      fail("INVALID_STATE", 409);
    const key = `${actor.tenantId}:${slug}:${caseKey}`;
    const existing = this.cases.get(key);
    if (!existing) fail("NOT_FOUND", 404);
    if (existing.creatorId !== actor.actorId
      && p.creatorId !== actor.actorId && actor.role !== "super_admin")
      fail("NOT_FOUND", 404);
    this.cases.delete(key);
    this.#log(actor, "case.removed", { slug, caseKey });
    return { removed: true, caseKey };
  }
  coverage(actor, slug) {
    this.#actor(actor);
    const p = this.#plan(actor, slug);
    return { slug, riskLevel: p.riskLevel, state: p.state,
      coverage: computeCoverage(p, this.#casesOf(p)),
      executionBound: this.executionBound };
  }
  gates(actor, slug) {
    this.#actor(actor);
    const p = this.#plan(actor, slug);
    const cases = this.#casesOf(p);
    const exit = evaluateExitGate(p, cases, this.#defectsOf(p));
    const { coverage, entry, ...exitRest } = exit;
    return { slug, state: p.state, entryGate: entry,
      exitGate: exitRest, coverage,
      executionBound: this.executionBound };
  }

  submitPlan(actor, slug) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#writes();
    const p = this.#plan(actor, slug);
    if (p.creatorId !== actor.actorId && actor.role !== "super_admin")
      fail("NOT_FOUND", 404);
    if (p.state !== "draft") fail("INVALID_STATE", 409);
    p.state = "submitted";
    this.#log(actor, "plan.submitted", { slug });
    return this.#planView(p);
  }
  reviewPlan(actor, slug, body = {}) {
    this.#role(actor, "reviewer", "security_reviewer", "super_admin");
    this.#body(body, ["decision", "reason"]);
    const p = this.#plan(actor, slug);
    if (p.creatorId === actor.actorId) fail("SELF_REVIEW", 403);
    if (p.state !== "submitted") fail("INVALID_STATE", 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED");
    if (body.decision === "approved") {
      this.#writes();
      if (["critical", "high"].includes(p.riskLevel)
        && !["security_reviewer", "super_admin"].includes(actor.role))
        fail("FORBIDDEN", 403);
      const cases = this.#casesOf(p);
      const entry = evaluateEntryGate(p, cases);
      if (entry.missingCriteria.length)
        fail("ENTRY_GATE_NOT_MET", 422, { missingCriteria: entry.missingCriteria });
      if (!computeCoverage(p, cases).complete)
        fail("COVERAGE_INCOMPLETE", 422);
    }
    p.state = body.decision;
    p.review = { reviewerId: actor.actorId, decision: body.decision,
      reason: body.reason ? redactSecrets(body.reason.trim()) : null,
      at: this.now() };
    this.#log(actor, `plan.${body.decision}`, { slug });
    return this.#planView(p);
  }
  signOffPlan(actor, slug, body = {}) {
    this.#role(actor, "reviewer", "security_reviewer", "super_admin");
    this.#body(body, ["note"]);
    this.#writes();
    const p = this.#plan(actor, slug);
    if (p.state !== "approved") fail("INVALID_STATE", 409);
    if (actor.actorId === p.creatorId
      || actor.actorId === p.review?.reviewerId)
      fail("FOUR_EYES", 403);
    if (!isText(body.note, 3, 500)) fail("REASON_REQUIRED");
    const gate = evaluateExitGate(p, this.#casesOf(p), this.#defectsOf(p));
    if (!gate.met) fail("EXIT_GATE_NOT_MET", 422,
      { reasons: gate.reasons.map((r) => r.code) });
    p.state = "signed_off";
    p.signOff = { signedOffBy: actor.actorId,
      note: redactSecrets(body.note.trim()), at: this.now() };
    this.#log(actor, "plan.signed_off", { slug });
    return this.#planView(p);
  }
  archivePlan(actor, slug, body = {}) {
    // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও সংরক্ষণাগার চলবে।
    this.#role(actor, "developer", "qa", "reviewer",
      "security_reviewer", "super_admin");
    this.#body(body, ["reason"]);
    const p = this.#plan(actor, slug);
    const staff = ["reviewer", "security_reviewer", "super_admin"]
      .includes(actor.role);
    if (!staff && p.creatorId !== actor.actorId) fail("NOT_FOUND", 404);
    if (p.state === "archived") return this.#planView(p);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    p.state = "archived";
    p.archiveReason = redactSecrets(body.reason.trim());
    this.#log(actor, "plan.archived", { slug });
    return this.#planView(p);
  }

  async recordResult(actor, slug, caseKey, body = {}) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#body(body, ["result", "evidenceRef", "note"]);
    this.#writes(); this.#rateCheck(actor);
    const p = this.#plan(actor, slug);
    if (p.state !== "approved") fail("INVALID_STATE", 409);
    const c = this.cases.get(`${actor.tenantId}:${slug}:${caseKey}`);
    if (!c) fail("NOT_FOUND", 404);
    if (!RESULT_KINDS.includes(body.result)
      || !isText(body.evidenceRef, 3, 200)
      || countSecrets(body.evidenceRef)
      || !/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(body.evidenceRef)
      || body.evidenceRef.includes("..")) fail("VALIDATION");
    if (body.result !== "passed" && !isText(body.note, 3, 500))
      fail("REASON_REQUIRED");
    if (!this.executionBound) fail("EXECUTION_UNBOUND", 503);
    let verdict;
    try {
      verdict = await this.executionPort.verify({
        tenantId: actor.tenantId, planSlug: slug, caseKey,
        result: body.result, evidenceRef: body.evidenceRef,
        executorId: actor.actorId });
    } catch { verdict = null; }
    if (!verdict || verdict.verified !== true
      || !SHA256_RE.test(verdict.evidenceHash ?? ""))
      fail("RESULT_UNVERIFIED", 422);
    c.status = body.result;
    c.lastResult = { result: body.result, executorId: actor.actorId,
      evidenceRef: body.evidenceRef,
      evidenceHash: verdict.evidenceHash,
      note: body.note ? redactSecrets(body.note.trim()) : null,
      at: this.now() };
    this.results.push({ tenantId: actor.tenantId, planSlug: slug,
      caseKey, ...c.lastResult });
    this.#log(actor, "case.result", { slug, caseKey, result: body.result });
    let autoDefect = null;
    if (body.result === "failed" && c.mandatory) {
      const open = this.#defectsOf(p).find((d) => d.auto
        && d.caseKey === caseKey
        && ["open", "reopened", "fixed"].includes(d.state));
      if (!open) autoDefect = this.#newDefect(actor, p, {
        caseKey, auto: true,
        severity: p.riskLevel === "critical" ? "critical" : "high",
        titleBn: `বাধ্যতামূলক ক্ষেত্র ব্যর্থ: ${c.titleBn}`,
        titleEn: `Mandatory case failed: ${c.titleEn}`,
        note: c.lastResult.note });
    }
    return { case: this.#caseView(c),
      autoDefect: autoDefect ? this.#defectView(autoDefect) : null,
      gates: this.gates(actor, slug) };
  }

  #newDefect(actor, p, { caseKey = null, severity, titleBn, titleEn,
    note = null, auto = false }) {
    const d = { defectId: this.idGen(), tenantId: actor.tenantId,
      planSlug: p.slug, caseKey, severity, titleBn, titleEn,
      note: note ? redactSecrets(note) : null, state: "open",
      creatorId: actor.actorId, auto, fixedBy: null,
      verifiedBy: null, waivedBy: null, decisionNote: null,
      seq: ++this.seq };
    this.defects.set(d.defectId, d);
    this.#log(actor, "defect.created",
      { slug: p.slug, defectId: d.defectId, severity });
    if (p.state === "signed_off"
      && ["critical", "high"].includes(severity)) {
      p.state = "approved"; p.signOff = null;
      this.#log(actor, "plan.signoff_revoked",
        { slug: p.slug, defectId: d.defectId });
    }
    return d;
  }
  createDefect(actor, slug, body = {}) {
    this.#role(actor, "developer", "qa", "reviewer",
      "security_reviewer", "super_admin");
    this.#body(body, ["severity", "titleBn", "titleEn", "caseKey",
      "note", "idempotencyKey"]);
    this.#writes(); this.#rateCheck(actor);
    const p = this.#plan(actor, slug);
    if (p.state === "archived") fail("INVALID_STATE", 409);
    if (!SEVERITIES.includes(body.severity)
      || !isText(body.titleBn, 2, 200) || !isText(body.titleEn, 2, 200)
      || (body.note !== undefined && !isText(body.note, 1, 500)))
      fail("VALIDATION");
    if (countSecrets(body.titleBn) || countSecrets(body.titleEn))
      fail("VALIDATION");
    if (body.caseKey !== undefined
      && !this.cases.has(`${actor.tenantId}:${slug}:${body.caseKey}`))
      fail("NOT_FOUND", 404);
    return this.#idem(actor, body, () => {
      if (this.#defectsOf(p).length >= LIMITS.maxDefectsPerPlan)
        fail("LIMIT_REACHED", 409);
      const d = this.#newDefect(actor, p, {
        caseKey: body.caseKey ?? null, severity: body.severity,
        titleBn: body.titleBn.trim(), titleEn: body.titleEn.trim(),
        note: body.note?.trim() ?? null });
      return { defect: this.#defectView(d), planState: p.state };
    }, `defect:${slug}`);
  }
  listDefects(actor, slug, { severity = null, state = null } = {}) {
    this.#actor(actor);
    const p = this.#plan(actor, slug);
    const defects = this.#defectsOf(p)
      .filter((d) => !severity || d.severity === severity)
      .filter((d) => !state || d.state === state)
      .map((d) => this.#defectView(d));
    return { defects, total: defects.length };
  }
  #defect(actor, slug, defectId) {
    this.#plan(actor, slug);
    const d = this.defects.get(defectId);
    if (!d || d.tenantId !== actor.tenantId || d.planSlug !== slug)
      fail("NOT_FOUND", 404);
    return d;
  }
  fixDefect(actor, slug, defectId, body = {}) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#body(body, ["note"]); this.#writes();
    const d = this.#defect(actor, slug, defectId);
    if (!["open", "reopened"].includes(d.state))
      fail("INVALID_STATE", 409);
    if (!isText(body.note, 3, 500)) fail("REASON_REQUIRED");
    d.state = "fixed"; d.fixedBy = actor.actorId;
    d.verifiedBy = null;
    d.decisionNote = redactSecrets(body.note.trim());
    this.#log(actor, "defect.fixed", { slug, defectId });
    return this.#defectView(d);
  }
  verifyDefect(actor, slug, defectId, body = {}) {
    this.#role(actor, "qa", "reviewer", "security_reviewer",
      "super_admin");
    this.#body(body, ["note"]); this.#writes();
    const d = this.#defect(actor, slug, defectId);
    if (d.state !== "fixed") fail("INVALID_STATE", 409);
    if (d.fixedBy === actor.actorId) fail("SELF_VERIFY", 403);
    d.state = "verified"; d.verifiedBy = actor.actorId;
    if (body.note) {
      if (!isText(body.note, 1, 500)) fail("VALIDATION");
      d.decisionNote = redactSecrets(body.note.trim());
    }
    this.#log(actor, "defect.verified", { slug, defectId });
    return this.#defectView(d);
  }
  reopenDefect(actor, slug, defectId, body = {}) {
    // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও পুনঃখোলা চলবে।
    this.#role(actor, "qa", "reviewer", "security_reviewer",
      "super_admin");
    this.#body(body, ["reason"]);
    const p = this.#plan(actor, slug);
    const d = this.#defect(actor, slug, defectId);
    if (!["fixed", "verified", "waived"].includes(d.state))
      fail("INVALID_STATE", 409);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    d.state = "reopened"; d.verifiedBy = null; d.waivedBy = null;
    d.decisionNote = redactSecrets(body.reason.trim());
    this.#log(actor, "defect.reopened", { slug, defectId });
    if (p.state === "signed_off"
      && ["critical", "high"].includes(d.severity)) {
      p.state = "approved"; p.signOff = null;
      this.#log(actor, "plan.signoff_revoked", { slug, defectId });
    }
    return { defect: this.#defectView(d), planState: p.state };
  }
  waiveDefect(actor, slug, defectId, body = {}) {
    this.#role(actor, "reviewer", "security_reviewer", "super_admin");
    this.#body(body, ["reason"]); this.#writes();
    const d = this.#defect(actor, slug, defectId);
    if (["critical", "high"].includes(d.severity))
      fail("WAIVER_NOT_ALLOWED", 422);
    if (!["open", "reopened"].includes(d.state))
      fail("INVALID_STATE", 409);
    if (d.creatorId === actor.actorId) fail("FOUR_EYES", 403);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    d.state = "waived"; d.waivedBy = actor.actorId;
    d.decisionNote = redactSecrets(body.reason.trim());
    this.#log(actor, "defect.waived", { slug, defectId });
    return this.#defectView(d);
  }

  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { audit: this.audit
      .filter((a) => a.tenantId === actor.tenantId)
      .map((a) => ({ ...a })),
      auditChain: false, dropped: this.auditDropped };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const plans = [...this.plans.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const cases = [...this.cases.values()]
      .filter((c) => c.tenantId === actor.tenantId);
    const defects = [...this.defects.values()]
      .filter((d) => d.tenantId === actor.tenantId);
    const count = (rows, key, values) => Object.fromEntries(
      values.map((v) => [v, rows.filter((r) => r[key] === v).length]));
    return {
      plans: plans.length,
      plansByState: count(plans, "state", PLAN_STATES),
      cases: cases.length,
      casesByStatus: count(cases, "status",
        ["not_executed", "passed", "failed", "blocked"]),
      defects: defects.length,
      defectsBySeverity: count(defects, "severity", SEVERITIES),
      defectsByState: count(defects, "state",
        ["open", "fixed", "verified", "reopened", "waived"]),
      resultsRecorded: this.results
        .filter((r) => r.tenantId === actor.tenantId).length,
      executionBound: this.executionBound, auditChain: false,
      customers: 0, revenue: 0, pilot: 0,
    };
  }
}
