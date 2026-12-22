// ধাপ ৬৮৬–৬৯০ লাইসেন্স যাচাই সেবা-স্তর: থিম, প্লাগইন,
// মিনি-অ্যাপ ও বিষয়বস্তুর ব্যবহারের অধিকার ঘোষণা ও যাচাই।
// বিদ্যমান developer মডিউল শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// নিয়মের ভিত্তি:
// - ঘোষণার ধরন ৩টি: মৌলিক (original), লাইসেন্সকৃত (licensed),
//   সর্বজনীন ক্ষেত্র (public_domain)। প্রতিটির নির্দিষ্ট
//   প্রমাণ-রেফারেন্স বাধ্যতামূলক; প্রমাণের বিষয়বস্তু কখনোই
//   গ্রহণ, সংরক্ষণ, উত্তরে বা অডিটে দেওয়া হয় না — শুধু
//   অস্বচ্ছ রেফারেন্স ও তার SHA-256 ছাপ থাকে।
// - যাচাই পোর্ট অসংযুক্ত থাকলে সৎ ৫০৩ এবং অবস্থা অপেক্ষমাণই
//   থাকে — ভুয়া verified কখনো নয়। পোর্ট যুক্ত থাকলেও
//   প্রমাণ-ছাপসহ স্পষ্ট সিদ্ধান্ত এলেই অবস্থা বদলায়; মালিক
//   নিজে, পর্যালোচক বা সুপার-অ্যাডমিন হাতে verified বসাতে
//   পারেন না।
// - মেয়াদ পেরোলে বা প্রত্যাহার হলে প্রকাশ-দরজা বন্ধ হয়।
//   দরজা নিজে প্রকাশ করে না; শুধু অনুমতি আছে কিনা সৎভাবে
//   বলে, কারণসহ। অধিকারের পরিধির বাইরের ব্যবহারে অনুমতি
//   মেলে না।
// - একই বিষয়ে অন্যের দাবি থাকলে নতুন ঘোষণা বিরোধ-আটকে
//   থাকে; অন্য দাবিদারের পরিচয় বা প্রমাণ ফাঁস হয় না।
//   পর্যালোচক প্রমাণ-রেফারেন্স না দেখেই বিরোধ মীমাংসা করেন।
// - নতুন লেখা বন্ধ বা কিল-সুইচ বন্ধ থাকলেও নিরাপত্তার পথ —
//   প্রত্যাহার (withdraw), বাতিল (revoke) ও প্রকাশ-দরজা —
//   চলে; দরজা তখন বন্ধ-অবস্থায় অনুমতি দেয় না (fail-closed)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const DECLARATION_TYPES = Object.freeze(
  ["original", "licensed", "public_domain"]);
export const SUBJECT_KINDS = Object.freeze(
  ["theme", "plugin", "mini_app", "content"]);
export const RIGHTS_USES = Object.freeze(
  ["publish", "sell", "modify", "redistribute"]);
export const LICENSE_ROLES = Object.freeze(
  ["developer", "reviewer", "super_admin"]);
export const DECLARATION_STATES = Object.freeze([
  "pending_verification", "verified", "rejected", "expired",
  "revoked", "withdrawn", "conflict_hold",
]);
export const EVIDENCE_KINDS = Object.freeze([
  "attestation", "source_history", "license_document",
  "grant_letter", "purchase_receipt", "source_record",
  "rights_statement",
]);
// প্রতি ধরনে কোন প্রমাণ চলবে এবং কোনটি অবশ্যই থাকতে হবে।
export const EVIDENCE_RULES = Object.freeze({
  original: Object.freeze({
    allowed: Object.freeze(["attestation", "source_history"]),
    required: Object.freeze(["attestation"]),
  }),
  licensed: Object.freeze({
    allowed: Object.freeze(
      ["license_document", "grant_letter", "purchase_receipt"]),
    required: Object.freeze(["license_document"]),
  }),
  public_domain: Object.freeze({
    allowed: Object.freeze(["source_record", "rights_statement"]),
    required: Object.freeze(["source_record"]),
  }),
});
export const REASON_CODES = Object.freeze([
  "rights_holder_request", "fraud_suspected", "scope_exceeded",
  "superseded_by_conflict_resolution", "conflict_dismissed",
  "owner_request", "policy_violation",
]);
export const TENANT_LIMITS = Object.freeze({
  maxDeclarations: 50, maxEvidence: 5, maxVerifyAttempts: 20,
});

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "ownerId", "owner_id", "state", "status", "verified",
  "isVerified", "proofHash", "verificationProofHash", "allowed",
  "publishAllowed", "gate", "published", "evidenceContent",
  "evidenceContents", "content", "document", "documentContent",
  "body", "text", "fileContent", "secret", "password", "token",
  "isAdmin", "superAdmin", "auditChain", "writesEnabled",
  "killSwitch", "conflictWith", "otherClaimant"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// প্রমাণ-রেফারেন্স অস্বচ্ছ টোকেন মাত্র: ফাঁক, ঠিকানা বা
// বিষয়বস্তু বহনকারী আকার নয়।
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,199}$/;
const SECRET_SHAPE = /(-----BEGIN|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/;
const ACTIVE_STATES = ["pending_verification", "verified",
  "conflict_hold"];

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t)
    && !SECRET_SHAPE.test(t) ? t : null;
};
const digest = (parts) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex");

export class LicenseVerificationService {
  // verificationPort অসংযুক্ত থাকলে যাচাই সৎভাবে ব্যর্থ (৫০৩),
  // অবস্থা অপেক্ষমাণই থাকে। killSwitch-এর
  // "license_verification" পতাকা শুধু নতুন লেখা আটকায়,
  // নিরাপত্তার পথ কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, verificationPort = null,
    maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.verificationPort = verificationPort;
    this.maxAuditRows = maxAuditRows;
    this.declarations = new Map(); // `${tenantId}\0${id}` -> record
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !LICENSE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
        return this.killSwitch.isEnabled("license_verification")
          === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  verificationPortBound() {
    return Boolean(this.verificationPort
      && typeof this.verificationPort.verify === "function");
  }
  // অডিটে শুধু পরিচয়, কাজ ও ফল: প্রমাণ-রেফারেন্স, প্রমাণের
  // ছাপ, লাইসেন্সদাতার নাম বা কারণের লেখা কখনো নয়।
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
  // মেয়াদ পেরোনো ঘোষণা পড়ার মুহূর্তেই মেয়াদোত্তীর্ণ হয়;
  // পুরোনো verified অবস্থা আঁকড়ে প্রকাশ এগোতে পারে না।
  #refreshExpiry(rec) {
    if (rec.expiresAtMs !== null && rec.expiresAtMs <= this.now()
      && ["pending_verification", "verified"].includes(rec.state)) {
      rec.state = "expired"; rec.proofHash = null;
      this.#audit(rec.tenantId, "system", "declaration.expired",
        rec.declarationId, "expired");
    }
    return rec;
  }
  #find(a, declarationId) {
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(declarationId ?? "")) fail("NOT_FOUND", 404);
    const rec = this.declarations.get(
      this.#key(a.tenantId, declarationId));
    // অন্য ভাড়াটের বা অন্য মালিকের ঘোষণা: অস্তিত্ব-ফাঁস ছাড়া
    // NOT_FOUND। super_admin শুধু একই ভাড়াটের ভিতরে দেখতে
    // পারেন; পর্যালোচক সাধারণ পথে পড়তেই পারেন না।
    if (!rec || (a.role !== "super_admin"
      && rec.ownerId !== a.actorId)) fail("NOT_FOUND", 404);
    return this.#refreshExpiry(rec);
  }
  #tenantRecords(tenantId) {
    return [...this.declarations.values()]
      .filter((r) => r.tenantId === tenantId)
      .map((r) => this.#refreshExpiry(r));
  }
  #evidence(raw, type) {
    const rules = EVIDENCE_RULES[type];
    if (!Array.isArray(raw) || raw.length < 1
      || raw.length > TENANT_LIMITS.maxEvidence)
      fail("EVIDENCE_REQUIRED", 422);
    const out = []; const seen = new Set();
    for (const e of raw) {
      if (!e || typeof e !== "object" || Array.isArray(e))
        fail("INVALID_DECLARATION", 422);
      for (const f of Object.keys(e))
        if (!["kind", "ref", "sha256"].includes(f))
          fail("FORBIDDEN_FIELD");
      if (!EVIDENCE_KINDS.includes(e.kind)
        || !rules.allowed.includes(e.kind))
        fail("EVIDENCE_REQUIRED", 422);
      if (typeof e.ref !== "string" || !REF_RE.test(e.ref)
        || e.ref.includes("..") || e.ref.includes("://")
        || SECRET_SHAPE.test(e.ref)
        || typeof e.sha256 !== "string" || !HASH_RE.test(e.sha256))
        fail("INVALID_DECLARATION", 422);
      const k = `${e.kind}\u0000${e.ref}`;
      if (seen.has(k)) fail("INVALID_DECLARATION", 422);
      seen.add(k);
      out.push({ kind: e.kind, ref: e.ref, sha256: e.sha256 });
    }
    for (const req of rules.required)
      if (!out.some((e) => e.kind === req))
        fail("EVIDENCE_REQUIRED", 422);
    return out;
  }
  #declaration(raw) {
    this.#body(raw, ["declarationId", "declarationType",
      "subjectKind", "subjectId", "subjectVersion", "scope",
      "evidence", "attestation", "licensorName", "licenseName",
      "sourceName", "creatorName", "expiresAtMs",
      "idempotencyKey"]);
    if (!SLUG_RE.test(raw.declarationId ?? "")
      || !DECLARATION_TYPES.includes(raw.declarationType)
      || !SUBJECT_KINDS.includes(raw.subjectKind)
      || !SLUG_RE.test(raw.subjectId ?? "")
      || !SEMVER_RE.test(raw.subjectVersion ?? ""))
      fail("INVALID_DECLARATION", 422);
    if (raw.attestation !== true)
      fail("ATTESTATION_REQUIRED", 422);
    // অধিকারের পরিধি স্পষ্ট তালিকা; অস্পষ্ট বা সার্বজনীন
    // ("*"/"all") পরিধি চলবে না।
    if (!Array.isArray(raw.scope) || raw.scope.length < 1
      || raw.scope.length > RIGHTS_USES.length
      || raw.scope.some((u) => !RIGHTS_USES.includes(u))
      || new Set(raw.scope).size !== raw.scope.length)
      fail("INVALID_DECLARATION", 422);
    const evidence = this.#evidence(raw.evidence,
      raw.declarationType);
    const optText = (v) => v === undefined ? null
      : cleanText(v, 120) ?? fail("INVALID_DECLARATION", 422);
    const licensorName = optText(raw.licensorName);
    const licenseName = optText(raw.licenseName);
    const sourceName = optText(raw.sourceName);
    const creatorName = optText(raw.creatorName);
    if (raw.declarationType === "licensed"
      && (!licensorName || !licenseName))
      fail("INVALID_DECLARATION", 422);
    if (raw.declarationType === "public_domain" && !sourceName)
      fail("INVALID_DECLARATION", 422);
    if (raw.declarationType === "original" && !creatorName)
      fail("INVALID_DECLARATION", 422);
    let expiresAtMs = null;
    if (raw.expiresAtMs !== undefined && raw.expiresAtMs !== null) {
      if (!Number.isInteger(raw.expiresAtMs)
        || raw.expiresAtMs <= this.now())
        fail("EXPIRED", 422);
      expiresAtMs = raw.expiresAtMs;
    }
    if (raw.idempotencyKey !== undefined
      && (typeof raw.idempotencyKey !== "string"
        || !raw.idempotencyKey || raw.idempotencyKey.length > 128))
      fail("VALIDATION");
    return { declarationId: raw.declarationId,
      declarationType: raw.declarationType,
      subjectKind: raw.subjectKind, subjectId: raw.subjectId,
      subjectVersion: raw.subjectVersion,
      scope: [...raw.scope], evidence, licensorName, licenseName,
      sourceName, creatorName, expiresAtMs,
      idempotencyKey: raw.idempotencyKey ?? null };
  }
  #fingerprint(d) {
    return digest([d.declarationType, d.subjectKind, d.subjectId,
      d.subjectVersion, [...d.scope].sort().join(","),
      d.evidence.map((e) => `${e.kind}:${e.ref}:${e.sha256}`)
        .sort().join(","),
      d.licensorName ?? "", d.licenseName ?? "",
      d.sourceName ?? "", d.creatorName ?? "",
      String(d.expiresAtMs ?? "")]);
  }
  // মালিকের উত্তরে নিজের প্রমাণ-রেফারেন্স থাকে; অন্য কারো
  // উত্তরে রেফারেন্স বা ছাপ থাকে না (পর্যালোচকের রূপ আলাদা)।
  #view(rec, { evidenceRefs = true } = {}) {
    return { declarationId: rec.declarationId,
      declarationType: rec.declarationType,
      subjectKind: rec.subjectKind, subjectId: rec.subjectId,
      subjectVersion: rec.subjectVersion,
      scope: [...rec.scope], state: rec.state,
      verified: rec.state === "verified",
      expiresAtMs: rec.expiresAtMs,
      hasExpiry: rec.expiresAtMs !== null,
      licensorName: rec.licensorName, licenseName: rec.licenseName,
      sourceName: rec.sourceName, creatorName: rec.creatorName,
      evidence: rec.evidence.map((e) => evidenceRefs
        ? { kind: e.kind, ref: e.ref, sha256: e.sha256 }
        : { kind: e.kind }),
      evidenceCount: rec.evidence.length,
      verificationAttempts: rec.verificationAttempts,
      lastVerificationError: rec.lastVerificationError,
      verificationPortBound: this.verificationPortBound(),
      revision: rec.revision,
      reasonCode: rec.reasonCode,
      auditChain: false };
  }
  #rivalOf(rec) {
    return [...this.declarations.values()].find((r) =>
      r !== rec && ACTIVE_STATES.includes(r.state)
      && r.subjectKind === rec.subjectKind
      && r.subjectId === rec.subjectId
      && r.subjectVersion === rec.subjectVersion
      && (r.tenantId !== rec.tenantId
        || r.ownerId !== rec.ownerId)) ?? null;
  }

  createDeclaration(actor, body = {}) {
    const a = this.#actor(actor);
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    this.#writable();
    const d = this.#declaration(body);
    const fp = this.#fingerprint(d);
    if (d.idempotencyKey) {
      const prior = this.idempotency.get(
        `${a.tenantId}\u0000${a.actorId}\u0000${d.idempotencyKey}`);
      if (prior) {
        if (prior.fp !== fp) fail("IDEMPOTENCY_CONFLICT", 409);
        const rec = this.declarations.get(prior.key);
        return { ...this.#view(this.#refreshExpiry(rec)),
          duplicate: true };
      }
    }
    const existing = this.declarations.get(
      this.#key(a.tenantId, d.declarationId));
    if (existing) {
      this.#refreshExpiry(existing);
      if (existing.ownerId !== a.actorId
        && a.role !== "super_admin") fail("NOT_FOUND", 404);
      if (existing.fingerprint === fp
        && existing.ownerId === a.actorId)
        return { ...this.#view(existing), duplicate: true };
      fail("INVALID_STATE", 409);
    }
    const mine = this.#tenantRecords(a.tenantId)
      .filter((r) => r.ownerId === a.actorId
        && ACTIVE_STATES.includes(r.state));
    // একই মালিকের একই বিষয়ে দুটি সক্রিয় ঘোষণা নয়: প্রকাশ-
    // দরজার সিদ্ধান্ত অস্পষ্ট হয়ে যেত।
    if (mine.some((r) => r.subjectKind === d.subjectKind
      && r.subjectId === d.subjectId
      && r.subjectVersion === d.subjectVersion))
      fail("INVALID_STATE", 409);
    if (mine.length >= TENANT_LIMITS.maxDeclarations)
      fail("LIMIT_EXCEEDED", 429);
    const rec = { tenantId: a.tenantId, ownerId: a.actorId,
      declarationId: d.declarationId,
      declarationType: d.declarationType,
      subjectKind: d.subjectKind, subjectId: d.subjectId,
      subjectVersion: d.subjectVersion, scope: d.scope,
      evidence: d.evidence, licensorName: d.licensorName,
      licenseName: d.licenseName, sourceName: d.sourceName,
      creatorName: d.creatorName, expiresAtMs: d.expiresAtMs,
      state: "pending_verification", proofHash: null,
      verificationAttempts: 0, lastVerificationError: null,
      revision: 1, reasonCode: null, fingerprint: fp };
    // একই বিষয়ে অন্যের সক্রিয় দাবি: নতুনটি বিরোধ-আটকে থাকে,
    // আগেরটির অবস্থা বদলায় না এবং কার দাবি তা বলা হয় না।
    const rival = this.#rivalOf(rec);
    if (rival) rec.state = "conflict_hold";
    this.declarations.set(this.#key(a.tenantId, d.declarationId),
      rec);
    if (d.idempotencyKey)
      this.idempotency.set(
        `${a.tenantId}\u0000${a.actorId}\u0000${d.idempotencyKey}`,
        { fp, key: this.#key(a.tenantId, d.declarationId) });
    this.#audit(a.tenantId, a.actorId, "declaration.created",
      d.declarationId, rec.state);
    return this.#view(rec);
  }
  listDeclarations(actor) {
    const a = this.#actor(actor);
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    const rows = this.#tenantRecords(a.tenantId)
      .filter((r) => a.role === "super_admin"
        || r.ownerId === a.actorId)
      .map((r) => this.#view(r));
    return { total: rows.length, declarations: rows };
  }
  getDeclaration(actor, declarationId) {
    const a = this.#actor(actor);
    return this.#view(this.#find(a, declarationId));
  }
  status(actor, declarationId) {
    const a = this.#actor(actor);
    const rec = this.#find(a, declarationId);
    return { declarationId: rec.declarationId, state: rec.state,
      verified: rec.state === "verified",
      declarationType: rec.declarationType,
      subjectKind: rec.subjectKind, subjectId: rec.subjectId,
      subjectVersion: rec.subjectVersion, scope: [...rec.scope],
      hasExpiry: rec.expiresAtMs !== null,
      expiresAtMs: rec.expiresAtMs,
      verificationPortBound: this.verificationPortBound(),
      blockedReason: rec.state === "verified" ? null
        : rec.state === "pending_verification"
          ? "pending_verification" : rec.state };
  }
  // সংশোধন/নবায়ন: প্রমাণ, পরিধি বা মেয়াদ বদলালে আগের
  // যাচাই আর থাকে না — আবার অপেক্ষমাণ, আবার যাচাই লাগবে।
  amendDeclaration(actor, declarationId, body = {}) {
    const a = this.#actor(actor);
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    this.#writable();
    this.#body(body, ["scope", "evidence", "expiresAtMs",
      "licensorName", "licenseName", "sourceName", "creatorName",
      "attestation"]);
    const rec = this.#find(a, declarationId);
    if (rec.ownerId !== a.actorId) fail("NOT_FOUND", 404);
    if (["revoked", "withdrawn", "conflict_hold"]
      .includes(rec.state)) fail("INVALID_STATE", 409);
    if (body.attestation !== true)
      fail("ATTESTATION_REQUIRED", 422);
    // সব যাচাই বদলের আগে: ব্যর্থ সংশোধনে আংশিক বদল থাকে না।
    const next = { scope: rec.scope, evidence: rec.evidence,
      expiresAtMs: rec.expiresAtMs,
      licensorName: rec.licensorName,
      licenseName: rec.licenseName, sourceName: rec.sourceName,
      creatorName: rec.creatorName };
    if (body.scope !== undefined) {
      if (!Array.isArray(body.scope) || body.scope.length < 1
        || body.scope.some((u) => !RIGHTS_USES.includes(u))
        || new Set(body.scope).size !== body.scope.length)
        fail("INVALID_DECLARATION", 422);
      next.scope = [...body.scope];
    }
    if (body.evidence !== undefined)
      next.evidence = this.#evidence(body.evidence,
        rec.declarationType);
    if (body.expiresAtMs !== undefined) {
      if (body.expiresAtMs !== null
        && (!Number.isInteger(body.expiresAtMs)
          || body.expiresAtMs <= this.now())) fail("EXPIRED", 422);
      next.expiresAtMs = body.expiresAtMs;
    }
    for (const f of ["licensorName", "licenseName", "sourceName",
      "creatorName"])
      if (body[f] !== undefined)
        next[f] = cleanText(body[f], 120)
          ?? fail("INVALID_DECLARATION", 422);
    if (rec.declarationType === "licensed"
      && (!next.licensorName || !next.licenseName))
      fail("INVALID_DECLARATION", 422);
    if (rec.declarationType === "public_domain" && !next.sourceName)
      fail("INVALID_DECLARATION", 422);
    if (rec.declarationType === "original" && !next.creatorName)
      fail("INVALID_DECLARATION", 422);
    Object.assign(rec, next);
    rec.state = "pending_verification"; rec.proofHash = null;
    rec.reasonCode = null; rec.lastVerificationError = null;
    rec.verificationAttempts = 0;
    rec.revision += 1;
    rec.fingerprint = this.#fingerprint(rec);
    this.#audit(a.tenantId, a.actorId, "declaration.amended",
      rec.declarationId, rec.state);
    return this.#view(rec);
  }
  // যাচাই শুধু পোর্টের সিদ্ধান্তে। অসংযুক্ত পোর্টে সৎ ৫০৩,
  // অবস্থা অপেক্ষমাণই; চেষ্টার গণনা ও শেষ ত্রুটি লেখা থাকে।
  async verifyDeclaration(actor, declarationId, body = {}) {
    const a = this.#actor(actor);
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    this.#writable();
    this.#body(body, []);
    const rec = this.#find(a, declarationId);
    if (rec.ownerId !== a.actorId) fail("NOT_FOUND", 404);
    if (rec.state === "conflict_hold")
      fail("CONFLICT_HOLD", 409);
    if (rec.state !== "pending_verification")
      fail("INVALID_STATE", 409);
    if (rec.verificationAttempts
      >= TENANT_LIMITS.maxVerifyAttempts) fail("RATE_LIMITED", 429);
    rec.verificationAttempts += 1;
    if (!this.verificationPortBound()) {
      rec.lastVerificationError = "VERIFICATION_PORT_UNBOUND";
      this.#audit(a.tenantId, a.actorId, "declaration.verify",
        rec.declarationId, "port_unbound");
      fail("VERIFICATION_PORT_UNBOUND", 503);
    }
    let result;
    try {
      result = await this.verificationPort.verify({
        declarationId: rec.declarationId, tenantId: rec.tenantId,
        declarationType: rec.declarationType,
        subjectKind: rec.subjectKind, subjectId: rec.subjectId,
        subjectVersion: rec.subjectVersion,
        scope: [...rec.scope], expiresAtMs: rec.expiresAtMs,
        // পোর্ট প্রমাণ-রেফারেন্স পায় যাচাইয়ের জন্য; প্রমাণের
        // বিষয়বস্তু এই মডিউলে থাকেই না।
        evidence: rec.evidence.map((e) => ({ ...e })),
      });
    } catch {
      rec.lastVerificationError = "VERIFICATION_FAILED";
      this.#audit(a.tenantId, a.actorId, "declaration.verify",
        rec.declarationId, "port_failed");
      fail("VERIFICATION_FAILED", 502);
    }
    // মিথ্যা, অবোধ্য বা প্রমাণ-ছাপহীন উত্তরে অবস্থা বদলায় না।
    if (!result || typeof result !== "object"
      || !["verified", "rejected"].includes(result.verdict)
      || typeof result.proofHash !== "string"
      || !HASH_RE.test(result.proofHash)
      || (result.verdict === "rejected"
        && !REASON_CODES.includes(result.reasonCode))) {
      rec.lastVerificationError = "VERIFICATION_FAILED";
      this.#audit(a.tenantId, a.actorId, "declaration.verify",
        rec.declarationId, "port_invalid");
      fail("VERIFICATION_FAILED", 502);
    }
    // যাচাই চলাকালে মেয়াদ পেরোলে বা অবস্থা বদলালে সিদ্ধান্ত
    // বসে না।
    this.#refreshExpiry(rec);
    if (rec.state !== "pending_verification")
      fail("INVALID_STATE", 409);
    rec.proofHash = result.proofHash;
    rec.lastVerificationError = null;
    if (result.verdict === "verified") {
      rec.state = "verified"; rec.reasonCode = null;
    } else {
      rec.state = "rejected"; rec.reasonCode = result.reasonCode;
    }
    this.#audit(a.tenantId, a.actorId, "declaration.verify",
      rec.declarationId, rec.state);
    return this.#view(rec);
  }
  // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও প্রত্যাহার ও বাতিল চলে।
  withdrawDeclaration(actor, declarationId, body = {}) {
    const a = this.#actor(actor);
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    this.#body(body, ["reasonCode"]);
    const rec = this.#find(a, declarationId);
    if (rec.ownerId !== a.actorId) fail("NOT_FOUND", 404);
    if (rec.state === "withdrawn") return this.#view(rec);
    if (rec.state === "revoked") fail("INVALID_STATE", 409);
    if (body.reasonCode !== undefined
      && !REASON_CODES.includes(body.reasonCode))
      fail("VALIDATION");
    rec.state = "withdrawn"; rec.proofHash = null;
    rec.reasonCode = body.reasonCode ?? "owner_request";
    this.#audit(a.tenantId, a.actorId, "declaration.withdrawn",
      rec.declarationId, rec.state);
    return this.#view(rec);
  }
  revokeDeclaration(actor, declarationId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reasonCode", "targetTenantId"]);
    if (!REASON_CODES.includes(body.reasonCode))
      fail("REASON_REQUIRED", 422);
    let rec;
    if (a.role === "reviewer") {
      // পর্যালোচক অন্য ভাড়াটের ঘোষণা বাতিল করতে পারেন, কিন্তু
      // নিজের ঘোষণা নয় এবং প্রমাণ-রেফারেন্স দেখতে পান না।
      if (!ID_RE.test(body.targetTenantId ?? ""))
        fail("VALIDATION");
      rec = this.declarations.get(
        this.#key(body.targetTenantId, declarationId ?? ""));
      if (!rec) fail("NOT_FOUND", 404);
      this.#refreshExpiry(rec);
      if (rec.ownerId === a.actorId) fail("FORBIDDEN", 403);
    } else {
      if (body.targetTenantId !== undefined)
        fail("FORBIDDEN_FIELD");
      rec = this.#find(a, declarationId);
      if (a.role === "developer" && rec.ownerId !== a.actorId)
        fail("NOT_FOUND", 404);
    }
    if (rec.state === "revoked") return this.#view(rec,
      { evidenceRefs: a.role !== "reviewer" });
    if (rec.state === "withdrawn") fail("INVALID_STATE", 409);
    rec.state = "revoked"; rec.proofHash = null;
    rec.reasonCode = body.reasonCode;
    this.#audit(rec.tenantId, a.actorId, "declaration.revoked",
      rec.declarationId, rec.state);
    // বাতিল হলে বসানো কপি নিজে থেকে মোছা হয় না; প্রকাশ ও
    // বিক্রি বন্ধ, বসানো কপির পর্যালোচনা আলাদা সিদ্ধান্ত।
    return { ...this.#view(rec,
      { evidenceRefs: a.role !== "reviewer" }),
      existingInstallsAction: "review_required" };
  }
  // প্রকাশ-দরজা: নিজে প্রকাশ করে না, শুধু সৎ সিদ্ধান্ত দেয়।
  // নিজের ভাড়াটে ও নিজের ঘোষণাই বিবেচ্য; অন্যের verified
  // ঘোষণা দিয়ে প্রকাশের অনুমতি মেলে না।
  publishGate(actor, body = {}) {
    const a = this.#actor(actor);
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    this.#body(body, ["subjectKind", "subjectId",
      "subjectVersion", "use"]);
    if (!SUBJECT_KINDS.includes(body.subjectKind)
      || !SLUG_RE.test(body.subjectId ?? "")
      || !SEMVER_RE.test(body.subjectVersion ?? "")
      || !RIGHTS_USES.includes(body.use))
      fail("INVALID_DECLARATION", 422);
    const decide = (allowed, reason, rec = null) => ({
      allowed, reason, use: body.use,
      subjectKind: body.subjectKind, subjectId: body.subjectId,
      subjectVersion: body.subjectVersion,
      declarationId: rec?.declarationId ?? null,
      state: rec?.state ?? null,
      declarationType: rec?.declarationType ?? null,
      scope: rec ? [...rec.scope] : [],
      existingInstallsAction: allowed ? null : "review_required",
    });
    if (this.#frozen()) {
      const r = decide(false, "module_disabled");
      this.#audit(a.tenantId, a.actorId, "publish_gate",
        body.subjectId, r.reason);
      return r;
    }
    const candidates = this.#tenantRecords(a.tenantId)
      .filter((r) => r.ownerId === a.actorId
        && r.subjectKind === body.subjectKind
        && r.subjectId === body.subjectId
        && r.subjectVersion === body.subjectVersion);
    const rec = candidates.find((r) => r.state === "verified")
      ?? candidates[0] ?? null;
    let result;
    if (!rec) result = decide(false, "no_declaration");
    else if (rec.state !== "verified")
      result = decide(false, rec.state, rec);
    else if (!rec.scope.includes(body.use))
      result = decide(false, "scope_not_covered", rec);
    else result = decide(true, "verified", rec);
    this.#audit(a.tenantId, a.actorId, "publish_gate",
      body.subjectId, result.reason);
    return result;
  }
  // পর্যালোচকের বিরোধ-তালিকা: প্রমাণ-রেফারেন্স, ছাপ বা
  // লাইসেন্সদাতার নাম ছাড়া; শুধু সিদ্ধান্তের জন্য যতটুকু লাগে।
  listConflicts(actor) {
    const a = this.#actor(actor);
    if (a.role !== "reviewer") fail("FORBIDDEN", 403);
    const rows = [...this.declarations.values()]
      .map((r) => this.#refreshExpiry(r))
      .filter((r) => r.state === "conflict_hold")
      .map((r) => ({ declarationId: r.declarationId,
        tenantId: r.tenantId, declarationType: r.declarationType,
        subjectKind: r.subjectKind, subjectId: r.subjectId,
        subjectVersion: r.subjectVersion, scope: [...r.scope],
        state: r.state, evidenceCount: r.evidence.length,
        evidenceKinds: r.evidence.map((e) => e.kind) }));
    return { total: rows.length, conflicts: rows };
  }
  resolveConflict(actor, declarationId, body = {}) {
    const a = this.#actor(actor);
    if (a.role !== "reviewer") fail("FORBIDDEN", 403);
    this.#writable();
    this.#body(body, ["targetTenantId", "decision", "reasonCode"]);
    if (!ID_RE.test(body.targetTenantId ?? "")
      || !["dismiss_new", "uphold_new"].includes(body.decision)
      || !REASON_CODES.includes(body.reasonCode))
      fail("VALIDATION");
    const rec = this.declarations.get(
      this.#key(body.targetTenantId, declarationId ?? ""));
    if (!rec || rec.state !== "conflict_hold")
      fail("NOT_FOUND", 404);
    const rival = this.#rivalOf(rec);
    if (rec.ownerId === a.actorId
      || (rival && rival.ownerId === a.actorId))
      fail("FORBIDDEN", 403);
    if (body.decision === "dismiss_new") {
      rec.state = "rejected"; rec.reasonCode = body.reasonCode;
    } else {
      if (rival) {
        rival.state = "revoked"; rival.proofHash = null;
        rival.reasonCode = "superseded_by_conflict_resolution";
        this.#audit(rival.tenantId, a.actorId,
          "declaration.revoked", rival.declarationId, "revoked");
      }
      rec.state = "pending_verification"; rec.reasonCode = null;
    }
    this.#audit(rec.tenantId, a.actorId, "conflict.resolved",
      rec.declarationId, rec.state);
    return { declarationId: rec.declarationId, state: rec.state,
      decision: body.decision,
      evidenceCount: rec.evidence.length };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role === "developer") fail("FORBIDDEN", 403);
    const rows = a.role === "reviewer" ? this.audit
      : this.audit.filter((e) => e.tenantId === a.tenantId);
    return { total: rows.length, auditChain: false,
      auditDropped: this.auditDropped,
      entries: rows.map((e) => ({ ...e })) };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.#tenantRecords(a.tenantId);
    const by = (key) => Object.fromEntries(
      [...new Set(rows.map(key))].map((v) =>
        [v, rows.filter((r) => key(r) === v).length]));
    return { declarations: rows.length,
      byState: by((r) => r.state),
      byType: by((r) => r.declarationType),
      verified: rows.filter((r) => r.state === "verified").length,
      verificationPortBound: this.verificationPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
