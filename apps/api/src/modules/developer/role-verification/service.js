// ধাপ ৭৪১–৭৪৫ ভূমিকা যাচাই সেবা-স্তর। কর্মী/পর্যালোচক ভূমিকার
// অনুমতি (grant) এখানেই জন্ম নেয়: আবেদন -> চার-চোখ অনুমোদন ->
// মেয়াদসহ সক্রিয় -> প্রত্যাহার বা মেয়াদ-শেষ। অন্য মডিউলের grant
// পোর্ট এখানকার verify()/grantVerifier()-এ বাঁধা যাবে।
//
// নিরাপত্তা-ভিত্তি:
// - অনুমোদনকারীর কর্তৃত্ব বাইরের পোর্টে যাচাই হয়। পোর্ট অসংযুক্ত
//   থাকলে সিদ্ধান্ত (অনুমোদন/প্রত্যাখ্যান/প্রত্যাহার) সৎ ৫০৩-তে
//   বাতিল এবং verify() সবসময় অনুমতি-নেই বলে — ভূমিকার দাবি একা
//   কখনো যথেষ্ট নয়, কেউ নিজে নিজেকে কর্মী বানাতে পারে না।
// - চার-চোখ: সিদ্ধান্তদাতা আবেদনকারীও নন, যাঁর জন্য অনুমতি তিনিও
//   নন — সুপার অ্যাডমিনের ক্ষেত্রেও একই নিয়ম।
// - স্থায়ী অনুমতি নেই: মেয়াদ ১–৩৬৫ দিন বাধ্যতামূলক; মেয়াদ শেষ
//   হলে নতুন আবেদন, পুরনোটা পুনরুজ্জীবিত হয় না। প্রত্যাহারে কারণ
//   বাধ্যতামূলক ও নিরীক্ষায় থাকে।
// - প্রমাণ-তথ্য (evidenceRef) শুধু উল্লেখ; যাচাইয়ের পোর্ট নেই বলে
//   evidenceVerified সবসময় false ঘোষিত — যাচাই হয়েছে দাবি নয়।
// - লেখা বন্ধ থাকলে ৫০৩: রেকর্ড ছাড়া অনুমতি নয়।
import { createHash, randomBytes } from "node:crypto";
import { fail, verifyMessages, statusMessages, grantRoleMessages,
  scopeMessages } from "./errors.js";

export const ROLE_VERIFICATION_ROLES = Object.freeze(["member", "super_admin"]);
export const GRANTABLE_ROLES = Object.freeze(
  ["reviewer", "senior_reviewer", "security_reviewer", "qa_reviewer",
    "moderator"]);
export const GRANT_SCOPES = Object.freeze(
  ["all", "theme", "plugin", "vendor_application"]);
export const GRANT_STATUSES = Object.freeze(
  ["pending", "active", "rejected", "revoked", "expired"]);
export const MAX_VALIDITY_DAYS = 365;

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "status", "granted", "approvedBy", "decidedBy", "revokedBy",
  "expiresAt", "approvedAt", "authorityBound", "authorityVerified",
  "evidenceVerified", "isAdmin", "superAdmin", "counts", "grantId"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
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

export class RoleVerificationService {
  // authorityVerifier পোর্ট: ({tenantId, actorId, role})
  //   -> { authorized: true }। অসংযুক্ত (null) থাকলে কোনো সিদ্ধান্ত
  //   হয় না এবং verify() অনুমতি দেয় না — সৎ বাতিল, ভুয়া সক্রিয় নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    authorityVerifier = null, authorityTimeoutMs = 10000,
    rateLimit = { limit: 60, windowSec: 60 },
    maxGrantRows = 5000, maxAuditRows = 5000,
    maxPendingPerSubject = 10 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.authorityVerifier = authorityVerifier;
    this.authorityTimeoutMs = authorityTimeoutMs;
    this.rateLimit = rateLimit; this.maxGrantRows = maxGrantRows;
    this.maxAuditRows = maxAuditRows;
    this.maxPendingPerSubject = maxPendingPerSubject;
    this.grants = []; this.grantsDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.hits = new Map(); this.idempotency = new Map(); this.seq = 0;
  }
  get authorityBound() {
    return typeof this.authorityVerifier === "function";
  }
  get authorityMode() {
    return this.authorityBound ? "authority_bound" : "no_authority";
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !ROLE_VERIFICATION_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
  // মেয়াদ শেষ সক্রিয় অনুমতি পড়ার মুহূর্তে expired হয়, একবারই
  // নিরীক্ষায় ওঠে; পুরনো সেশনে ক্ষমতা টিকে থাকে না।
  #materializeExpiry() {
    for (const g of this.grants) {
      if (g.status === "active" && g.expiresAtMs <= this.now()) {
        g.status = "expired";
        this.#audit(g.tenantId, "system", "grant.expired", g.id, g.grantRole);
      }
    }
  }
  #visible(a, grantId) {
    this.#materializeExpiry();
    const g = this.grants.find((x) => x.id === grantId
      && x.tenantId === a.tenantId
      && (a.role === "super_admin" || x.subjectId === a.actorId
        || x.requesterId === a.actorId));
    if (!g) fail("NOT_FOUND", 404);
    return g;
  }
  #public(g) {
    return { grantId: g.id, subjectId: g.subjectId,
      requesterId: g.requesterId, grantRole: g.grantRole,
      grantRoleLabel: grantRoleMessages(g.grantRole),
      scope: g.scope, scopeLabel: scopeMessages(g.scope),
      status: g.status, statusLabel: statusMessages(g.status),
      justification: g.justification, evidenceRef: g.evidenceRef,
      evidenceVerified: false,
      validityDays: g.validityDays, decidedBy: g.decidedBy,
      decisionReason: g.decisionReason,
      approvedAt: g.approvedAt, expiresAt: g.expiresAt,
      revokedBy: g.revokedBy, revokeReason: g.revokeReason,
      authorityBound: this.authorityBound, at: g.at };
  }
  // কর্তৃপক্ষ যাচাই: পোর্ট অসংযুক্ত = সৎ ৫০৩; নীরব/বিকৃত/অস্বীকার
  // = কর্তৃত্ব প্রমাণিত নয়। দাবি করা ভূমিকা একা যথেষ্ট নয়।
  async #requireAuthority(a, action, targetId) {
    if (!this.authorityBound) {
      this.#audit(a.tenantId, a.actorId, action, targetId, "authority_unbound");
      fail("GRANT_AUTHORITY_UNBOUND", 503);
    }
    let verdict = null;
    try {
      verdict = await Promise.race([
        this.authorityVerifier({ tenantId: a.tenantId,
          actorId: a.actorId, role: a.role }),
        new Promise((_, reject) => {
          const t = setTimeout(
            () => reject(new Error("timeout")), this.authorityTimeoutMs);
          t.unref?.();
        }),
      ]);
    } catch { verdict = null; }
    if (!isObj(verdict) || verdict.authorized !== true
      || (verdict.actorId !== undefined && verdict.actorId !== a.actorId)) {
      this.#audit(a.tenantId, a.actorId, action, targetId,
        "authority_not_verified");
      fail("AUTHORITY_NOT_VERIFIED", 403);
    }
  }
  #decider(a, g, action) {
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (a.actorId === g.requesterId || a.actorId === g.subjectId) {
      this.#audit(a.tenantId, a.actorId, action, g.id, "four_eyes");
      fail("FOUR_EYES", 403);
    }
  }

  // ---- আবেদন: নিজের জন্য বা অন্যের জন্য মনোনয়ন ----
  requestGrant(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    this.#materializeExpiry();
    const subjectId = body.subjectId ?? a.actorId;
    if (!ID_RE.test(subjectId)
      || !GRANTABLE_ROLES.includes(body.grantRole)
      || !GRANT_SCOPES.includes(body.scope ?? "all")
      || !Number.isInteger(body.validityDays)
      || body.validityDays < 1 || body.validityDays > MAX_VALIDITY_DAYS)
      fail("VALIDATION");
    const justification = cleanText(body.justification, 1000);
    if (!justification) fail("VALIDATION");
    const evidenceRef = body.evidenceRef ?? null;
    if (evidenceRef != null && !ID_RE.test(evidenceRef)) fail("VALIDATION");
    const scope = body.scope ?? "all";
    const fp = hashText(JSON.stringify([subjectId, body.grantRole, scope,
      body.validityDays, justification, evidenceRef]));
    const token = this.#idem(a, body, fp);
    if (typeof token === "string") {
      const prior = this.grants.find((g) => g.id === token);
      if (prior) return { ...this.#public(prior), duplicate: true };
    }
    this.#rateCheck(a, "grant.request");
    if (this.grants.some((g) => g.tenantId === a.tenantId
      && g.subjectId === subjectId && g.grantRole === body.grantRole
      && g.scope === scope
      && (g.status === "pending" || g.status === "active")))
      fail("GRANT_EXISTS", 409);
    const pending = this.grants.filter((g) => g.tenantId === a.tenantId
      && g.subjectId === subjectId && g.status === "pending").length;
    if (pending >= this.maxPendingPerSubject) fail("VALIDATION");
    const grant = this.#log(this.grants, this.maxGrantRows, "grantsDropped", {
      id: "grant_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, subjectId, requesterId: a.actorId,
      grantRole: body.grantRole, scope, status: "pending",
      justification: redactSecrets(justification).slice(0, 1000),
      evidenceRef, validityDays: body.validityDays,
      decidedBy: null, decisionReason: null, approvedAt: null,
      expiresAt: null, expiresAtMs: null,
      revokedBy: null, revokeReason: null });
    this.#idemStore(token, grant.id);
    this.#audit(a.tenantId, a.actorId, "grant.request", grant.id,
      `${body.grantRole}:${scope}`);
    return { ...this.#public(grant), duplicate: false };
  }
  listGrants(actor, { status = null, grantRole = null } = {}) {
    const a = this.#actor(actor);
    this.#materializeExpiry();
    if (status != null && !GRANT_STATUSES.includes(status)) fail("VALIDATION");
    if (grantRole != null && !GRANTABLE_ROLES.includes(grantRole))
      fail("VALIDATION");
    const rows = this.grants.filter((g) => g.tenantId === a.tenantId
      && (a.role === "super_admin" || g.subjectId === a.actorId
        || g.requesterId === a.actorId)
      && (status == null || g.status === status)
      && (grantRole == null || g.grantRole === grantRole));
    return { grants: rows.map((g) => this.#public(g)), total: rows.length,
      dropped: this.grantsDropped,
      authorityBound: this.authorityBound, authorityMode: this.authorityMode };
  }
  grantDetail(actor, grantId) {
    const a = this.#actor(actor);
    return this.#public(this.#visible(a, grantId));
  }

  // ---- সিদ্ধান্ত: চার-চোখ + কর্তৃপক্ষ পোর্ট, দুটোই বাধ্যতামূলক ----
  async approveGrant(actor, grantId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const g = this.#visible(a, grantId);
    this.#decider(a, g, "grant.approve");
    if (g.status !== "pending") fail("GRANT_NOT_PENDING", 409);
    const note = body.note == null ? null : cleanText(body.note, 500);
    if (body.note != null && !note) fail("VALIDATION");
    this.#rateCheck(a, "grant.approve");
    await this.#requireAuthority(a, "grant.approve", g.id);
    // পোর্টের উত্তরের অপেক্ষায় অবস্থা বদলে গেলে আবার যাচাই।
    this.#materializeExpiry();
    if (g.status !== "pending") fail("GRANT_NOT_PENDING", 409);
    const approvedMs = this.now();
    g.status = "active"; g.decidedBy = a.actorId;
    g.decisionReason = note ? redactSecrets(note).slice(0, 500) : null;
    g.approvedAt = new Date(approvedMs).toISOString();
    g.expiresAtMs = approvedMs + g.validityDays * 86400000;
    g.expiresAt = new Date(g.expiresAtMs).toISOString();
    this.#audit(a.tenantId, a.actorId, "grant.approve", g.id,
      `${g.grantRole}:${g.scope}:${g.validityDays}d`);
    return this.#public(g);
  }
  async rejectGrant(actor, grantId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const g = this.#visible(a, grantId);
    this.#decider(a, g, "grant.reject");
    if (g.status !== "pending") fail("GRANT_NOT_PENDING", 409);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    this.#rateCheck(a, "grant.reject");
    await this.#requireAuthority(a, "grant.reject", g.id);
    if (g.status !== "pending") fail("GRANT_NOT_PENDING", 409);
    g.status = "rejected"; g.decidedBy = a.actorId;
    g.decisionReason = redactSecrets(reason).slice(0, 500);
    this.#audit(a.tenantId, a.actorId, "grant.reject", g.id, g.grantRole);
    return this.#public(g);
  }
  async revokeGrant(actor, grantId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const g = this.#visible(a, grantId);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    this.#materializeExpiry();
    if (g.status !== "active") fail("GRANT_NOT_ACTIVE", 409);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    this.#rateCheck(a, "grant.revoke");
    await this.#requireAuthority(a, "grant.revoke", g.id);
    this.#materializeExpiry();
    if (g.status !== "active") fail("GRANT_NOT_ACTIVE", 409);
    g.status = "revoked"; g.revokedBy = a.actorId;
    g.revokeReason = redactSecrets(reason).slice(0, 500);
    this.#audit(a.tenantId, a.actorId, "grant.revoke", g.id, g.grantRole);
    return this.#public(g);
  }

  // ---- যাচাই: অন্য মডিউলের grant পোর্ট এখানে বাঁধবে ----
  // fail-closed: পোর্ট অসংযুক্ত, মেয়াদ শেষ, প্রত্যাহৃত, অপেক্ষমাণ,
  // পরিধি-অমিল — সবই অনুমতি-নেই, কারণসহ দুই ভাষায়।
  verify({ tenantId, subjectId, grantRole, scope = null } = {}) {
    this.#materializeExpiry();
    const verdict = (reason, g = null) => ({
      granted: reason === "granted", reason, messages: verifyMessages(reason),
      subjectId: subjectId ?? null, grantRole: grantRole ?? null,
      scope: scope ?? null, grantId: g?.id ?? null,
      expiresAt: g?.expiresAt ?? null,
      authorityBound: this.authorityBound, authorityMode: this.authorityMode });
    if (!ID_RE.test(tenantId ?? "") || !ID_RE.test(subjectId ?? "")
      || !GRANTABLE_ROLES.includes(grantRole)
      || (scope != null && !GRANT_SCOPES.includes(scope)))
      return verdict("no_grant");
    if (!this.authorityBound) return verdict("authority_unbound");
    const mine = this.grants.filter((g) => g.tenantId === tenantId
      && g.subjectId === subjectId && g.grantRole === grantRole);
    if (!mine.length) return verdict("no_grant");
    const covering = mine.filter((g) => scope == null || g.scope === "all"
      || g.scope === scope);
    const active = covering.find((g) => g.status === "active");
    if (active) return verdict("granted", active);
    if (!covering.length) return verdict("scope_mismatch");
    const latest = covering.at(-1);
    return verdict(latest.status === "active" ? "expired" : latest.status,
      latest);
  }
  // review-queue ধরনের পোর্টের আকার: ({actorId, role, tenantId, kind})
  // -> { granted, actorId, kinds }। ভাড়াটে ছাড়া অনুমতি নয়।
  grantVerifier() {
    return async ({ actorId, role, tenantId, kind = null } = {}) => {
      if (!tenantId) return { granted: false, actorId: actorId ?? null,
        kinds: [], reason: "no_grant" };
      const v = this.verify({ tenantId, subjectId: actorId,
        grantRole: role, scope: kind });
      const kinds = v.granted
        ? GRANT_SCOPES.filter((s) => s !== "all"
          && this.verify({ tenantId, subjectId: actorId,
            grantRole: role, scope: s }).granted)
        : [];
      return { granted: v.granted, actorId, kinds, reason: v.reason };
    };
  }
  // সদস্য শুধু নিজের যাচাই দেখতে পারেন; সুপার অ্যাডমিন যেকারো।
  verifyFor(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const subjectId = body.subjectId ?? a.actorId;
    if (!ID_RE.test(subjectId)) fail("VALIDATION");
    if (a.role !== "super_admin" && subjectId !== a.actorId)
      fail("FORBIDDEN", 403);
    return this.verify({ tenantId: a.tenantId, subjectId,
      grantRole: body.grantRole, scope: body.scope ?? null });
  }
  // ভূমিকা-অনুমতি ম্যাট্রিক্স: কোন ভূমিকা, কোন পরিধি, কে সিদ্ধান্ত
  // দেন — লিখিত এক জায়গায়, কোডে ছড়ানো নয়।
  roleMatrix(actor) {
    const a = this.#actor(actor);
    return { tenantId: a.tenantId,
      authorityBound: this.authorityBound, authorityMode: this.authorityMode,
      maxValidityDays: MAX_VALIDITY_DAYS, fourEyes: true,
      deciderRole: "super_admin", deciderAuthorityPortRequired: true,
      roles: GRANTABLE_ROLES.map((r) => ({ grantRole: r,
        label: grantRoleMessages(r), scopes: [...GRANT_SCOPES],
        scopeLabels: GRANT_SCOPES.map((s) => scopeMessages(s)) })) };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    this.#materializeExpiry();
    const rows = this.grants.filter((g) => g.tenantId === a.tenantId);
    const byStatus = Object.fromEntries(GRANT_STATUSES.map((s) => [s, 0]));
    const byRole = Object.fromEntries(GRANTABLE_ROLES.map((r) => [r, 0]));
    for (const g of rows) { byStatus[g.status] += 1; byRole[g.grantRole] += 1; }
    return { tenantId: a.tenantId,
      authorityBound: this.authorityBound, authorityMode: this.authorityMode,
      grants: rows.length, byStatus, byRole,
      activeSubjects: new Set(rows.filter((g) => g.status === "active")
        .map((g) => g.subjectId)).size,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
