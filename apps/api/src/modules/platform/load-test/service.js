// ধাপ ৮১৭–৮২০ বোঝা পরীক্ষা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। মূল নীতি: আসল বোঝা পরীক্ষা চালানো হয়নি — এটি কাঠামো,
// পরিকল্পনা ও গেট মাত্র। runner পোর্ট অসংযুক্ত থাকলে প্রতিটি চালানোর
// চেষ্টা not_executed এবং ধারণক্ষমতা unknown; কোনো সংখ্যা বানানো হয়
// না। পোর্ট বাঁধা থাকলেও তার মাপা ফল সীমা পূরণ করে ও স্বতন্ত্র
// যাচাইকারী অনুমোদন দিলে তবেই, মাপা পরিসরেই, ধারণক্ষমতার দাবি হয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member/tenant_admin); কর্মী ভূমিকা
// (qa/verifier/super_admin) শুধু staffGrant === true বাঁধা থাকলেই
// কার্যকর, নইলে denied। দেহ থেকে ভূমিকা/grant কখনো আসে না।
export const LOAD_TEST_ROLES = Object.freeze([
  "member", "tenant_admin", "qa", "verifier", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["qa", "verifier", "super_admin"]);
export const PLAN_STATES = Object.freeze([
  "planned", "blocked", "capacity_proven",
  "conditionally_accepted", "withdrawn",
]);
export const RUN_STATES = Object.freeze([
  "not_executed", "executed", "failed", "aborted", "unknown",
]);
export const ENVIRONMENTS = Object.freeze([
  "staging", "production_like", "production",
]);
export const WORKLOAD_MODELS = Object.freeze([
  "constant", "ramp", "spike", "soak",
]);
// নিরাপত্তা-ঊর্ধ্বসীমা: এর বেশি বোঝার পরিকল্পনাই হয় না; উৎপাদন
// পরিবেশে সীমা আরও কড়া। বাইরের ঠিকানা লক্ষ্য হতেই পারে না —
// লক্ষ্য শুধু নিজের ভাড়াটের সেবার চাবি।
export const SAFETY_CAPS = Object.freeze({
  staging: { maxConcurrency: 5000, maxRps: 20000, maxDurationSeconds: 3600 },
  production_like: { maxConcurrency: 5000, maxRps: 20000, maxDurationSeconds: 3600 },
  production: { maxConcurrency: 500, maxRps: 1000, maxDurationSeconds: 900 },
});

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "executed", "capacity", "capacityProven", "capacityClaim", "metrics",
  "observedConcurrency", "observedRps", "p95Ms", "errorRatePct",
  "requestsTotal", "errorsTotal", "runnerRef", "runRef", "verdict",
  "approvedBy", "createdBy", "requestedBy", "checkedBy", "onBehalfOf",
  "targetUrl", "url", "host", "hostname", "ip", "ipAddress", "address",
  "auditChain", "writesEnabled", "killSwitch", "runnerBound",
  "capacityStillUnknown", "waived", "waiver", "hash", "contentHash"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SERVICE_RE = /^[a-z][a-z0-9-]{2,63}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const PLACEHOLDER_RE = /\b(todo|tbd|placeholder|lorem ipsum|coming soon)\b|পরে লেখা হবে/i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const isNum = (v, min, max) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class LoadTestService {
  // runnerPort: async ({tenantId, planKey, targetService, environment,
  // subjectVersion, workload}) => {executed:true, runRef,
  // subjectVersion, environment, metrics:{observedConcurrency,
  // observedRps, p95Ms, errorRatePct, requestsTotal, errorsTotal}} —
  // আসল বোঝা চালানোর একমাত্র পথ। অসংযুক্ত (null) হলে প্রতিটি চেষ্টা
  // not_executed/runner_unbound, মাপ null, ধারণক্ষমতা unknown।
  constructor({ writesEnabled = true, killSwitch = null,
    runnerPort = null, runnerTimeoutMs = 30000,
    maxPlansPerTenant = 1000, maxRunsPerPlan = 200,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.runnerPort = runnerPort;
    this.runnerTimeoutMs = runnerTimeoutMs;
    this.maxPlansPerTenant = maxPlansPerTenant;
    this.maxRunsPerPlan = maxRunsPerPlan;
    this.maxAuditRows = maxAuditRows;
    this.plans = new Map(); // `${tenantId}\0${planKey}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !LOAD_TEST_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #staff(actor, ...roles) {
    this.#actor(actor);
    if (!this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    const ok = roles.some((r) => STAFF_ROLES.includes(r)
      ? actor.role === r && this.#isStaff(actor)
      : actor.role === r);
    if (!ok) fail("FORBIDDEN", 403);
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("load_test") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  runnerBound() { return typeof this.runnerPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    return value.trim();
  }
  #plan(actor, planKey) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof planKey === "string"
      ? this.plans.get(`${actor.tenantId}\0${planKey}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #definition(body) {
    for (const [f, min] of [["titleBn",3],["titleEn",3],
      ["objectiveBn",10],["objectiveEn",10],["scenarioBn",10],
      ["scenarioEn",10],["successCriteriaBn",10],
      ["successCriteriaEn",10]])
      if (!isText(body[f], min, 1000)) fail("PLAN_INSUFFICIENT", 422);
    const def = {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      objectiveBn: this.#plain(body.objectiveBn, 10, 1000),
      objectiveEn: this.#plain(body.objectiveEn, 10, 1000),
      scenarioBn: this.#plain(body.scenarioBn, 10, 1000),
      scenarioEn: this.#plain(body.scenarioEn, 10, 1000),
      successCriteriaBn: this.#plain(body.successCriteriaBn, 10, 1000),
      successCriteriaEn: this.#plain(body.successCriteriaEn, 10, 1000),
    };
    for (const v of Object.values(def)) {
      if (PLACEHOLDER_RE.test(v)) fail("PLAN_INSUFFICIENT", 422);
      if (SECRET_RE.test(v)) fail("SECRET_IN_PLAN", 422);
    }
    if (!VERSION_RE.test(body.subjectVersion ?? "")) fail("VALIDATION");
    if (!ENVIRONMENTS.includes(body.environment))
      fail("PLAN_INSUFFICIENT", 422);
    if (!WORKLOAD_MODELS.includes(body.workloadModel))
      fail("PLAN_INSUFFICIENT", 422);
    // লক্ষ্য শুধু নিজের সেবার চাবি; ঠিকানা/URL এখানে ঢুকতেই পারে না।
    if (!SERVICE_RE.test(body.targetService ?? ""))
      fail("UNSAFE_PLAN", 422);
    const caps = SAFETY_CAPS[body.environment];
    if (!isInt(body.plannedConcurrency, 1, caps.maxConcurrency)
      || !isInt(body.plannedRps, 1, caps.maxRps)
      || !isInt(body.plannedDurationSeconds, 10, caps.maxDurationSeconds))
      fail("UNSAFE_PLAN", 422);
    const t = body.thresholds;
    if (!t || typeof t !== "object" || Array.isArray(t)
      || Object.keys(t).some((k) => !["maxErrorRatePct", "maxP95Ms",
        "minThroughputRps"].includes(k))
      || !isNum(t.maxErrorRatePct, 0, 50)
      || !isInt(t.maxP95Ms, 1, 60000)
      || !isInt(t.minThroughputRps, 1, body.plannedRps))
      fail("PLAN_INSUFFICIENT", 422);
    // নিরাপত্তা-শর্ত ঐচ্ছিক নয়: নিজের ভাড়াটে, কৃত্রিম তথ্য,
    // অনুমোদন-সূত্র ও থামানোর সীমা ছাড়া পরিকল্পনাই হয় না।
    if (body.ownTenantOnly !== true || body.syntheticDataOnly !== true
      || !REF_RE.test(body.authorizationRef ?? "")
      || MARKUP_RE.test(body.authorizationRef ?? "")
      || SECRET_RE.test(body.authorizationRef ?? "")
      || !isNum(body.abortErrorRatePct, t.maxErrorRatePct, 50))
      fail("UNSAFE_PLAN", 422);
    return { ...def, subjectVersion: body.subjectVersion,
      environment: body.environment, workloadModel: body.workloadModel,
      targetService: body.targetService,
      plannedConcurrency: body.plannedConcurrency,
      plannedRps: body.plannedRps,
      plannedDurationSeconds: body.plannedDurationSeconds,
      thresholds: { maxErrorRatePct: t.maxErrorRatePct,
        maxP95Ms: t.maxP95Ms, minThroughputRps: t.minThroughputRps },
      ownTenantOnly: true, syntheticDataOnly: true,
      authorizationRef: body.authorizationRef,
      abortErrorRatePct: body.abortErrorRatePct };
  }
  // মাপা ফল সীমা পূরণ করে কিনা প্রতিবার চলতি রেকর্ড থেকে হিসাব হয়;
  // সংরক্ষিত "capacity_proven" লেখা নিজে প্রমাণ নয়।
  #runVerdict(rec, run) {
    if (!run || run.status !== "executed" || !run.metrics)
      return { met: false, misses: ["not_executed"] };
    const m = run.metrics, t = rec.thresholds, misses = [];
    if (m.errorRatePct > t.maxErrorRatePct) misses.push("error_rate");
    if (m.p95Ms > t.maxP95Ms) misses.push("p95");
    if (m.observedRps < t.minThroughputRps) misses.push("throughput");
    return { met: misses.length === 0, misses };
  }
  #evaluate(rec) {
    const executed = rec.runs.filter((r) => r.status === "executed"
      && r.subjectVersion === rec.subjectVersion
      && r.environment === rec.environment);
    const qualifying = executed.filter(
      (r) => this.#runVerdict(rec, r).met);
    const latest = rec.runs[rec.runs.length - 1] ?? null;
    const unproven = [];
    if (rec.runs.length === 0) unproven.push({ kind: "never_run" });
    else if (executed.length === 0)
      unproven.push({ kind: latest?.status === "not_executed"
        ? "not_executed" : "no_executed_run",
        reason: latest?.reason ?? null });
    else if (qualifying.length === 0)
      unproven.push({ kind: "thresholds_missed",
        misses: this.#runVerdict(rec,
          executed[executed.length - 1]).misses });
    return { eligible: qualifying.length > 0,
      executedCount: executed.length,
      qualifyingRunId: qualifying.length
        ? qualifying[qualifying.length - 1].runId : null,
      runCount: rec.runs.length, unproven,
      runnerBound: this.runnerBound(),
      // যোগ্য চালানো না থাকলে ধারণক্ষমতা সৎভাবে অজানা।
      capacity: qualifying.length ? "measured" : "unknown" };
  }
  #view(actor, rec) {
    const evaluation = this.#evaluate(rec);
    const requesters = [...new Set(rec.runs.map((r) => r.requestedBy))];
    const proven = rec.status === "capacity_proven"
      && evaluation.eligible;
    // দাবি শুধু মাপা পরিসরে: যে বোঝা, পরিবেশ ও সংস্করণে মাপা
    // হয়েছে তার বাইরে কোনো সম্প্রসারণ নয়।
    let capacityClaim = null;
    if (proven) {
      const run = rec.runs.find(
        (r) => r.runId === evaluation.qualifyingRunId);
      capacityClaim = { runId: run.runId, runRef: run.runRef,
        environment: rec.environment,
        subjectVersion: rec.subjectVersion,
        targetService: rec.targetService,
        measuredConcurrency: run.metrics.observedConcurrency,
        measuredRps: run.metrics.observedRps,
        measuredP95Ms: run.metrics.p95Ms,
        measuredErrorRatePct: run.metrics.errorRatePct,
        scope: "measured_only_no_extrapolation" };
    }
    return {
      planKey: rec.planKey, status: rec.status,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      objectiveBn: rec.objectiveBn, objectiveEn: rec.objectiveEn,
      scenarioBn: rec.scenarioBn, scenarioEn: rec.scenarioEn,
      successCriteriaBn: rec.successCriteriaBn,
      successCriteriaEn: rec.successCriteriaEn,
      subjectVersion: rec.subjectVersion,
      environment: rec.environment, workloadModel: rec.workloadModel,
      targetService: rec.targetService,
      plannedConcurrency: rec.plannedConcurrency,
      plannedRps: rec.plannedRps,
      plannedDurationSeconds: rec.plannedDurationSeconds,
      thresholds: { ...rec.thresholds },
      ownTenantOnly: rec.ownTenantOnly,
      syntheticDataOnly: rec.syntheticDataOnly,
      authorizationRef: rec.authorizationRef,
      abortErrorRatePct: rec.abortErrorRatePct,
      createdBy: rec.createdBy, revision: rec.revision,
      runs: structuredClone(rec.runs),
      checks: structuredClone(rec.checks),
      evaluation, unproven: evaluation.unproven,
      capacityProven: proven, capacityClaim,
      capacity: proven ? "proven_measured_scope" : "unknown",
      capacityStillUnknown: !proven,
      conditional: rec.conditional
        ? structuredClone(rec.conditional) : null,
      approvalRecord: rec.approvalRecord
        ? structuredClone(rec.approvalRecord) : null,
      blockReason: rec.blockReason,
      canApprove: this.#isStaff(actor)
        && ["verifier", "super_admin"].includes(actor.role)
        && evaluation.eligible && !this.#frozen()
        && rec.createdBy !== actor.actorId
        && !requesters.includes(actor.actorId)
        && rec.status !== "capacity_proven"
        && rec.status !== "withdrawn",
      auditChain: false,
    };
  }

  // ---- পরিকল্পনা তৈরি: সংজ্ঞা ও নিরাপত্তা ছাড়া পরিকল্পনা নয় ----
  createPlan(actor, body = {}) {
    this.#role(actor, "tenant_admin", "qa", "super_admin");
    this.#body(body, ["planKey", "titleBn", "titleEn", "objectiveBn",
      "objectiveEn", "scenarioBn", "scenarioEn", "successCriteriaBn",
      "successCriteriaEn", "subjectVersion", "environment",
      "workloadModel", "targetService", "plannedConcurrency",
      "plannedRps", "plannedDurationSeconds", "thresholds",
      "ownTenantOnly", "syntheticDataOnly", "authorizationRef",
      "abortErrorRatePct"]);
    this.#writable();
    if (!KEY_RE.test(body.planKey ?? "")) fail("VALIDATION");
    const def = this.#definition(body);
    const key = `${actor.tenantId}\0${body.planKey}`;
    const existing = this.plans.get(key);
    if (existing) {
      const same = digest(def) === digest({
        titleBn: existing.titleBn, titleEn: existing.titleEn,
        objectiveBn: existing.objectiveBn,
        objectiveEn: existing.objectiveEn,
        scenarioBn: existing.scenarioBn, scenarioEn: existing.scenarioEn,
        successCriteriaBn: existing.successCriteriaBn,
        successCriteriaEn: existing.successCriteriaEn,
        subjectVersion: existing.subjectVersion,
        environment: existing.environment,
        workloadModel: existing.workloadModel,
        targetService: existing.targetService,
        plannedConcurrency: existing.plannedConcurrency,
        plannedRps: existing.plannedRps,
        plannedDurationSeconds: existing.plannedDurationSeconds,
        thresholds: existing.thresholds,
        ownTenantOnly: existing.ownTenantOnly,
        syntheticDataOnly: existing.syntheticDataOnly,
        authorizationRef: existing.authorizationRef,
        abortErrorRatePct: existing.abortErrorRatePct });
      if (!same) fail("PLAN_EXISTS", 409);
      return { ...this.#view(actor, existing), alreadyExists: true };
    }
    const own = [...this.plans.values()]
      .filter((p) => p.tenantId === actor.tenantId).length;
    if (own >= this.maxPlansPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, planKey: body.planKey,
      ...def, status: "planned", createdBy: actor.actorId,
      revision: 1, runs: [], checks: [], approvalRecord: null,
      conditional: null, blockReason: null, runSeq: 0 };
    this.plans.set(key, rec);
    this.#audit(actor, "load_test.plan_created", rec.planKey);
    return { ...this.#view(actor, rec), alreadyExists: false };
  }
  listPlans(actor) {
    this.#actor(actor);
    const plans = [...this.plans.values()]
      .filter((p) => p.tenantId === actor.tenantId)
      .sort((a, b) => a.planKey.localeCompare(b.planKey))
      .map((p) => this.#view(actor, p));
    return { plans, total: plans.length,
      capacityProven: plans.filter((p) => p.capacityProven).length,
      capacityUnknown: plans.filter((p) => !p.capacityProven).length,
      runnerBound: this.runnerBound(), auditChain: false };
  }
  getPlan(actor, planKey) {
    this.#actor(actor);
    return this.#view(actor, this.#plan(actor, planKey));
  }
  unprovenReport(actor, planKey) {
    this.#actor(actor);
    const rec = this.#plan(actor, planKey);
    const view = this.#view(actor, rec);
    return { planKey: rec.planKey, status: rec.status,
      unproven: view.unproven, unprovenCount: view.unproven.length,
      capacity: view.capacity, capacityProven: view.capacityProven,
      capacityStillUnknown: view.capacityStillUnknown,
      runnerBound: this.runnerBound(), auditChain: false };
  }
  // প্রকাশ/ধারণক্ষমতা-দাবির সংযোগবিন্দু: অনুমোদন ও চলতি মূল্যায়ন
  // দুটোই না হলে দাবি আটকায়। যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
  capacityCheck(actor, planKey) {
    this.#actor(actor);
    const rec = this.#plan(actor, planKey);
    const view = this.#view(actor, rec);
    return { planKey: rec.planKey, status: rec.status,
      capacityProven: view.capacityProven,
      capacity: view.capacity, capacityClaim: view.capacityClaim,
      reasons: view.capacityProven ? []
        : view.unproven.map((u) => u.kind),
      runnerBound: this.runnerBound(), auditChain: false };
  }

  // ---- চালানো: পোর্ট অসংযুক্ত মানেই not_executed, সংখ্যা নয় ----
  async #runViaPort(rec) {
    if (!this.runnerBound())
      return { status: "not_executed", reason: "runner_unbound",
        runRef: null, metrics: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.runnerPort({
          tenantId: rec.tenantId, planKey: rec.planKey,
          targetService: rec.targetService,
          environment: rec.environment,
          subjectVersion: rec.subjectVersion,
          workload: { model: rec.workloadModel,
            plannedConcurrency: rec.plannedConcurrency,
            plannedRps: rec.plannedRps,
            plannedDurationSeconds: rec.plannedDurationSeconds,
            abortErrorRatePct: rec.abortErrorRatePct } })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.runnerTimeoutMs);
        }),
      ]);
      if (!result || typeof result !== "object")
        return { status: "unknown", reason: "runner_mismatch",
          runRef: null, metrics: null };
      if (result.aborted === true)
        return { status: "aborted",
          reason: "runner_aborted", runRef:
            REF_RE.test(result.runRef ?? "") ? result.runRef : null,
          metrics: null };
      if (result.executed !== true)
        return { status: "not_executed", reason: "runner_declined",
          runRef: null, metrics: null };
      const m = result.metrics;
      const metricsOk = m && typeof m === "object"
        && isInt(m.observedConcurrency, 1, rec.plannedConcurrency)
        && isInt(m.observedRps, 1, rec.plannedRps)
        && isInt(m.p95Ms, 0, 600000)
        && isNum(m.errorRatePct, 0, 100)
        && isInt(m.requestsTotal, 1, 100000000)
        && isInt(m.errorsTotal, 0, m.requestsTotal)
        && Math.abs((m.errorsTotal / m.requestsTotal) * 100
          - m.errorRatePct) <= 0.5;
      if (!REF_RE.test(result.runRef ?? "")
        || result.subjectVersion !== rec.subjectVersion
        || result.environment !== rec.environment || !metricsOk)
        return { status: "unknown", reason: "runner_mismatch",
          runRef: null, metrics: null };
      return { status: "executed", reason: "runner_executed",
        runRef: result.runRef.slice(0, 255),
        metrics: { observedConcurrency: m.observedConcurrency,
          observedRps: m.observedRps, p95Ms: m.p95Ms,
          errorRatePct: m.errorRatePct,
          requestsTotal: m.requestsTotal,
          errorsTotal: m.errorsTotal } };
    } catch {
      // চালক ব্যর্থ/সময়-পেরোনো: ফল অজানা, সফল বা সংখ্যা কোনোটাই নয়।
      return { status: "unknown", reason: "runner_failed",
        runRef: null, metrics: null };
    } finally { clearTimeout(timer); }
  }
  async requestRun(actor, planKey, body = {}) {
    this.#role(actor, "tenant_admin", "qa", "super_admin");
    this.#body(body, ["idempotencyKey"]);
    this.#writable();
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    const rec = this.#plan(actor, planKey);
    if (rec.status === "withdrawn" || rec.status === "capacity_proven")
      fail("INVALID_STATE", 409);
    // একই চাবিতে দ্বিতীয়বার বোঝা চালানো হয় না; আগের রেকর্ডই ফেরে।
    const prior = rec.runs.find(
      (r) => r.idempotencyKey === body.idempotencyKey);
    if (prior)
      return { plan: this.#view(actor, rec),
        run: structuredClone(prior), alreadyRun: true };
    if (rec.runs.length >= this.maxRunsPerPlan)
      fail("LIMIT_REACHED", 409);
    const outcome = await this.#runViaPort(rec);
    const run = { runId: `run-${++rec.runSeq}`,
      idempotencyKey: body.idempotencyKey,
      status: outcome.status, reason: outcome.reason,
      runRef: outcome.runRef, metrics: outcome.metrics,
      subjectVersion: rec.subjectVersion,
      environment: rec.environment, requestedBy: actor.actorId,
      verdict: null };
    if (run.status === "executed") {
      const verdict = this.#runVerdict(rec, run);
      run.verdict = verdict.met ? "thresholds_met" : "thresholds_missed";
      run.misses = verdict.misses;
      if (!verdict.met) {
        rec.status = "blocked"; rec.conditional = null;
        rec.blockReason = "thresholds_missed";
      } else if (rec.status === "blocked"
        || rec.status === "conditionally_accepted") {
        rec.status = "planned"; rec.conditional = null;
        rec.blockReason = null;
      }
    }
    rec.runs.push(run);
    rec.revision++;
    this.#audit(actor, `load_test.run_${run.status}`,
      `${rec.planKey}/${run.runId}`,
      run.status === "executed" ? "ok" : "unknown");
    return { plan: this.#view(actor, rec),
      run: structuredClone(run), alreadyRun: false };
  }
  listRuns(actor, planKey) {
    this.#actor(actor);
    const rec = this.#plan(actor, planKey);
    return { planKey: rec.planKey,
      runs: structuredClone(rec.runs), total: rec.runs.length,
      executed: rec.runs.filter((r) => r.status === "executed").length,
      notExecuted: rec.runs
        .filter((r) => r.status === "not_executed").length,
      unknown: rec.runs.filter((r) => r.status === "unknown").length,
      runnerBound: this.runnerBound(), auditChain: false };
  }

  // ---- যাচাই, অনুমোদন, আটকানো ----
  checkPlan(actor, planKey, body = {}) {
    this.#staff(actor, "qa", "verifier", "super_admin");
    this.#body(body, []);
    const rec = this.#plan(actor, planKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const evaluation = this.#evaluate(rec);
    const check = { seq: rec.checks.length + 1,
      checkedBy: actor.actorId, eligible: evaluation.eligible,
      executedCount: evaluation.executedCount,
      unprovenCount: evaluation.unproven.length,
      capacity: evaluation.capacity };
    rec.checks.push(check);
    // যাচাই নিজে অনুমোদন নয়; অযোগ্য হলে পরিকল্পনা সৎভাবে blocked।
    if (!evaluation.eligible && rec.status !== "capacity_proven")
      rec.status = "blocked";
    if (evaluation.eligible && rec.status === "blocked") {
      rec.status = "planned"; rec.blockReason = null;
    }
    rec.revision++;
    this.#audit(actor, evaluation.eligible
      ? "load_test.check_eligible" : "load_test.check_blocked",
      rec.planKey, evaluation.eligible ? "ok" : "blocked");
    return { plan: this.#view(actor, rec), check: { ...check } };
  }
  #fourEyes(actor, rec) {
    if (rec.createdBy === actor.actorId
      || rec.runs.some((r) => r.requestedBy === actor.actorId))
      fail("SELF_APPROVAL", 403);
  }
  approveCapacity(actor, planKey, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#plan(actor, planKey);
    if (rec.status === "capacity_proven"
      && this.#evaluate(rec).eligible)
      return { ...this.#view(actor, rec), alreadyApproved: true };
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    this.#fourEyes(actor, rec);
    // অনুমোদনের মুহূর্তে আবার মূল্যায়ন: আগের যাচাইয়ে ভরসা নয়।
    const evaluation = this.#evaluate(rec);
    if (!evaluation.eligible) {
      rec.status = "blocked"; rec.revision++;
      this.#audit(actor, "load_test.approve_blocked", rec.planKey,
        "blocked");
      fail("CAPACITY_UNPROVEN", 422, { unproven: evaluation.unproven });
    }
    rec.status = "capacity_proven"; rec.conditional = null;
    rec.blockReason = null;
    rec.approvalRecord = { approvedBy: actor.actorId,
      qualifyingRunId: evaluation.qualifyingRunId,
      subjectVersion: rec.subjectVersion,
      environment: rec.environment,
      scope: "measured_only_no_extrapolation" };
    rec.revision++;
    this.#audit(actor, "load_test.capacity_approved", rec.planKey);
    return { ...this.#view(actor, rec), alreadyApproved: false };
  }
  // জরুরি শর্তসাপেক্ষ গ্রহণ: সৎ নথি, ধারণক্ষমতা তবু অজানা, দাবি নয়।
  conditionalAccept(actor, planKey, body = {}) {
    this.#staff(actor, "super_admin");
    this.#body(body, ["reason"]);
    this.#writable();
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#plan(actor, planKey);
    if (rec.status === "withdrawn" || rec.status === "capacity_proven")
      fail("INVALID_STATE", 409);
    this.#fourEyes(actor, rec);
    const evaluation = this.#evaluate(rec);
    if (evaluation.eligible) fail("INVALID_STATE", 409);
    rec.status = "conditionally_accepted";
    rec.conditional = { decidedBy: actor.actorId,
      reason: body.reason.trim(),
      unproven: structuredClone(evaluation.unproven),
      capacityStillUnknown: true, capacityProven: false };
    rec.revision++;
    this.#audit(actor, "load_test.conditionally_accepted", rec.planKey);
    return this.#view(actor, rec);
  }
  // আটকানো/প্রত্যাহার/কড়া করা বন্ধ অবস্থাতেও চলে; শিথিলের পথই নেই।
  blockPlan(actor, planKey, body = {}) {
    this.#staff(actor, "qa", "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#plan(actor, planKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.conditional = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "load_test.blocked", rec.planKey);
    return this.#view(actor, rec);
  }
  revokeApproval(actor, planKey, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#plan(actor, planKey);
    if (rec.status !== "capacity_proven"
      && rec.status !== "conditionally_accepted")
      fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.conditional = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "load_test.approval_revoked", rec.planKey);
    return this.#view(actor, rec);
  }
  withdrawPlan(actor, planKey, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#plan(actor, planKey);
    const allowed = this.#isStaff(actor)
      || (actor.role === "tenant_admin"
        && rec.createdBy === actor.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
    if (rec.status === "withdrawn")
      return { ...this.#view(actor, rec), alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.conditional = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "load_test.withdrawn", rec.planKey);
    return { ...this.#view(actor, rec), alreadyWithdrawn: false };
  }
  // কড়া করা: সীমা শুধু কঠোর হয়, কখনো শিথিল নয়। প্রমাণিত
  // পরিকল্পনা কড়া হলে আবার মূল্যায়নে পড়ে blocked হতে পারে।
  tightenPlan(actor, planKey, body = {}) {
    this.#staff(actor, "qa", "verifier", "super_admin");
    this.#body(body, ["thresholds", "expectedRevision"]);
    const rec = this.#plan(actor, planKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const t = body.thresholds;
    if (!t || typeof t !== "object" || Array.isArray(t)
      || Object.keys(t).length === 0
      || Object.keys(t).some((k) => !["maxErrorRatePct", "maxP95Ms",
        "minThroughputRps"].includes(k)))
      fail("VALIDATION");
    const next = { ...rec.thresholds };
    if (t.maxErrorRatePct !== undefined) {
      if (!isNum(t.maxErrorRatePct, 0, rec.thresholds.maxErrorRatePct))
        fail("VALIDATION");
      next.maxErrorRatePct = t.maxErrorRatePct;
    }
    if (t.maxP95Ms !== undefined) {
      if (!isInt(t.maxP95Ms, 1, rec.thresholds.maxP95Ms))
        fail("VALIDATION");
      next.maxP95Ms = t.maxP95Ms;
    }
    if (t.minThroughputRps !== undefined) {
      if (!isInt(t.minThroughputRps,
        rec.thresholds.minThroughputRps, rec.plannedRps))
        fail("VALIDATION");
      next.minThroughputRps = t.minThroughputRps;
    }
    if (digest(next) === digest(rec.thresholds))
      return { ...this.#view(actor, rec), alreadyTight: true };
    rec.thresholds = next;
    if (rec.status === "capacity_proven"
      && !this.#evaluate(rec).eligible) {
      rec.status = "blocked"; rec.blockReason = "thresholds_tightened";
    }
    if (rec.status === "conditionally_accepted") {
      rec.status = "blocked"; rec.conditional = null;
      rec.blockReason = "thresholds_tightened";
    }
    rec.revision++;
    this.#audit(actor, "load_test.tightened", rec.planKey);
    return { ...this.#view(actor, rec), alreadyTight: false };
  }

  screenData(actor, planKey = null) {
    this.#actor(actor);
    const list = this.listPlans(actor);
    const plan = planKey ? this.getPlan(actor, planKey)
      : (list.plans[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), plans: list.plans, plan,
      writesFrozen: this.#frozen(), runnerBound: this.runnerBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "super_admin");
    const own = [...this.plans.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of PLAN_STATES) byStatus[s] = 0;
    for (const p of own) byStatus[p.status]++;
    const runs = own.flatMap((p) => p.runs);
    return { plans: own.length, byStatus,
      capacityProven: own.filter((p) => p.status === "capacity_proven"
        && this.#evaluate(p).eligible).length,
      capacityUnknown: own.filter((p) => !(p.status === "capacity_proven"
        && this.#evaluate(p).eligible)).length,
      runs: runs.length,
      executedRuns: runs.filter((r) => r.status === "executed").length,
      notExecutedRuns: runs
        .filter((r) => r.status === "not_executed").length,
      unknownRuns: runs.filter((r) => r.status === "unknown").length,
      runnerBound: this.runnerBound(), writesFrozen: this.#frozen(),
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
