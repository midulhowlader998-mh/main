// ধাপ ৮২৭–৮৩০ গোপনীয়তা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। শিশু সুরক্ষা সবার আগে: শিশু হিসাবে ঐচ্ছিক সম্মতি দেওয়ার
// পথ নেই (অভিভাবকের সম্মতি প্রমাণিত নয়), প্রত্যাহার সবসময় চলে।
// সম্মতি ছাড়া এই মডিউল সংগ্রহের অনুমতি দেয় না; অন্য ঘোষিত ভিত্তির
// সিদ্ধান্ত unknown ও legalBasisProven:false। আইনি পরামর্শ নয়।
// - ভূমিকা ভাড়াটে-সদস্যপদ থেকে; কর্মী ভূমিকায় staff grant বাঁধা
//   না থাকলে denied — দেহের role কখনো নয়।
// - অন্যের/অন্য ভাড়াটের রেকর্ড NOT_FOUND। পরিচয়/পূরণ/বিজ্ঞপ্তি
//   পোর্ট অসংযুক্ত হলে unknown/not_sent, সাফল্যের দাবি নয়।
// - kill-switch বন্ধ থাকলেও সম্মতি-প্রত্যাহার, অনুরোধ-প্রত্যাহার,
//   উদ্দেশ্য-অবসর ও বিজ্ঞপ্তি-প্রত্যাহার চলে। সময়ের প্রতিশ্রুতি নেই।
import { createHash, randomBytes } from "node:crypto";
import { fail } from "./errors.js";
import {
  PRIVACY_ROLES, STAFF_ROLES, DATA_CATEGORIES,
  CHILD_FORBIDDEN_CATEGORIES, SENSITIVE_CATEGORIES, DECLARED_BASES,
  RETENTION_CLASSES, REQUEST_TYPES, REJECT_REASONS, DISCLAIMER,
  hasMarkup, noticeStructuralErrors, emptyNotice, evaluateNoticeGate,
} from "./catalog.js";

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "membership", "staffGrant", "status", "state", "subjectId",
  "ownerId", "createdBy", "assigneeId", "verified", "identityVerified",
  "guardianId", "guardianConsent", "onBehalfOf", "consentFor",
  "purposeKeysAll", "acceptAll", "preTicked", "dataSale", "sale",
  "legalAdvice", "lawyerReviewed", "legalBasisProven", "auditChain",
  "writesEnabled", "killSwitch", "disclaimer", "dueAt", "deadline",
  "slaDays", "fulfilled", "erased", "delivered", "sent", "password",
  "token", "apiKey", "secret", "authorization", "cookie",
  "createdAt", "updatedAt", "backdate", "effectiveDate"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SECRET_RES = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bghp_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bAKIA[A-Z0-9]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/i,
  /(?:api[-_ ]?key|password|passwd|secret|token|পাসওয়ার্ড)\s*[:=]\s*\S{8,}/i,
];
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_RE = /(?:\+?880|0)1[3-9]\d{8}\b/;
const parseVersion = (v) => {
  const m = typeof v === "string" && v.match(SEMVER_RE);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const cmpVersion = (a, b) => {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const isObj = (v) => v !== null && typeof v === "object"
  && !Array.isArray(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class PrivacyService {
  // identityPort: async ({requestId,tenantId,subjectId}) ->
  //   {verified:true}; fulfilmentPort: async ({requestId,tenantId,
  //   subjectId,type,purposeKeys}) -> {completed,partial?,
  //   retainedCategories?}; notificationPort: async ({event,
  //   requestId,tenantId,recipientActorId}) -> {delivered:true}।
  // কোনো পোর্টেই অনুরোধের বিবরণ বা যোগাযোগের তথ্য যায় না।
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, identityPort = null, fulfilmentPort = null,
    notificationPort = null,
    rateLimit = { limit: 10, windowSec: 3600 },
    maxPurposes = 500, maxNotices = 200, maxRequests = 100000,
    maxAuditRows = 5000, maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.identityPort = identityPort;
    this.fulfilmentPort = fulfilmentPort;
    this.notificationPort = notificationPort;
    this.rateLimit = rateLimit;
    this.maxPurposes = maxPurposes; this.maxNotices = maxNotices;
    this.maxRequests = maxRequests; this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.purposes = new Map(); // tenant\0key -> record
    this.notices = new Map();  // tenant\0version -> record
    this.currentNotice = new Map(); // tenant -> version | null
    this.materialEpoch = new Map(); // tenant -> int
    this.consents = []; // যোগ-মাত্র
    this.requests = new Map();
    this.idempotency = new Map(); this.hits = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  get portsBound() {
    return { identity: typeof this.identityPort === "function",
      fulfilment: typeof this.fulfilmentPort === "function",
      notification: typeof this.notificationPort === "function" };
  }
  #actor(actor) {
    if (!isObj(actor) || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !PRIVACY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    if (STAFF_ROLES.includes(actor.role)) {
      const g = actor.staffGrant;
      const scopes = Array.isArray(g?.scopes) ? g.scopes
        : g?.scope ? [g.scope] : [];
      if (!isObj(g) || g.bound !== true || g.status === "revoked"
        || g.actorId !== actor.actorId || g.tenantId !== actor.tenantId
        || g.role !== actor.role || !scopes.includes("privacy"))
        fail("STAFF_GRANT_REQUIRED", 403);
    } else {
      const m = actor.membership;
      if (!isObj(m) || m.tenantId !== actor.tenantId
        || (m.actorId !== undefined && m.actorId !== actor.actorId)
        || m.role !== actor.role || m.status !== "active")
        fail("FORBIDDEN", 403);
    }
    return actor;
  }
  #isChild(actor) {
    const m = actor.membership ?? {};
    return m.childAccount === true
      || ["under_13", "13_17", "under_18"].includes(m.ageBand);
  }
  #staff(actor) { return STAFF_ROLES.includes(actor.role); }
  #body(body, allowed) {
    if (!isObj(body)) fail("VALIDATION");
    const walk = (v, depth = 0) => {
      if (depth > 6) fail("VALIDATION");
      if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
      if (isObj(v)) for (const [k, x] of Object.entries(v)) {
        if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD");
        walk(x, depth + 1);
      }
    };
    walk(body);
    for (const f of Object.keys(body))
      if ((FORBIDDEN_BODY.includes(f) && !allowed.includes(f))
        || !allowed.includes(f)) fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("privacy") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #text(value, min, max, { child = false } = {}) {
    if (typeof value !== "string") fail("VALIDATION");
    const t = value.trim();
    if (t.length < min || value.length > max
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
      fail("VALIDATION");
    if (hasMarkup(t)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RES.some((re) => re.test(t)))
      fail("SENSITIVE_CONTEXT", 422);
    if (EMAIL_RE.test(t) || PHONE_RE.test(t))
      fail(child ? "CHILD_PERSONAL_INFO" : "CONTACT_IN_TEXT", 422);
    return t;
  }
  #idem(actor, action, body, payload) {
    if (body.idempotencyKey === undefined) return null;
    if (typeof body.idempotencyKey !== "string"
      || !ID_RE.test(body.idempotencyKey)) fail("VALIDATION");
    const key = `${actor.tenantId}\0${actor.actorId}\0${action}\0${body.idempotencyKey}`;
    const hash = digest(payload);
    if (this.idempotency.has(key)) {
      const prior = this.idempotency.get(key);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return { key, hash, prior };
    }
    return { key, hash, prior: null };
  }
  #rememberIdem(idem, ref) {
    if (!idem) return;
    if (this.idempotency.size >= this.maxIdempotencyEntries)
      this.idempotency.delete(this.idempotency.keys().next().value);
    this.idempotency.set(idem.key, { hash: idem.hash, ref });
  }
  #rateCheck(actor, bucket) {
    const key = `${bucket}\0${actor.tenantId}\0${actor.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      this.hits.set(key, hits);
      this.#audit(actor, `privacy.${bucket}`, null, "rate_limited");
      fail("RATE_LIMITED", 429);
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }
  #checkRevision(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }

  // ---- তথ্য-তালিকা (inventory) ----
  #validatePurpose(p) {
    if (typeof p.key !== "string" || p.key.length > 80
      || !KEY_RE.test(p.key)) fail("VALIDATION");
    if (typeof p.ownerModule !== "string" || p.ownerModule.length > 80
      || !KEY_RE.test(p.ownerModule)) fail("VALIDATION");
    if (!Array.isArray(p.dataCategories) || !p.dataCategories.length
      || p.dataCategories.length > DATA_CATEGORIES.length
      || new Set(p.dataCategories).size !== p.dataCategories.length
      || p.dataCategories.some((c) => !DATA_CATEGORIES.includes(c)))
      fail("VALIDATION");
    p.purposeBn = this.#text(p.purposeBn, 10, 500);
    p.purposeEn = this.#text(p.purposeEn, 10, 500);
    if (!DECLARED_BASES.includes(p.basisDeclared)) fail("VALIDATION");
    if (typeof p.optional !== "boolean"
      || typeof p.childAllowed !== "boolean") fail("VALIDATION");
    // ঐচ্ছিক মানেই সম্মতি-ভিত্তিক; সম্মতি বাধ্যতামূলক হতে পারে না।
    if (p.optional !== (p.basisDeclared === "consent"))
      fail("VALIDATION");
    if (!RETENTION_CLASSES.includes(p.retentionClass))
      fail("VALIDATION");
    if (p.basisDeclared === "consent"
      && !["until_withdrawal", "review_required"]
        .includes(p.retentionClass)) fail("VALIDATION");
    if (p.retentionClass === "legal_hold_declared"
      && p.basisDeclared !== "legal_obligation_declared")
      fail("VALIDATION");
    if (p.childAllowed) {
      // শিশু সম্মতি দিতে পারে না, তাই শিশু-অনুমোদিত উদ্দেশ্য
      // সম্মতি-ভিত্তিক হতে পারে না; নিষিদ্ধ/সংবেদনশীল শ্রেণিও নয়।
      if (p.basisDeclared === "consent") fail("VALIDATION");
      if (p.dataCategories.some((c) =>
        CHILD_FORBIDDEN_CATEGORIES.includes(c)
        || SENSITIVE_CATEGORIES.includes(c)))
        fail("CHILD_CATEGORY_BLOCKED", 422);
    }
    // বিজ্ঞাপন/আচরণগত প্রোফাইলিং কেবল ঐচ্ছিক সম্মতিতেই হতে পারে।
    if (p.dataCategories.some((c) =>
      ["advertising_profile", "behavioural"].includes(c))
      && p.basisDeclared !== "consent") fail("VALIDATION");
    const sensitive = p.dataCategories
      .some((c) => SENSITIVE_CATEGORIES.includes(c));
    if (sensitive && p.basisDeclared !== "consent")
      fail("VALIDATION");
    if (!Array.isArray(p.recipientKeys) || p.recipientKeys.length > 20
      || p.recipientKeys.some((k) => typeof k !== "string"
        || k.length > 80 || !KEY_RE.test(k))
      || new Set(p.recipientKeys).size !== p.recipientKeys.length)
      fail("VALIDATION");
    return p;
  }
  #purposeRecord(actor, key) {
    const rec = typeof key === "string"
      ? this.purposes.get(`${actor.tenantId}\0${key}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #purposeVisible(actor, rec) {
    if (rec.status === "active" || rec.status === "retired") return true;
    return actor.role === "privacy_ops" || actor.role === "super_admin"
      || (actor.role === "module_owner"
        && rec.createdBy === actor.actorId);
  }
  #purposeView(actor, rec) {
    return { key: rec.key, ownerModule: rec.ownerModule,
      dataCategories: [...rec.dataCategories],
      purposeBn: rec.purposeBn, purposeEn: rec.purposeEn,
      basisDeclared: rec.basisDeclared, legalBasisProven: false,
      optional: rec.optional, childAllowed: rec.childAllowed,
      retentionClass: rec.retentionClass,
      recipientKeys: [...rec.recipientKeys],
      recipientContractProven: false, dataSale: false,
      status: rec.status, revision: rec.revision,
      ...(this.#staff(actor) ? { createdBy: rec.createdBy } : {}),
      legalAdvice: false };
  }
  createPurpose(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["key", "ownerModule", "dataCategories",
      "purposeBn", "purposeEn", "basisDeclared", "optional",
      "childAllowed", "retentionClass", "recipientKeys",
      "idempotencyKey"]);
    if (!["module_owner", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const p = this.#validatePurpose({
      key: body.key, ownerModule: body.ownerModule,
      dataCategories: body.dataCategories, purposeBn: body.purposeBn,
      purposeEn: body.purposeEn, basisDeclared: body.basisDeclared,
      optional: body.optional, childAllowed: body.childAllowed,
      retentionClass: body.retentionClass,
      recipientKeys: body.recipientKeys ?? [] });
    const idem = this.#idem(actor, "purpose_create", body, p);
    if (idem?.prior)
      return { ...this.#purposeView(actor,
        this.#purposeRecord(actor, idem.prior.ref)),
        duplicate: true, idempotentReplay: true };
    const tenantPurposes = [...this.purposes.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    if (tenantPurposes.some((r) => r.key === p.key))
      fail("PURPOSE_EXISTS", 409);
    if (tenantPurposes.length >= this.maxPurposes)
      fail("LIMIT_REACHED", 409);
    const rec = { ...p, tenantId: actor.tenantId, status: "draft",
      createdBy: actor.actorId, revision: 1 };
    this.purposes.set(`${actor.tenantId}\0${p.key}`, rec);
    this.#rememberIdem(idem, p.key);
    this.#audit(actor, "privacy.purpose_created", p.key);
    return this.#purposeView(actor, rec);
  }
  patchPurpose(actor, key, body = {}) {
    this.#actor(actor);
    this.#body(body, ["ownerModule", "dataCategories", "purposeBn",
      "purposeEn", "basisDeclared", "optional", "childAllowed",
      "retentionClass", "recipientKeys", "expectedRevision"]);
    this.#writable();
    const rec = this.#purposeRecord(actor, key);
    if (!this.#purposeVisible(actor, rec)) fail("NOT_FOUND", 404);
    if (!(actor.role === "super_admin"
      || (actor.role === "module_owner"
        && rec.createdBy === actor.actorId))) fail("FORBIDDEN", 403);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    this.#checkRevision(rec, body);
    const merged = this.#validatePurpose({
      key: rec.key,
      ownerModule: body.ownerModule ?? rec.ownerModule,
      dataCategories: body.dataCategories ?? rec.dataCategories,
      purposeBn: body.purposeBn ?? rec.purposeBn,
      purposeEn: body.purposeEn ?? rec.purposeEn,
      basisDeclared: body.basisDeclared ?? rec.basisDeclared,
      optional: body.optional ?? rec.optional,
      childAllowed: body.childAllowed ?? rec.childAllowed,
      retentionClass: body.retentionClass ?? rec.retentionClass,
      recipientKeys: body.recipientKeys ?? rec.recipientKeys });
    Object.assign(rec, merged); rec.revision++;
    this.#audit(actor, "privacy.purpose_patched", key);
    return this.#purposeView(actor, rec);
  }
  activatePurpose(actor, key, body = {}) {
    this.#actor(actor); this.#body(body, ["expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#purposeRecord(actor, key);
    this.#checkRevision(rec, body);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 409);
    rec.status = "active"; rec.revision++;
    this.#audit(actor, "privacy.purpose_activated", key);
    return this.#purposeView(actor, rec);
  }
  retirePurpose(actor, key, body = {}) {
    // সুরক্ষার পথ: kill-switch বন্ধ থাকলেও অবসর চলে।
    this.#actor(actor); this.#body(body, ["reason", "expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    const rec = this.#purposeRecord(actor, key);
    this.#checkRevision(rec, body);
    if (rec.status === "retired") fail("INVALID_STATE", 409);
    if (body.reason === undefined) fail("REASON_REQUIRED");
    this.#text(body.reason, 3, 500);
    rec.status = "retired"; rec.revision++;
    this.#audit(actor, "privacy.purpose_retired", key);
    return this.#purposeView(actor, rec);
  }
  listPurposes(actor) {
    this.#actor(actor);
    const items = [...this.purposes.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && this.#purposeVisible(actor, r))
      .map((r) => this.#purposeView(actor, r));
    return { items, total: items.length, legalAdvice: false };
  }
  getPurpose(actor, key) {
    this.#actor(actor);
    const rec = this.#purposeRecord(actor, key);
    if (!this.#purposeVisible(actor, rec)) fail("NOT_FOUND", 404);
    return this.#purposeView(actor, rec);
  }
  #activeKeys(tenantId) {
    return [...this.purposes.values()]
      .filter((r) => r.tenantId === tenantId && r.status === "active")
      .map((r) => r.key);
  }

  // ---- গোপনীয়তা বিজ্ঞপ্তি ----
  #noticeRecord(actor, version) {
    const rec = typeof version === "string"
      ? this.notices.get(`${actor.tenantId}\0${version}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #currentNoticeRec(tenantId) {
    const v = this.currentNotice.get(tenantId);
    return v ? this.notices.get(`${tenantId}\0${v}`) ?? null : null;
  }
  #noticeView(actor, rec) {
    const staff = ["privacy_ops", "super_admin"].includes(actor.role);
    return { version: rec.version, status: rec.status,
      isCurrentPublished: this.currentNotice.get(rec.tenantId)
        === rec.version && rec.status === "published",
      content: structuredClone(rec.content),
      disclaimer: { ...DISCLAIMER }, legalAdvice: false,
      lawyerReviewProven: false,
      contentHash: digest({ v: rec.version, c: rec.content }),
      gate: evaluateNoticeGate(rec.content,
        this.#activeKeys(rec.tenantId)),
      revision: rec.revision,
      ...(staff ? { createdBy: rec.createdBy,
        withdrawReason: rec.withdrawReason } : {}) };
  }
  #noticeContentFrom(body, base = emptyNotice()) {
    const content = structuredClone(base);
    for (const f of ["titleBn", "titleEn", "summaryBn", "summaryEn",
      "sections", "purposeKeys", "materialChange"])
      if (body[f] !== undefined) content[f] = structuredClone(body[f]);
    const errors = noticeStructuralErrors(content);
    if (errors.some((e) => e.startsWith("markup:")))
      fail("PLAIN_TEXT_ONLY", 422, { errors });
    if (errors.length) fail("VALIDATION", 400, { errors });
    return content;
  }
  createNotice(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["version", "titleBn", "titleEn", "summaryBn",
      "summaryEn", "sections", "purposeKeys", "materialChange",
      "idempotencyKey"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    if (!parseVersion(body.version)) fail("VALIDATION");
    const content = this.#noticeContentFrom(body);
    const idem = this.#idem(actor, "notice_create", body,
      { version: body.version, content });
    if (idem?.prior)
      return { ...this.#noticeView(actor,
        this.#noticeRecord(actor, idem.prior.ref)),
        duplicate: true, idempotentReplay: true };
    const siblings = [...this.notices.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    if (siblings.some((r) => r.version === body.version))
      fail("VERSION_EXISTS", 409);
    for (const s of siblings)
      if (cmpVersion(body.version, s.version) <= 0)
        fail("VERSION_NOT_NEWER", 409);
    if (siblings.length >= this.maxNotices) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, version: body.version,
      status: "draft", content, createdBy: actor.actorId,
      withdrawReason: null, revision: 1 };
    this.notices.set(`${actor.tenantId}\0${body.version}`, rec);
    this.#rememberIdem(idem, body.version);
    this.#audit(actor, "privacy.notice_created", body.version);
    return this.#noticeView(actor, rec);
  }
  patchNotice(actor, version, body = {}) {
    this.#actor(actor);
    this.#body(body, ["titleBn", "titleEn", "summaryBn", "summaryEn",
      "sections", "purposeKeys", "materialChange", "expectedRevision"]);
    this.#writable();
    const rec = this.#noticeRecord(actor, version);
    if (rec.status === "draft"
      && !["privacy_ops", "super_admin"].includes(actor.role))
      fail("NOT_FOUND", 404);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    this.#checkRevision(rec, body);
    rec.content = this.#noticeContentFrom(body, rec.content);
    rec.revision++;
    this.#audit(actor, "privacy.notice_patched", version);
    return this.#noticeView(actor, rec);
  }
  publishNotice(actor, version, body = {}) {
    this.#actor(actor); this.#body(body, ["expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#noticeRecord(actor, version);
    this.#checkRevision(rec, body);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 409);
    const active = this.#activeKeys(actor.tenantId);
    const gate = evaluateNoticeGate(rec.content, active);
    if (!gate.ok || active.length === 0)
      fail("GATE_FAILED", 422, { failures: gate.failures,
        checks: gate.checks, coverage: gate.coverage });
    const prior = this.#currentNoticeRec(actor.tenantId);
    if (prior) { prior.status = "superseded"; prior.revision++; }
    rec.status = "published"; rec.revision++;
    this.currentNotice.set(actor.tenantId, version);
    if (rec.content.materialChange)
      this.materialEpoch.set(actor.tenantId,
        (this.materialEpoch.get(actor.tenantId) ?? 0) + 1);
    this.#audit(actor, "privacy.notice_published", version);
    return this.#noticeView(actor, rec);
  }
  withdrawNotice(actor, version, body = {}) {
    // সুরক্ষার পথ: kill-switch বন্ধ থাকলেও প্রত্যাহার চলে।
    this.#actor(actor); this.#body(body, ["reason", "expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    const rec = this.#noticeRecord(actor, version);
    this.#checkRevision(rec, body);
    if (rec.status !== "published"
      || this.currentNotice.get(actor.tenantId) !== version)
      fail("INVALID_STATE", 409);
    if (body.reason === undefined) fail("REASON_REQUIRED");
    rec.withdrawReason = this.#text(body.reason, 3, 500);
    rec.status = "withdrawn"; rec.revision++;
    const fallback = [...this.notices.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && r.status === "superseded")
      .sort((a, b) => cmpVersion(b.version, a.version))[0];
    if (fallback) {
      fallback.status = "published"; fallback.revision++;
      this.currentNotice.set(actor.tenantId, fallback.version);
    } else this.currentNotice.set(actor.tenantId, null);
    this.#audit(actor, "privacy.notice_withdrawn", version);
    return this.#noticeView(actor, rec);
  }
  getNotice(actor, version = undefined) {
    this.#actor(actor);
    if (version === undefined) {
      const cur = this.#currentNoticeRec(actor.tenantId);
      if (!cur) fail("NO_PUBLISHED_NOTICE", 404);
      return this.#noticeView(actor, cur);
    }
    const rec = this.#noticeRecord(actor, version);
    if (rec.status === "draft"
      && !["privacy_ops", "super_admin"].includes(actor.role))
      fail("NOT_FOUND", 404);
    return this.#noticeView(actor, rec);
  }
  listNotices(actor) {
    this.#actor(actor);
    const staff = ["privacy_ops", "super_admin"].includes(actor.role);
    const items = [...this.notices.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && (staff || r.status !== "draft"))
      .sort((a, b) => cmpVersion(a.version, b.version))
      .map((r) => this.#noticeView(actor, r));
    return { items, total: items.length,
      currentVersion: this.currentNotice.get(actor.tenantId) ?? null,
      legalAdvice: false };
  }

  // ---- সম্মতি ----
  #latestConsent(tenantId, actorId, purposeKey) {
    const rows = this.consents.filter((c) => c.tenantId === tenantId
      && c.actorId === actorId && c.purposeKey === purposeKey);
    return rows.length ? rows[rows.length - 1] : null;
  }
  #consentState(tenantId, actorId, purpose) {
    const latest = this.#latestConsent(tenantId, actorId, purpose.key);
    const cur = this.#currentNoticeRec(tenantId);
    const epoch = this.materialEpoch.get(tenantId) ?? 0;
    let state = "not_granted";
    if (latest?.decision === "withdrawn") state = "withdrawn";
    else if (latest?.decision === "granted") {
      if (!cur) state = "notice_unpublished";
      else if (!cur.content.purposeKeys.includes(purpose.key))
        state = "purpose_not_in_notice";
      else if (latest.materialEpoch < epoch)
        state = "reconsent_required";
      else state = "granted_current";
    }
    return { purposeKey: purpose.key, state,
      noticeVersion: latest?.noticeVersion ?? null,
      currentNoticeVersion: cur?.version ?? null,
      records: this.consents.filter((c) => c.tenantId === tenantId
        && c.actorId === actorId && c.purposeKey === purpose.key).length,
      guardianConsentProven: false, identityProven: false,
      legalHoldMayRemain: true, legalAdvice: false };
  }
  grantConsent(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["purposeKey", "noticeVersion",
      "explicitConfirmation", "locale", "idempotencyKey"]);
    if (this.#staff(actor)) fail("FORBIDDEN", 403);
    // শিশু সুরক্ষা: frozen যাচাইয়ের আগেই শিশুর সম্মতি আটকায়।
    if (this.#isChild(actor)) fail("CHILD_CONSENT_BLOCKED", 422);
    this.#writable();
    const purpose = this.#purposeRecord(actor, body.purposeKey);
    if (purpose.status !== "active") fail("PURPOSE_NOT_ACTIVE", 409);
    if (purpose.basisDeclared !== "consent")
      fail("NOT_CONSENT_BASIS", 422);
    if (body.explicitConfirmation !== true)
      fail("CONSENT_NOT_EXPLICIT", 422);
    if (!["bn", "en"].includes(body.locale ?? "bn")) fail("VALIDATION");
    const cur = this.#currentNoticeRec(actor.tenantId);
    if (!cur) fail("NO_PUBLISHED_NOTICE", 409);
    if (body.noticeVersion !== cur.version) fail("STALE_NOTICE", 409);
    if (!cur.content.purposeKeys.includes(purpose.key))
      fail("GATE_FAILED", 422);
    const payload = { purposeKey: purpose.key,
      noticeVersion: cur.version, locale: body.locale ?? "bn" };
    const idem = this.#idem(actor, "consent_grant", body, payload);
    if (idem?.prior)
      return { ...this.#consentState(actor.tenantId, actor.actorId,
        purpose), duplicate: true, idempotentReplay: true };
    this.#rateCheck(actor, "consent");
    const state = this.#consentState(actor.tenantId, actor.actorId,
      purpose);
    if (state.state === "granted_current") {
      this.#rememberIdem(idem, purpose.key);
      return { ...state, duplicate: true };
    }
    this.consents.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, purposeKey: purpose.key,
      decision: "granted", noticeVersion: cur.version,
      materialEpoch: this.materialEpoch.get(actor.tenantId) ?? 0,
      locale: payload.locale, childAccount: false });
    this.#rememberIdem(idem, purpose.key);
    this.#audit(actor, "privacy.consent_granted", purpose.key);
    return this.#consentState(actor.tenantId, actor.actorId, purpose);
  }
  withdrawConsent(actor, body = {}) {
    // সুরক্ষার পথ: kill-switch/শিশু — সব অবস্থায় প্রত্যাহার চলে।
    this.#actor(actor);
    this.#body(body, ["purposeKey", "locale", "idempotencyKey"]);
    if (this.#staff(actor)) fail("FORBIDDEN", 403);
    const purpose = this.#purposeRecord(actor, body.purposeKey);
    if (!["bn", "en"].includes(body.locale ?? "bn")) fail("VALIDATION");
    const idem = this.#idem(actor, "consent_withdraw", body,
      { purposeKey: purpose.key, locale: body.locale ?? "bn" });
    if (idem?.prior)
      return { ...this.#consentState(actor.tenantId, actor.actorId,
        purpose), duplicate: true, idempotentReplay: true };
    const latest = this.#latestConsent(actor.tenantId, actor.actorId,
      purpose.key);
    if (latest?.decision === "withdrawn") {
      this.#rememberIdem(idem, purpose.key);
      return { ...this.#consentState(actor.tenantId, actor.actorId,
        purpose), duplicate: true };
    }
    const cur = this.#currentNoticeRec(actor.tenantId);
    this.consents.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, purposeKey: purpose.key,
      decision: "withdrawn", noticeVersion: cur?.version ?? null,
      materialEpoch: this.materialEpoch.get(actor.tenantId) ?? 0,
      locale: body.locale ?? "bn", childAccount: this.#isChild(actor) });
    this.#rememberIdem(idem, purpose.key);
    this.#audit(actor, "privacy.consent_withdrawn", purpose.key);
    return this.#consentState(actor.tenantId, actor.actorId, purpose);
  }
  myConsents(actor) {
    this.#actor(actor);
    if (this.#staff(actor)) fail("FORBIDDEN", 403);
    const items = [...this.purposes.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && r.status === "active" && r.basisDeclared === "consent")
      .map((r) => this.#consentState(actor.tenantId, actor.actorId, r));
    return { items, total: items.length, legalAdvice: false,
      guardianConsentProven: false };
  }
  checkCollection(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["purposeKey", "subjectId"]);
    const purpose = this.#purposeRecord(actor, body.purposeKey);
    const subjectId = body.subjectId ?? actor.actorId;
    if (!ID_RE.test(subjectId)) fail("VALIDATION");
    if (subjectId !== actor.actorId) {
      const allowedStaff = ["privacy_ops", "super_admin"]
        .includes(actor.role)
        || (actor.role === "module_owner"
          && purpose.createdBy === actor.actorId);
      if (!allowedStaff) fail("NOT_FOUND", 404);
    }
    const base = { purposeKey: purpose.key, subjectId,
      basisDeclared: purpose.basisDeclared, legalBasisProven: false,
      legalAdvice: false };
    if (purpose.status !== "active")
      return { ...base, decision: "denied", allowed: false,
        reason: "purpose_not_active" };
    if (purpose.basisDeclared !== "consent")
      return { ...base, decision: "unknown", allowed: false,
        reason: "basis_not_authorised_here" };
    const state = this.#consentState(actor.tenantId, subjectId,
      purpose);
    if (state.state === "granted_current")
      return { ...base, decision: "allowed", allowed: true,
        reason: "active_consent", consentState: state.state };
    return { ...base, decision: "denied", allowed: false,
      reason: state.state, consentState: state.state };
  }

  // ---- তথ্য-বিষয়ক অনুরোধ ----
  #requestRecord(actor, id) {
    const rec = typeof id === "string" ? this.requests.get(id)
      : undefined;
    if (!rec || rec.tenantId !== actor.tenantId)
      fail("NOT_FOUND", 404);
    return rec;
  }
  #requestVisible(actor, rec) {
    if (rec.subjectId === actor.actorId && !this.#staff(actor))
      return true;
    if (["privacy_ops", "super_admin"].includes(actor.role))
      return true;
    return actor.role === "module_owner"
      && rec.assigneeId === actor.actorId;
  }
  #requestView(actor, rec, extra = {}) {
    const staff = this.#staff(actor) && rec.subjectId !== actor.actorId;
    return { id: rec.id, type: rec.type, status: rec.status,
      purposeKeys: [...rec.purposeKeys], detail: rec.detail,
      locale: rec.locale, childAccount: rec.childAccount,
      identityVerification: rec.identityVerification,
      fulfilment: { ...rec.fulfilment },
      rejectReason: rec.rejectReason, notification: rec.notification
        ? { ...rec.notification } : null,
      timePromise: false, revision: rec.revision,
      ...(staff ? { subjectId: rec.subjectId,
        assigneeId: rec.assigneeId } : {}),
      legalAdvice: false, auditChain: false, ...extra };
  }
  createRequest(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["type", "purposeKeys", "detail", "locale",
      "idempotencyKey"]);
    if (this.#staff(actor)) fail("FORBIDDEN", 403);
    this.#writable();
    if (!REQUEST_TYPES.includes(body.type)) fail("VALIDATION");
    const purposeKeys = body.purposeKeys ?? [];
    if (!Array.isArray(purposeKeys) || purposeKeys.length > 50
      || new Set(purposeKeys).size !== purposeKeys.length)
      fail("VALIDATION");
    for (const k of purposeKeys) {
      const p = this.#purposeRecord(actor, k);
      if (p.status === "draft") fail("NOT_FOUND", 404);
    }
    if (!["bn", "en"].includes(body.locale ?? "bn")) fail("VALIDATION");
    const child = this.#isChild(actor);
    let detail = "";
    if (body.detail !== undefined && body.detail !== "")
      detail = this.#text(body.detail, 10, 2000, { child });
    if (body.type === "correction" && !detail) fail("VALIDATION");
    const payload = { type: body.type, purposeKeys: [...purposeKeys],
      detail, locale: body.locale ?? "bn" };
    const idem = this.#idem(actor, "request_create", body, payload);
    if (idem?.prior)
      return this.#requestView(actor,
        this.#requestRecord(actor, idem.prior.ref),
        { duplicate: true, idempotentReplay: true });
    this.#rateCheck(actor, "request");
    const fingerprint = digest({ tenantId: actor.tenantId,
      subjectId: actor.actorId, type: body.type,
      purposeKeys: [...purposeKeys].sort() });
    const existing = [...this.requests.values()].find((r) =>
      r.fingerprint === fingerprint
      && ["identity_unverified", "identity_verified",
        "partially_fulfilled"].includes(r.status));
    if (existing) {
      this.#rememberIdem(idem, existing.id);
      return this.#requestView(actor, existing, { duplicate: true });
    }
    if (this.requests.size >= this.maxRequests)
      fail("LIMIT_REACHED", 409);
    const rec = { id: `pr_${randomBytes(9).toString("hex")}`,
      tenantId: actor.tenantId, subjectId: actor.actorId,
      childAccount: child, type: body.type,
      purposeKeys: [...purposeKeys], detail,
      locale: payload.locale, fingerprint,
      status: "identity_unverified",
      identityVerification: "unknown",
      fulfilment: { status: "not_done", source: "none",
        independentlyProven: false },
      rejectReason: null, assigneeId: null, notification: null,
      revision: 1 };
    this.requests.set(rec.id, rec);
    this.#rememberIdem(idem, rec.id);
    this.#audit(actor, "privacy.request_created", rec.id);
    return this.#requestView(actor, rec, { duplicate: false });
  }
  myRequests(actor) {
    this.#actor(actor);
    if (this.#staff(actor)) fail("FORBIDDEN", 403);
    const items = [...this.requests.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && r.subjectId === actor.actorId)
      .map((r) => this.#requestView(actor, r));
    return { items, total: items.length, timePromise: false,
      legalAdvice: false };
  }
  getRequest(actor, id) {
    this.#actor(actor);
    const rec = this.#requestRecord(actor, id);
    if (!this.#requestVisible(actor, rec)) fail("NOT_FOUND", 404);
    // অপসের প্রতিটি তথ্য-দর্শন অডিটে লেখা থাকে।
    if (this.#staff(actor))
      this.#audit(actor, "privacy.request_viewed", rec.id);
    return this.#requestView(actor, rec);
  }
  queue(actor) {
    this.#actor(actor);
    if (!this.#staff(actor)) fail("FORBIDDEN", 403);
    this.#audit(actor, "privacy.queue_viewed", null);
    const items = [...this.requests.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && (actor.role !== "module_owner"
          || r.assigneeId === actor.actorId))
      .map((r) => this.#requestView(actor, r));
    return { items, total: items.length, timePromise: false,
      legalAdvice: false };
  }
  assignRequest(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["assignTo", "expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#requestRecord(actor, id);
    this.#checkRevision(rec, body);
    if (["fulfilled", "rejected", "withdrawn"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (body.assignTo !== null && !ID_RE.test(body.assignTo ?? ""))
      fail("VALIDATION");
    rec.assigneeId = body.assignTo; rec.revision++;
    this.#audit(actor, "privacy.request_assigned", rec.id);
    return this.#requestView(actor, rec);
  }
  async verifyIdentity(actor, id, body = {}) {
    this.#actor(actor); this.#body(body, ["expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#requestRecord(actor, id);
    this.#checkRevision(rec, body);
    if (rec.status !== "identity_unverified")
      fail("INVALID_STATE", 409);
    if (typeof this.identityPort !== "function") {
      rec.identityVerification = "unknown";
      this.#audit(actor, "privacy.identity_check", rec.id,
        "port_unbound");
      return this.#requestView(actor, rec,
        { identityCheck: "unknown", reason: "port_unbound" });
    }
    let verified = false;
    try {
      const r = await this.identityPort({ requestId: rec.id,
        tenantId: rec.tenantId, subjectId: rec.subjectId });
      verified = r?.verified === true;
    } catch { verified = false; }
    if (!verified) {
      rec.identityVerification = "failed";
      this.#audit(actor, "privacy.identity_check", rec.id, "failed");
      return this.#requestView(actor, rec,
        { identityCheck: "failed" });
    }
    rec.identityVerification = "verified_by_port";
    rec.status = "identity_verified"; rec.revision++;
    this.#audit(actor, "privacy.identity_check", rec.id, "verified");
    return this.#requestView(actor, rec,
      { identityCheck: "verified_by_port",
        guardianConsentProven: false });
  }
  async #notify(rec, event) {
    if (rec.childAccount)
      return { status: "not_sent", reason: "child_account" };
    const purpose = this.purposes.get(
      `${rec.tenantId}\0service_notifications`);
    const consent = purpose && purpose.status === "active"
      && purpose.basisDeclared === "consent"
      ? this.#consentState(rec.tenantId, rec.subjectId, purpose)
      : null;
    if (!consent || consent.state !== "granted_current")
      return { status: "not_sent", reason: "no_consent" };
    if (typeof this.notificationPort !== "function")
      return { status: "not_sent", reason: "port_unbound" };
    try {
      const r = await this.notificationPort({ event,
        requestId: rec.id, tenantId: rec.tenantId,
        recipientActorId: rec.subjectId });
      return r?.delivered === true
        ? { status: "sent", reason: "delivered" }
        : { status: "not_sent", reason: "port_failed" };
    } catch { return { status: "not_sent", reason: "port_failed" }; }
  }
  async fulfilRequest(actor, id, body = {}) {
    this.#actor(actor); this.#body(body, ["expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#requestRecord(actor, id);
    this.#checkRevision(rec, body);
    if (rec.status === "identity_unverified")
      fail("IDENTITY_UNVERIFIED", 409);
    if (!["identity_verified", "partially_fulfilled"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    if (typeof this.fulfilmentPort !== "function") {
      rec.fulfilment = { status: "unknown", source: "port_unbound",
        independentlyProven: false };
      this.#audit(actor, "privacy.request_fulfil", rec.id,
        "port_unbound");
      return this.#requestView(actor, rec);
    }
    let r = null;
    try {
      r = await this.fulfilmentPort({ requestId: rec.id,
        tenantId: rec.tenantId, subjectId: rec.subjectId,
        type: rec.type, purposeKeys: [...rec.purposeKeys] });
    } catch { r = null; }
    const retained = Array.isArray(r?.retainedCategories)
      ? r.retainedCategories.filter((c) =>
        DATA_CATEGORIES.includes(c)) : [];
    if (!r || (r.completed !== true && r.partial !== true)) {
      rec.fulfilment = { status: "unknown", source: "port_failed",
        independentlyProven: false };
      this.#audit(actor, "privacy.request_fulfil", rec.id,
        "port_failed");
      return this.#requestView(actor, rec);
    }
    // মোছায় কিছু রয়ে গেলে সম্পন্ন নয় — আংশিক বলেই থাকে।
    const partial = r.partial === true
      || (rec.type === "erasure" && retained.length > 0);
    rec.status = partial ? "partially_fulfilled" : "fulfilled";
    rec.fulfilment = { status: partial ? "partial" : "completed_by_port",
      source: "fulfilment_port", independentlyProven: false,
      retainedCategories: retained,
      legalHoldMayRemain: retained.length > 0 };
    if (!partial) rec.detail = "";
    rec.notification = await this.#notify(rec, "privacy.request_update");
    rec.revision++;
    this.#audit(actor, "privacy.request_fulfil", rec.id,
      partial ? "partial" : "completed_by_port");
    return this.#requestView(actor, rec);
  }
  async rejectRequest(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#requestRecord(actor, id);
    this.#checkRevision(rec, body);
    if (["fulfilled", "rejected", "withdrawn"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (!REJECT_REASONS.includes(body.reason)) fail("VALIDATION");
    if (body.reason === "identity_failed"
      && rec.identityVerification !== "failed") fail("VALIDATION");
    if (body.reason === "legal_hold_declared" && rec.type !== "erasure")
      fail("VALIDATION");
    rec.status = "rejected"; rec.rejectReason = body.reason;
    rec.detail = "";
    rec.notification = await this.#notify(rec, "privacy.request_update");
    rec.revision++;
    this.#audit(actor, "privacy.request_rejected", rec.id);
    return this.#requestView(actor, rec);
  }
  withdrawRequest(actor, id, body = {}) {
    // সুরক্ষার পথ: kill-switch বন্ধ থাকলেও প্রত্যাহার চলে।
    this.#actor(actor); this.#body(body, ["expectedRevision"]);
    if (this.#staff(actor)) fail("FORBIDDEN", 403);
    const rec = this.#requestRecord(actor, id);
    if (rec.subjectId !== actor.actorId) fail("NOT_FOUND", 404);
    this.#checkRevision(rec, body);
    if (["fulfilled", "rejected", "withdrawn"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "withdrawn"; rec.detail = ""; rec.revision++;
    this.#audit(actor, "privacy.request_withdrawn", rec.id);
    return this.#requestView(actor, rec);
  }

  // ---- পর্দা, পরিসংখ্যান, অডিট ----
  screenData(actor) {
    this.#actor(actor);
    const cur = this.#currentNoticeRec(actor.tenantId);
    const purposes = [...this.purposes.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && this.#purposeVisible(actor, r))
      .map((r) => ({ ...this.#purposeView(actor, r),
        consent: !this.#staff(actor) && r.basisDeclared === "consent"
          ? this.#consentState(actor.tenantId, actor.actorId, r)
          : null }));
    return { role: actor.role, actorId: actor.actorId,
      childAccount: this.#isChild(actor),
      notice: cur ? this.#noticeView(actor, cur) : null,
      notices: this.listNotices(actor).items,
      purposes,
      myRequests: this.#staff(actor) ? []
        : this.myRequests(actor).items,
      queue: this.#staff(actor)
        ? [...this.requests.values()]
          .filter((r) => r.tenantId === actor.tenantId
            && (actor.role !== "module_owner"
              || r.assigneeId === actor.actorId))
          .map((r) => this.#requestView(actor, r)) : [],
      writesFrozen: this.#frozen(), portsBound: this.portsBound };
  }
  stats(actor) {
    this.#actor(actor);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    const purposes = [...this.purposes.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const active = purposes.filter((r) => r.status === "active");
    const cur = this.#currentNoticeRec(actor.tenantId);
    const covered = cur ? active.filter((r) =>
      cur.content.purposeKeys.includes(r.key)).length : 0;
    const consents = this.consents
      .filter((c) => c.tenantId === actor.tenantId);
    const requests = [...this.requests.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const byStatus = {};
    for (const r of requests)
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return { purposes: { total: purposes.length,
        active: active.length,
        draft: purposes.filter((r) => r.status === "draft").length,
        retired: purposes.filter((r) => r.status === "retired").length },
      notice: { currentVersion: cur?.version ?? null,
        coverage: { activePurposes: active.length,
          coveredPurposes: covered } },
      consents: { records: consents.length,
        granted: consents.filter((c) => c.decision === "granted").length,
        withdrawn: consents
          .filter((c) => c.decision === "withdrawn").length },
      requests: { total: requests.length, byStatus },
      portsBound: this.portsBound, writesFrozen: this.#frozen(),
      auditRows: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false, legalAdvice: false, timePromise: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
  auditTrail(actor) {
    this.#actor(actor);
    if (!["privacy_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    const items = this.audit
      .filter((a) => a.tenantId === actor.tenantId)
      .map((a) => ({ ...a }));
    return { items, total: items.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
}
