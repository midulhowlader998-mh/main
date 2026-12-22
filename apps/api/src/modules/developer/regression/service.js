// ধাপ ৭৩৬–৭৪০ রিগ্রেশন সেবা-স্তর। আগে ঠিক করা ত্রুটি ও আগে কাজ
// করা প্রবাহ নতুন পরিবর্তনে আবার ভাঙলে ধরা পড়বে: দল (মূল/বিস্তৃত/
// প্রকাশ-পূর্ব), ত্রুটি-থেকে-ক্ষেত্র সংযোগ, ভিত্তিরেখার সঙ্গে তুলনা,
// ব্যর্থতার শ্রেণিবিন্যাস (triage) ও প্রকাশ-দরজা।
//
// নিরাপত্তা-ভিত্তি:
// - রানার পোর্ট অসংযুক্ত থাকলে ফল বানানো হয় না: চালনার রেকর্ড
//   not_run, গণনা শূন্য-আসল, দরজা বন্ধ। রানার নীরব/বিকৃত/অসম্পূর্ণ
//   হলেও পাস নয়। গণনা শুধু আসল রেকর্ড থেকে; বাইরে থেকে পাঠানো
//   গণনা/রায়/দরজা-অবস্থা নিষিদ্ধ ক্ষেত্র।
// - দরজা fail-closed: দল/ভিত্তিরেখা/চালনা না থাকলে, নতুন ব্যর্থতা,
//   হারানো ক্ষেত্র, বাদ-পড়া গুরুতর ক্ষেত্র, দল বদলে গেলে — বন্ধ।
//   শ্রেণিবিন্যাস কখনো দরজা খোলে না; শুধু নতুন পাস-চালনা খোলে।
// - ভিত্তিরেখা শুধু সম্পূর্ণ পাস ও হালনাগাদ সংস্করণের চালনা থেকে;
//   ব্যর্থ চালনাকে ভিত্তিরেখা বানিয়ে ব্যর্থতা লুকানো যায় না।
// - লেখা বন্ধ থাকলে ৫০৩: রেকর্ড ছাড়া প্রকাশ নয়।
import { createHash, randomBytes } from "node:crypto";
import { fail, gateMessages, tierMessages, verdictMessages,
  triageMessages, severityMessages } from "./errors.js";

export const REGRESSION_ROLES = Object.freeze(
  ["developer", "qa_reviewer", "super_admin"]);
export const SUITE_TIERS = Object.freeze(["core", "extended", "pre_release"]);
export const CASE_SEVERITIES = Object.freeze(["critical", "high", "normal"]);
export const RESULT_STATUSES = Object.freeze(["passed", "failed", "skipped"]);
export const RUN_VERDICTS = Object.freeze(
  ["passed", "failed", "not_run", "runner_error", "incomplete"]);
export const TRIAGE_CLASSES = Object.freeze(
  ["product_defect", "test_defect", "flaky", "environment",
    "expected_change"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "developerId", "verdict", "status", "canRelease", "releaseGate",
  "gate", "counts", "passed", "failed", "skipped", "total", "results",
  "runnerBound", "baselineRunId", "revision", "isAdmin", "superAdmin",
  "reviewerId", "comparison", "newFailures"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hashText = (t) => createHash("sha256").update(t).digest("hex");

const SECRET_RES = [
  /main_(?:ai|sdk)_[A-Za-z0-9_-]{8,}/g, /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g, /\bAKIA[A-Z0-9]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
  /(?:api[-_ ]?key|password|passwd|secret|token|পাসওয়ার্ড)\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
];
export function redactSecrets(text) {
  let out = String(text);
  for (const re of SECRET_RES) { re.lastIndex = 0; out = out.replace(re, "[গোপন ছাঁটা]"); }
  return out;
}
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t) ? t : null;
};
function assertNoDangerousKeys(value, depth = 0) {
  if (depth > 8) fail("VALIDATION");
  if (Array.isArray(value)) {
    for (const v of value) assertNoDangerousKeys(v, depth + 1);
    return;
  }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD");
      assertNoDangerousKeys(v, depth + 1);
    }
  }
}

export class RegressionService {
  // runner পোর্ট: { run({suiteId, subjectId, version, tier,
  //   cases:[{caseId, severity, defectRef}]})
  //   -> { results: [{caseId, status, durationMs?}] } }
  // অসংযুক্ত (null) থাকলে কোনো ফল তৈরি হয় না — সৎ not_run।
  constructor({ now = () => Date.now(), writesEnabled = true,
    runner = null, runnerTimeoutMs = 60000,
    rateLimit = { limit: 60, windowSec: 60 },
    maxCasesPerSuite = 2000, maxSuiteRows = 5000, maxRunRows = 5000,
    maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.runner = runner; this.runnerTimeoutMs = runnerTimeoutMs;
    this.rateLimit = rateLimit; this.maxCasesPerSuite = maxCasesPerSuite;
    this.maxSuiteRows = maxSuiteRows; this.maxRunRows = maxRunRows;
    this.maxAuditRows = maxAuditRows;
    this.suites = []; this.suitesDropped = 0;
    this.runs = []; this.runsDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.hits = new Map(); this.idempotency = new Map(); this.seq = 0;
  }
  get runnerBound() {
    return Boolean(this.runner && typeof this.runner.run === "function");
  }
  get runnerMode() { return this.runnerBound ? "runner_bound" : "no_runner"; }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !REGRESSION_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body) {
    if (!isObj(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    assertNoDangerousKeys(body);
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #log(list, cap, droppedKey, row) {
    list.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(), ...row });
    if (list.length > cap) { list.splice(0, list.length - cap); this[droppedKey] += 1; }
    return list.at(-1);
  }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId, actorId, action, targetId, outcome });
  }
  #rateCheck(a, action) {
    const key = `${a.tenantId}\0${a.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      const retryAfterSec = Math.max(1, Math.ceil(
        (hits[0] + this.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.hits.set(key, hits);
      this.#audit(a.tenantId, a.actorId, action, null, "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }
  #idem(a, body, fingerprint) {
    const key = body.idempotencyKey;
    if (key == null) return null;
    if (typeof key !== "string" || !ID_RE.test(key)) fail("VALIDATION");
    const mapKey = `${a.tenantId}\0${a.actorId}\0${key}`;
    const prior = this.idempotency.get(mapKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT", 409);
      return prior.resultId;
    }
    return { mapKey, fingerprint };
  }
  #idemStore(token, resultId) {
    if (token && typeof token === "object")
      this.idempotency.set(token.mapKey,
        { fingerprint: token.fingerprint, resultId });
  }
  #visibleSuite(a, suiteId) {
    const s = this.suites.find((x) => x.id === suiteId
      && x.tenantId === a.tenantId
      && (a.role !== "developer" || x.actorId === a.actorId));
    if (!s) fail("NOT_FOUND", 404);
    return s;
  }
  #visibleRun(a, runId) {
    const r = this.runs.find((x) => x.id === runId
      && x.tenantId === a.tenantId
      && (a.role !== "developer" || x.actorId === a.actorId));
    if (!r) fail("NOT_FOUND", 404);
    return r;
  }
  #counts(run) {
    const c = { passed: 0, failed: 0, skipped: 0, total: run.results.length };
    for (const r of run.results) if (r.status in c) c[r.status] += 1;
    return c;
  }
  #publicSuite(s) {
    const defectLinked = s.cases.filter((c) => c.defectRef).length;
    return { suiteId: s.id, subjectId: s.subjectId, version: s.version,
      tier: s.tier, tierLabel: tierMessages(s.tier),
      titleBn: s.titleBn, titleEn: s.titleEn, revision: s.revision,
      caseCount: s.cases.length, defectLinkedCases: defectLinked,
      baselineRunId: s.baselineRunId, actorId: s.actorId, at: s.at,
      cases: s.cases.map((c) => ({ caseId: c.caseId,
        titleBn: c.titleBn, titleEn: c.titleEn, severity: c.severity,
        severityLabel: severityMessages(c.severity),
        defectRef: c.defectRef })) };
  }
  #publicRun(r) {
    return { runId: r.id, suiteId: r.suiteId, subjectId: r.subjectId,
      version: r.version, tier: r.tier, revision: r.revision,
      verdict: r.verdict, verdictLabel: verdictMessages(r.verdict),
      runnerBound: r.runnerBound,
      runnerMode: r.runnerBound ? "runner_bound" : "no_runner",
      counts: this.#counts(r), caseCount: r.caseIds.length,
      comparison: r.comparison, actorId: r.actorId, at: r.at,
      results: r.results.map((x) => ({ caseId: x.caseId,
        status: x.status, durationMs: x.durationMs,
        triage: x.triage, triageLabel: triageMessages(x.triage),
        triageNote: x.triageNote, triagedBy: x.triagedBy })) };
  }

  // ---- দল ও ক্ষেত্র ----
  createSuite(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role === "qa_reviewer") fail("FORBIDDEN", 403);
    if (!ID_RE.test(body.subjectId ?? "")
      || !VERSION_RE.test(body.version ?? "")
      || !SUITE_TIERS.includes(body.tier)) fail("VALIDATION");
    const titleBn = cleanText(body.titleBn, 200);
    const titleEn = cleanText(body.titleEn, 200);
    if (!titleBn || !titleEn) fail("VALIDATION");
    const fp = hashText(JSON.stringify(
      [body.subjectId, body.version, body.tier, titleBn, titleEn]));
    const token = this.#idem(a, body, fp);
    if (typeof token === "string") {
      const prior = this.suites.find((s) => s.id === token);
      if (prior) return { ...this.#publicSuite(prior), duplicate: true };
    }
    this.#rateCheck(a, "suite.create");
    if (this.suites.some((s) => s.tenantId === a.tenantId
      && s.subjectId === body.subjectId && s.version === body.version
      && s.tier === body.tier)) fail("SUITE_EXISTS", 409);
    const suite = this.#log(this.suites, this.maxSuiteRows, "suitesDropped", {
      id: "suite_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, actorId: a.actorId,
      subjectId: body.subjectId, version: body.version, tier: body.tier,
      titleBn: redactSecrets(titleBn), titleEn: redactSecrets(titleEn),
      revision: 1, cases: [], baselineRunId: null });
    this.#idemStore(token, suite.id);
    this.#audit(a.tenantId, a.actorId, "suite.create", suite.id, body.tier);
    return { ...this.#publicSuite(suite), duplicate: false };
  }
  addCase(actor, suiteId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role === "qa_reviewer") fail("FORBIDDEN", 403);
    const s = this.#visibleSuite(a, suiteId);
    if (!ID_RE.test(body.caseId ?? "")
      || !CASE_SEVERITIES.includes(body.severity ?? "normal"))
      fail("VALIDATION");
    const titleBn = cleanText(body.titleBn, 300);
    const titleEn = cleanText(body.titleEn, 300);
    if (!titleBn || !titleEn) fail("VALIDATION");
    const defectRef = body.defectRef == null ? null : body.defectRef;
    if (defectRef != null && !ID_RE.test(defectRef)) fail("VALIDATION");
    if (s.cases.some((c) => c.caseId === body.caseId))
      fail("CASE_EXISTS", 409);
    if (s.cases.length >= this.maxCasesPerSuite) fail("VALIDATION");
    s.cases.push({ caseId: body.caseId,
      titleBn: redactSecrets(titleBn), titleEn: redactSecrets(titleEn),
      severity: body.severity ?? "normal", defectRef });
    s.revision += 1;
    this.#audit(a.tenantId, a.actorId, "suite.case.add", s.id, body.caseId);
    return this.#publicSuite(s);
  }
  removeCase(actor, suiteId, caseId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role === "qa_reviewer") fail("FORBIDDEN", 403);
    const s = this.#visibleSuite(a, suiteId);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const idx = s.cases.findIndex((c) => c.caseId === caseId);
    if (idx < 0) fail("NOT_FOUND", 404);
    s.cases.splice(idx, 1); s.revision += 1;
    this.#audit(a.tenantId, a.actorId, "suite.case.remove", s.id,
      `${caseId}:${redactSecrets(reason).slice(0, 200)}`);
    return this.#publicSuite(s);
  }
  listSuites(actor, { tier = null, subjectId = null } = {}) {
    const a = this.#actor(actor);
    if (tier != null && !SUITE_TIERS.includes(tier)) fail("VALIDATION");
    if (subjectId != null && !ID_RE.test(subjectId)) fail("VALIDATION");
    const rows = this.suites.filter((s) => s.tenantId === a.tenantId
      && (a.role !== "developer" || s.actorId === a.actorId)
      && (tier == null || s.tier === tier)
      && (subjectId == null || s.subjectId === subjectId));
    return { suites: rows.map((s) => this.#publicSuite(s)),
      total: rows.length, dropped: this.suitesDropped,
      runnerBound: this.runnerBound, runnerMode: this.runnerMode };
  }
  suiteDetail(actor, suiteId) {
    const a = this.#actor(actor);
    return this.#publicSuite(this.#visibleSuite(a, suiteId));
  }
  // ত্রুটি-থেকে-ক্ষেত্র সংযোগের আসল গণনা।
  defectCoverage(actor, suiteId) {
    const a = this.#actor(actor);
    const s = this.#visibleSuite(a, suiteId);
    const linked = s.cases.filter((c) => c.defectRef);
    return { suiteId: s.id, caseCount: s.cases.length,
      defectLinkedCases: linked.length,
      unlinkedCases: s.cases.length - linked.length,
      links: linked.map((c) => ({ caseId: c.caseId,
        defectRef: c.defectRef, severity: c.severity })) };
  }

  // ---- ভিত্তিরেখার সঙ্গে তুলনা (আসল রেকর্ড থেকে) ----
  #compare(suite, run) {
    const base = suite.baselineRunId
      ? this.runs.find((r) => r.id === suite.baselineRunId) : null;
    if (!base) return null;
    const baseMap = new Map(base.results.map((r) => [r.caseId, r.status]));
    const runMap = new Map(run.results.map((r) => [r.caseId, r.status]));
    const newFailures = [], fixed = [], stillFailing = [],
      missingCases = [], newCases = [];
    for (const [caseId, st] of runMap) {
      const b = baseMap.get(caseId);
      if (b === undefined) { newCases.push(caseId); continue; }
      if (st === "failed" && b !== "failed") newFailures.push(caseId);
      else if (st === "passed" && b === "failed") fixed.push(caseId);
      else if (st === "failed" && b === "failed") stillFailing.push(caseId);
    }
    for (const caseId of baseMap.keys())
      if (!runMap.has(caseId)) missingCases.push(caseId);
    // অস্থির: এই দলের চালনাগুলোতে একই ক্ষেত্র পাস ও ব্যর্থ দুটোই।
    const seen = new Map();
    for (const r of this.runs.filter((x) => x.suiteId === suite.id))
      for (const x of r.results) {
        if (!seen.has(x.caseId)) seen.set(x.caseId, new Set());
        seen.get(x.caseId).add(x.status);
      }
    for (const x of run.results) {
      if (!seen.has(x.caseId)) seen.set(x.caseId, new Set());
      seen.get(x.caseId).add(x.status);
    }
    const flakyCases = [...seen.entries()]
      .filter(([, v]) => v.has("passed") && v.has("failed"))
      .map(([k]) => k);
    return { baselineRunId: base.id, newFailures, fixed, stillFailing,
      missingCases, newCases, flakyCases,
      counts: { newFailures: newFailures.length, fixed: fixed.length,
        stillFailing: stillFailing.length,
        missingCases: missingCases.length, newCases: newCases.length,
        flakyCases: flakyCases.length } };
  }

  // ---- চালনা ----
  async runSuite(actor, suiteId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role === "qa_reviewer") fail("FORBIDDEN", 403);
    const s = this.#visibleSuite(a, suiteId);
    if (s.cases.length === 0) fail("SUITE_EMPTY", 409);
    const fp = hashText(JSON.stringify([suiteId, s.revision]));
    const token = this.#idem(a, body, fp);
    if (typeof token === "string") {
      const prior = this.runs.find((r) => r.id === token);
      if (prior) return { ...this.#publicRun(prior), duplicate: true };
    }
    this.#rateCheck(a, "suite.run");
    const caseIds = s.cases.map((c) => c.caseId);
    let verdict, results = [];
    if (!this.runnerBound) {
      verdict = "not_run";
    } else {
      let out = null;
      try {
        out = await Promise.race([
          this.runner.run({ suiteId: s.id, subjectId: s.subjectId,
            version: s.version, tier: s.tier,
            cases: s.cases.map((c) => ({ caseId: c.caseId,
              severity: c.severity, defectRef: c.defectRef })) }),
          new Promise((_, reject) => {
            const t = setTimeout(
              () => reject(new Error("timeout")), this.runnerTimeoutMs);
            t.unref?.();
          }),
        ]);
      } catch { out = null; }
      const parsed = this.#parseResults(s, out);
      verdict = parsed.verdict; results = parsed.results;
    }
    const run = { id: "run_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, actorId: a.actorId, suiteId: s.id,
      subjectId: s.subjectId, version: s.version, tier: s.tier,
      revision: s.revision, caseIds, verdict,
      runnerBound: this.runnerBound, results, comparison: null };
    run.comparison = this.#compare(s, run);
    this.#log(this.runs, this.maxRunRows, "runsDropped", run);
    const stored = this.runs.at(-1);
    this.#idemStore(token, stored.id);
    this.#audit(a.tenantId, a.actorId, "suite.run", stored.id, verdict);
    return { ...this.#publicRun(stored), duplicate: false };
  }
  #parseResults(suite, out) {
    if (!isObj(out) || !Array.isArray(out.results))
      return { verdict: "runner_error", results: [] };
    const known = new Map(suite.cases.map((c) => [c.caseId, c]));
    const seen = new Set(); const results = [];
    for (const r of out.results) {
      if (!isObj(r) || !known.has(r.caseId) || seen.has(r.caseId)
        || !RESULT_STATUSES.includes(r.status))
        return { verdict: "runner_error", results: [] };
      seen.add(r.caseId);
      const durationMs = Number.isInteger(r.durationMs) && r.durationMs >= 0
        ? r.durationMs : null;
      results.push({ caseId: r.caseId, status: r.status, durationMs,
        triage: r.status === "failed" ? "untriaged" : null,
        triageNote: null, triagedBy: null });
    }
    if (results.length !== suite.cases.length)
      return { verdict: "incomplete", results };
    const failed = results.some((r) => r.status === "failed");
    const skippedCritical = results.some((r) => r.status === "skipped"
      && known.get(r.caseId).severity === "critical");
    const skippedAny = results.some((r) => r.status === "skipped");
    const verdict = failed || skippedCritical
      || (suite.tier === "pre_release" && skippedAny) ? "failed" : "passed";
    return { verdict, results };
  }
  listRuns(actor, { suiteId = null, verdict = null } = {}) {
    const a = this.#actor(actor);
    if (verdict != null && !RUN_VERDICTS.includes(verdict)) fail("VALIDATION");
    if (suiteId != null && !ID_RE.test(suiteId)) fail("VALIDATION");
    const rows = this.runs.filter((r) => r.tenantId === a.tenantId
      && (a.role !== "developer" || r.actorId === a.actorId)
      && (suiteId == null || r.suiteId === suiteId)
      && (verdict == null || r.verdict === verdict));
    return { runs: rows.map((r) => this.#publicRun(r)),
      total: rows.length, dropped: this.runsDropped,
      runnerBound: this.runnerBound, runnerMode: this.runnerMode };
  }
  runDetail(actor, runId) {
    const a = this.#actor(actor);
    return this.#publicRun(this.#visibleRun(a, runId));
  }

  // ---- ভিত্তিরেখা: শুধু পাস ও হালনাগাদ চালনা ----
  setBaseline(actor, suiteId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role === "developer") fail("FORBIDDEN", 403);
    const s = this.#visibleSuite(a, suiteId);
    if (!ID_RE.test(body.runId ?? "")) fail("VALIDATION");
    const run = this.runs.find((r) => r.id === body.runId
      && r.tenantId === a.tenantId && r.suiteId === s.id);
    if (!run) fail("NOT_FOUND", 404);
    if (run.verdict !== "passed" || !run.runnerBound
      || run.revision !== s.revision
      || run.results.length !== s.cases.length)
      fail("BASELINE_NOT_ALLOWED", 409);
    s.baselineRunId = run.id;
    this.#audit(a.tenantId, a.actorId, "suite.baseline", s.id, run.id);
    return this.#publicSuite(s);
  }

  // ---- ব্যর্থতার শ্রেণিবিন্যাস: দরজা খোলে না ----
  triageFailure(actor, runId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const run = this.#visibleRun(a, runId);
    if (!ID_RE.test(body.caseId ?? "")
      || !TRIAGE_CLASSES.includes(body.classification)) fail("VALIDATION");
    const note = body.note == null ? null : cleanText(body.note, 500);
    if (body.note != null && !note) fail("VALIDATION");
    const result = run.results.find((r) => r.caseId === body.caseId);
    if (!result) fail("NOT_FOUND", 404);
    if (result.status !== "failed") fail("TRIAGE_NOT_ALLOWED", 409);
    result.triage = body.classification;
    result.triageNote = note ? redactSecrets(note).slice(0, 500) : null;
    result.triagedBy = a.actorId;
    this.#audit(a.tenantId, a.actorId, "run.triage", run.id,
      `${body.caseId}:${body.classification}`);
    return this.#publicRun(run);
  }

  // ---- প্রকাশ-দরজা: fail-closed ----
  releaseGate(actor, subjectId, version) {
    const a = this.#actor(actor);
    if (!ID_RE.test(subjectId ?? "") || !VERSION_RE.test(version ?? ""))
      fail("VALIDATION");
    const suite = this.suites.find((s) => s.tenantId === a.tenantId
      && s.subjectId === subjectId && s.version === version
      && s.tier === "pre_release"
      && (a.role !== "developer" || s.actorId === a.actorId));
    const gate = (reason, extra = {}) => ({
      subjectId, version, canRelease: reason === "passed", reason,
      messages: gateMessages(reason),
      suiteId: suite?.id ?? null,
      baselineRunId: suite?.baselineRunId ?? null,
      runnerBound: this.runnerBound, runnerMode: this.runnerMode,
      ...extra });
    if (!suite) return gate("no_suite", { runId: null, counts: null });
    if (!suite.baselineRunId) return gate("no_baseline",
      { runId: null, counts: null });
    const runs = this.runs.filter((r) => r.suiteId === suite.id);
    const latest = runs.at(-1) ?? null;
    if (!latest) return gate("no_run", { runId: null, counts: null });
    const extra = { runId: latest.id, verdict: latest.verdict,
      counts: this.#counts(latest), comparison: latest.comparison };
    if (latest.verdict === "not_run" || !latest.runnerBound)
      return gate("runner_unbound", extra);
    if (latest.verdict === "runner_error") return gate("runner_error", extra);
    if (latest.verdict === "incomplete"
      || latest.results.length !== latest.caseIds.length)
      return gate("incomplete", extra);
    if (latest.revision !== suite.revision) return gate("stale_suite", extra);
    const sev = new Map(suite.cases.map((c) => [c.caseId, c.severity]));
    if (latest.results.some((r) => r.status === "skipped"
      && sev.get(r.caseId) === "critical"))
      return gate("skipped_critical", extra);
    if (latest.results.some((r) => r.status === "skipped"))
      return gate("skipped", extra);
    if (latest.comparison?.counts.missingCases > 0)
      return gate("missing_cases", extra);
    if (latest.comparison?.counts.newFailures > 0)
      return gate("new_failures", extra);
    if (latest.results.some((r) => r.status === "failed"
      && r.triage === "untriaged")) return gate("untriaged", extra);
    if (latest.verdict !== "passed"
      || latest.results.some((r) => r.status === "failed"))
      return gate("failures", extra);
    return gate("passed", extra);
  }

  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role === "developer") fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const suites = this.suites.filter((s) => s.tenantId === a.tenantId);
    const runs = this.runs.filter((r) => r.tenantId === a.tenantId);
    const byVerdict = Object.fromEntries(RUN_VERDICTS.map((v) => [v, 0]));
    for (const r of runs) byVerdict[r.verdict] += 1;
    const failures = runs.flatMap((r) => r.results)
      .filter((x) => x.status === "failed");
    return { tenantId: a.tenantId,
      runnerBound: this.runnerBound, runnerMode: this.runnerMode,
      suites: suites.length,
      cases: suites.reduce((n, s) => n + s.cases.length, 0),
      defectLinkedCases: suites.reduce(
        (n, s) => n + s.cases.filter((c) => c.defectRef).length, 0),
      baselines: suites.filter((s) => s.baselineRunId).length,
      runs: runs.length, byVerdict,
      failures: failures.length,
      untriagedFailures: failures.filter(
        (x) => x.triage === "untriaged").length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
