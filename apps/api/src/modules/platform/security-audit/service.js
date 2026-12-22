// ধাপ ৮২২–৮২৫ নিরাপত্তা নিরীক্ষা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। সৎ অবস্থা: বাইরের নিরাপত্তা নিরীক্ষা হয়নি — এটি
// কাঠামো/তালিকা/গেট মাত্র। স্ক্যানার পোর্ট অসংযুক্ত হলে স্বয়ংক্রিয়
// খাত unknown থাকে ও নিরীক্ষা বন্ধ হয় না; "নিরাপদ" দাবি প্রমাণ
// ছাড়া কোথাও নেই (secureClaim সবসময় false)। নিজের কাজ/ত্রুটি/
// সংশোধন নিজে যাচাই করে পাস নয় (four-eyes)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member=শুধু-পড়া পর্যবেক্ষক,
// tenant_admin=মডিউলের দায়িত্বপ্রাপ্ত); কর্মী ভূমিকা
// (auditor/verifier/super_admin) শুধু staffGrant === true বাঁধা
// থাকলেই কার্যকর, নইলে denied। দেহ থেকে ভূমিকা/grant আসে না।
export const AUDIT_ROLES = Object.freeze([
  "member", "tenant_admin", "auditor", "verifier", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(
  ["auditor", "verifier", "super_admin"]);
export const RUN_STATES = Object.freeze([
  "not_audited", "in_progress", "blocked", "closed", "withdrawn",
]);
export const FINDING_STATES = Object.freeze([
  "open", "reopened", "remediation_claimed", "verified_closed",
  "exception_approved",
]);
export const SEVERITIES = Object.freeze(
  ["critical", "high", "medium", "low", "info"]);
export const CHECKLIST_VERSION = "v1";
// পরীক্ষা-খাত ৮টি; স্বয়ংক্রিয় ২টি শুধু স্ক্যানার পোর্টেই মীমাংসা হয়।
export const CHECK_CATEGORIES = Object.freeze([
  "authorization", "tenant_isolation", "secrets_handling",
  "dependency_currency", "input_validation", "audit_logging",
  "backup_restore", "abuse_rate_limit",
]);
export const AUTOMATED_CATEGORIES = Object.freeze(
  ["secrets_handling", "dependency_currency"]);
export const CHECK_STATES = Object.freeze(
  ["not_checked", "pass", "fail", "unknown"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "verdict", "secure", "secureClaim", "certified", "certification",
  "externalAudit", "audited", "passed", "closedBy", "reportedBy",
  "verifiedBy", "approvedBy", "requestedBy", "remediatedBy",
  "createdBy", "onBehalfOf", "fingerprint", "contentHash", "hash",
  "auditChain", "writesEnabled", "killSwitch", "scannerPortBound",
  "gateAllowed", "openFindings", "unknownChecks", "waived", "waiver"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const PLACEHOLDER_RE = /\b(todo|tbd|placeholder|lorem ipsum|coming soon)\b|পরে লেখা হবে/i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class SecurityAuditService {
  // scannerPort: async ({tenantId, runKey, category, subjectVersion})
  // => {result:"pass"|"fail", scanRef, findings?:[{severity, titleBn,
  // titleEn, detailBn, detailEn, locationRef}]} — স্বয়ংক্রিয় খাতের
  // একমাত্র মীমাংসা-পথ। অসংযুক্ত (null)/ব্যর্থ/অমিল হলে খাত unknown
  // থাকে; পোর্ট ত্রুটি বন্ধ বা হাতের খাত বদলাতে পারে না।
  constructor({ writesEnabled = true, killSwitch = null,
    scannerPort = null, scannerTimeoutMs = 5000,
    maxRunsPerTenant = 500, maxFindingsPerRun = 1000,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.scannerPort = scannerPort;
    this.scannerTimeoutMs = scannerTimeoutMs;
    this.maxRunsPerTenant = maxRunsPerTenant;
    this.maxFindingsPerRun = maxFindingsPerRun;
    this.maxAuditRows = maxAuditRows;
    this.runs = new Map(); // `${tenantId}\0${runKey}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !AUDIT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("security_audit") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  scannerPortBound() { return typeof this.scannerPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max, code = "VALIDATION") {
    if (!isText(value, min, max)) fail(code, code === "VALIDATION" ? 400 : 422);
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_EVIDENCE", 422);
    return value.trim();
  }
  #ref(value) {
    if (!isText(value, 3, 255)) fail("EVIDENCE_REQUIRED", 422);
    if (!REF_RE.test(value) || MARKUP_RE.test(value)) fail("VALIDATION");
    if (SECRET_RE.test(value)) fail("SECRET_IN_EVIDENCE", 422);
    return value;
  }
  #run(actor, runKey) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof runKey === "string"
      ? this.runs.get(`${actor.tenantId}\0${runKey}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #finding(rec, findingId) {
    const f = rec.findings.find((x) => x.findingId === findingId);
    if (!f) fail("NOT_FOUND", 404);
    return f;
  }
  #definition(body) {
    for (const [f, min] of [["titleBn",3],["titleEn",3],
      ["scopeBn",10],["scopeEn",10],["excludedBn",3],["excludedEn",3]])
      if (!isText(body[f], min, 1000)) fail("SCOPE_INSUFFICIENT", 422);
    const def = {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      scopeBn: this.#plain(body.scopeBn, 10, 1000),
      scopeEn: this.#plain(body.scopeEn, 10, 1000),
      excludedBn: this.#plain(body.excludedBn, 3, 500),
      excludedEn: this.#plain(body.excludedEn, 3, 500),
    };
    for (const v of Object.values(def))
      if (PLACEHOLDER_RE.test(v)) fail("SCOPE_INSUFFICIENT", 422);
    if (!VERSION_RE.test(body.subjectVersion ?? "")) fail("VALIDATION");
    if (body.checklistVersion !== CHECKLIST_VERSION)
      fail("VALIDATION");
    const items = body.scopeItems;
    if (!Array.isArray(items) || items.length === 0 || items.length > 50
      || new Set(items).size !== items.length
      || items.some((i) => !KEY_RE.test(i ?? "")))
      fail("SCOPE_INSUFFICIENT", 422);
    return { ...def, subjectVersion: body.subjectVersion,
      checklistVersion: body.checklistVersion,
      scopeItems: [...items] };
  }
  // মূল্যায়ন সবসময় চলতি তথ্য থেকে আবার হিসাব হয়; সংরক্ষিত
  // "closed" লেখা নিজে নিরাপত্তার প্রমাণ নয়।
  #evaluate(rec) {
    const checks = CHECK_CATEGORIES.map((c) => rec.checks[c]);
    const byCheckState = {};
    for (const s of CHECK_STATES) byCheckState[s] = 0;
    for (const c of checks) byCheckState[c.state]++;
    const bySeverity = {}; const byFindingState = {};
    for (const s of SEVERITIES) bySeverity[s] = 0;
    for (const s of FINDING_STATES) byFindingState[s] = 0;
    for (const f of rec.findings) {
      bySeverity[f.severity]++; byFindingState[f.state]++;
    }
    const openFindings = rec.findings.filter((f) =>
      ["open", "reopened", "remediation_claimed"].includes(f.state));
    const exceptions = rec.findings
      .filter((f) => f.state === "exception_approved");
    const unknownChecks = checks
      .filter((c) => c.state === "unknown").map((c) => c.category);
    const notChecked = checks
      .filter((c) => c.state === "not_checked").map((c) => c.category);
    const failedChecks = checks
      .filter((c) => c.state === "fail").map((c) => c.category);
    const checksComplete = byCheckState.pass === CHECK_CATEGORIES.length;
    const clean = checksComplete && openFindings.length === 0;
    let verdict;
    if (rec.status === "withdrawn") verdict = "withdrawn";
    else if (rec.status === "closed" && clean)
      verdict = "closed_no_open_findings_in_scope";
    else if (byCheckState.pass === 0 && rec.findings.length === 0)
      verdict = "not_audited";
    else if (openFindings.length > 0 || failedChecks.length > 0)
      verdict = "blocked_open_findings";
    else verdict = "incomplete";
    return { byCheckState, bySeverity, byFindingState,
      openFindingCount: openFindings.length,
      openCriticalHigh: openFindings.filter((f) =>
        ["critical", "high"].includes(f.severity)).length,
      exceptionCount: exceptions.length,
      unknownChecks, notChecked, failedChecks, checksComplete,
      clean, verdict, scannerPortBound: this.scannerPortBound(),
      manualPassCount: checks.filter((c) => c.state === "pass"
        && c.method === "manual").length,
      scannerPassCount: checks.filter((c) => c.state === "pass"
        && c.method === "scanner").length };
  }
  #view(actor, rec) {
    const evaluation = this.#evaluate(rec);
    const gateAllowed = rec.status === "closed" && evaluation.clean;
    return {
      runKey: rec.runKey, status: rec.status,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      scopeBn: rec.scopeBn, scopeEn: rec.scopeEn,
      excludedBn: rec.excludedBn, excludedEn: rec.excludedEn,
      subjectVersion: rec.subjectVersion,
      checklistVersion: rec.checklistVersion,
      scopeItems: [...rec.scopeItems],
      createdBy: rec.createdBy, revision: rec.revision,
      checks: CHECK_CATEGORIES.map((c) => ({ ...rec.checks[c] })),
      findings: structuredClone(rec.findings),
      evaluation, verdict: evaluation.verdict,
      gateAllowed,
      // বন্ধ মানেও "নিরাপদ" নয়; বাইরের নিরীক্ষা/সনদ হয়নি।
      secureClaim: false, externalAudit: false, certification: null,
      untested: [...evaluation.notChecked, ...evaluation.unknownChecks],
      blockReason: rec.blockReason,
      closeRecord: rec.closeRecord
        ? structuredClone(rec.closeRecord) : null,
      canClose: this.#isStaff(actor)
        && ["verifier", "super_admin"].includes(actor.role)
        && evaluation.clean && !this.#frozen()
        && rec.createdBy !== actor.actorId
        && !rec.findings.some((f) => f.reportedBy === actor.actorId)
        && rec.status !== "closed" && rec.status !== "withdrawn",
      auditChain: false,
    };
  }
  #touch(rec) {
    rec.revision++;
    if (rec.status === "not_audited") rec.status = "in_progress";
  }
  #reopenRunIfClosed(rec, reason) {
    if (rec.status === "closed") {
      rec.status = "blocked"; rec.blockReason = reason;
      rec.closeRecord = null;
    }
  }

  // ---- নিরীক্ষা তৈরি: পরিধি ছাড়া নিরীক্ষা নয়, তৈরি মানেই হয়নি ----
  createRun(actor, body = {}) {
    this.#role(actor, "tenant_admin", "auditor", "super_admin");
    this.#body(body, ["runKey", "titleBn", "titleEn", "scopeBn",
      "scopeEn", "excludedBn", "excludedEn", "subjectVersion",
      "checklistVersion", "scopeItems"]);
    this.#writable();
    if (!KEY_RE.test(body.runKey ?? "")) fail("VALIDATION");
    const def = this.#definition(body);
    const key = `${actor.tenantId}\0${body.runKey}`;
    const existing = this.runs.get(key);
    if (existing) {
      const same = digest(def) === digest({
        titleBn: existing.titleBn, titleEn: existing.titleEn,
        scopeBn: existing.scopeBn, scopeEn: existing.scopeEn,
        excludedBn: existing.excludedBn,
        excludedEn: existing.excludedEn,
        subjectVersion: existing.subjectVersion,
        checklistVersion: existing.checklistVersion,
        scopeItems: existing.scopeItems });
      if (!same) fail("RUN_EXISTS", 409);
      return { ...this.#view(actor, existing), alreadyExists: true };
    }
    const own = [...this.runs.values()]
      .filter((r) => r.tenantId === actor.tenantId).length;
    if (own >= this.maxRunsPerTenant) fail("LIMIT_REACHED", 409);
    const checks = {};
    for (const c of CHECK_CATEGORIES)
      checks[c] = { category: c, state: "not_checked",
        method: AUTOMATED_CATEGORIES.includes(c) ? "scanner" : "manual",
        recordedBy: null, evidenceRef: null, reason: "not_checked",
        recordCount: 0 };
    const rec = { tenantId: actor.tenantId, runKey: body.runKey, ...def,
      status: "not_audited", createdBy: actor.actorId, revision: 1,
      checks, findings: [], findingSeq: 0, closeRecord: null,
      blockReason: null };
    this.runs.set(key, rec);
    this.#audit(actor, "security_audit.created", rec.runKey);
    return { ...this.#view(actor, rec), alreadyExists: false };
  }
  listRuns(actor) {
    this.#actor(actor);
    const runs = [...this.runs.values()]
      .filter((r) => r.tenantId === actor.tenantId)
      .sort((a, b) => a.runKey.localeCompare(b.runKey))
      .map((r) => this.#view(actor, r));
    return { runs, total: runs.length,
      closed: runs.filter((r) => r.gateAllowed).length,
      notAudited: runs.filter((r) => r.verdict === "not_audited").length,
      secureClaim: false, externalAudit: false, auditChain: false };
  }
  getRun(actor, runKey) {
    this.#actor(actor);
    return this.#view(actor, this.#run(actor, runKey));
  }
  report(actor, runKey) {
    this.#actor(actor);
    const rec = this.#run(actor, runKey);
    const view = this.#view(actor, rec);
    return { runKey: rec.runKey, status: rec.status,
      verdict: view.verdict, gateAllowed: view.gateAllowed,
      secureClaim: false, externalAudit: false, certification: null,
      scopeItems: [...rec.scopeItems],
      excludedBn: rec.excludedBn, excludedEn: rec.excludedEn,
      evaluation: view.evaluation, untested: view.untested,
      openExceptions: rec.findings
        .filter((f) => f.state === "exception_approved")
        .map((f) => ({ findingId: f.findingId, severity: f.severity,
          category: f.category,
          validForSubjectVersion: f.exception.validForSubjectVersion })),
      auditChain: false };
  }
  gateCheck(actor, runKey) {
    this.#actor(actor);
    const rec = this.#run(actor, runKey);
    const view = this.#view(actor, rec);
    const reasons = [];
    if (view.evaluation.unknownChecks.length) reasons.push("unknown_checks");
    if (view.evaluation.notChecked.length) reasons.push("not_checked");
    if (view.evaluation.failedChecks.length) reasons.push("failed_checks");
    if (view.evaluation.openFindingCount) reasons.push("open_findings");
    if (rec.status !== "closed") reasons.push("not_closed");
    return { runKey: rec.runKey, status: rec.status,
      verdict: view.verdict, gateAllowed: view.gateAllowed,
      secureClaim: false, externalAudit: false,
      reasons: view.gateAllowed ? [] : reasons,
      exceptionCount: view.evaluation.exceptionCount,
      auditChain: false };
  }

  // ---- হাতে পরীক্ষা: স্বয়ংক্রিয় খাত হাতে পাস হয় না ----
  recordCheck(actor, runKey, body = {}) {
    this.#staff(actor, "auditor", "super_admin");
    this.#body(body, ["category", "result", "evidenceRef",
      "noteBn", "noteEn"]);
    this.#writable();
    const rec = this.#run(actor, runKey);
    if (rec.status === "withdrawn" || rec.status === "closed")
      fail("INVALID_STATE", 409);
    if (!CHECK_CATEGORIES.includes(body.category)) fail("VALIDATION");
    if (AUTOMATED_CATEGORIES.includes(body.category))
      fail("AUTOMATED_ONLY", 422);
    if (!["pass", "fail"].includes(body.result)) fail("VALIDATION");
    const evidenceRef = this.#ref(body.evidenceRef);
    const noteBn = this.#plain(body.noteBn, 3, 500);
    const noteEn = this.#plain(body.noteEn, 3, 500);
    const check = rec.checks[body.category];
    if (check.state === body.result
      && check.evidenceRef === evidenceRef
      && check.recordedBy === actor.actorId)
      return { run: this.#view(actor, rec), check: { ...check },
        alreadyRecorded: true };
    Object.assign(check, { state: body.result, method: "manual",
      recordedBy: actor.actorId, evidenceRef, noteBn, noteEn,
      reason: body.result === "pass" ? "manual_pass" : "manual_fail" });
    check.recordCount++;
    this.#touch(rec);
    this.#audit(actor, `security_audit.check_${body.result}`,
      `${rec.runKey}/${body.category}`,
      body.result === "pass" ? "ok" : "blocked");
    return { run: this.#view(actor, rec), check: { ...check },
      alreadyRecorded: false };
  }

  // ---- স্ক্যান: পোর্ট অসংযুক্ত/ব্যর্থ হলে unknown, পাস নয় ----
  async #scanCategory(rec, category) {
    if (!this.scannerPortBound())
      return { state: "unknown", reason: "port_unbound",
        scanRef: null, findings: [] };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.scannerPort({
          tenantId: rec.tenantId, runKey: rec.runKey, category,
          subjectVersion: rec.subjectVersion })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.scannerTimeoutMs);
        }),
      ]);
      if (!result || !["pass", "fail"].includes(result.result)
        || typeof result.scanRef !== "string"
        || result.scanRef.trim().length < 3
        || SECRET_RE.test(result.scanRef)
        || (result.category !== undefined
          && result.category !== category)
        || (result.subjectVersion !== undefined
          && result.subjectVersion !== rec.subjectVersion))
        return { state: "unknown", reason: "port_mismatch",
          scanRef: null, findings: [] };
      const findings = Array.isArray(result.findings)
        ? result.findings.slice(0, 100) : [];
      return { state: result.result,
        reason: result.result === "pass" ? "scanner_pass" : "scanner_fail",
        scanRef: result.scanRef.slice(0, 255), findings };
    } catch {
      return { state: "unknown", reason: "port_failed",
        scanRef: null, findings: [] };
    } finally { clearTimeout(timer); }
  }
  async runScan(actor, runKey, body = {}) {
    this.#staff(actor, "auditor", "super_admin");
    this.#body(body, []);
    this.#writable();
    const rec = this.#run(actor, runKey);
    if (rec.status === "withdrawn" || rec.status === "closed")
      fail("INVALID_STATE", 409);
    const results = [];
    let addedFindings = 0;
    for (const category of AUTOMATED_CATEGORIES) {
      const verdict = await this.#scanCategory(rec, category);
      const check = rec.checks[category];
      Object.assign(check, { state: verdict.state, method: "scanner",
        recordedBy: verdict.state === "unknown" ? null : actor.actorId,
        evidenceRef: verdict.scanRef, reason: verdict.reason });
      check.recordCount++;
      for (const raw of verdict.findings) {
        // বিকৃত স্ক্যান-ত্রুটি চুপচাপ বাদ নয়: খাত unknown-এ ফেরে।
        try {
          const before = rec.findings.length;
          this.#addFinding(rec, actor, { ...raw, category },
            "scanner");
          if (rec.findings.length > before) addedFindings++;
        } catch {
          check.state = "unknown"; check.reason = "port_mismatch";
          check.evidenceRef = null;
        }
      }
      results.push({ category, state: check.state,
        reason: check.reason });
    }
    this.#touch(rec);
    const unknown = results.some((r) => r.state === "unknown");
    this.#audit(actor, unknown ? "security_audit.scan_unknown"
      : "security_audit.scan_done", rec.runKey,
      unknown ? "blocked" : "ok");
    return { run: this.#view(actor, rec), results,
      scanStatus: unknown ? "unknown" : "done",
      scannerPortBound: this.scannerPortBound(), addedFindings,
      secureClaim: false, auditChain: false };
  }

  // ---- ত্রুটি: ছাপে দ্বৈত-রোধ, গোপন মান নয় ----
  #findingDef(body, category) {
    if (!CHECK_CATEGORIES.includes(category)) fail("VALIDATION");
    if (!SEVERITIES.includes(body.severity)) fail("VALIDATION");
    const def = { category, severity: body.severity,
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      detailBn: this.#plain(body.detailBn, 10, 1000),
      detailEn: this.#plain(body.detailEn, 10, 1000),
      locationRef: this.#ref(body.locationRef) };
    for (const v of [def.titleBn, def.titleEn, def.detailBn, def.detailEn])
      if (PLACEHOLDER_RE.test(v)) fail("VALIDATION");
    return def;
  }
  #addFinding(rec, actor, body, source) {
    const def = this.#findingDef(body, body.category);
    const fingerprint = digest({ category: def.category,
      locationRef: def.locationRef,
      titleEn: def.titleEn.toLowerCase() });
    const prior = rec.findings.find((f) =>
      f.fingerprint === fingerprint
      && f.state !== "verified_closed");
    if (prior) {
      const same = digest(def) === digest({ category: prior.category,
        severity: prior.severity, titleBn: prior.titleBn,
        titleEn: prior.titleEn, detailBn: prior.detailBn,
        detailEn: prior.detailEn, locationRef: prior.locationRef });
      if (!same) fail("FINDING_CONFLICT", 409);
      return { finding: prior, alreadyRecorded: true };
    }
    if (rec.findings.length >= this.maxFindingsPerRun)
      fail("LIMIT_REACHED", 409);
    const finding = { findingId: `f-${++rec.findingSeq}`, ...def,
      fingerprint, source, reportedBy: actor.actorId, state: "open",
      reopenCount: 0, remediation: null, verification: null,
      exception: null, evidenceLost: false };
    rec.findings.push(finding);
    this.#reopenRunIfClosed(rec, "new_finding");
    return { finding, alreadyRecorded: false };
  }
  addFinding(actor, runKey, body = {}) {
    this.#role(actor, "tenant_admin", "auditor", "super_admin");
    this.#body(body, ["category", "severity", "titleBn", "titleEn",
      "detailBn", "detailEn", "locationRef"]);
    this.#writable();
    const rec = this.#run(actor, runKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const { finding, alreadyRecorded } =
      this.#addFinding(rec, actor, body, "manual");
    if (!alreadyRecorded) {
      this.#touch(rec);
      this.#audit(actor, "security_audit.finding_opened",
        `${rec.runKey}/${finding.findingId}`, "blocked");
    }
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding), alreadyRecorded };
  }
  listFindings(actor, runKey) {
    this.#actor(actor);
    const rec = this.#run(actor, runKey);
    const evaluation = this.#evaluate(rec);
    return { runKey: rec.runKey,
      findings: structuredClone(rec.findings),
      total: rec.findings.length,
      open: evaluation.openFindingCount,
      bySeverity: evaluation.bySeverity,
      byFindingState: evaluation.byFindingState,
      secureClaim: false, auditChain: false };
  }

  // ---- সংশোধনের দাবি ও স্বতন্ত্র পুনঃপরীক্ষা ----
  claimRemediation(actor, runKey, findingId, body = {}) {
    this.#role(actor, "tenant_admin", "super_admin");
    this.#body(body, ["summaryBn", "summaryEn", "evidenceRef"]);
    this.#writable();
    const rec = this.#run(actor, runKey);
    const finding = this.#finding(rec, findingId);
    if (!["open", "reopened"].includes(finding.state))
      fail("INVALID_STATE", 409);
    const summaryBn = this.#plain(body.summaryBn, 10, 1000);
    const summaryEn = this.#plain(body.summaryEn, 10, 1000);
    const evidenceRef = this.#ref(body.evidenceRef);
    finding.remediation = { remediatedBy: actor.actorId,
      summaryBn, summaryEn, evidenceRef,
      contentHash: digest({ summaryBn, summaryEn, evidenceRef }) };
    finding.verification = null;
    finding.evidenceLost = false;
    finding.state = "remediation_claimed";
    this.#touch(rec);
    this.#audit(actor, "security_audit.remediation_claimed",
      `${rec.runKey}/${findingId}`);
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding) };
  }
  verifyFinding(actor, runKey, findingId, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["decision", "reason", "expectedRevision"]);
    this.#writable();
    if (!["close", "reopen"].includes(body.decision)) fail("VALIDATION");
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    const finding = this.#finding(rec, findingId);
    if (finding.state !== "remediation_claimed")
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    // চার-চোখ: লেখক বা সংশোধনকারী নিজে বন্ধ করতে পারে না।
    if (finding.reportedBy === actor.actorId
      || finding.remediation?.remediatedBy === actor.actorId)
      fail("SELF_AUDIT", 403);
    if (body.decision === "close"
      && (!finding.remediation?.evidenceRef || finding.evidenceLost))
      fail("EVIDENCE_REQUIRED", 422);
    finding.verification = { verifiedBy: actor.actorId,
      decision: body.decision, reason: body.reason.trim() };
    if (body.decision === "close") finding.state = "verified_closed";
    else { finding.state = "reopened"; finding.reopenCount++; }
    this.#touch(rec);
    this.#audit(actor, body.decision === "close"
      ? "security_audit.finding_verified_closed"
      : "security_audit.finding_reopened",
      `${rec.runKey}/${findingId}`,
      body.decision === "close" ? "ok" : "blocked");
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding) };
  }
  // আবার খোলা কড়া করার পথ: বন্ধ অবস্থাতেও চলে।
  reopenFinding(actor, runKey, findingId, body = {}) {
    this.#staff(actor, "auditor", "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    const finding = this.#finding(rec, findingId);
    if (["open", "reopened"].includes(finding.state))
      return { run: this.#view(actor, rec),
        finding: structuredClone(finding), alreadyOpen: true };
    finding.state = "reopened"; finding.reopenCount++;
    finding.exception = null;
    this.#reopenRunIfClosed(rec, "finding_reopened");
    this.#touch(rec);
    this.#audit(actor, "security_audit.finding_reopened",
      `${rec.runKey}/${findingId}`, "blocked");
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding), alreadyOpen: false };
  }
  // প্রমাণ হারালে বন্ধ ত্রুটি আবার খোলে — কড়া পথ, বন্ধ অবস্থাতেও চলে।
  markEvidenceLost(actor, runKey, findingId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    const finding = this.#finding(rec, findingId);
    const allowed = this.#isStaff(actor)
      || finding.reportedBy === actor.actorId
      || actor.role === "tenant_admin";
    if (!allowed) fail("FORBIDDEN", 403);
    if (finding.evidenceLost && finding.state !== "verified_closed")
      return { run: this.#view(actor, rec),
        finding: structuredClone(finding), alreadyLost: true };
    finding.evidenceLost = true;
    if (finding.state === "verified_closed"
      || finding.state === "exception_approved") {
      finding.state = "reopened"; finding.reopenCount++;
      finding.exception = null;
      this.#reopenRunIfClosed(rec, "evidence_lost");
    }
    this.#touch(rec);
    this.#audit(actor, "security_audit.evidence_lost",
      `${rec.runKey}/${findingId}`, "blocked");
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding), alreadyLost: false };
  }

  // ---- ব্যতিক্রম: কারণ+মেয়াদ লিখিত, অনুমোদন স্বতন্ত্র সুপার-অ্যাডমিন ----
  requestException(actor, runKey, findingId, body = {}) {
    this.#role(actor, "tenant_admin", "auditor", "super_admin");
    this.#body(body, ["reasonBn", "reasonEn", "controlBn", "controlEn",
      "validForSubjectVersion"]);
    this.#writable();
    const rec = this.#run(actor, runKey);
    const finding = this.#finding(rec, findingId);
    if (!["open", "reopened"].includes(finding.state))
      fail("INVALID_STATE", 409);
    if (finding.severity === "critical")
      fail("EXCEPTION_INVALID", 422);
    if (body.validForSubjectVersion !== rec.subjectVersion)
      fail("EXCEPTION_INVALID", 422);
    const exception = { requestedBy: actor.actorId,
      reasonBn: this.#plain(body.reasonBn, 10, 1000, "EXCEPTION_INVALID"),
      reasonEn: this.#plain(body.reasonEn, 10, 1000, "EXCEPTION_INVALID"),
      controlBn: this.#plain(body.controlBn, 10, 1000, "EXCEPTION_INVALID"),
      controlEn: this.#plain(body.controlEn, 10, 1000, "EXCEPTION_INVALID"),
      validForSubjectVersion: body.validForSubjectVersion,
      approvedBy: null, state: "pending" };
    finding.exception = exception;
    this.#touch(rec);
    this.#audit(actor, "security_audit.exception_requested",
      `${rec.runKey}/${findingId}`);
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding) };
  }
  approveException(actor, runKey, findingId, body = {}) {
    this.#staff(actor, "super_admin");
    this.#body(body, ["reason"]);
    this.#writable();
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    const finding = this.#finding(rec, findingId);
    if (finding.state === "exception_approved")
      return { run: this.#view(actor, rec),
        finding: structuredClone(finding), alreadyApproved: true };
    if (!finding.exception || finding.exception.state !== "pending"
      || !["open", "reopened"].includes(finding.state))
      fail("INVALID_STATE", 409);
    if (finding.exception.requestedBy === actor.actorId
      || finding.reportedBy === actor.actorId)
      fail("SELF_AUDIT", 403);
    finding.exception.state = "approved";
    finding.exception.approvedBy = actor.actorId;
    finding.exception.approvalReason = body.reason.trim();
    finding.state = "exception_approved";
    this.#touch(rec);
    this.#audit(actor, "security_audit.exception_approved",
      `${rec.runKey}/${findingId}`, "blocked");
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding), alreadyApproved: false };
  }
  // ব্যতিক্রম প্রত্যাহার/মেয়াদ শেষ কড়া পথ: বন্ধ অবস্থাতেও চলে।
  revokeException(actor, runKey, findingId, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    const finding = this.#finding(rec, findingId);
    if (finding.state !== "exception_approved" || !finding.exception)
      fail("INVALID_STATE", 409);
    finding.exception.state = "revoked";
    finding.exception.revokedBy = actor.actorId;
    finding.state = "reopened"; finding.reopenCount++;
    this.#reopenRunIfClosed(rec, "exception_revoked");
    this.#touch(rec);
    this.#audit(actor, "security_audit.exception_revoked",
      `${rec.runKey}/${findingId}`, "blocked");
    return { run: this.#view(actor, rec),
      finding: structuredClone(finding) };
  }

  // ---- বন্ধ করা, আটকানো, প্রত্যাহার ----
  closeRun(actor, runKey, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#run(actor, runKey);
    const evaluation = this.#evaluate(rec);
    if (rec.status === "closed" && evaluation.clean)
      return { ...this.#view(actor, rec), alreadyClosed: true };
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    // চার-চোখ: তৈরি করেছেন বা ত্রুটি লিখেছেন, তিনি বন্ধ করেন না।
    if (rec.createdBy === actor.actorId
      || rec.findings.some((f) => f.reportedBy === actor.actorId))
      fail("SELF_AUDIT", 403);
    if (!evaluation.checksComplete) {
      rec.status = "blocked"; rec.blockReason = "checks_incomplete";
      rec.revision++;
      this.#audit(actor, "security_audit.close_blocked", rec.runKey,
        "blocked");
      fail("CHECKS_INCOMPLETE", 422, {
        unknownChecks: evaluation.unknownChecks,
        notChecked: evaluation.notChecked,
        failedChecks: evaluation.failedChecks });
    }
    if (evaluation.openFindingCount > 0) {
      rec.status = "blocked"; rec.blockReason = "open_findings";
      rec.revision++;
      this.#audit(actor, "security_audit.close_blocked", rec.runKey,
        "blocked");
      fail("OPEN_FINDINGS", 422, {
        openFindingCount: evaluation.openFindingCount,
        openCriticalHigh: evaluation.openCriticalHigh });
    }
    rec.status = "closed"; rec.blockReason = null;
    rec.closeRecord = { closedBy: actor.actorId,
      verdict: "closed_no_open_findings_in_scope",
      secureClaim: false, externalAudit: false,
      exceptionCount: evaluation.exceptionCount,
      manualPassCount: evaluation.manualPassCount,
      scannerPassCount: evaluation.scannerPassCount,
      subjectVersion: rec.subjectVersion };
    rec.revision++;
    this.#audit(actor, "security_audit.closed", rec.runKey);
    return { ...this.#view(actor, rec), alreadyClosed: false };
  }
  // আটকানো/প্রত্যাহার/আবার খোলা বন্ধ অবস্থাতেও চলে; শিথিলের পথ নেই।
  blockRun(actor, runKey, body = {}) {
    this.#staff(actor, "auditor", "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.closeRecord = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "security_audit.blocked", rec.runKey, "blocked");
    return this.#view(actor, rec);
  }
  revokeClose(actor, runKey, body = {}) {
    this.#staff(actor, "verifier", "super_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    if (rec.status !== "closed") fail("INVALID_STATE", 409);
    rec.status = "blocked"; rec.closeRecord = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "security_audit.close_revoked", rec.runKey,
      "blocked");
    return this.#view(actor, rec);
  }
  withdrawRun(actor, runKey, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#run(actor, runKey);
    const allowed = this.#isStaff(actor)
      || (actor.role === "tenant_admin"
        && rec.createdBy === actor.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
    if (rec.status === "withdrawn")
      return { ...this.#view(actor, rec), alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.closeRecord = null;
    rec.blockReason = body.reason.trim(); rec.revision++;
    this.#audit(actor, "security_audit.withdrawn", rec.runKey, "blocked");
    return { ...this.#view(actor, rec), alreadyWithdrawn: false };
  }

  screenData(actor, runKey = null) {
    this.#actor(actor);
    const list = this.listRuns(actor);
    const run = runKey ? this.getRun(actor, runKey)
      : (list.runs[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), runs: list.runs, run,
      writesFrozen: this.#frozen(),
      scannerPortBound: this.scannerPortBound(),
      secureClaim: false, externalAudit: false, auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    // খাতাও ভাড়াটে-সীমাবদ্ধ: অন্য ভাড়াটের সারি এখানেও ফাঁস নয়।
    const entries = this.audit
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries),
      total: entries.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "super_admin");
    const own = [...this.runs.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of RUN_STATES) byStatus[s] = 0;
    for (const r of own) byStatus[r.status]++;
    const findings = own.flatMap((r) => r.findings);
    return { runs: own.length, byStatus,
      gateAllowed: own.filter((r) => r.status === "closed"
        && this.#evaluate(r).clean).length,
      findings: findings.length,
      openFindings: findings.filter((f) =>
        ["open", "reopened", "remediation_claimed"]
          .includes(f.state)).length,
      openExceptions: findings
        .filter((f) => f.state === "exception_approved").length,
      scannerPortBound: this.scannerPortBound(),
      writesFrozen: this.#frozen(),
      secureClaim: false, externalAudit: false, auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
