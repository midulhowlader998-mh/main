// ধাপ ৭৪৬–৭৫০ ত্রুটি তালিকা সেবা-স্তর। প্রতিটি ত্রুটি এক
// জায়গায়, গুরুত্ব ও অবস্থাসহ: নথিভুক্তি (পুনরুৎপাদনের ধাপ,
// প্রত্যাশিত ও প্রকৃত ফল বাধ্যতামূলক), দায়িত্ব বণ্টন,
// সংশোধন, আলাদা ব্যক্তির পুনঃপরীক্ষা-যাচাইয়ে বন্ধ, পুনঃখোলা,
// অনুলিপি, মওকুফ, গুরুত্ব-মতভেদ, মন্তব্য, সংযুক্তির নির্দেশ,
// আসল রেকর্ড থেকে গণনা ও প্রকাশ গেট।
//
// সৎ সীমানা:
// - এখানে কোনো ত্রুটি ঠিক বা পুনঃপরীক্ষা করা হয় না। বন্ধ
//   করা যায় শুধু যাচাই-পোর্ট পুনঃপরীক্ষা ও রিগ্রেশন প্রমাণের
//   ছাপসহ যাচাই করলে এবং যাচাইকারী ঠিককারীর থেকে আলাদা
//   ব্যক্তি হলে। পোর্ট অসংযুক্ত হলে সৎ ৫০৩, ত্রুটি
//   পুনঃপরীক্ষাতেই থাকে — প্রমাণ ছাড়া বন্ধের পথ নেই।
// - সংযুক্তির বিষয়বস্তু সংরক্ষিত বা স্ক্যান করা হয় না; শুধু
//   নির্দেশ, ধরন, আকার ও ছাপ থাকে (scanState: not_scanned)।
// - গণনা ও গেট শুধু আসল রেকর্ড থেকে; বাইরে থেকে পাঠানো
//   গণনা/অবস্থা/গেট-রায় নিষিদ্ধ ক্ষেত্র।
// - বিবরণে পাসওয়ার্ড/গোপন-আকার থাকলে পুরো লেখা বাতিল।
// - নিরাপত্তা-সংবেদনশীল ত্রুটি সীমিত লোকের কাছে দৃশ্যমান;
//   তবু প্রকাশ গেটের গণনায় তা থাকে (id ছাঁটা, গণনা নয়)।
import { createHash, randomUUID } from "node:crypto";
import { fail, severityMessages, stateMessages } from "./errors.js";
import { ROLES, SEVERITIES, SEVERITY_RANK, STATES, OPEN_STATES,
  CATEGORIES, SEVERITY_FLOOR, SEVERITY_CAP, ATTACHMENT_KINDS,
  ATTACHMENT_TYPES, LIMITS, effectiveSeverity, isBlocking,
  computeCounts, evaluatePublishGate, defectPolicy } from "./policy.js";

export { ROLES, SEVERITIES, STATES, CATEGORIES };

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "reporterId", "state", "status", "counts", "total",
  "blocking", "gate", "publishGate", "canPublish", "closed",
  "verified", "verifiedBy", "fixedBy", "effectiveSeverity",
  "reopenCount", "scanState", "scanned", "isAdmin", "superAdmin",
  "auditChain", "writesEnabled", "killSwitch", "script", "html",
  "password", "secret", "token", "attachmentContent", "content"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{2,199}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const HARMFUL_EXT = /\.(exe|dll|sh|bat|cmd|msi|jar|com|scr|ps1|vbs|js|html?)$/i;
const SECRET_RES = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bghp_[A-Za-z0-9]{20,}/,
  /\bAKIA[A-Z0-9]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/,
  /(?:api[-_ ]?key|password|passwd|secret|token|পাসওয়ার্ড)\s*[:=]\s*["'][^"'\s]{8,}["']/i,
];
export const containsSecret = (text) =>
  SECRET_RES.some((re) => re.test(String(text ?? "")));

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

export class DefectListService {
  // verificationPort: { verify({tenantId, defectId, verifierId,
  //   retestRef, regressionRef}) -> {verified:true, evidenceHash} }
  // অসংযুক্ত (null) হলে বন্ধ করা সৎ ৫০৩; ভুয়া বন্ধ নয়।
  constructor({ now = () => new Date().toISOString(),
    idGen = () => randomUUID(), writesEnabled = true,
    killSwitch = null, verificationPort = null,
    rateLimit = { limit: 240, windowSec: 60 } } = {}) {
    this.now = now; this.idGen = idGen;
    this.writesEnabled = writesEnabled; this.killSwitch = killSwitch;
    this.verificationPort = verificationPort; this.rateLimit = rateLimit;
    this.defects = new Map(); // defectId -> defect
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.hits = new Map(); this.idempotency = new Map();
  }
  get verificationBound() {
    return Boolean(this.verificationPort
      && typeof this.verificationPort.verify === "function");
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
  #text(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (containsSecret(value)) fail("SECRET_FORBIDDEN", 422);
    return value.trim();
  }
  #reason(body, field = "reason") {
    if (!isText(body[field], 3, 500)) fail("REASON_REQUIRED");
    if (containsSecret(body[field])) fail("SECRET_FORBIDDEN", 422);
    return body[field].trim();
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("defect_list") !== true; }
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
    const cutoff = Date.parse(this.now()) - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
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
  #visible(actor, d) {
    if (!d.securitySensitive) return true;
    return ["security_reviewer", "super_admin"].includes(actor.role)
      || actor.actorId === d.reporterId || actor.actorId === d.assigneeId;
  }
  #defect(actor, defectId) {
    const d = this.defects.get(defectId);
    if (!d || d.tenantId !== actor.tenantId || !this.#visible(actor, d))
      fail("NOT_FOUND", 404);
    return d;
  }
  #tenantDefects(actor) {
    return [...this.defects.values()]
      .filter((d) => d.tenantId === actor.tenantId)
      .sort((a, b) => a.seq - b.seq);
  }
  #view(d) {
    return {
      defectId: d.defectId, titleBn: d.titleBn, titleEn: d.titleEn,
      moduleSlug: d.moduleSlug, flowSlug: d.flowSlug,
      releaseSlug: d.releaseSlug, category: d.category,
      severity: d.severity, effectiveSeverity: effectiveSeverity(d),
      severityMessages: severityMessages(d.severity),
      state: d.state, stateMessages: stateMessages(d.state),
      blocking: isBlocking(d),
      stepsToReproduce: d.stepsToReproduce,
      expectedResult: d.expectedResult, actualResult: d.actualResult,
      reporterId: d.reporterId, assigneeId: d.assigneeId,
      securitySensitive: d.securitySensitive,
      fixedBy: d.fixedBy, fixNote: d.fixNote, changedRef: d.changedRef,
      verifiedBy: d.verifiedBy, evidenceHash: d.evidenceHash,
      duplicateOfId: d.duplicateOfId, waivedBy: d.waivedBy,
      decisionNote: d.decisionNote, reopenCount: d.reopenCount,
      dispute: structuredClone(d.dispute),
      comments: structuredClone(d.comments),
      attachments: structuredClone(d.attachments),
      history: structuredClone(d.history),
      revision: d.revision,
    };
  }
  #transition(actor, d, action, to, note = null) {
    const from = d.state;
    d.state = to; d.revision += 1;
    d.history.push({ action, from, to, actorId: actor.actorId,
      role: actor.role, note, at: this.now() });
    this.#log(actor, `defect.${action}`, { defectId: d.defectId, from, to });
  }
  #checkSeverity(category, severity) {
    const floor = SEVERITY_FLOOR[category];
    if (floor && SEVERITY_RANK[severity] < SEVERITY_RANK[floor])
      fail("SEVERITY_FLOOR", 422);
    const cap = SEVERITY_CAP[category];
    if (cap && SEVERITY_RANK[severity] > SEVERITY_RANK[cap])
      fail("SEVERITY_CAP", 422);
  }

  policy(actor) {
    this.#actor(actor);
    return { ...defectPolicy(), verificationBound: this.verificationBound,
      auditChain: false };
  }

  createDefect(actor, body = {}) {
    this.#role(actor, ...ROLES);
    this.#body(body, ["titleBn", "titleEn", "moduleSlug", "flowSlug",
      "releaseSlug", "category", "severity", "stepsToReproduce",
      "expectedResult", "actualResult", "securitySensitive",
      "idempotencyKey"]);
    this.#writes(); this.#rateCheck(actor);
    if (!SLUG_RE.test(body.moduleSlug ?? "")
      || (body.flowSlug !== undefined && body.flowSlug !== null
        && !SLUG_RE.test(body.flowSlug))
      || (body.releaseSlug !== undefined && body.releaseSlug !== null
        && !SLUG_RE.test(body.releaseSlug))
      || !CATEGORIES.includes(body.category)
      || !SEVERITIES.includes(body.severity)
      || (body.securitySensitive !== undefined
        && typeof body.securitySensitive !== "boolean"))
      fail("VALIDATION");
    const titleBn = this.#text(body.titleBn, 2, 200);
    const titleEn = this.#text(body.titleEn, 2, 200);
    // পুনরুৎপাদনের ধাপ, প্রত্যাশিত ও প্রকৃত ফল বাধ্যতামূলক।
    const steps = this.#text(body.stepsToReproduce, 3, 2000);
    const expected = this.#text(body.expectedResult, 2, 1000);
    const actual = this.#text(body.actualResult, 2, 1000);
    this.#checkSeverity(body.category, body.severity);
    return this.#idem(actor, body, () => {
      if (this.#tenantDefects(actor).length >= LIMITS.maxDefectsPerTenant)
        fail("LIMIT_REACHED", 409);
      const d = {
        defectId: this.idGen(), tenantId: actor.tenantId,
        titleBn, titleEn, moduleSlug: body.moduleSlug,
        flowSlug: body.flowSlug ?? null,
        releaseSlug: body.releaseSlug ?? null,
        category: body.category, severity: body.severity,
        stepsToReproduce: steps, expectedResult: expected,
        actualResult: actual,
        // নিরাপত্তা ধরনের ত্রুটি নিজে থেকেই সংবেদনশীল।
        securitySensitive: body.securitySensitive === true
          || body.category === "security",
        state: "new", reporterId: actor.actorId, assigneeId: null,
        fixedBy: null, fixNote: null, changedRef: null,
        verifiedBy: null, evidenceHash: null, duplicateOfId: null,
        waivedBy: null, decisionNote: null, reopenCount: 0,
        dispute: null, comments: [], attachments: [], history: [],
        revision: 1, seq: ++this.seq,
      };
      d.history.push({ action: "created", from: null, to: "new",
        actorId: actor.actorId, role: actor.role, note: null,
        at: this.now() });
      this.defects.set(d.defectId, d);
      this.#log(actor, "defect.created",
        { defectId: d.defectId, severity: d.severity });
      return this.#view(d);
    }, "create");
  }
  listDefects(actor, { severity = null, state = null, category = null,
    moduleSlug = null, releaseSlug = null, assigneeId = null,
    q = null } = {}) {
    this.#actor(actor);
    const needle = q ? String(q).toLowerCase() : null;
    const rows = this.#tenantDefects(actor)
      .filter((d) => this.#visible(actor, d))
      .filter((d) => !severity || d.severity === severity)
      .filter((d) => !state || d.state === state)
      .filter((d) => !category || d.category === category)
      .filter((d) => !moduleSlug || d.moduleSlug === moduleSlug)
      .filter((d) => !releaseSlug || d.releaseSlug === releaseSlug)
      .filter((d) => !assigneeId || d.assigneeId === assigneeId)
      .filter((d) => !needle
        || d.titleBn.toLowerCase().includes(needle)
        || d.titleEn.toLowerCase().includes(needle)
        || d.moduleSlug.includes(needle)
        || (d.flowSlug ?? "").includes(needle));
    return { defects: rows.map((d) => this.#view(d)), total: rows.length,
      counts: computeCounts(rows) };
  }
  defectDetail(actor, defectId) {
    this.#actor(actor);
    return this.#view(this.#defect(actor, defectId));
  }
  // গণনা দৃশ্যমান রেকর্ড থেকে; লুকানো সংবেদনশীল রেকর্ডের
  // সংখ্যা আলাদা করে বলা হয় যাতে গণনা মিথ্যা না হয়।
  summary(actor, { moduleSlug = null, releaseSlug = null } = {}) {
    this.#actor(actor);
    const scoped = this.#tenantDefects(actor)
      .filter((d) => !moduleSlug || d.moduleSlug === moduleSlug)
      .filter((d) => !releaseSlug || d.releaseSlug === releaseSlug);
    const visible = scoped.filter((d) => this.#visible(actor, d));
    return { moduleSlug, releaseSlug,
      counts: computeCounts(visible),
      hiddenSensitive: scoped.length - visible.length,
      verificationBound: this.verificationBound };
  }
  publishGate(actor, { moduleSlug = null, releaseSlug = null } = {}) {
    this.#actor(actor);
    if (!moduleSlug && !releaseSlug) fail("VALIDATION");
    if (moduleSlug && !SLUG_RE.test(moduleSlug)) fail("VALIDATION");
    if (releaseSlug && !SLUG_RE.test(releaseSlug)) fail("VALIDATION");
    const scoped = this.#tenantDefects(actor)
      .filter((d) => !moduleSlug || d.moduleSlug === moduleSlug)
      .filter((d) => !releaseSlug || d.releaseSlug === releaseSlug);
    const gate = evaluatePublishGate(scoped);
    // গণনা পুরো, কিন্তু লুকানো সংবেদনশীল ত্রুটির id ছাঁটা।
    const visibleIds = new Set(scoped
      .filter((d) => this.#visible(actor, d)).map((d) => d.defectId));
    gate.blockingIds = gate.blockingIds.filter((id) => visibleIds.has(id));
    gate.counts.blockingIds = [...gate.blockingIds];
    return { moduleSlug, releaseSlug, ...gate,
      verificationBound: this.verificationBound };
  }

  triage(actor, defectId, body = {}) {
    this.#role(actor, "qa", "architect", "reviewer",
      "security_reviewer", "super_admin");
    this.#body(body, ["assigneeId", "note"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (!["new", "reopened"].includes(d.state)) fail("INVALID_STATE", 409);
    if (!KEY_RE.test(body.assigneeId ?? "")) fail("VALIDATION");
    const note = body.note ? this.#text(body.note, 1, 500) : null;
    d.assigneeId = body.assigneeId;
    this.#transition(actor, d, "triaged", "triaged", note);
    return this.#view(d);
  }
  // দায়িত্বপ্রাপ্ত অনুপস্থিত থাকলে ত্রুটি আটকে থাকে না।
  reassign(actor, defectId, body = {}) {
    this.#role(actor, ...ROLES);
    this.#body(body, ["assigneeId", "reason"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (!OPEN_STATES.includes(d.state)) fail("INVALID_STATE", 409);
    const staff = ["qa", "architect", "reviewer", "security_reviewer",
      "super_admin"].includes(actor.role);
    if (!staff && actor.actorId !== d.assigneeId) fail("FORBIDDEN", 403);
    if (!KEY_RE.test(body.assigneeId ?? "")) fail("VALIDATION");
    const reason = this.#reason(body);
    d.assigneeId = body.assigneeId;
    d.revision += 1;
    d.history.push({ action: "reassigned", from: d.state, to: d.state,
      actorId: actor.actorId, role: actor.role, note: reason,
      at: this.now() });
    this.#log(actor, "defect.reassigned", { defectId });
    return this.#view(d);
  }
  startFix(actor, defectId, body = {}) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#body(body, ["note"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (!["triaged", "reopened"].includes(d.state))
      fail("INVALID_STATE", 409);
    if (actor.actorId !== d.assigneeId) fail("NOT_ASSIGNEE", 403);
    const note = body.note ? this.#text(body.note, 1, 500) : null;
    this.#transition(actor, d, "fixing", "fixing", note);
    return this.#view(d);
  }
  submitFix(actor, defectId, body = {}) {
    this.#role(actor, "developer", "qa", "super_admin");
    this.#body(body, ["fixNote", "changedRef"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (d.state !== "fixing") fail("INVALID_STATE", 409);
    if (actor.actorId !== d.assigneeId) fail("NOT_ASSIGNEE", 403);
    const fixNote = this.#text(body.fixNote, 3, 1000);
    if (!REF_RE.test(body.changedRef ?? "")
      || body.changedRef.includes("..") || containsSecret(body.changedRef))
      fail("VALIDATION");
    d.fixedBy = actor.actorId; d.fixNote = fixNote;
    d.changedRef = body.changedRef; d.verifiedBy = null;
    d.evidenceHash = null;
    this.#transition(actor, d, "fix_submitted", "retest", fixNote);
    return this.#view(d);
  }
  // বন্ধ: ঠিককারীর থেকে আলাদা ব্যক্তি, পুনঃপরীক্ষা ও
  // রিগ্রেশন প্রমাণ যাচাই-পোর্টে ছাপসহ যাচাই হলে তবেই।
  async verifyClose(actor, defectId, body = {}) {
    this.#role(actor, "qa", "architect", "reviewer",
      "security_reviewer", "super_admin");
    this.#body(body, ["retestRef", "regressionRef", "note"]);
    this.#writes(); this.#rateCheck(actor);
    const d = this.#defect(actor, defectId);
    if (d.state !== "retest") fail("INVALID_STATE", 409);
    if (d.fixedBy === actor.actorId) fail("SELF_VERIFY", 403);
    const note = body.note ? this.#text(body.note, 1, 500) : null;
    for (const f of ["retestRef", "regressionRef"])
      if (!REF_RE.test(body[f] ?? "") || body[f].includes("..")
        || containsSecret(body[f])) fail("VALIDATION");
    if (!this.verificationBound) fail("VERIFICATION_UNBOUND", 503);
    let verdict;
    try {
      verdict = await this.verificationPort.verify({
        tenantId: actor.tenantId, defectId, verifierId: actor.actorId,
        retestRef: body.retestRef, regressionRef: body.regressionRef });
    } catch { verdict = null; }
    if (!verdict || verdict.verified !== true
      || !SHA256_RE.test(verdict.evidenceHash ?? ""))
      fail("RESULT_UNVERIFIED", 422);
    d.verifiedBy = actor.actorId;
    d.evidenceHash = verdict.evidenceHash;
    this.#transition(actor, d, "verified_closed", "closed", note);
    return this.#view(d);
  }
  // পুনঃখোলা নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলবে।
  reopen(actor, defectId, body = {}) {
    this.#role(actor, "qa", "architect", "reviewer",
      "security_reviewer", "super_admin");
    this.#body(body, ["reason"]);
    const d = this.#defect(actor, defectId);
    if (!["retest", "closed", "waived", "duplicate"].includes(d.state))
      fail("INVALID_STATE", 409);
    const reason = this.#reason(body);
    d.verifiedBy = null; d.evidenceHash = null; d.waivedBy = null;
    d.duplicateOfId = null; d.reopenCount += 1;
    d.decisionNote = reason;
    this.#transition(actor, d, "reopened", "reopened", reason);
    return this.#view(d);
  }
  markDuplicate(actor, defectId, body = {}) {
    this.#role(actor, "qa", "architect", "reviewer",
      "security_reviewer", "super_admin");
    this.#body(body, ["duplicateOfId", "reason"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (!["new", "triaged", "reopened"].includes(d.state))
      fail("INVALID_STATE", 409);
    const reason = this.#reason(body);
    const target = this.defects.get(body.duplicateOfId ?? "");
    if (!target || target.tenantId !== actor.tenantId
      || target.defectId === d.defectId || target.state === "duplicate")
      fail("DUPLICATE_TARGET", 422);
    // বন্ধ/মওকুফ মূলের অনুলিপি বানিয়ে critical/high লুকানো যাবে না।
    if (["critical", "high"].includes(effectiveSeverity(d))
      && ["closed", "waived"].includes(target.state))
      fail("DUPLICATE_TARGET", 422);
    d.duplicateOfId = target.defectId; d.decisionNote = reason;
    this.#transition(actor, d, "duplicate", "duplicate", reason);
    return this.#view(d);
  }
  waive(actor, defectId, body = {}) {
    this.#role(actor, "architect", "reviewer", "security_reviewer",
      "super_admin");
    this.#body(body, ["reason"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (["critical", "high"].includes(effectiveSeverity(d)))
      fail("WAIVER_NOT_ALLOWED", 422);
    if (!["new", "triaged", "reopened"].includes(d.state))
      fail("INVALID_STATE", 409);
    if (d.reporterId === actor.actorId) fail("SELF_WAIVE", 403);
    const reason = this.#reason(body);
    d.waivedBy = actor.actorId; d.decisionNote = reason;
    this.#transition(actor, d, "waived", "waived", reason);
    return this.#view(d);
  }
  proposeSeverity(actor, defectId, body = {}) {
    this.#role(actor, ...ROLES);
    this.#body(body, ["proposedSeverity", "reason"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (!OPEN_STATES.includes(d.state)) fail("INVALID_STATE", 409);
    if (d.dispute) fail("DISPUTE_PENDING", 409);
    if (!SEVERITIES.includes(body.proposedSeverity)
      || body.proposedSeverity === d.severity) fail("VALIDATION");
    this.#checkSeverity(d.category, body.proposedSeverity);
    d.dispute = { proposedSeverity: body.proposedSeverity,
      proposedBy: actor.actorId, reason: this.#reason(body) };
    d.revision += 1;
    d.history.push({ action: "severity_proposed", from: d.state,
      to: d.state, actorId: actor.actorId, role: actor.role,
      note: d.dispute.reason, at: this.now() });
    this.#log(actor, "defect.severity_proposed", { defectId });
    return this.#view(d);
  }
  // গুরুত্বের মতভেদে Architect (বা নিরাপত্তা/সুপার) সিদ্ধান্ত দেন;
  // প্রস্তাবক নিজে সিদ্ধান্ত দিতে পারেন না।
  decideSeverity(actor, defectId, body = {}) {
    this.#role(actor, "architect", "security_reviewer", "super_admin");
    this.#body(body, ["decision", "reason"]);
    this.#writes();
    const d = this.#defect(actor, defectId);
    if (!d.dispute || !OPEN_STATES.includes(d.state))
      fail("INVALID_STATE", 409);
    if (d.dispute.proposedBy === actor.actorId) fail("SELF_DECIDE", 403);
    if (!["accept", "reject"].includes(body.decision)) fail("VALIDATION");
    const reason = this.#reason(body);
    if (body.decision === "accept") d.severity = d.dispute.proposedSeverity;
    d.dispute = null; d.revision += 1;
    d.history.push({ action: `severity_${body.decision}ed`,
      from: d.state, to: d.state, actorId: actor.actorId,
      role: actor.role, note: reason, at: this.now() });
    this.#log(actor, "defect.severity_decided",
      { defectId, decision: body.decision });
    return this.#view(d);
  }
  addComment(actor, defectId, body = {}) {
    this.#role(actor, ...ROLES);
    this.#body(body, ["textBn", "textEn", "idempotencyKey"]);
    this.#writes(); this.#rateCheck(actor);
    const d = this.#defect(actor, defectId);
    const textBn = body.textBn !== undefined
      ? this.#text(body.textBn, 1, 1000) : null;
    const textEn = body.textEn !== undefined
      ? this.#text(body.textEn, 1, 1000) : null;
    if (!textBn && !textEn) fail("VALIDATION");
    return this.#idem(actor, body, () => {
      if (d.comments.length >= LIMITS.maxCommentsPerDefect)
        fail("LIMIT_REACHED", 409);
      const comment = { commentId: this.idGen(),
        authorId: actor.actorId, role: actor.role, textBn, textEn,
        at: this.now() };
      d.comments.push(comment); d.revision += 1;
      this.#log(actor, "defect.commented", { defectId });
      return { comment: structuredClone(comment), defectId };
    }, `comment:${defectId}`);
  }
  addAttachment(actor, defectId, body = {}) {
    this.#role(actor, ...ROLES);
    this.#body(body, ["kind", "ref", "contentType", "sizeBytes",
      "sha256", "idempotencyKey"]);
    this.#writes(); this.#rateCheck(actor);
    const d = this.#defect(actor, defectId);
    if (!ATTACHMENT_KINDS.includes(body.kind)
      || !ATTACHMENT_TYPES[body.kind]?.includes(body.contentType)
      || !REF_RE.test(body.ref ?? "") || body.ref.includes("..")
      || HARMFUL_EXT.test(body.ref) || containsSecret(body.ref)
      || !Number.isInteger(body.sizeBytes) || body.sizeBytes <= 0
      || body.sizeBytes > LIMITS.maxAttachmentBytes
      || !SHA256_RE.test(body.sha256 ?? ""))
      fail("ATTACHMENT_REJECTED", 422);
    return this.#idem(actor, body, () => {
      if (d.attachments.length >= LIMITS.maxAttachmentsPerDefect)
        fail("LIMIT_REACHED", 409);
      const attachment = { attachmentId: this.idGen(), kind: body.kind,
        ref: body.ref, contentType: body.contentType,
        sizeBytes: body.sizeBytes, sha256: body.sha256,
        addedBy: actor.actorId, scanState: "not_scanned",
        contentStored: false, at: this.now() };
      d.attachments.push(attachment); d.revision += 1;
      this.#log(actor, "defect.attachment_added", { defectId });
      return { attachment: structuredClone(attachment), defectId };
    }, `attachment:${defectId}`);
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
    const defects = this.#tenantDefects(actor);
    return { counts: computeCounts(defects),
      verificationBound: this.verificationBound, auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
