// ধাপ ৭৩১–৭৩৫ স্বয়ংক্রিয় পরীক্ষা সেবা-স্তর। পরীক্ষা-সেটের
// নিবন্ধন ঘোষণামূলক (declarative) মাত্র: কোন কোন পরীক্ষা আছে তার
// তালিকা — কোনো কমান্ড, স্ক্রিপ্ট বা কোড এখানে থাকে না, চলেও না।
// run মানে রেকর্ড; আসল চালানো runner পোর্টের কাজ। পোর্ট অসংযুক্ত
// থাকলে run সৎভাবে pending থাকে — পাস বলে চালানো হয় না। পোর্ট
// যুক্ত থাকলে তার ফেরত-ফল (echo) কঠোরভাবে যাচাই হয়: সব ঘোষিত
// পরীক্ষার ফল না এলে, অচেনা/দ্বৈত ফল এলে, বা সেট/সংস্করণ না
// মিললে ফল inconclusive — কখনো ভুয়া পাস নয়।
//
// - অস্থির (flaky) শনাক্তকরণ সম্পন্ন run-এর আসল গণনা থেকে:
//   একই পরীক্ষা কখনো পাস কখনো ব্যর্থ হলেই flaky; সংখ্যা বানানো
//   হয় না, pending/inconclusive run গণনায় আসে না।
// - কভারেজ শুধু runner-এর echo থেকে; echo-তে না থাকলে null ও
//   unavailable ঘোষিত — পরীক্ষা-সংখ্যা থেকে কভারেজ বানানো হয় না।
// - ব্যর্থতার বার্তা ও নোট ছেঁটে থাকে; গোপন মান ফেরে না।
// - লেখা বন্ধ থাকলে লেখা ৫০৩; রেকর্ড ছাড়া ফল দাবি নয়।
import { createHash, randomBytes } from "node:crypto";
import { fail, runStatusMessages, verdictMessages, caseStatusMessages,
  runReasonMessages, gateMessages } from "./errors.js";

export const TESTING_ROLES = Object.freeze(
  ["developer", "qa_reviewer", "super_admin"]);
export const CASE_KINDS = Object.freeze(
  ["unit", "api", "e2e", "contract"]);
export const CASE_STATUSES = Object.freeze(
  ["passed", "failed", "error", "skipped"]);
export const RUN_TRIGGERS = Object.freeze(["manual", "ci", "schedule"]);
export const TARGET_TYPES = Object.freeze(
  ["module", "app", "api", "flow", "package"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "developerId", "status", "verdict", "counts", "results",
  "coverage", "flaky", "canMerge", "gate", "runnerBound", "revision",
  "attempt", "previousRunId", "quarantined", "isAdmin", "superAdmin",
  "reviewerId", "command", "script", "code", "shell", "exec"];
// ঘোষণামূলক নিবন্ধন: পরীক্ষার ভেতরেও কমান্ড/কোড চলবে না।
const FORBIDDEN_CASE_FIELDS = ["command", "script", "code", "shell",
  "exec", "url", "status", "verdict", "result"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const hashText = (t) => createHash("sha256").update(t).digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const SECRET_RES = [
  /main_(?:ai|sdk)_[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
  /(?:api[-_ ]?key|password|passwd|secret|token|পাসওয়ার্ড)\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
];
export function redactSecrets(text) {
  let out = String(text);
  for (const re of SECRET_RES) {
    re.lastIndex = 0; out = out.replace(re, "[গোপন ছাঁটা]");
  }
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

export class AutomatedTestingService {
  // runner পোর্ট: { run({runId, suiteId, slug, revision, target,
  //   cases:[{caseId,kind,critical}], trigger, commitRef, environment})
  //   -> { suiteId?, revision?, commitRef?,
  //        results:[{caseId, status, durationMs?, message?,
  //                  artifactRef?}],
  //        coverage?: {covered, total} } }
  // অসংযুক্ত (null) থাকলে run pending; পরীক্ষা চলার দাবি নেই।
  constructor({ now = () => Date.now(), writesEnabled = true,
    runner = null, runnerTimeoutMs = 30000,
    rateLimit = { limit: 60, windowSec: 60 },
    maxCases = 500, maxSuiteRows = 2000, maxRunRows = 10000,
    maxQuarantineRows = 5000, maxAuditRows = 5000,
    maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.runner = runner; this.runnerTimeoutMs = runnerTimeoutMs;
    this.rateLimit = rateLimit; this.maxCases = maxCases;
    this.maxSuiteRows = maxSuiteRows; this.maxRunRows = maxRunRows;
    this.maxQuarantineRows = maxQuarantineRows;
    this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.suites = []; this.suitesDropped = 0;
    this.runs = []; this.runsDropped = 0;
    this.quarantines = []; this.quarantinesDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.hits = new Map(); this.idempotency = new Map();
    this.seq = 0;
  }
  get runnerBound() {
    return Boolean(this.runner && typeof this.runner.run === "function");
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !TESTING_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
    // একই বস্তুই তালিকায় থাকে: run-এর echo-ফল পরে বসলে
    // সংরক্ষিত রেকর্ডেই বসে, অনুলিপিতে নয়।
    row.seq = ++this.seq;
    row.at = new Date(this.now()).toISOString();
    list.push(row);
    if (list.length > cap) { list.splice(0, list.length - cap); this[droppedKey] += 1; }
  }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId, actorId, action, targetId, outcome });
  }
  #rateCheck(a) {
    const key = `${a.tenantId}\0${a.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      const retryAfterSec = Math.max(1, Math.ceil(
        (hits[0] + this.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.hits.set(key, hits);
      this.#audit(a.tenantId, a.actorId, "testing.write", null, "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }
  #idemKey(body) {
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    return idem;
  }
  #idemLookup(a, idem, payloadHash) {
    if (!idem) return null;
    const prior = this.idempotency.get(`${a.tenantId}\0${a.actorId}\0${idem}`);
    if (!prior) return null;
    if (prior.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", 409);
    return prior;
  }
  #idemStore(a, idem, payloadHash, refId) {
    if (!idem) return;
    this.idempotency.set(`${a.tenantId}\0${a.actorId}\0${idem}`,
      { payloadHash, refId });
    while (this.idempotency.size > this.maxIdempotencyEntries)
      this.idempotency.delete(this.idempotency.keys().next().value);
  }

  // ---- ঘোষণামূলক সেট যাচাই ----
  #validateSuite(body, { requireSlug = true } = {}) {
    const slug = body.slug ?? null;
    if (requireSlug && !SLUG_RE.test(slug ?? "")) fail("VALIDATION");
    const titleBn = cleanText(body.titleBn, 200);
    const titleEn = cleanText(body.titleEn, 200);
    if (!titleBn || !titleEn) fail("VALIDATION");
    const descriptionBn = body.descriptionBn == null ? null
      : cleanText(body.descriptionBn, 1000);
    const descriptionEn = body.descriptionEn == null ? null
      : cleanText(body.descriptionEn, 1000);
    if ((body.descriptionBn != null && !descriptionBn)
      || (body.descriptionEn != null && !descriptionEn)) fail("VALIDATION");
    if (!isObj(body.target) || !TARGET_TYPES.includes(body.target.type)
      || !ID_RE.test(body.target.ref ?? "")) fail("VALIDATION");
    if (!Array.isArray(body.cases) || body.cases.length === 0
      || body.cases.length > this.maxCases) fail("VALIDATION");
    const seen = new Set();
    const cases = body.cases.map((c) => {
      if (!isObj(c)) fail("VALIDATION");
      for (const f of FORBIDDEN_CASE_FIELDS)
        if (f in c) fail("FORBIDDEN_FIELD");
      if (!ID_RE.test(c.caseId ?? "") || seen.has(c.caseId))
        fail("VALIDATION");
      seen.add(c.caseId);
      const cBn = cleanText(c.titleBn, 200);
      const cEn = cleanText(c.titleEn, 200);
      if (!cBn || !cEn || !CASE_KINDS.includes(c.kind)) fail("VALIDATION");
      if (c.critical != null && typeof c.critical !== "boolean")
        fail("VALIDATION");
      return { caseId: c.caseId, titleBn: cBn, titleEn: cEn,
        kind: c.kind, critical: c.critical === true };
    });
    return { slug, titleBn, titleEn, descriptionBn, descriptionEn,
      target: { type: body.target.type, ref: body.target.ref }, cases };
  }
  #declarationHash(decl) {
    return hashText(JSON.stringify({ slug: decl.slug,
      titleBn: decl.titleBn, titleEn: decl.titleEn,
      target: decl.target, cases: decl.cases }));
  }

  createSuite(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const decl = this.#validateSuite(body);
    const idem = this.#idemKey(body);
    const payloadHash = hashText(JSON.stringify(
      { op: "suite.create", decl }));
    const prior = this.#idemLookup(a, idem, payloadHash);
    if (prior) {
      const suite = this.suites.find((s) => s.id === prior.refId
        && s.tenantId === a.tenantId);
      if (suite) return { ...this.#publicSuite(suite), duplicate: true };
    }
    if (this.suites.some((s) => s.tenantId === a.tenantId
      && s.slug === decl.slug)) fail("SUITE_SLUG_TAKEN", 409);
    this.#rateCheck(a);
    const suite = { id: "suite_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, actorId: a.actorId, ...decl,
      revision: 1, status: "active",
      declarationHash: this.#declarationHash(decl) };
    this.#log(this.suites, this.maxSuiteRows, "suitesDropped", suite);
    this.#idemStore(a, idem, payloadHash, suite.id);
    this.#audit(a.tenantId, a.actorId, "suite.create", suite.id, "active");
    return { ...this.#publicSuite(suite), duplicate: false };
  }

  // হালনাগাদে সংস্করণ বাড়ে; পুরোনো run তার নিজের সংস্করণ ও
  // পরীক্ষা-তালিকার ছবি ধরে থাকে, বদলায় না।
  updateSuite(actor, suiteId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const suite = this.#visibleSuite(a, suiteId);
    if (suite.actorId !== a.actorId) fail("NOT_FOUND", 404);
    if (suite.status === "archived") fail("SUITE_ARCHIVED", 409);
    if (body.slug != null && body.slug !== suite.slug) fail("VALIDATION");
    const decl = this.#validateSuite(
      { ...body, slug: suite.slug });
    this.#rateCheck(a);
    Object.assign(suite, decl, { revision: suite.revision + 1,
      declarationHash: this.#declarationHash(decl) });
    this.#audit(a.tenantId, a.actorId, "suite.update", suite.id,
      `revision_${suite.revision}`);
    return this.#publicSuite(suite);
  }
  archiveSuite(actor, suiteId) {
    const a = this.#actor(actor); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const suite = this.#visibleSuite(a, suiteId);
    if (suite.actorId !== a.actorId) fail("NOT_FOUND", 404);
    if (suite.status !== "archived") {
      suite.status = "archived";
      this.#audit(a.tenantId, a.actorId, "suite.archive", suite.id,
        "archived");
    }
    return this.#publicSuite(suite);
  }

  #visibleSuite(a, suiteId) {
    const suite = this.suites.find((s) => s.id === suiteId
      && s.tenantId === a.tenantId);
    const own = suite && a.role === "developer"
      && suite.actorId === a.actorId;
    if (!suite || (!own && a.role !== "qa_reviewer"
      && a.role !== "super_admin")) fail("NOT_FOUND", 404);
    return suite;
  }
  #publicSuite(suite) {
    return { suiteId: suite.id, slug: suite.slug,
      titleBn: suite.titleBn, titleEn: suite.titleEn,
      descriptionBn: suite.descriptionBn,
      descriptionEn: suite.descriptionEn,
      target: { ...suite.target },
      cases: suite.cases.map((c) => ({ ...c })),
      caseCount: suite.cases.length,
      criticalCount: suite.cases.filter((c) => c.critical).length,
      revision: suite.revision, status: suite.status,
      declarationHash: suite.declarationHash,
      declarativeOnly: true, executesCode: false,
      runnerBound: this.runnerBound, at: suite.at };
  }
  listSuites(actor) {
    const a = this.#actor(actor);
    const rows = this.suites.filter((s) => s.tenantId === a.tenantId
      && (a.role !== "developer" || s.actorId === a.actorId));
    return { suites: rows.map((s) => this.#publicSuite(s)),
      total: rows.length, dropped: this.suitesDropped,
      runnerBound: this.runnerBound };
  }
  suiteDetail(actor, suiteId) {
    const a = this.#actor(actor);
    return this.#publicSuite(this.#visibleSuite(a, suiteId));
  }

  // ---- run: রেকর্ড মাত্র; ফল শুধু runner echo থেকে ----
  async createRun(actor, suiteId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const suite = this.#visibleSuite(a, suiteId);
    if (suite.actorId !== a.actorId) fail("NOT_FOUND", 404);
    if (suite.status === "archived") fail("SUITE_ARCHIVED", 409);
    return this.#startRun(a, suite, body, null);
  }
  async rerun(actor, runId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const prior = this.#visibleRun(a, runId);
    if (prior.actorId !== a.actorId) fail("NOT_FOUND", 404);
    const suite = this.#visibleSuite(a, prior.suiteId);
    if (suite.status === "archived") fail("SUITE_ARCHIVED", 409);
    return this.#startRun(a, suite,
      { trigger: body.trigger ?? prior.trigger,
        commitRef: body.commitRef ?? prior.commitRef,
        environment: body.environment ?? prior.environment,
        idempotencyKey: body.idempotencyKey }, prior);
  }
  async #startRun(a, suite, body, priorRun) {
    const trigger = body.trigger ?? "manual";
    if (!RUN_TRIGGERS.includes(trigger)) fail("VALIDATION");
    const commitRef = body.commitRef == null ? null : body.commitRef;
    if (commitRef != null && !ID_RE.test(commitRef)) fail("VALIDATION");
    const environment = body.environment == null ? null
      : cleanText(body.environment, 64);
    if (body.environment != null && !environment) fail("VALIDATION");
    const idem = this.#idemKey(body);
    const payloadHash = hashText(JSON.stringify({ op: "run.create",
      suiteId: suite.id, revision: suite.revision, trigger, commitRef,
      environment, previousRunId: priorRun?.id ?? null }));
    const prior = this.#idemLookup(a, idem, payloadHash);
    if (prior) {
      const run = this.runs.find((r) => r.id === prior.refId
        && r.tenantId === a.tenantId);
      if (run) return { ...this.#publicRun(run), duplicate: true };
    }
    this.#rateCheck(a);
    const run = { id: "run_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, actorId: a.actorId, suiteId: suite.id,
      slug: suite.slug, revision: suite.revision,
      declarationHash: suite.declarationHash,
      caseIds: suite.cases.map((c) => c.caseId),
      trigger, commitRef, environment,
      attempt: priorRun ? priorRun.attempt + 1 : 1,
      previousRunId: priorRun?.id ?? null,
      status: "pending", verdict: null, reason: "runner_unbound",
      counts: null, results: [], missingCaseIds: [...suite.cases.map((c) => c.caseId)],
      coverage: null, runnerBound: this.runnerBound };
    this.#log(this.runs, this.maxRunRows, "runsDropped", run);
    this.#idemStore(a, idem, payloadHash, run.id);
    if (!this.runnerBound) {
      this.#audit(a.tenantId, a.actorId, "run.create", run.id, "pending");
      return { ...this.#publicRun(run), duplicate: false };
    }
    await this.#executeEcho(run, suite);
    this.#audit(a.tenantId, a.actorId, "run.create", run.id,
      run.verdict ?? run.status);
    return { ...this.#publicRun(run), duplicate: false };
  }

  // runner echo কঠোর যাচাই। যেকোনো গরমিলে inconclusive; আংশিক
  // বৈধ ফল রেকর্ডে থাকে কিন্তু রায় হয় না।
  async #executeEcho(run, suite) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("runner_timeout")),
        this.runnerTimeoutMs);
    });
    let echo;
    try {
      echo = await Promise.race([
        Promise.resolve().then(() => this.runner.run({
          runId: run.id, suiteId: suite.id, slug: suite.slug,
          revision: suite.revision, target: { ...suite.target },
          cases: suite.cases.map((c) => ({ caseId: c.caseId,
            kind: c.kind, critical: c.critical })),
          trigger: run.trigger, commitRef: run.commitRef,
          environment: run.environment })),
        timeout,
      ]);
    } catch (e) {
      run.status = "inconclusive"; run.verdict = "inconclusive";
      run.reason = e?.message === "runner_timeout"
        ? "runner_timeout" : "runner_error";
      run.counts = this.#counts([]);
      return;
    } finally { clearTimeout(timer); }
    const parsed = this.#parseEcho(run, echo);
    if (!parsed) {
      run.status = "inconclusive"; run.verdict = "inconclusive";
      run.reason = "runner_malformed";
      run.counts = this.#counts([]);
      return;
    }
    run.results = parsed.results;
    run.coverage = parsed.coverage;
    run.counts = this.#counts(parsed.results);
    run.missingCaseIds = run.caseIds.filter(
      (id) => !parsed.results.some((r) => r.caseId === id));
    if (run.missingCaseIds.length > 0) {
      run.status = "inconclusive"; run.verdict = "inconclusive";
      run.reason = "results_incomplete";
      return;
    }
    run.status = "completed"; run.reason = null;
    if (run.counts.failed > 0 || run.counts.error > 0)
      run.verdict = "failed";
    else if (run.counts.passed > 0) run.verdict = "passed";
    else { run.verdict = "inconclusive"; run.reason = "all_skipped"; }
  }
  #parseEcho(run, echo) {
    if (!isObj(echo) || !Array.isArray(echo.results)
      || echo.results.length > this.maxCases) return null;
    // echo অন্য সেট/সংস্করণ/commit-এর হলে গ্রহণ নয়।
    if (echo.suiteId != null && echo.suiteId !== run.suiteId) return null;
    if (echo.revision != null && echo.revision !== run.revision) return null;
    if (echo.commitRef != null && echo.commitRef !== run.commitRef) return null;
    const declared = new Set(run.caseIds);
    const seen = new Set();
    const results = [];
    for (const r of echo.results) {
      if (!isObj(r) || !declared.has(r.caseId) || seen.has(r.caseId)
        || !CASE_STATUSES.includes(r.status)) return null;
      seen.add(r.caseId);
      const durationMs = r.durationMs == null ? null : r.durationMs;
      if (durationMs != null
        && (!Number.isInteger(durationMs) || durationMs < 0
          || durationMs > 86400000)) return null;
      const message = r.message == null ? null
        : cleanText(String(r.message), 2000);
      if (r.message != null && typeof r.message !== "string") return null;
      const artifactRef = r.artifactRef == null ? null : r.artifactRef;
      if (artifactRef != null && !ID_RE.test(artifactRef)) return null;
      results.push({ caseId: r.caseId, status: r.status, durationMs,
        message: message ? redactSecrets(message).slice(0, 500) : null,
        artifactRef });
    }
    // কভারেজ শুধু echo থেকে; বিকৃত হলে পুরো echo বাতিল।
    let coverage = null;
    if (echo.coverage != null) {
      const c = echo.coverage;
      if (!isObj(c) || !Number.isInteger(c.covered)
        || !Number.isInteger(c.total) || c.covered < 0
        || c.total <= 0 || c.covered > c.total) return null;
      coverage = { covered: c.covered, total: c.total,
        percent: Math.round((c.covered / c.total) * 10000) / 100,
        source: "runner_echo" };
    }
    return { results, coverage };
  }
  #counts(results) {
    const c = { total: results.length, passed: 0, failed: 0,
      error: 0, skipped: 0 };
    for (const r of results) if (r.status in c) c[r.status] += 1;
    return c;
  }
  #visibleRun(a, runId) {
    const run = this.runs.find((r) => r.id === runId
      && r.tenantId === a.tenantId);
    const own = run && a.role === "developer" && run.actorId === a.actorId;
    if (!run || (!own && a.role !== "qa_reviewer"
      && a.role !== "super_admin")) fail("NOT_FOUND", 404);
    return run;
  }
  #publicRun(run) {
    return { runId: run.id, suiteId: run.suiteId, slug: run.slug,
      revision: run.revision, declarationHash: run.declarationHash,
      trigger: run.trigger, commitRef: run.commitRef,
      environment: run.environment, attempt: run.attempt,
      previousRunId: run.previousRunId, status: run.status,
      statusMessages: runStatusMessages(run.status),
      verdict: run.verdict,
      verdictMessages: run.verdict ? verdictMessages(run.verdict) : null,
      reason: run.reason,
      reasonMessages: run.reason ? runReasonMessages(run.reason) : null,
      counts: run.counts ? { ...run.counts } : null,
      declaredCaseCount: run.caseIds.length,
      missingCaseIds: [...run.missingCaseIds],
      results: run.results.map((r) => ({ ...r,
        statusMessages: caseStatusMessages(r.status) })),
      coverage: run.coverage ? { ...run.coverage } : null,
      coverageState: run.coverage ? "runner_echo" : "unavailable",
      runnerBound: run.runnerBound, at: run.at };
  }
  listRuns(actor, { suiteId = null, status = null } = {}) {
    const a = this.#actor(actor);
    if (suiteId != null) this.#visibleSuite(a, suiteId);
    if (status != null
      && !["pending", "completed", "inconclusive"].includes(status))
      fail("VALIDATION");
    const rows = this.runs.filter((r) => r.tenantId === a.tenantId
      && (a.role !== "developer" || r.actorId === a.actorId)
      && (suiteId == null || r.suiteId === suiteId)
      && (status == null || r.status === status));
    return { runs: rows.map((r) => this.#publicRun(r)),
      total: rows.length, dropped: this.runsDropped,
      runnerBound: this.runnerBound };
  }
  runDetail(actor, runId) {
    const a = this.#actor(actor);
    return this.#publicRun(this.#visibleRun(a, runId));
  }

  // ---- অস্থির (flaky): সম্পন্ন run-এর আসল গণনা ----
  #flakyRows(suite) {
    const completed = this.runs.filter((r) => r.tenantId === suite.tenantId
      && r.suiteId === suite.id && r.status === "completed");
    const byCase = new Map();
    for (const run of completed) {
      for (const r of run.results) {
        if (!byCase.has(r.caseId)) byCase.set(r.caseId, []);
        byCase.get(r.caseId).push(r.status);
      }
    }
    const quarantined = new Set(this.quarantines
      .filter((q) => q.suiteId === suite.id && q.status === "active")
      .map((q) => q.caseId));
    return [...byCase.entries()].map(([caseId, outcomes]) => {
      const passed = outcomes.filter((s) => s === "passed").length;
      const failed = outcomes.filter((s) => s === "failed").length;
      const error = outcomes.filter((s) => s === "error").length;
      const skipped = outcomes.filter((s) => s === "skipped").length;
      const decisive = outcomes.filter((s) => s !== "skipped")
        .map((s) => (s === "passed" ? "passed" : "failed"));
      let transitions = 0;
      for (let i = 1; i < decisive.length; i += 1)
        if (decisive[i] !== decisive[i - 1]) transitions += 1;
      return { caseId, observations: outcomes.length, passed, failed,
        error, skipped, transitions,
        flaky: passed > 0 && (failed + error) > 0,
        lastOutcome: outcomes.at(-1) ?? null,
        quarantined: quarantined.has(caseId) };
    }).sort((x, y) => Number(y.flaky) - Number(x.flaky)
      || y.transitions - x.transitions || x.caseId.localeCompare(y.caseId));
  }
  flakyReport(actor, suiteId) {
    const a = this.#actor(actor);
    const suite = this.#visibleSuite(a, suiteId);
    const rows = this.#flakyRows(suite);
    const flaky = rows.filter((r) => r.flaky);
    return { suiteId: suite.id, slug: suite.slug,
      completedRuns: this.runs.filter((r) => r.suiteId === suite.id
        && r.tenantId === a.tenantId && r.status === "completed").length,
      cases: rows, flakyCount: flaky.length,
      unquarantinedFlakyCount: flaky.filter((r) => !r.quarantined).length,
      source: "completed_run_records_only",
      runnerBound: this.runnerBound };
  }
  // আলাদা করে রাখা শুধু QA পর্যালোচকের; নিজের flaky নিজে নয়।
  // quarantined পরীক্ষাও run-এ গণনায় থাকে — লুকানো হয় না।
  quarantine(actor, suiteId, caseId, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "qa_reviewer") fail("FORBIDDEN", 403);
    const suite = this.#visibleSuite(a, suiteId);
    const row = this.#flakyRows(suite).find((r) => r.caseId === caseId);
    if (!row || !row.flaky) fail("NOT_FLAKY", 409);
    if (row.quarantined) fail("ALREADY_QUARANTINED", 409);
    const note = cleanText(body.note, 500);
    if (!note) fail("VALIDATION");
    const q = { id: "quar_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, suiteId: suite.id, caseId,
      actorId: a.actorId, note: redactSecrets(note).slice(0, 500),
      status: "active", releasedBy: null,
      countsAtQuarantine: { observations: row.observations,
        passed: row.passed, failed: row.failed, error: row.error,
        transitions: row.transitions } };
    this.#log(this.quarantines, this.maxQuarantineRows,
      "quarantinesDropped", q);
    this.#audit(a.tenantId, a.actorId, "case.quarantine", q.id, caseId);
    return this.#publicQuarantine(q);
  }
  releaseQuarantine(actor, suiteId, caseId, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "qa_reviewer") fail("FORBIDDEN", 403);
    const suite = this.#visibleSuite(a, suiteId);
    const q = this.quarantines.find((x) => x.suiteId === suite.id
      && x.caseId === caseId && x.status === "active"
      && x.tenantId === a.tenantId);
    if (!q) fail("NOT_QUARANTINED", 409);
    q.status = "released"; q.releasedBy = a.actorId;
    this.#audit(a.tenantId, a.actorId, "case.quarantine.release",
      q.id, caseId);
    return this.#publicQuarantine(q);
  }
  #publicQuarantine(q) {
    return { quarantineId: q.id, suiteId: q.suiteId, caseId: q.caseId,
      note: q.note, status: q.status, releasedBy: q.releasedBy,
      countsAtQuarantine: { ...q.countsAtQuarantine }, at: q.at };
  }

  // কভারেজ: সর্বশেষ সম্পন্ন run-এর echo মাত্র; না থাকলে null।
  coverage(actor, suiteId) {
    const a = this.#actor(actor);
    const suite = this.#visibleSuite(a, suiteId);
    const latest = this.runs.filter((r) => r.suiteId === suite.id
      && r.tenantId === a.tenantId && r.status === "completed"
      && r.revision === suite.revision).at(-1);
    if (!latest || !latest.coverage)
      return { suiteId: suite.id, revision: suite.revision,
        coverage: null,
        coverageState: "unavailable", source: "runner_echo_only",
        runnerBound: this.runnerBound };
    return { suiteId: suite.id, runId: latest.id,
      revision: latest.revision,
      coverage: { ...latest.coverage }, coverageState: "runner_echo",
      source: "runner_echo_only", runnerBound: this.runnerBound };
  }
  // মার্জ-দরজা: সর্বশেষ run পাস + অস্থির পর্যালোচিত হলেই খোলা।
  gate(actor, suiteId) {
    const a = this.#actor(actor);
    const suite = this.#visibleSuite(a, suiteId);
    const latest = this.runs.filter((r) => r.suiteId === suite.id
      && r.tenantId === a.tenantId).at(-1) ?? null;
    const flaky = this.#flakyRows(suite).filter((r) => r.flaky);
    const unquarantined = flaky.filter((r) => !r.quarantined).length;
    let reason;
    if (!latest) reason = "no_run";
    else if (latest.revision !== suite.revision)
      reason = "stale_revision";
    else if (latest.status === "pending") reason = "run_pending";
    else if (latest.status === "inconclusive"
      || latest.verdict === "inconclusive") reason = "run_inconclusive";
    else if (latest.verdict === "failed") reason = "run_failed";
    else if (unquarantined > 0) reason = "flaky_unquarantined";
    else reason = flaky.length > 0 ? "passed_with_quarantine" : "passed";
    const canMerge = reason === "passed"
      || reason === "passed_with_quarantine";
    return { suiteId: suite.id, slug: suite.slug, canMerge, reason,
      messages: gateMessages(reason),
      latestRunId: latest?.id ?? null,
      latestStatus: latest?.status ?? null,
      latestVerdict: latest?.verdict ?? null,
      flakyCount: flaky.length, unquarantinedFlakyCount: unquarantined,
      runnerBound: this.runnerBound };
  }
  status(actor) {
    const a = this.#actor(actor);
    const suites = this.suites.filter((s) => s.tenantId === a.tenantId
      && (a.role !== "developer" || s.actorId === a.actorId));
    const runs = this.runs.filter((r) => r.tenantId === a.tenantId
      && (a.role !== "developer" || r.actorId === a.actorId));
    const byStatus = { pending: 0, completed: 0, inconclusive: 0 };
    const byVerdict = { passed: 0, failed: 0, inconclusive: 0 };
    for (const r of runs) {
      byStatus[r.status] += 1;
      if (r.verdict) byVerdict[r.verdict] += 1;
    }
    return { runnerBound: this.runnerBound,
      runnerState: this.runnerBound ? "bound" : "unbound",
      executesCode: false, declarativeOnly: true,
      suites: suites.length, runs: runs.length, byStatus, byVerdict };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" && a.role !== "qa_reviewer")
      fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const runs = this.runs.filter((r) => r.tenantId === a.tenantId);
    const byStatus = { pending: 0, completed: 0, inconclusive: 0 };
    for (const r of runs) byStatus[r.status] += 1;
    return { tenantId: a.tenantId, runnerBound: this.runnerBound,
      runnerState: this.runnerBound ? "bound" : "unbound",
      executesCode: false,
      suites: this.suites.filter((s) => s.tenantId === a.tenantId).length,
      runs: runs.length, byStatus,
      quarantinesActive: this.quarantines.filter(
        (q) => q.tenantId === a.tenantId && q.status === "active").length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
