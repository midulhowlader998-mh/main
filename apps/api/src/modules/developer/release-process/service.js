// ধাপ ৭৫১–৭৫৫ প্রকাশ প্রক্রিয়া সেবা-স্তর: প্রকাশ-প্রার্থী,
// প্রমাণ-সূত্রসহ যাচাই-তালিকার দরজা, চার-চোখ অনুমোদন,
// ধাপে ধাপে ঘোষণামূলক প্রকাশ ও ফিরিয়ে নেওয়া। বিদ্যমান
// developer মডিউল (আপডেট, রিগ্রেশন, নিরাপত্তা-স্ক্যানসহ)
// শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// নিয়মের ভিত্তি:
// - প্রকাশ ঘোষণামূলক মাত্র: এই মডিউল কোনো সার্ভারে কোড
//   বসায় না। সব উত্তরে live: false এবং প্রয়োগের সংখ্যা
//   অজানা (null); "সম্পূর্ণ" মানে ঘোষিত ধাপ শেষ, সবার
//   কাছে পৌঁছেছে এমন দাবি নয়।
// - যাচাই-দরজা নির্দিষ্ট সাতটি: স্বয়ংক্রিয় পরীক্ষা,
//   রিগ্রেশন, নিরাপত্তা-স্ক্যান, লাইসেন্স, গুরুতর ত্রুটি
//   শূন্য, স্থানান্তর পরীক্ষিত, ফেরার পথ প্রস্তুত। প্রতিটিতে
//   প্রমাণের সূত্র (evidence ref) বাধ্যতামূলক; সূত্র ছাড়া
//   পাস নেই, মওকুফ (waiver) নেই — দরজা fail-closed।
// - প্রমাণ-সূত্র শুধু সূত্র: যাচাই-পোর্ট বাঁধা না থাকলে
//   evidenceVerified: false ঘোষিত থাকে, সূত্র যাচাই হয়েছে
//   বলে দাবি নয়। পোর্ট বাঁধা থাকলে তার রায়ই চলে; পোর্ট
//   নীরব/বিকৃত/অস্বীকার করলে দরজা ব্যর্থ, পাস নয়।
// - নিরাপত্তা ও লাইসেন্স দরজা নির্মাতা নিজে সত্যায়িত
//   করতে পারেন না। চার-চোখ অনুমোদন: প্রকাশ-আসন ও
//   নিরাপত্তা-আসন, দুজন আলাদা মানুষ, কেউই নির্মাতা নন।
// - দরজা বা প্রার্থী বদলালে অনুমোদন বাতিল হয়ে আবার
//   খসড়ায় ফেরে — পুরনো অনুমোদনে বদলে-যাওয়া প্রকাশ নয়।
// - একই সংস্করণ দুবার নয়। ফেরার সংস্করণ বাধ্যতামূলক ও
//   ছোট। স্থানান্তর থাকলে পেছন-সামঞ্জস্য ঘোষণা বাধ্যতামূলক।
// - নতুন লেখা বন্ধ থাকলেও বিরতি, থামানো, রোলব্যাক ও
//   বাতিল চলে — নিরাপত্তার পথ বন্ধ নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const RELEASE_ROLES = Object.freeze(
  ["developer", "reviewer", "security_reviewer", "super_admin"]);
export const RELEASE_STATES = Object.freeze([
  "draft", "in_review", "approved", "rolling_out", "paused",
  "completed", "halted", "rolled_back", "rejected", "cancelled",
]);
export const CHECKLIST_GATES = Object.freeze([
  "automated_tests", "regression", "security_scan", "license",
  "critical_defects_zero", "migration_tested", "rollback_ready",
]);
// নির্মাতা নিজে সত্যায়িত করতে পারেন না এমন দরজা।
export const INDEPENDENT_GATES = Object.freeze(
  ["security_scan", "license"]);
export const APPROVAL_SLOTS = Object.freeze(["release", "security"]);
export const HALT_REASON_CODES = Object.freeze([
  "defect_found", "security_issue", "compatibility_issue",
  "operator_decision",
]);
export const REJECT_REASON_CODES = Object.freeze([
  "checklist_insufficient", "risk_too_high", "scope_changed",
  "operator_decision",
]);
export const ROLLBACK_REASON_CODES = Object.freeze([
  "defect_found", "security_issue", "data_risk",
  "operator_decision",
]);
export const TENANT_LIMITS = Object.freeze({
  maxCandidates: 100, minStages: 2, maxStages: 5,
});

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId",
  "actor_id", "role", "ownerId", "owner_id", "createdBy",
  "approvedBy", "approvals", "gates", "checklist", "state",
  "status", "currentPercent", "stageIndex", "percent",
  "delivered", "applied", "appliedCount", "live", "isAdmin",
  "superAdmin", "auditChain", "writesEnabled", "killSwitch",
  "evidenceVerified", "verification", "gateStatus",
  "fourEyesComplete", "signature", "signed", "__proto__",
  "constructor", "prototype"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{7,64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const EVIDENCE_REF_RE =
  /^[A-Za-z0-9][A-Za-z0-9._/-]{2,127}$/;
const SECRET_SHAPE =
  /(-----BEGIN|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/;
const PUBLIC_STATES = ["rolling_out", "paused", "completed",
  "halted", "rolled_back"];

export function parseReleaseVersion(v) {
  const m = typeof v === "string" && v.match(SEMVER_RE);
  if (!m) fail("INVALID_VERSION");
  return { major: +m[1], minor: +m[2], patch: +m[3] };
}
export function compareReleaseVersion(a, b) {
  const x = parseReleaseVersion(a), y = parseReleaseVersion(b);
  for (const k of ["major", "minor", "patch"])
    if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  return 0;
}
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t)
    && !SECRET_SHAPE.test(t) ? t : null;
};
const cleanEvidenceRef = (v) =>
  typeof v === "string" && EVIDENCE_REF_RE.test(v)
    && !v.includes("..") && !SECRET_SHAPE.test(v) ? v : null;
const digest = (parts) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex");

export class ReleaseProcessService {
  // evidencePort বাঁধা থাকলে প্রমাণ-সূত্র তার কাছেই যাচাই
  // হয়; অসংযুক্ত থাকলে সূত্র সত্যায়িত-মাত্র, যাচাই-দাবি
  // নেই। killSwitch-এর "release_process" পতাকা শুধু নতুন
  // লেখা আটকায়, নিরাপত্তার পথ কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, evidencePort = null,
    rateLimit = { limit: 60, windowSec: 60 },
    maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.evidencePort = evidencePort;
    this.rateLimit = rateLimit;
    this.maxAuditRows = maxAuditRows;
    this.candidates = new Map(); // `${tenantId}\0${id}` -> rec
    this.idempotency = new Map();
    this.hits = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !RELEASE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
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
      try {
        return this.killSwitch.isEnabled("release_process")
          === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  evidencePortBound() {
    return Boolean(this.evidencePort
      && (typeof this.evidencePort === "function"
        || typeof this.evidencePort.verify === "function"));
  }
  #rate(a) {
    const key = `${a.tenantId}\u0000${a.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? [])
      .filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      this.hits.set(key, hits);
      fail("RATE_LIMITED", 429, { retryAfterSec: Math.max(1,
        Math.ceil((hits[0] + this.rateLimit.windowSec * 1000
          - this.now()) / 1000)) });
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }
  // অডিটে শুধু পরিচয়, কাজ ও ফল: প্রকাশ-নোট বা প্রমাণ-সূত্র
  // কখনো নয়।
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, tenantId, actorId, action,
      targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed);
      this.auditDropped += removed;
    }
  }
  #key(t, id) { return `${t}\u0000${id}`; }
  #privileged(a, rec) {
    return rec.createdBy === a.actorId || a.role === "reviewer"
      || a.role === "security_reviewer"
      || a.role === "super_admin";
  }
  // অন্য ভাড়াটের বা অদৃশ্য খসড়া: অস্তিত্ব-ফাঁস ছাড়া NOT_FOUND।
  #find(a, releaseId) {
    if (!SLUG_RE.test(releaseId ?? "")) fail("NOT_FOUND", 404);
    const rec = this.candidates.get(this.#key(a.tenantId, releaseId));
    if (!rec) fail("NOT_FOUND", 404);
    if (!this.#privileged(a, rec)
      && !PUBLIC_STATES.includes(rec.state)) fail("NOT_FOUND", 404);
    return rec;
  }
  #gateRows(rec) {
    return CHECKLIST_GATES.map((gate) => {
      const g = rec.gates[gate];
      return { gate, status: g.status,
        evidenceRef: g.evidenceRef, attestedBy: g.attestedBy,
        evidenceVerified: g.evidenceVerified,
        verification: g.verification };
    });
  }
  #checklist(rec) {
    const gates = this.#gateRows(rec);
    const passed = gates.filter((g) => g.status === "passed").length;
    return { gates, total: gates.length, passed,
      failed: gates.filter((g) => g.status === "failed").length,
      pending: gates.filter((g) => g.status === "pending").length,
      complete: passed === gates.length,
      evidencePortBound: this.evidencePortBound() };
  }
  #fourEyes(rec) {
    const release = rec.approvals.release ?? null;
    const security = rec.approvals.security ?? null;
    return { required: 2,
      approvals: { release, security },
      complete: Boolean(release && security
        && release !== security
        && release !== rec.createdBy
        && security !== rec.createdBy) };
  }
  #public(rec) {
    return { releaseId: rec.releaseId, version: rec.version,
      rollbackVersion: rec.rollbackVersion,
      rollback: { fromVersion: rec.version,
        toVersion: rec.rollbackVersion,
        path: `/api/developer/release-process/candidates/${rec.releaseId}/rollback`,
        declarative: true, live: false },
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      notesBn: rec.notesBn, notesEn: rec.notesEn,
      sourceCommit: rec.sourceCommit,
      contentHash: rec.contentHash,
      hasMigration: rec.hasMigration,
      backwardCompatible: rec.backwardCompatible,
      state: rec.state,
      stages: [...rec.stages], stageIndex: rec.stageIndex,
      currentPercent: rec.currentPercent,
      haltReasonCode: rec.haltReasonCode,
      rejectReasonCode: rec.rejectReasonCode,
      rollbackReasonCode: rec.rollbackReasonCode,
      createdBy: rec.createdBy,
      checklist: this.#checklist(rec),
      fourEyes: this.#fourEyes(rec),
      delivery: { state: "declarative_only", live: false,
        appliedCount: null } };
  }
  #validateFields(body, base = {}) {
    const version = base.version ?? body.version;
    parseReleaseVersion(version);
    const rollbackVersion =
      body.rollbackVersion ?? base.rollbackVersion;
    if (typeof rollbackVersion !== "string"
      || !SEMVER_RE.test(rollbackVersion)
      || compareReleaseVersion(rollbackVersion, version) >= 0)
      fail("ROLLBACK_VERSION_REQUIRED");
    const titleBn = cleanText(body.titleBn ?? base.titleBn, 200);
    const titleEn = cleanText(body.titleEn ?? base.titleEn, 200);
    if (!titleBn || !titleEn) fail("VALIDATION");
    const notesBn = cleanText(body.notesBn ?? base.notesBn, 4000);
    const notesEn = cleanText(body.notesEn ?? base.notesEn, 4000);
    if (!notesBn || !notesEn) fail("NOTES_REQUIRED");
    const sourceCommit = body.sourceCommit ?? base.sourceCommit;
    if (!COMMIT_RE.test(sourceCommit ?? "")) fail("VALIDATION");
    const contentHash = body.contentHash ?? base.contentHash;
    if (!HASH_RE.test(contentHash ?? "")) fail("VALIDATION");
    const hasMigration =
      body.hasMigration ?? base.hasMigration ?? false;
    if (typeof hasMigration !== "boolean") fail("VALIDATION");
    const backwardCompatible = body.backwardCompatible
      ?? base.backwardCompatible ?? false;
    if (typeof backwardCompatible !== "boolean") fail("VALIDATION");
    if (hasMigration && !backwardCompatible)
      fail("MIGRATION_NOT_COMPATIBLE", 409);
    const stages = body.stages ?? base.stages;
    if (!Array.isArray(stages)
      || stages.length < TENANT_LIMITS.minStages
      || stages.length > TENANT_LIMITS.maxStages
      || stages.some((s) => !Number.isInteger(s) || s < 1 || s > 100)
      || stages[stages.length - 1] !== 100
      || stages.some((s, i) => i > 0 && s <= stages[i - 1]))
      fail("INVALID_STAGES");
    return { version, rollbackVersion, titleBn, titleEn,
      notesBn, notesEn, sourceCommit, contentHash,
      hasMigration, backwardCompatible, stages: [...stages] };
  }
  // বদলের পর পুরনো অনুমোদন থাকে না: খসড়ায় ফেরত।
  #resetReview(rec) {
    const had = rec.state !== "draft"
      || rec.approvals.release || rec.approvals.security;
    rec.state = "draft";
    rec.approvals = { release: null, security: null };
    return had;
  }

  // ---- প্রকাশ-প্রার্থী ----
  createCandidate(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["releaseId", "version", "rollbackVersion",
      "titleBn", "titleEn", "notesBn", "notesEn", "sourceCommit",
      "contentHash", "hasMigration", "backwardCompatible",
      "stages", "idempotencyKey"]);
    this.#writable(); this.#rate(a);
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(body.releaseId ?? "")) fail("VALIDATION");
    const fields = this.#validateFields(body);
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const fingerprint = digest([body.releaseId, fields.version,
      fields.rollbackVersion, fields.titleBn, fields.titleEn,
      fields.notesBn, fields.notesEn, fields.sourceCommit,
      fields.contentHash, String(fields.hasMigration),
      String(fields.backwardCompatible), fields.stages.join(",")]);
    if (idem) {
      const prior = this.idempotency.get(
        this.#key(a.tenantId, `${a.actorId}\u0000${idem}`));
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail("IDEMPOTENCY_CONFLICT", 409);
        const rec = this.candidates.get(
          this.#key(a.tenantId, prior.releaseId));
        return { ...this.#public(rec), duplicate: true };
      }
    }
    if (this.candidates.has(this.#key(a.tenantId, body.releaseId)))
      fail("CANDIDATE_EXISTS", 409);
    const mine = [...this.candidates.values()]
      .filter((r) => r.tenantId === a.tenantId);
    if (mine.length >= TENANT_LIMITS.maxCandidates)
      fail("LIMIT_REACHED", 409);
    if (mine.some((r) => r.version === fields.version))
      fail("VERSION_EXISTS", 409);
    const gates = {};
    for (const gate of CHECKLIST_GATES)
      gates[gate] = { status: "pending", evidenceRef: null,
        attestedBy: null, evidenceVerified: false,
        verification: "not_attested" };
    const rec = { tenantId: a.tenantId, releaseId: body.releaseId,
      ...fields, state: "draft", stageIndex: null,
      currentPercent: 0, haltReasonCode: null,
      rejectReasonCode: null, rollbackReasonCode: null,
      createdBy: a.actorId, gates,
      approvals: { release: null, security: null } };
    this.candidates.set(this.#key(a.tenantId, rec.releaseId), rec);
    if (idem) this.idempotency.set(
      this.#key(a.tenantId, `${a.actorId}\u0000${idem}`),
      { fingerprint, releaseId: rec.releaseId });
    this.#audit(a.tenantId, a.actorId, "candidate.create",
      rec.releaseId, "draft");
    return { ...this.#public(rec), duplicate: false };
  }
  listCandidates(actor) {
    const a = this.#actor(actor);
    const rows = [...this.candidates.values()].filter((r) =>
      r.tenantId === a.tenantId
      && (this.#privileged(a, r)
        || PUBLIC_STATES.includes(r.state)));
    return { candidates: rows.map((r) => this.#public(r)),
      total: rows.length };
  }
  getCandidate(actor, releaseId) {
    const a = this.#actor(actor);
    return this.#public(this.#find(a, releaseId));
  }
  checks(actor, releaseId) {
    const a = this.#actor(actor);
    const rec = this.#find(a, releaseId);
    return { releaseId: rec.releaseId, version: rec.version,
      state: rec.state, checklist: this.#checklist(rec),
      fourEyes: this.#fourEyes(rec),
      canSubmit: rec.state === "draft"
        && this.#checklist(rec).complete,
      canRollout: rec.state === "approved"
        && this.#checklist(rec).complete
        && this.#fourEyes(rec).complete,
      live: false };
  }
  updateCandidate(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["rollbackVersion", "titleBn", "titleEn",
      "notesBn", "notesEn", "sourceCommit", "contentHash",
      "hasMigration", "backwardCompatible", "stages"]);
    this.#writable(); this.#rate(a);
    const rec = this.#find(a, releaseId);
    if (a.role !== "developer" || rec.createdBy !== a.actorId)
      fail("FORBIDDEN", 403);
    if (!["draft", "in_review", "approved"].includes(rec.state))
      fail("INVALID_STATE", 409);
    const fields = this.#validateFields(body, rec);
    Object.assign(rec, fields);
    const reset = this.#resetReview(rec);
    this.#audit(a.tenantId, a.actorId, "candidate.update",
      releaseId, reset ? "re_review" : "ok");
    return { ...this.#public(rec), reReviewRequired: reset };
  }
  cancelCandidate(actor, releaseId) {
    const a = this.#actor(actor);
    const rec = this.#find(a, releaseId);
    if (!(a.role === "super_admin"
      || (a.role === "developer" && rec.createdBy === a.actorId)))
      fail("FORBIDDEN", 403);
    if (rec.state === "cancelled")
      return { ...this.#public(rec), duplicate: true };
    if (!["draft", "in_review", "approved"].includes(rec.state))
      fail("INVALID_STATE", 409);
    rec.state = "cancelled";
    this.#audit(a.tenantId, a.actorId, "candidate.cancel",
      releaseId, "cancelled");
    return { ...this.#public(rec), duplicate: false };
  }

  // ---- যাচাই-দরজা ----
  async attestGate(actor, releaseId, gate, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["outcome", "evidenceRef"]);
    this.#writable(); this.#rate(a);
    if (!CHECKLIST_GATES.includes(gate)) fail("UNKNOWN_GATE", 404);
    const rec = this.#find(a, releaseId);
    if (!["draft", "in_review", "approved"].includes(rec.state))
      fail("INVALID_STATE", 409);
    if (!["passed", "failed"].includes(body.outcome))
      fail("VALIDATION");
    const evidenceRef = cleanEvidenceRef(body.evidenceRef);
    if (!evidenceRef) fail("EVIDENCE_REF_REQUIRED");
    if (INDEPENDENT_GATES.includes(gate)
      && rec.createdBy === a.actorId)
      fail("GATE_SELF_ATTEST", 403);
    if (INDEPENDENT_GATES.includes(gate)
      && a.role === "developer") fail("FORBIDDEN", 403);
    if (!INDEPENDENT_GATES.includes(gate)
      && !(a.role === "reviewer" || a.role === "super_admin"
        || (a.role === "developer"
          && rec.createdBy === a.actorId)))
      fail("FORBIDDEN", 403);
    let status = body.outcome;
    let evidenceVerified = false;
    let verification = "unbound_attested";
    if (this.evidencePortBound()) {
      let verdict = null;
      try {
        const verify = typeof this.evidencePort === "function"
          ? this.evidencePort : this.evidencePort.verify;
        verdict = await verify.call(this.evidencePort,
          { tenantId: a.tenantId, releaseId: rec.releaseId,
            version: rec.version, gate, evidenceRef });
      } catch { verdict = null; }
      if (verdict && verdict.verified === true) {
        evidenceVerified = true; verification = "port_verified";
      } else {
        // পোর্ট নীরব/বিকৃত/অস্বীকার: দরজা ব্যর্থ, পাস নয়।
        status = "failed"; verification = "port_unverified";
      }
    }
    rec.gates[gate] = { status, evidenceRef,
      attestedBy: a.actorId, evidenceVerified, verification };
    const reset = this.#resetReview(rec);
    this.#audit(a.tenantId, a.actorId, "gate.attest",
      releaseId, `${gate}:${status}`);
    return { releaseId: rec.releaseId, gate, status,
      evidenceRef, attestedBy: a.actorId, evidenceVerified,
      verification, state: rec.state, reReviewRequired: reset,
      checklist: this.#checklist(rec), live: false };
  }

  // ---- পর্যালোচনা ও চার-চোখ অনুমোদন ----
  submitForReview(actor, releaseId) {
    const a = this.#actor(actor);
    this.#writable(); this.#rate(a);
    const rec = this.#find(a, releaseId);
    if (a.role !== "developer" || rec.createdBy !== a.actorId)
      fail("FORBIDDEN", 403);
    if (rec.state !== "draft") fail("INVALID_STATE", 409);
    if (!this.#checklist(rec).complete)
      fail("CHECKLIST_INCOMPLETE", 409,
        { pending: this.#gateRows(rec)
            .filter((g) => g.status !== "passed")
            .map((g) => g.gate) });
    rec.state = "in_review";
    this.#audit(a.tenantId, a.actorId, "candidate.submit",
      releaseId, "in_review");
    return this.#public(rec);
  }
  approve(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["slot"]);
    this.#writable(); this.#rate(a);
    const rec = this.#find(a, releaseId);
    if (!APPROVAL_SLOTS.includes(body.slot)) fail("VALIDATION");
    const slotRoles = body.slot === "security"
      ? ["security_reviewer", "super_admin"]
      : ["reviewer", "super_admin"];
    if (!slotRoles.includes(a.role)) fail("FORBIDDEN", 403);
    if (rec.state !== "in_review") fail("INVALID_STATE", 409);
    if (a.actorId === rec.createdBy)
      fail("FOUR_EYES_REQUIRED", 403);
    const other = body.slot === "security" ? "release" : "security";
    if (rec.approvals[other] === a.actorId)
      fail("FOUR_EYES_REQUIRED", 403);
    if (rec.approvals[body.slot]) {
      if (rec.approvals[body.slot] === a.actorId)
        return { ...this.#public(rec), duplicate: true };
      fail("APPROVAL_SLOT_TAKEN", 409);
    }
    rec.approvals[body.slot] = a.actorId;
    const complete = this.#fourEyes(rec).complete;
    if (complete) rec.state = "approved";
    this.#audit(a.tenantId, a.actorId, "candidate.approve",
      releaseId, complete ? "approved" : body.slot);
    return { ...this.#public(rec), duplicate: false };
  }
  reject(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reasonCode"]);
    this.#writable(); this.#rate(a);
    const rec = this.#find(a, releaseId);
    if (!["reviewer", "security_reviewer", "super_admin"]
      .includes(a.role)) fail("FORBIDDEN", 403);
    if (a.actorId === rec.createdBy) fail("FORBIDDEN", 403);
    if (!REJECT_REASON_CODES.includes(body.reasonCode))
      fail("REASON_REQUIRED");
    if (rec.state !== "in_review") fail("INVALID_STATE", 409);
    rec.state = "rejected";
    rec.rejectReasonCode = body.reasonCode;
    this.#audit(a.tenantId, a.actorId, "candidate.reject",
      releaseId, body.reasonCode);
    return this.#public(rec);
  }

  // ---- ধাপে প্রকাশ (ঘোষণামূলক) ----
  #rolloutActor(a, rec) {
    const allowed = a.role === "super_admin"
      || (a.role === "developer" && rec.createdBy === a.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
  }
  #safetyActor(a, rec) {
    if (["reviewer", "security_reviewer"].includes(a.role)) return;
    this.#rolloutActor(a, rec);
  }
  startRollout(actor, releaseId) {
    const a = this.#actor(actor); this.#writable(); this.#rate(a);
    const rec = this.#find(a, releaseId);
    this.#rolloutActor(a, rec);
    if (rec.state !== "approved") fail("INVALID_STATE", 409);
    // অনুমোদনের পরও দরজা ও চার-চোখ আবার মিলিয়ে দেখা হয়।
    if (!this.#checklist(rec).complete)
      fail("CHECKLIST_INCOMPLETE", 409);
    if (!this.#fourEyes(rec).complete)
      fail("FOUR_EYES_REQUIRED", 409);
    rec.state = "rolling_out"; rec.stageIndex = 0;
    rec.currentPercent = rec.stages[0];
    this.#audit(a.tenantId, a.actorId, "rollout.start",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  advanceRollout(actor, releaseId) {
    const a = this.#actor(actor); this.#writable(); this.#rate(a);
    const rec = this.#find(a, releaseId);
    this.#rolloutActor(a, rec);
    if (rec.state !== "rolling_out") fail("INVALID_STATE", 409);
    rec.stageIndex += 1;
    rec.currentPercent = rec.stages[rec.stageIndex];
    if (rec.currentPercent === 100) rec.state = "completed";
    this.#audit(a.tenantId, a.actorId, "rollout.advance",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  // বিরতি/থামানো/রোলব্যাক নিরাপত্তার পথ: লেখা বন্ধেও চলে।
  pauseRollout(actor, releaseId) {
    const a = this.#actor(actor);
    const rec = this.#find(a, releaseId);
    this.#safetyActor(a, rec);
    if (rec.state !== "rolling_out") fail("INVALID_STATE", 409);
    rec.state = "paused";
    this.#audit(a.tenantId, a.actorId, "rollout.pause",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  resumeRollout(actor, releaseId) {
    const a = this.#actor(actor); this.#writable(); this.#rate(a);
    const rec = this.#find(a, releaseId);
    this.#rolloutActor(a, rec);
    if (rec.state !== "paused") fail("INVALID_STATE", 409);
    rec.state = "rolling_out";
    this.#audit(a.tenantId, a.actorId, "rollout.resume",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  haltRollout(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reasonCode"]);
    const rec = this.#find(a, releaseId);
    this.#safetyActor(a, rec);
    if (!HALT_REASON_CODES.includes(body.reasonCode))
      fail("REASON_REQUIRED");
    if (rec.state !== "rolling_out" && rec.state !== "paused")
      fail("INVALID_STATE", 409);
    rec.state = "halted"; rec.haltReasonCode = body.reasonCode;
    this.#audit(a.tenantId, a.actorId, "rollout.halt",
      releaseId, body.reasonCode);
    return this.#public(rec);
  }
  rollback(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reasonCode"]);
    const rec = this.#find(a, releaseId);
    this.#safetyActor(a, rec);
    if (rec.state === "rolled_back")
      return { ...this.#public(rec), duplicate: true,
        rolledBack: true };
    if (!ROLLBACK_REASON_CODES.includes(body.reasonCode))
      fail("REASON_REQUIRED");
    if (!["rolling_out", "paused", "completed", "halted"]
      .includes(rec.state)) fail("INVALID_STATE", 409);
    rec.state = "rolled_back";
    rec.rollbackReasonCode = body.reasonCode;
    this.#audit(a.tenantId, a.actorId, "candidate.rollback",
      releaseId, `${rec.version}->${rec.rollbackVersion}`);
    return { ...this.#public(rec), duplicate: false,
      rolledBack: true };
  }

  // ---- অডিট ও পরিসংখ্যান ----
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (!["super_admin", "reviewer", "security_reviewer"]
      .includes(a.role)) fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length,
      dropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = [...this.candidates.values()]
      .filter((r) => r.tenantId === a.tenantId);
    const count = (s) => rows.filter((r) => r.state === s).length;
    return { tenantId: a.tenantId, candidates: rows.length,
      inReview: count("in_review"), approved: count("approved"),
      rollingOut: count("rolling_out"),
      completed: count("completed"), halted: count("halted"),
      rolledBack: count("rolled_back"),
      rejected: count("rejected"),
      evidencePortBound: this.evidencePortBound(),
      deliveryLive: false, auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
