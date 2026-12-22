// ধাপ ৮০২–৮০৫ পাইলট প্রস্তুতি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও গেটের
// নিয়মই চুক্তি। প্রস্তুতি মানে checklist/gate — প্রমাণ ছাড়া ready
// নয়, gate পাস মানেও পাইলট চলছে বা সফল এমন দাবি নয় (পাইলট ০,
// গ্রাহক ০, আয় ০)। ভূমিকা হোস্ট অধিবেশনের tenant membership থেকে;
// কর্মী-ক্ষমতায় হোস্টের বাঁধা staffGrant লাগে, না থাকলে denied।
// বাইরের প্রমাণ port অসংযুক্ত থাকলে শর্ত unknown, প্রস্তুতি
// not_ready — কর্মীর কথায় passed হয় না।
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";
import { CHECKLIST_ITEMS, itemByKey } from "./catalog.js";

export const PILOT_ROLES = Object.freeze([
  "super_admin", "ops_staff", "pilot_member", "observer",
]);
export const COHORT_STATES = Object.freeze(["draft", "open", "closed"]);
export const MEMBER_STATES = Object.freeze([
  "invited", "consented", "declined", "withdrawn", "removed",
]);
export const CHECKLIST_STATES = Object.freeze([
  "pending", "passed", "failed", "unknown",
]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{0,63}$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)(\.(0|[1-9]\d*))?$/;
const PLACEHOLDER_RE = /todo|placeholder|lorem|tbd|xxx|নমুনা|অসম্পূর্ণ/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[<>\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
export const consentHashOf = (cohort) => digest({
  version: cohort.consentVersion,
  bn: cohort.consentTextBn, en: cohort.consentTextEn,
});
const parseVersion = (v) => {
  const m = typeof v === "string" && v.match(VERSION_RE);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
};
const cmpVersion = (a, b) => {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
// সম্মতিপত্র সম্পূর্ণ মানে দুই ভাষাতেই আসল লেখা; কোনো ভাষা অন্যের
// বিকল্প নয়, নমুনা/অসম্পূর্ণ লেখা সম্পূর্ণ নয়।
export const consentTextComplete = (cohort) =>
  isText(cohort.consentTextBn, 20, 5000)
  && isText(cohort.consentTextEn, 20, 5000)
  && !PLACEHOLDER_RE.test(cohort.consentTextBn)
  && !PLACEHOLDER_RE.test(cohort.consentTextEn);

export class PilotReadinessService {
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, evidencePort = null,
    inviteTtlMs = 7 * 24 * 60 * 60 * 1000,
    maxCohortsPerTenant = 50, maxConsentRecords = 100000,
    maxEvidenceRows = 10000, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch; this.evidencePort = evidencePort;
    this.inviteTtlMs = inviteTtlMs;
    this.maxCohortsPerTenant = maxCohortsPerTenant;
    this.maxConsentRecords = maxConsentRecords;
    this.maxEvidenceRows = maxEvidenceRows;
    this.maxAuditRows = maxAuditRows;
    this.cohorts = new Map();    // `${tenantId}\0${id}` -> record
    this.members = new Map();    // tenant\0cohort\0actor -> record
    this.checklist = new Map();  // tenant\0cohort\0key -> record
    this.consents = [];          // যোগ-মাত্র; কখনো মোছা হয় না
    this.evidence = [];          // প্রমাণ-খাতা, যোগ-মাত্র
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.evidenceDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !PILOT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    // কর্মী-ভূমিকা হোস্টের বাঁধা staffGrant ছাড়া কোনো বিশেষ ক্ষমতা
    // পায় না — ভূমিকার নামের দাবিই যথেষ্ট নয়।
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role, staffGrant: actor.staffGrant === true,
      staff: (actor.role === "super_admin" || actor.role === "ops_staff")
        && actor.staffGrant === true };
  }
  #staff(actor) {
    const a = this.#actor(actor);
    if (!a.staff) fail("FORBIDDEN", 403);
    return a;
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (!allowed.includes(f)) fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("pilot_readiness") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #log(list, cap, droppedKey, row) {
    list.push({ seq: ++this.seq, ...row });
    if (list.length > cap) {
      const removed = list.length - cap;
      list.splice(0, removed); this[droppedKey] += removed;
    }
  }
  #audit(a, action, targetId, outcome = "ok") {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId: a.tenantId, actorId: a.actorId, role: a.role,
        action, targetId, outcome });
  }
  #evidence(a, cohortId, kind, ref = null) {
    this.#log(this.evidence, this.maxEvidenceRows, "evidenceDropped",
      { tenantId: a.tenantId, cohortId, kind, ref, actorId: a.actorId });
  }
  #cohortKey(tenantId, id) { return `${tenantId}\0${id}`; }
  #memberKey(tenantId, cohortId, actorId) {
    return `${tenantId}\0${cohortId}\0${actorId}`;
  }
  // অন্য ভাড়াটের রেকর্ড নেই বলেই উত্তর — আছে কিনা ফাঁস হয় না।
  #cohort(a, id) {
    const rec = typeof id === "string"
      ? this.cohorts.get(this.#cohortKey(a.tenantId, id)) : null;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #member(a, cohortId, actorId = a.actorId) {
    return this.members.get(
      this.#memberKey(a.tenantId, cohortId, actorId)) ?? null;
  }
  // দল দেখার অধিকার: কর্মী (grantসহ), পর্যবেক্ষক, বা ওই দলের সদস্য।
  // grant-ছাড়া কর্মী-ভূমিকা denied; দলের বাইরের সদস্যের কাছে দল নেই।
  #visibleCohort(a, id) {
    const rec = this.#cohort(a, id);
    if (a.staff || a.role === "observer") return rec;
    if (a.role === "super_admin" || a.role === "ops_staff")
      fail("FORBIDDEN", 403);
    if (!this.#member(a, id)) fail("NOT_FOUND", 404);
    return rec;
  }
  #membersOf(tenantId, cohortId) {
    return [...this.members.values()].filter((m) =>
      m.tenantId === tenantId && m.cohortId === cohortId);
  }
  #counts(cohort) {
    const members = this.#membersOf(cohort.tenantId, cohort.id);
    const by = (s) => members.filter((m) => m.status === s).length;
    return { members: members.length, invited: by("invited"),
      consented: members.filter((m) => m.status === "consented"
        && m.consentVersion === cohort.consentVersion).length,
      declined: by("declined"), withdrawn: by("withdrawn"),
      removed: by("removed") };
  }
  #cohortView(a, cohort) {
    const mine = this.#member(a, cohort.id);
    return {
      id: cohort.id, status: cohort.status,
      nameBn: cohort.nameBn, nameEn: cohort.nameEn,
      purposeBn: cohort.purposeBn, purposeEn: cohort.purposeEn,
      services: [...cohort.services],
      supportContact: cohort.supportContact,
      consentVersion: cohort.consentVersion,
      consentTextBn: cohort.consentTextBn,
      consentTextEn: cohort.consentTextEn,
      consentTextComplete: consentTextComplete(cohort),
      consentHash: consentHashOf(cohort),
      maxMembers: cohort.maxMembers, revision: cohort.revision,
      counts: this.#counts(cohort),
      closeReason: cohort.closeReason,
      myMembership: mine ? this.#memberView(mine, cohort) : null,
      // gate পাস বা দল খোলা মানেই আসল পাইলটের প্রমাণ নয়।
      realPilotProven: false, identityProven: false,
    };
  }
  #memberView(m, cohort) {
    return { cohortId: m.cohortId, memberActorId: m.memberActorId,
      status: m.status,
      consentVersion: m.consentVersion,
      consentCurrent: m.status === "consented"
        && m.consentVersion === cohort.consentVersion,
      locale: m.locale, inviteState: m.tokenState,
      inviteExpiresAt: m.inviteExpiresAtMs
        ? new Date(m.inviteExpiresAtMs).toISOString() : null };
  }
  #validateCohortFields(body, base = null) {
    const out = base ? structuredClone(base) : {};
    const text = (f, min, max) => {
      if (body[f] !== undefined) {
        if (!isText(body[f], min, max)) fail("VALIDATION");
        out[f] = body[f].trim();
      } else if (!base) fail("VALIDATION");
    };
    text("nameBn", 3, 120); text("nameEn", 3, 120);
    text("purposeBn", 3, 500); text("purposeEn", 3, 500);
    // খসড়ায় সম্মতিপত্র/যোগাযোগ অসম্পূর্ণ থাকতে পারে; গেট আটকায়।
    text("consentTextBn", 0, 5000); text("consentTextEn", 0, 5000);
    text("supportContact", 0, 200);
    if (body.services !== undefined) {
      if (!Array.isArray(body.services) || body.services.length < 1
        || body.services.length > 20
        || body.services.some((s) => !SLUG_RE.test(s ?? ""))
        || new Set(body.services).size !== body.services.length)
        fail("VALIDATION");
      out.services = [...body.services];
    } else if (!base) fail("VALIDATION");
    if (body.consentVersion !== undefined) {
      if (!parseVersion(body.consentVersion)) fail("VALIDATION");
      out.consentVersion = body.consentVersion;
    } else if (!base) fail("VALIDATION");
    if (body.maxMembers !== undefined) {
      if (!Number.isInteger(body.maxMembers)
        || body.maxMembers < 1 || body.maxMembers > 500)
        fail("VALIDATION");
      out.maxMembers = body.maxMembers;
    } else if (!base) out.maxMembers = 50;
    return out;
  }

  // ---- কর্মী: দল তৈরি ও বদল ----
  createCohort(actor, body = {}) {
    const a = this.#staff(actor);
    this.#body(body, ["id", "nameBn", "nameEn", "purposeBn", "purposeEn",
      "services", "supportContact", "consentVersion", "consentTextBn",
      "consentTextEn", "maxMembers", "idempotencyKey"]);
    this.#writable();
    if (!SLUG_RE.test(body.id ?? "")) fail("VALIDATION");
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    const fields = this.#validateCohortFields(body);
    const hash = digest({ id: body.id, fields });
    const idemKey = body.idempotencyKey
      ? `${a.tenantId}\0${a.actorId}\0${body.idempotencyKey}` : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return this.#cohortView(a, this.#cohort(a, prior.id));
    }
    if (this.cohorts.has(this.#cohortKey(a.tenantId, body.id)))
      fail("COHORT_EXISTS", 409);
    const siblings = [...this.cohorts.values()]
      .filter((c) => c.tenantId === a.tenantId);
    if (siblings.length >= this.maxCohortsPerTenant)
      fail("LIMIT_REACHED", 409);
    const cohort = { tenantId: a.tenantId, id: body.id, ...fields,
      status: "draft", gatePassed: false, revision: 1,
      createdBy: a.actorId,
      closeReason: null };
    this.cohorts.set(this.#cohortKey(a.tenantId, body.id), cohort);
    for (const item of CHECKLIST_ITEMS)
      this.checklist.set(`${a.tenantId}\0${body.id}\0${item.key}`,
        { tenantId: a.tenantId, cohortId: body.id, key: item.key,
          state: "pending", evidenceRef: null, note: null,
          revision: 1, setBy: null });
    if (idemKey) this.idempotency.set(idemKey, { hash, id: body.id });
    this.#evidence(a, body.id, "cohort_created");
    this.#audit(a, "pilot.cohort_created", body.id);
    return this.#cohortView(a, cohort);
  }
  patchCohort(actor, id, body = {}) {
    const a = this.#staff(actor);
    this.#body(body, ["nameBn", "nameEn", "purposeBn", "purposeEn",
      "services", "supportContact", "consentVersion", "consentTextBn",
      "consentTextEn", "maxMembers", "expectedRevision"]);
    this.#writable();
    const cohort = this.#cohort(a, id);
    if (cohort.status !== "draft") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== cohort.revision)
      fail("REVISION_CONFLICT", 409);
    const fields = this.#validateCohortFields(body, cohort);
    const textChanged = fields.consentTextBn !== cohort.consentTextBn
      || fields.consentTextEn !== cohort.consentTextEn;
    // পাঠ্য বদলালে সংস্করণ বাড়তেই হবে; একই সংস্করণে ভিন্ন পাঠ্য নয়।
    if (textChanged
      && cmpVersion(fields.consentVersion, cohort.consentVersion) <= 0)
      fail("CONSENT_VERSION_STALE", 409);
    if (cmpVersion(fields.consentVersion, cohort.consentVersion) < 0)
      fail("CONSENT_VERSION_STALE", 409);
    Object.assign(cohort, fields);
    cohort.revision++;
    this.#audit(a, "pilot.cohort_patched", id);
    return this.#cohortView(a, cohort);
  }
  listCohorts(actor) {
    const a = this.#actor(actor);
    if ((a.role === "super_admin" || a.role === "ops_staff") && !a.staff)
      fail("FORBIDDEN", 403);
    let cohorts = [...this.cohorts.values()]
      .filter((c) => c.tenantId === a.tenantId);
    if (a.role === "pilot_member")
      cohorts = cohorts.filter((c) => this.#member(a, c.id));
    return { cohorts: cohorts.map((c) => this.#cohortView(a, c)),
      total: cohorts.length, realPilotProven: false };
  }
  getCohort(actor, id) {
    const a = this.#actor(actor);
    return this.#cohortView(a, this.#visibleCohort(a, id));
  }

  // ---- কর্মী: সদস্য আমন্ত্রণ, বাতিল, অপসারণ ----
  #issueToken(m) {
    const raw = randomBytes(32).toString("hex");
    m.tokenHash = digest(raw); m.tokenState = "active";
    m.inviteExpiresAtMs = this.now() + this.inviteTtlMs;
    return raw;
  }
  inviteMember(actor, id, body = {}) {
    const a = this.#staff(actor);
    this.#body(body, ["memberActorId"]);
    this.#writable();
    const cohort = this.#cohort(a, id);
    if (cohort.status === "closed") fail("INVALID_STATE", 409);
    if (!ID_RE.test(body.memberActorId ?? "")) fail("VALIDATION");
    const existing = this.#member(a, id, body.memberActorId);
    if (existing?.status === "consented") fail("MEMBER_EXISTS", 409);
    // একই ব্যক্তি একই সময়ে একটিমাত্র সক্রিয় দলে; ভিন্ন শর্তে
    // দ্বিতীয় দলে রাখা যায় না।
    for (const m of this.members.values()) {
      if (m.tenantId !== a.tenantId
        || m.memberActorId !== body.memberActorId
        || m.cohortId === id) continue;
      const other = this.cohorts.get(
        this.#cohortKey(a.tenantId, m.cohortId));
      if (other && other.status !== "closed"
        && ["invited", "consented"].includes(m.status))
        fail("MEMBER_IN_OTHER_COHORT", 409);
    }
    const active = this.#membersOf(a.tenantId, id)
      .filter((m) => ["invited", "consented"].includes(m.status));
    const rotating = existing?.status === "invited";
    if (!rotating && active.length >= cohort.maxMembers)
      fail("LIMIT_REACHED", 409);
    const m = existing ?? { tenantId: a.tenantId, cohortId: id,
      memberActorId: body.memberActorId, consentVersion: null,
      locale: null };
    m.status = "invited";
    const raw = this.#issueToken(m); // পুনঃআমন্ত্রণে পুরনো টোকেন অচল
    this.members.set(
      this.#memberKey(a.tenantId, id, body.memberActorId), m);
    this.#evidence(a, id, rotating ? "invite_rotated" : "member_invited");
    this.#audit(a, "pilot.member_invited", `${id}:${body.memberActorId}`);
    // কাঁচা টোকেন শুধু এই উত্তরে একবার; সংরক্ষণে শুধু হ্যাশ।
    // পৌঁছে দেওয়া হোস্টের কাজ — পৌঁছেছে বলে দাবি নেই।
    return { ...this.#memberView(m, cohort), invitationToken: raw,
      tokenShownOnce: true, deliveryProven: false };
  }
  listMembers(actor, id) {
    const a = this.#staff(actor);
    const cohort = this.#cohort(a, id);
    const members = this.#membersOf(a.tenantId, id)
      .map((m) => this.#memberView(m, cohort));
    return { cohortId: id, members, total: members.length,
      counts: this.#counts(cohort) };
  }
  revokeInvite(actor, id, memberActorId, body = {}) {
    const a = this.#staff(actor); this.#body(body, []);
    // কড়া পথ: লেখা বন্ধ থাকলেও আমন্ত্রণ বাতিল চলে।
    const cohort = this.#cohort(a, id);
    const m = this.#member(a, id, memberActorId);
    if (!m) fail("NOT_FOUND", 404);
    if (m.status !== "invited") fail("INVALID_STATE", 409);
    m.tokenState = "revoked"; m.tokenHash = null;
    this.#evidence(a, id, "invite_revoked");
    this.#audit(a, "pilot.invite_revoked", `${id}:${memberActorId}`);
    return this.#memberView(m, cohort);
  }
  removeMember(actor, id, memberActorId, body = {}) {
    const a = this.#staff(actor);
    this.#body(body, ["reason"]);
    // কড়া পথ: লেখা বন্ধ থাকলেও অপসারণ চলে, প্রবেশ সঙ্গে সঙ্গে বন্ধ।
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const cohort = this.#cohort(a, id);
    const m = this.#member(a, id, memberActorId);
    if (!m) fail("NOT_FOUND", 404);
    if (m.status === "removed")
      return { ...this.#memberView(m, cohort), alreadyRemoved: true };
    m.status = "removed"; m.tokenState = "revoked"; m.tokenHash = null;
    this.#evidence(a, id, "member_removed");
    this.#audit(a, "pilot.member_removed", `${id}:${memberActorId}`);
    return { ...this.#memberView(m, cohort), alreadyRemoved: false };
  }

  // ---- সদস্য: আমন্ত্রণ গ্রহণ, অস্বীকার, সম্মতি, প্রত্যাহার ----
  #ownMember(a, id) {
    const cohort = this.#cohort(a, id);
    const m = this.#member(a, id);
    if (!m) fail("NOT_FOUND", 404);
    return { cohort, m };
  }
  #checkToken(m, token) {
    if (!isText(token, 16, 256) || !m.tokenHash
      || m.tokenState !== "active") fail("TOKEN_INVALID", 403);
    const given = Buffer.from(digest(token), "hex");
    const stored = Buffer.from(m.tokenHash, "hex");
    if (given.length !== stored.length
      || !timingSafeEqual(given, stored)) fail("TOKEN_INVALID", 403);
    if (this.now() > m.inviteExpiresAtMs) fail("TOKEN_EXPIRED", 410);
  }
  #recordConsent(a, cohort, decision, locale) {
    if (this.consents.length >= this.maxConsentRecords)
      fail("LIMIT_REACHED", 409);
    const record = { seq: this.consents.length + 1,
      tenantId: a.tenantId, cohortId: cohort.id, actorId: a.actorId,
      decision, consentVersion: cohort.consentVersion, locale,
      consentHash: consentHashOf(cohort) };
    this.consents.push(record);
    return record;
  }
  acceptInvite(actor, id, body = {}) {
    const a = this.#actor(actor);
    if (a.role !== "pilot_member") fail("FORBIDDEN", 403);
    this.#body(body, ["token", "consentVersion", "locale"]);
    this.#writable();
    const { cohort, m } = this.#ownMember(a, id);
    if (cohort.status === "closed") fail("INVALID_STATE", 409);
    if (m.status === "consented"
      && m.consentVersion === cohort.consentVersion)
      return { ...this.#memberView(m, cohort), alreadyConsented: true,
        identityProven: false };
    if (m.status !== "invited") fail("INVALID_STATE", 409);
    this.#checkToken(m, body.token);
    if (!["bn", "en"].includes(body.locale)) fail("VALIDATION");
    if (body.consentVersion !== cohort.consentVersion)
      fail("CONSENT_VERSION_STALE", 409);
    if (!consentTextComplete(cohort))
      fail("GATE_FAILED", 422, { failures: ["consent_text_incomplete"] });
    m.status = "consented"; m.consentVersion = cohort.consentVersion;
    m.locale = body.locale; m.tokenState = "used"; m.tokenHash = null;
    const record = this.#recordConsent(a, cohort, "accepted", body.locale);
    this.#evidence(a, id, "consent_accepted");
    this.#audit(a, "pilot.consent_accepted", id);
    return { ...this.#memberView(m, cohort), alreadyConsented: false,
      record: structuredClone(record), identityProven: false };
  }
  declineInvite(actor, id, body = {}) {
    const a = this.#actor(actor);
    if (a.role !== "pilot_member") fail("FORBIDDEN", 403);
    this.#body(body, ["token", "locale"]);
    // কড়া পথ: লেখা বন্ধ থাকলেও অস্বীকার নথিভুক্ত হয়।
    const { cohort, m } = this.#ownMember(a, id);
    if (m.status === "declined")
      return { ...this.#memberView(m, cohort), alreadyDeclined: true };
    if (m.status !== "invited") fail("INVALID_STATE", 409);
    this.#checkToken(m, body.token);
    const locale = ["bn", "en"].includes(body.locale) ? body.locale : "bn";
    m.status = "declined"; m.locale = locale;
    m.tokenState = "used"; m.tokenHash = null;
    const record = this.#recordConsent(a, cohort, "declined", locale);
    this.#evidence(a, id, "consent_declined");
    this.#audit(a, "pilot.consent_declined", id);
    return { ...this.#memberView(m, cohort), alreadyDeclined: false,
      record: structuredClone(record), identityProven: false };
  }
  giveConsent(actor, id, body = {}) {
    // সম্মতিপত্রের সংস্করণ বাড়লে আগের সম্মতি পুরনো; আবার সম্মতি।
    const a = this.#actor(actor);
    if (a.role !== "pilot_member") fail("FORBIDDEN", 403);
    this.#body(body, ["consentVersion", "locale"]);
    this.#writable();
    const { cohort, m } = this.#ownMember(a, id);
    if (cohort.status === "closed") fail("INVALID_STATE", 409);
    if (m.status !== "consented") fail("INVALID_STATE", 409);
    if (!["bn", "en"].includes(body.locale)) fail("VALIDATION");
    if (body.consentVersion !== cohort.consentVersion)
      fail("CONSENT_VERSION_STALE", 409);
    if (m.consentVersion === cohort.consentVersion)
      return { ...this.#memberView(m, cohort), alreadyConsented: true,
        identityProven: false };
    if (!consentTextComplete(cohort))
      fail("GATE_FAILED", 422, { failures: ["consent_text_incomplete"] });
    m.consentVersion = cohort.consentVersion; m.locale = body.locale;
    const record = this.#recordConsent(a, cohort, "accepted", body.locale);
    this.#evidence(a, id, "consent_accepted");
    this.#audit(a, "pilot.consent_accepted", id);
    return { ...this.#memberView(m, cohort), alreadyConsented: false,
      record: structuredClone(record), identityProven: false };
  }
  withdrawConsent(actor, id, body = {}) {
    const a = this.#actor(actor);
    if (a.role !== "pilot_member") fail("FORBIDDEN", 403);
    this.#body(body, ["reason"]);
    // কড়া পথ: লেখা বন্ধ থাকলেও প্রত্যাহার চলে, প্রবেশ সঙ্গে সঙ্গে বন্ধ।
    const { cohort, m } = this.#ownMember(a, id);
    if (m.status === "withdrawn")
      return { ...this.#memberView(m, cohort), alreadyWithdrawn: true,
        accessRevoked: true };
    if (m.status !== "consented") fail("INVALID_STATE", 409);
    m.status = "withdrawn";
    const record = this.#recordConsent(a, cohort, "withdrawn",
      m.locale ?? "bn");
    this.#evidence(a, id, "consent_withdrawn");
    this.#audit(a, "pilot.consent_withdrawn", id);
    return { ...this.#memberView(m, cohort), alreadyWithdrawn: false,
      accessRevoked: true, record: structuredClone(record) };
  }
  myMemberships(actor) {
    const a = this.#actor(actor);
    const memberships = [...this.members.values()]
      .filter((m) => m.tenantId === a.tenantId
        && m.memberActorId === a.actorId)
      .map((m) => this.#memberView(m,
        this.cohorts.get(this.#cohortKey(a.tenantId, m.cohortId))));
    return { memberships, total: memberships.length,
      consentRecords: structuredClone(this.consents.filter((r) =>
        r.tenantId === a.tenantId && r.actorId === a.actorId)),
      identityProven: false };
  }

  // ---- প্রস্তুতি-তালিকা ও গেট ----
  #itemRecord(a, cohortId, key) {
    if (!itemByKey(key)) fail("UNKNOWN_CHECKLIST_ITEM", 404);
    return this.checklist.get(`${a.tenantId}\0${cohortId}\0${key}`);
  }
  #itemView(rec, effectiveState = rec.state) {
    const item = itemByKey(rec.key);
    return { key: rec.key, nameBn: item.nameBn, nameEn: item.nameEn,
      mandatory: true, state: effectiveState,
      storedState: rec.state, evidenceRef: rec.evidenceRef,
      note: rec.note, revision: rec.revision };
  }
  listChecklist(actor, id) {
    const a = this.#actor(actor);
    this.#visibleCohort(a, id);
    const items = CHECKLIST_ITEMS.map((item) =>
      this.#itemView(this.#itemRecord(a, id, item.key)));
    return { cohortId: id, items, total: items.length };
  }
  async #verifyEvidence(ref) {
    if (typeof this.evidencePort?.verify !== "function")
      return { portBound: false, verified: false, unknown: true };
    try {
      const verdict = await this.evidencePort.verify(ref);
      const verified = verdict === true || verdict?.verified === true;
      return { portBound: true, verified, unknown: false };
    } catch {
      // port-এর ত্রুটি-লেখা কখনো সংরক্ষণ বা ফেরত নয়।
      return { portBound: true, verified: false, unknown: true };
    }
  }
  async setChecklistItem(actor, id, key, body = {}) {
    const a = this.#staff(actor);
    this.#body(body, ["state", "evidenceRef", "note", "expectedRevision"]);
    this.#writable();
    const cohort = this.#cohort(a, id);
    if (cohort.status === "closed") fail("INVALID_STATE", 409);
    const rec = this.#itemRecord(a, id, key);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    // unknown ব্যবস্থার দেওয়া অবস্থা; ক্লায়েন্ট নিজে বসাতে পারে না।
    if (!["passed", "failed", "pending"].includes(body.state))
      fail("VALIDATION");
    if (body.note !== undefined && !isText(body.note, 0, 500))
      fail("VALIDATION");
    let evidenceVerified = false, portBound =
      typeof this.evidencePort?.verify === "function";
    if (body.state === "passed") {
      if (!isText(body.evidenceRef, 3, 300)) fail("EVIDENCE_REQUIRED");
      const verdict = await this.#verifyEvidence(body.evidenceRef.trim());
      portBound = verdict.portBound; evidenceVerified = verdict.verified;
      // port অসংযুক্ত/ত্রুটি = unknown সৎ; যাচাই অস্বীকার = failed।
      rec.state = verdict.verified ? "passed"
        : verdict.unknown ? "unknown" : "failed";
      rec.evidenceRef = body.evidenceRef.trim();
    } else if (body.state === "failed") {
      if (!isText(body.note, 3, 500)) fail("REASON_REQUIRED");
      rec.state = "failed";
      rec.evidenceRef = isText(body.evidenceRef, 3, 300)
        ? body.evidenceRef.trim() : null;
    } else {
      rec.state = "pending"; rec.evidenceRef = null;
    }
    rec.note = body.note?.trim()
      ?? (rec.state === "failed" ? "প্রমাণ যাচাইয়ে অস্বীকৃত" : null);
    rec.revision++; rec.setBy = a.actorId;
    this.#evidence(a, id, `checklist_${rec.state}`, rec.evidenceRef);
    this.#audit(a, `pilot.checklist_${rec.state}`, `${id}:${key}`);
    return { ...this.#itemView(rec), evidenceVerified, portBound };
  }
  async readiness(actor, id) {
    const a = this.#actor(actor);
    const cohort = this.#visibleCohort(a, id);
    return this.#readiness(a, cohort);
  }
  async #readiness(a, cohort) {
    const items = [];
    for (const item of CHECKLIST_ITEMS) {
      const rec = this.#itemRecord(a, cohort.id, item.key);
      let effective = rec.state;
      if (rec.state === "passed") {
        // প্রতিবার আবার যাচাই: port খুলে গেলে আগের passed গণনায়
        // ধরা হয় না, অবস্থা unknown দেখায়।
        const verdict = await this.#verifyEvidence(rec.evidenceRef);
        effective = verdict.verified ? "passed"
          : verdict.unknown ? "unknown" : "failed";
      }
      items.push(this.#itemView(rec, effective));
    }
    const counts = this.#counts(cohort);
    const derived = [
      { key: "consent_text_complete",
        state: consentTextComplete(cohort) ? "passed" : "pending" },
      { key: "support_contact_present",
        state: isText(cohort.supportContact, 3, 200)
          ? "passed" : "pending" },
      { key: "services_declared",
        state: cohort.services.length >= 1 ? "passed" : "pending" },
      { key: "consented_member_present",
        state: counts.consented >= 1 ? "passed" : "pending" },
      { key: "cohort_not_closed",
        state: cohort.status !== "closed" ? "passed" : "failed" },
    ].map((d) => ({ ...d, mandatory: true }));
    const all = [...items, ...derived];
    const failures = all.filter((i) => i.state !== "passed")
      .map((i) => i.key);
    const ready = failures.length === 0;
    return {
      cohortId: cohort.id, cohortStatus: cohort.status,
      status: ready ? "ready" : "not_ready", ready,
      items, derivedChecks: derived, failures,
      passed: all.filter((i) => i.state === "passed").length,
      failed: all.filter((i) => i.state === "failed").length,
      pending: all.filter((i) => i.state === "pending").length,
      unknown: all.filter((i) => i.state === "unknown").length,
      total: all.length, counts,
      evidencePortBound:
        typeof this.evidencePort?.verify === "function",
      writesFrozen: this.#frozen(),
      // ready মানেই পাইলট চলছে বা সফল নয়।
      realPilotProven: false,
    };
  }
  async openCohort(actor, id, body = {}) {
    const a = this.#staff(actor); this.#body(body, []);
    const cohort = this.#cohort(a, id);
    if (cohort.status === "open")
      return { ...this.#cohortView(a, cohort), alreadyOpen: true };
    this.#writable();
    if (cohort.status !== "draft") fail("INVALID_STATE", 409);
    const gate = await this.#readiness(a, cohort);
    if (!gate.ready)
      fail("GATE_FAILED", 422, { failures: gate.failures });
    cohort.status = "open"; cohort.gatePassed = true; cohort.revision++;
    this.#evidence(a, id, "cohort_opened");
    this.#audit(a, "pilot.cohort_opened", id);
    return { ...this.#cohortView(a, cohort), alreadyOpen: false,
      readiness: gate.status };
  }
  closeCohort(actor, id, body = {}) {
    const a = this.#staff(actor);
    this.#body(body, ["reason"]);
    // কড়া পথ: লেখা বন্ধ থাকলেও দল বন্ধ চলে।
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const cohort = this.#cohort(a, id);
    if (cohort.status === "closed")
      return { ...this.#cohortView(a, cohort), alreadyClosed: true };
    cohort.status = "closed"; cohort.closeReason = body.reason.trim();
    cohort.revision++;
    this.#evidence(a, id, "cohort_closed");
    this.#audit(a, "pilot.cohort_closed", id);
    return { ...this.#cohortView(a, cohort), alreadyClosed: false };
  }
  async access(actor, id) {
    const a = this.#actor(actor);
    const { cohort, m } = this.#ownMember(a, id);
    const reasons = [];
    if (cohort.status !== "open") reasons.push("cohort_not_open");
    if (m.status !== "consented") reasons.push(`member_${m.status}`);
    else if (m.consentVersion !== cohort.consentVersion)
      reasons.push("consent_outdated");
    if (this.#frozen()) reasons.push("module_frozen");
    const gate = await this.#readiness(a, cohort);
    if (!gate.ready) reasons.push("readiness_not_ready");
    return { cohortId: id, canAccess: reasons.length === 0, reasons,
      memberStatus: m.status, cohortStatus: cohort.status,
      readiness: gate.status, realPilotProven: false };
  }
  listEvidence(actor, id) {
    const a = this.#actor(actor);
    const cohort = this.#visibleCohort(a, id);
    if (!a.staff && a.role !== "observer") fail("FORBIDDEN", 403);
    const entries = this.evidence
      .filter((e) => e.tenantId === a.tenantId && e.cohortId === id)
      .map((e) => ({ seq: e.seq, kind: e.kind, ref: e.ref,
        // পর্যবেক্ষক প্রমাণ-সারাংশ দেখে, ব্যক্তির পরিচয় নয়।
        actorId: a.staff ? e.actorId : null }));
    return { cohortId: cohort.id, entries, total: entries.length,
      evidenceDropped: this.evidenceDropped };
  }
  async screenData(actor, id = null) {
    const a = this.#actor(actor);
    const cohorts = this.listCohorts(a).cohorts;
    const selectedId = id ?? cohorts[0]?.id ?? null;
    let cohort = null, readiness = null, members = [];
    if (selectedId) {
      cohort = this.getCohort(a, selectedId);
      readiness = await this.readiness(a, selectedId);
      if (a.staff) members = this.listMembers(a, selectedId).members;
    }
    return { role: a.role, actorId: a.actorId, staff: a.staff,
      cohorts, cohort, readiness, members,
      writesFrozen: this.#frozen(), auditChain: false,
      realPilotProven: false };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" || !a.staff) fail("FORBIDDEN", 403);
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" || !a.staff) fail("FORBIDDEN", 403);
    const byStatus = {};
    for (const s of COHORT_STATES) byStatus[s] = 0;
    for (const c of this.cohorts.values()) byStatus[c.status]++;
    return { cohorts: this.cohorts.size, byStatus,
      members: this.members.size, consentRecords: this.consents.length,
      evidenceEntries: this.evidence.length,
      evidencePortBound:
        typeof this.evidencePort?.verify === "function",
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0, realPilotProven: false };
  }
}
