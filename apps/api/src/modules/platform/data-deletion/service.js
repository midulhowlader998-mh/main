// ধাপ ৮৩২–৮৩৫ তথ্য মোছা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। মূল নীতি: মোছা মানে লুকানো নয়, আর "মোছা হয়েছে"
// দাবি প্রমাণ ছাড়া নয়। আসল মোছার executor port অসংযুক্ত থাকলে
// প্রতিটি ধাপ pending ও অনুরোধ pending/not_deleted থাকে; পোর্ট
// ধাপভিত্তিক মোছার সূত্র দিয়ে প্রমাণ করলেই কেবল deleted_proven।
// আইনি সংরক্ষণের অংশ মুছে ফেলার ভান নয় — ব্যতিক্রম হিসেবে
// কারণসহ মালিকের কাছেই দৃশ্যমান থাকে, সনদেও থাকে। কোনো সময়-
// প্রতিশ্রুতি দেওয়া হয় না (তারিখ/সময় ক্ষেত্রই নেই)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা: সদস্য/প্রতিষ্ঠান অ্যাডমিন শুধু নিজের হিসাবের অনুরোধ
// করতে পারেন। কর্মী ভূমিকা (privacy_ops/super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied; কর্মী
// অন্যের অনুরোধ তৈরি/নিশ্চিত/প্রত্যাহার করতে পারেন না, শুধু
// একই ভাড়াটের অনুরোধে অনুমোদন/ব্যতিক্রম/কার্যকর (four-eyes)।
export const DELETION_ROLES = Object.freeze([
  "member", "tenant_admin", "privacy_ops", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["privacy_ops", "super_admin"]);
export const REQUEST_STATES = Object.freeze([
  "pending_confirmation", "pending_approval", "pending_execution",
  "executing", "partially_deleted", "execution_failed",
  "blocked_legal", "completed", "completed_with_exceptions",
  "withdrawn",
]);
export const STEP_STATES = Object.freeze([
  "pending", "deleted_proven", "retained_legal", "failed",
]);
// মূল তথ্য, ফাইল, সূচি, ক্যাশ, সেশন/টোকেন, ভাগ-করা লিংক ও
// ব্যাকআপ-পুনরুদ্ধারে আবার মোছার tombstone — সব আলাদা ধাপ।
export const DELETION_CATEGORIES = Object.freeze([
  "profile", "user_content", "files", "search_index", "cache",
  "sessions_tokens", "shared_links", "backup_tombstone",
  "financial_records",
]);
// কর্মী আগে থেকে ব্যতিক্রম বসাতে পারেন শুধু আর্থিক নথিতে;
// অন্য অংশে আইনি আটক শুধু executor-এর নথিভুক্ত উত্তরে আসে।
export const RETENTION_ELIGIBLE = Object.freeze(["financial_records"]);
export const EXCEPTION_REASONS = Object.freeze([
  "legal_retention", "financial_record_retention",
  "tax_record_retention", "legal_claim_hold",
]);
export const CONFIRM_PHRASES = Object.freeze([
  "আমার তথ্য মুছুন", "DELETE MY DATA",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "subjectId", "subject_id", "targetId", "target_id", "accountId",
  "onBehalfOf", "role", "staffGrant", "isAdmin", "superAdmin",
  "status", "state", "deleted", "deletionClaim", "deletedProven",
  "certificate", "certificateRef", "deletionRef", "executorBound",
  "approvedBy", "confirmedBy", "legalHold", "retained",
  "auditChain", "writesEnabled", "killSwitch", "deadline",
  "completionDate", "eta"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const PLACEHOLDER_RE = /\b(todo|tbd|placeholder|lorem ipsum|coming soon)\b|পরে লেখা হবে/i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class DataDeletionService {
  // deletionExecutorPort: async ({tenantId, requestId, subjectId,
  // category}) => {deleted:true, requestId, category, deletionRef}
  // অথবা {retained:true, requestId, category, reasonCode,
  // explanationBn, explanationEn}। আসল ব্যবস্থা থেকে ধাপভিত্তিক
  // মোছা/সংরক্ষণের প্রমাণ আসার একমাত্র পথ। অসংযুক্ত (null) হলে
  // কিছুই মোছা হয় না — সৎ pending/not_deleted।
  constructor({ writesEnabled = true, killSwitch = null,
    deletionExecutorPort = null, executorTimeoutMs = 5000,
    maxRequestsPerTenant = 1000, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.deletionExecutorPort = deletionExecutorPort;
    this.executorTimeoutMs = executorTimeoutMs;
    this.maxRequestsPerTenant = maxRequestsPerTenant;
    this.maxAuditRows = maxAuditRows;
    this.requests = new Map(); // `${tenantId}\0${requestId}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.requestSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !DELETION_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("data_deletion") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  executorBound() {
    return typeof this.deletionExecutorPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে কারণ, ব্যাখ্যা, পরিচয়-সূত্র বা মোছার সূত্র থাকে না।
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
    if (SECRET_RE.test(value)) fail("SECRET_IN_TEXT", 422);
    if (PLACEHOLDER_RE.test(value)) fail("VALIDATION");
    return value.trim();
  }
  #reason(body) {
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    return this.#plain(body.reason, 3, 500);
  }
  #revision(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  // অন্য ভাড়াটের অনুরোধ কারো কাছেই নেই; একই ভাড়াটে অন্য
  // সদস্যের অনুরোধও NOT_FOUND — শুধু মালিক ও বাঁধা কর্মী দেখেন।
  #request(actor, requestId, { ownerOnly = false } = {}) {
    const rec = typeof requestId === "string"
      ? this.requests.get(`${actor.tenantId}\0${requestId}`)
      : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    const owner = rec.subjectId === actor.actorId;
    if (!owner && (ownerOnly || !this.#isStaff(actor)))
      fail("NOT_FOUND", 404);
    return rec;
  }
  #counts(rec) {
    const c = { total: rec.steps.length, deletedProven: 0,
      retainedLegal: 0, pending: 0, failed: 0 };
    for (const s of rec.steps) {
      if (s.status === "deleted_proven") c.deletedProven++;
      else if (s.status === "retained_legal") c.retainedLegal++;
      else if (s.status === "failed") c.failed++;
      else c.pending++;
    }
    return c;
  }
  #view(actor, rec) {
    const counts = this.#counts(rec);
    const owner = rec.subjectId === actor.actorId;
    const scopeComplete =
      rec.categories.length === DELETION_CATEGORIES.length;
    const allSettled = counts.pending === 0 && counts.failed === 0;
    const deletionClaim = counts.deletedProven === 0
      ? "not_deleted"
      : allSettled && counts.retainedLegal > 0
        ? "deleted_with_legal_exceptions"
        : allSettled ? "deleted_proven" : "partially_deleted";
    return {
      requestId: rec.requestId, subjectId: rec.subjectId,
      status: rec.status, deletionClaim,
      // হিসাব মোছা প্রমাণিত শুধু পূর্ণ পরিধি, সব ধাপ প্রমাণিত
      // এবং সনদ জারি হলেই; আংশিক পরিধিতে কখনো নয়।
      accountDeletionProven: scopeComplete && allSettled
        && counts.deletedProven > 0 && counts.retainedLegal === 0
        && rec.certificate !== null,
      scopeComplete, categories: [...rec.categories],
      steps: structuredClone(rec.steps),
      exceptions: structuredClone(rec.exceptions),
      counts,
      reasonBn: owner ? rec.reasonBn : null,
      reasonEn: owner ? rec.reasonEn : null,
      ownerConfirmed: rec.ownerConfirmed,
      approvedBy: rec.approvedBy,
      blocked: rec.blocked ? structuredClone(rec.blocked) : null,
      certificate: rec.certificate
        ? structuredClone(rec.certificate) : null,
      executorBound: this.executorBound(),
      // সময়ের কোনো প্রতিশ্রুতি নেই — ক্ষেত্রটাই সৎভাবে শূন্য।
      completionTimePromise: null,
      revision: rec.revision, auditChain: false,
    };
  }

  // ---- অনুরোধ: লক্ষ্য সবসময় নিজের হিসাব, দেহ থেকে নয় ----
  createRequest(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["categories", "reasonBn", "reasonEn",
      "idempotencyKey"]);
    this.#writable();
    let categories = [...DELETION_CATEGORIES];
    if (body.categories !== undefined) {
      if (!Array.isArray(body.categories)
        || body.categories.length === 0
        || body.categories.length > DELETION_CATEGORIES.length
        || new Set(body.categories).size !== body.categories.length
        || body.categories.some(
          (c) => !DELETION_CATEGORIES.includes(c)))
        fail("VALIDATION");
      categories = DELETION_CATEGORIES
        .filter((c) => body.categories.includes(c));
    }
    const reasonBn = body.reasonBn === undefined
      ? null : this.#plain(body.reasonBn, 3, 500);
    const reasonEn = body.reasonEn === undefined
      ? null : this.#plain(body.reasonEn, 3, 500);
    if ((reasonBn === null) !== (reasonEn === null)) fail("VALIDATION");
    if (body.idempotencyKey !== undefined
      && !REF_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    const scopeHash = digest({ categories, reasonBn, reasonEn,
      idempotencyKey: body.idempotencyKey ?? null });
    const active = [...this.requests.values()].find(
      (r) => r.tenantId === actor.tenantId
        && r.subjectId === actor.actorId
        && !["withdrawn", "completed",
          "completed_with_exceptions"].includes(r.status));
    if (active) {
      if (active.scopeHash === scopeHash)
        return { ...this.#view(actor, active), alreadyExists: true };
      fail("REQUEST_EXISTS", 409);
    }
    const own = [...this.requests.values()]
      .filter((r) => r.tenantId === actor.tenantId).length;
    if (own >= this.maxRequestsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = {
      tenantId: actor.tenantId,
      requestId: `del-${++this.requestSeq}`,
      subjectId: actor.actorId, categories, scopeHash,
      reasonBn, reasonEn, status: "pending_confirmation",
      ownerConfirmed: false, identityProofRef: null,
      approvedBy: null, blocked: null, returnTo: null,
      steps: categories.map((category) => ({
        category, status: "pending", deletionRef: null,
        failureReason: null })),
      exceptions: [], certificate: null, revision: 1,
    };
    this.requests.set(`${actor.tenantId}\0${rec.requestId}`, rec);
    this.#audit(actor, "data_deletion.requested", rec.requestId);
    return { ...this.#view(actor, rec), alreadyExists: false };
  }
  listOwnRequests(actor) {
    this.#actor(actor);
    const requests = [...this.requests.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && r.subjectId === actor.actorId)
      .map((r) => this.#view(actor, r));
    return { requests, total: requests.length, auditChain: false };
  }
  getRequest(actor, requestId) {
    this.#actor(actor);
    return this.#view(actor, this.#request(actor, requestId));
  }
  listExceptions(actor, requestId) {
    this.#actor(actor);
    const rec = this.#request(actor, requestId);
    return { requestId: rec.requestId,
      exceptions: structuredClone(rec.exceptions),
      total: rec.exceptions.length,
      // ব্যতিক্রম লুকানো নয়: মালিক দেখেন কী থাকল ও কেন থাকল।
      visibleToOwner: true, auditChain: false };
  }
  getCertificate(actor, requestId) {
    this.#actor(actor);
    const rec = this.#request(actor, requestId);
    if (!rec.certificate)
      fail("CERTIFICATE_NOT_READY", 409,
        { counts: this.#counts(rec), status: rec.status });
    return { certificate: structuredClone(rec.certificate),
      auditChain: false };
  }
  // মোছা চলাকালে নতুন অধিবেশন আটকানোর সুপারিশ হোস্টের জন্য;
  // যৌথ সার্ভারে যুক্ত না হওয়া পর্যন্ত enforced সৎভাবে false।
  sessionGuard(actor, requestId) {
    this.#actor(actor);
    const rec = this.#request(actor, requestId);
    const active = rec.ownerConfirmed
      && !["withdrawn", "completed",
        "completed_with_exceptions"].includes(rec.status);
    return { requestId: rec.requestId, status: rec.status,
      sessionBlockRecommended: active, enforced: false,
      auditChain: false };
  }

  // ---- নিশ্চিতকরণ ও four-eyes অনুমোদন ----
  confirmRequest(actor, requestId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["confirmation", "identityProofRef",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#request(actor, requestId, { ownerOnly: true });
    if (rec.status === "pending_approval"
      || rec.status === "pending_execution")
      return { ...this.#view(actor, rec), alreadyConfirmed: true };
    if (rec.status !== "pending_confirmation")
      fail("INVALID_STATE", 409);
    this.#revision(rec, body);
    if (!CONFIRM_PHRASES.includes(body.confirmation))
      fail("CONFIRMATION_REQUIRED", 422);
    if (!REF_RE.test(body.identityProofRef ?? "")
      || MARKUP_RE.test(body.identityProofRef)
      || SECRET_RE.test(body.identityProofRef))
      fail("IDENTITY_PROOF_REQUIRED", 422);
    rec.ownerConfirmed = true;
    rec.identityProofRef = body.identityProofRef;
    rec.status = "pending_approval"; rec.revision++;
    this.#audit(actor, "data_deletion.confirmed", rec.requestId);
    return { ...this.#view(actor, rec), alreadyConfirmed: false };
  }
  approveRequest(actor, requestId, body = {}) {
    this.#staff(actor, "privacy_ops", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    this.#writable();
    const reason = this.#reason(body);
    const rec = this.#request(actor, requestId);
    if (rec.subjectId === actor.actorId) fail("SELF_APPROVAL", 403);
    if (rec.status === "pending_execution" && rec.approvedBy)
      return { ...this.#view(actor, rec), alreadyApproved: true };
    if (rec.status !== "pending_approval" || !rec.ownerConfirmed)
      fail("INVALID_STATE", 409);
    this.#revision(rec, body);
    rec.approvedBy = actor.actorId;
    rec.approvalReason = reason;
    rec.status = "pending_execution"; rec.revision++;
    this.#audit(actor, "data_deletion.approved", rec.requestId);
    return { ...this.#view(actor, rec), alreadyApproved: false };
  }

  // ---- আইনি ব্যতিক্রম ও আটক: সৎভাবে দৃশ্যমান, লুকানো নয় ----
  // বন্ধ অবস্থাতেও চলে (সুরক্ষামূলক লেখা), প্রত্যাহারের মতোই।
  recordException(actor, requestId, body = {}) {
    this.#staff(actor, "privacy_ops", "super_admin");
    this.#body(body, ["category", "reasonCode", "explanationBn",
      "explanationEn"]);
    const rec = this.#request(actor, requestId);
    if (rec.subjectId === actor.actorId) fail("SELF_APPROVAL", 403);
    if (["withdrawn", "completed", "completed_with_exceptions",
      "executing"].includes(rec.status)) fail("INVALID_STATE", 409);
    if (!RETENTION_ELIGIBLE.includes(body.category))
      fail("LEGAL_RETENTION", 422);
    if (!EXCEPTION_REASONS.includes(body.reasonCode))
      fail("VALIDATION");
    const explanationBn = this.#plain(body.explanationBn, 10, 1000);
    const explanationEn = this.#plain(body.explanationEn, 10, 1000);
    const step = rec.steps.find((s) => s.category === body.category);
    if (!step) fail("NOT_FOUND", 404);
    if (step.status === "deleted_proven") fail("INVALID_STATE", 409);
    const prior = rec.exceptions.find(
      (e) => e.category === body.category);
    if (prior) {
      if (prior.reasonCode === body.reasonCode
        && prior.explanationBn === explanationBn
        && prior.explanationEn === explanationEn)
        return { ...this.#view(actor, rec), alreadyRecorded: true };
      fail("INVALID_STATE", 409);
    }
    rec.exceptions.push({ category: body.category,
      reasonCode: body.reasonCode, explanationBn, explanationEn,
      recordedBy: actor.actorId, source: "staff" });
    step.status = "retained_legal"; step.failureReason = null;
    rec.revision++;
    this.#audit(actor, "data_deletion.exception_recorded",
      rec.requestId, "blocked");
    return { ...this.#view(actor, rec), alreadyRecorded: false };
  }
  blockRequest(actor, requestId, body = {}) {
    this.#staff(actor, "privacy_ops", "super_admin");
    this.#body(body, ["reasonCode", "explanationBn", "explanationEn"]);
    const rec = this.#request(actor, requestId);
    if (rec.subjectId === actor.actorId) fail("SELF_APPROVAL", 403);
    if (!EXCEPTION_REASONS.includes(body.reasonCode))
      fail("VALIDATION");
    const explanationBn = this.#plain(body.explanationBn, 10, 1000);
    const explanationEn = this.#plain(body.explanationEn, 10, 1000);
    if (rec.status === "blocked_legal")
      return { ...this.#view(actor, rec), alreadyBlocked: true };
    if (["withdrawn", "completed", "completed_with_exceptions",
      "executing"].includes(rec.status)) fail("INVALID_STATE", 409);
    rec.returnTo = rec.status;
    rec.blocked = { reasonCode: body.reasonCode, explanationBn,
      explanationEn, blockedBy: actor.actorId };
    rec.status = "blocked_legal"; rec.revision++;
    this.#audit(actor, "data_deletion.blocked_legal", rec.requestId,
      "blocked");
    return { ...this.#view(actor, rec), alreadyBlocked: false };
  }
  // আটক ছাড়ানো শিথিলতা: আটককারীর থেকে ভিন্ন কর্মী, কারণসহ,
  // এবং বন্ধ অবস্থায় নয়।
  releaseBlock(actor, requestId, body = {}) {
    this.#staff(actor, "privacy_ops", "super_admin");
    this.#body(body, ["reason"]);
    this.#writable();
    this.#reason(body);
    const rec = this.#request(actor, requestId);
    if (rec.status !== "blocked_legal" || !rec.blocked)
      fail("INVALID_STATE", 409);
    if (rec.blocked.blockedBy === actor.actorId
      || rec.subjectId === actor.actorId)
      fail("SELF_APPROVAL", 403);
    rec.status = rec.returnTo ?? "pending_confirmation";
    rec.blocked = null; rec.returnTo = null; rec.revision++;
    this.#audit(actor, "data_deletion.block_released", rec.requestId);
    return this.#view(actor, rec);
  }

  // ---- প্রত্যাহার: কিল-সুইচেও চলবে; প্রমাণিত মোছা ফেরে না ----
  withdrawRequest(actor, requestId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    this.#reason(body);
    const rec = this.#request(actor, requestId, { ownerOnly: true });
    if (rec.status === "withdrawn")
      return { ...this.#view(actor, rec), alreadyWithdrawn: true };
    if (rec.status === "executing"
      || this.#counts(rec).deletedProven > 0
      || ["completed", "completed_with_exceptions"]
        .includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#revision(rec, body);
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "data_deletion.withdrawn", rec.requestId);
    return { ...this.#view(actor, rec), alreadyWithdrawn: false };
  }

  // ---- কার্যকর: executor port-এর প্রমাণ ছাড়া মোছা নয় ----
  async #executeStep(rec, step) {
    if (!this.executorBound())
      return { status: "pending", reason: "port_unbound" };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.deletionExecutorPort({
          tenantId: rec.tenantId, requestId: rec.requestId,
          subjectId: rec.subjectId, category: step.category })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.executorTimeoutMs);
        }),
      ]);
      if (!result || result.requestId !== rec.requestId
        || result.category !== step.category)
        return { status: "failed", reason: "port_mismatch" };
      if (result.retained === true) {
        if (!EXCEPTION_REASONS.includes(result.reasonCode)
          || !isText(result.explanationBn, 10, 1000)
          || !isText(result.explanationEn, 10, 1000)
          || MARKUP_RE.test(result.explanationBn)
          || MARKUP_RE.test(result.explanationEn)
          || SECRET_RE.test(result.explanationBn)
          || SECRET_RE.test(result.explanationEn))
          return { status: "failed", reason: "port_mismatch" };
        return { status: "retained_legal", result };
      }
      if (result.deleted !== true)
        return { status: "failed", reason: "port_declined" };
      if (!REF_RE.test(result.deletionRef ?? "")
        || MARKUP_RE.test(result.deletionRef)
        || SECRET_RE.test(result.deletionRef))
        return { status: "failed", reason: "port_mismatch" };
      return { status: "deleted_proven",
        deletionRef: result.deletionRef.slice(0, 255) };
    } catch {
      return { status: "failed", reason: "port_failed" };
    } finally { clearTimeout(timer); }
  }
  async executeRequest(actor, requestId, body = {}) {
    this.#staff(actor, "privacy_ops", "super_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#request(actor, requestId);
    if (rec.subjectId === actor.actorId) fail("SELF_APPROVAL", 403);
    if (["completed", "completed_with_exceptions"]
      .includes(rec.status))
      return { ...this.#view(actor, rec), alreadyCompleted: true };
    if (rec.status === "blocked_legal")
      fail("LEGAL_RETENTION", 409, { blocked: rec.blocked });
    if (!rec.ownerConfirmed || !rec.approvedBy
      || rec.approvedBy === rec.subjectId)
      fail("APPROVAL_REQUIRED", 409);
    if (!["pending_execution", "partially_deleted",
      "execution_failed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#revision(rec, body);
    rec.status = "executing"; rec.revision++;
    for (const step of rec.steps) {
      if (step.status === "deleted_proven"
        || step.status === "retained_legal") continue;
      const verdict = await this.#executeStep(rec, step);
      if (verdict.status === "deleted_proven") {
        step.status = "deleted_proven";
        step.deletionRef = verdict.deletionRef;
        step.failureReason = null;
      } else if (verdict.status === "retained_legal") {
        step.status = "retained_legal"; step.failureReason = null;
        if (!rec.exceptions.some(
          (e) => e.category === step.category))
          rec.exceptions.push({ category: step.category,
            reasonCode: verdict.result.reasonCode,
            explanationBn: verdict.result.explanationBn.trim(),
            explanationEn: verdict.result.explanationEn.trim(),
            recordedBy: actor.actorId, source: "executor" });
      } else if (verdict.status === "pending") {
        step.status = "pending";
        step.failureReason = verdict.reason;
      } else {
        step.status = "failed";
        step.failureReason = verdict.reason;
      }
    }
    const counts = this.#counts(rec);
    if (counts.pending === 0 && counts.failed === 0) {
      rec.status = counts.retainedLegal > 0
        ? "completed_with_exceptions" : "completed";
      // সনদ শুধু সব ধাপ নিষ্পত্তি হলেই; ব্যতিক্রম সনদেও থাকে,
      // তাই "সব মুছেছে" ভুয়া দাবি সনদ থেকেও হয় না।
      rec.certificate = {
        certificateRef: `cert:${rec.requestId}`,
        requestId: rec.requestId, subjectId: rec.subjectId,
        counts, categories: [...rec.categories],
        deletionRefs: rec.steps
          .filter((s) => s.status === "deleted_proven")
          .map((s) => ({ category: s.category,
            deletionRef: s.deletionRef })),
        exceptions: structuredClone(rec.exceptions),
        backupTombstoneProven: rec.steps.some(
          (s) => s.category === "backup_tombstone"
            && s.status === "deleted_proven"),
        restoreReplayRequired: rec.steps.some(
          (s) => s.category === "backup_tombstone"
            && s.status === "deleted_proven"),
        completionTimePromise: null, auditChain: false,
      };
    } else if (counts.deletedProven > 0 || counts.retainedLegal > 0) {
      rec.status = "partially_deleted";
    } else if (counts.failed > 0) {
      rec.status = "execution_failed";
    } else {
      // পোর্ট অসংযুক্ত: সৎ pending, কিছুই মোছা হয়নি।
      rec.status = "pending_execution";
    }
    rec.revision++;
    this.#audit(actor, `data_deletion.execution_${rec.status}`,
      rec.requestId,
      rec.status.startsWith("completed") ? "ok" : "blocked");
    return { ...this.#view(actor, rec), alreadyCompleted: false };
  }

  opsList(actor) {
    this.#staff(actor, "privacy_ops", "super_admin");
    const requests = [...this.requests.values()]
      .filter((r) => r.tenantId === actor.tenantId)
      .map((r) => this.#view(actor, r));
    return { requests, total: requests.length,
      withExceptions: requests
        .filter((r) => r.exceptions.length > 0).length,
      auditChain: false };
  }
  screenData(actor, requestId = null) {
    this.#actor(actor);
    const own = this.listOwnRequests(actor);
    const request = requestId ? this.getRequest(actor, requestId)
      : (own.requests[own.requests.length - 1] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), requests: own.requests,
      request, writesFrozen: this.#frozen(),
      executorBound: this.executorBound(), auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "super_admin");
    const own = [...this.requests.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of REQUEST_STATES) byStatus[s] = 0;
    for (const r of own) byStatus[r.status]++;
    const steps = own.flatMap((r) => r.steps);
    return { requests: own.length, byStatus,
      steps: steps.length,
      deletedProvenSteps: steps
        .filter((s) => s.status === "deleted_proven").length,
      retainedLegalSteps: steps
        .filter((s) => s.status === "retained_legal").length,
      certificates: own.filter((r) => r.certificate).length,
      executorBound: this.executorBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
