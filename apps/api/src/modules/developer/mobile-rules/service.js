// ধাপ ৭১২–৭১৫ মোবাইল নিয়ম মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও মালিকানার নিয়মই চুক্তি।
// প্রোফাইল অবস্থা: draft -> submitted -> approved|rejected -> published
// -> archived। প্রকাশিত প্রোফাইল বদলানো যায় না; নতুন নিয়ম মানে নতুন
// প্রোফাইল। কমপ্লায়েন্স যাচাই শুধু ঘোষণা মেলায় — ডিভাইসে চালানোর
// দাবি কখনোই নয়। অফলাইন খসড়ায় মান সংরক্ষণ হয় না: শুধু ক্ষেত্রের
// নাম, আকার ও SHA-256 ছাপ; মেলানোর পোর্ট অযুক্ত থাকলে সৎ ব্যর্থতা।
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  DEFAULT_RULES, DENSITIES, LIMITS, SENSITIVE_FIELD_NAMES,
  validateProfileInput, validateRules, checkCompliance,
} from "./rules.js";

export const ROLES = Object.freeze(["developer", "member", "reviewer", "super_admin"]);
export const PROFILE_STATES = Object.freeze([
  "draft", "submitted", "approved", "rejected", "published", "archived",
]);
const FORBIDDEN_BODY = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "ownerId",
  "owner_id", "state", "status", "approved", "reviewerId", "compliant",
  "deviceVerified", "verified", "verificationLevel", "violations",
  "synced", "syncReceipt", "isAdmin", "superAdmin", "auditChain",
  "writesEnabled", "killSwitch", "script", "html", "css", "rawHtml",
  "rawCss", "password", "secret", "token", "draftContent", "content",
  "values", "fieldValues",
];
const isText = (v, min, max) => typeof v === "string" && v.trim().length >= min && v.length <= max;
const SHA256 = /^[0-9a-f]{64}$/;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export class MobileRulesService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = () => randomUUID(),
    writesEnabled = true,
    killSwitch = null,
    syncPort = null, // খসড়া মেলানোর পোর্ট; অযুক্ত = সৎ ব্যর্থতা, ভুয়া synced নয়
  } = {}) {
    this.now = now; this.idGen = idGen; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch; this.syncPort = syncPort;
    this.profiles = new Map();    // `${tenantId}:${slug}` -> profile
    this.drafts = new Map();      // draftId -> draft (মালিক-বাঁধা, মানহীন)
    this.preferences = new Map(); // `${tenantId}:${actorId}` -> preference
    this.checks = [];             // যাচাইয়ের গণনা-খাতা (ঘোষণা নয়)
    this.idempotency = new Map();
    this.audit = []; this.seq = 0;
  }

  #actor(actor) {
    if (!actor || !isText(actor.tenantId, 1, 80) || !isText(actor.actorId, 1, 80)
      || !ROLES.includes(actor.role))
      fail("FORBIDDEN", "a valid tenant, actor and role are required from the host session", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", `role ${actor.role} cannot do this`, 403);
  }
  #rejectBody(body) {
    if (!body || typeof body !== "object") return;
    for (const f of FORBIDDEN_BODY)
      if (Object.hasOwn(body, f)) fail("FORBIDDEN_FIELD", `${f} must not be submitted`);
    // অজানা ক্ষেত্রও নয় — ঘোষণা নির্দিষ্ট আকারেরই হবে।
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("mobile_rules") !== true; }
      catch { return true; }
    }
    return false;
  }
  #writes() { if (this.#frozen()) fail("MODULE_DISABLED", "new mobile-rules writes are disabled", 503); }
  #log(actor, action, detail = {}) {
    this.audit.push({
      seq: ++this.seq, at: this.now(), tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail,
    });
  }
  #profile(actor, slug) {
    const p = this.profiles.get(`${actor.tenantId}:${slug}`);
    // অন্য ভাড়াটের প্রোফাইল = নেই বলেই উত্তর, অস্তিত্ব ফাঁস নয়।
    if (!p) fail("NOT_FOUND", "profile not found", 404);
    return p;
  }
  #ownProfile(actor, slug) {
    const p = this.#profile(actor, slug);
    if (p.ownerId !== actor.actorId && actor.role !== "super_admin")
      fail("NOT_FOUND", "profile not found", 404);
    return p;
  }
  #view(p, actor) {
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const own = p.ownerId === actor.actorId;
    return {
      slug: p.slug, nameBn: p.nameBn, nameEn: p.nameEn, state: p.state,
      revision: p.revision, rules: structuredClone(p.rules),
      ...(own || staff ? { ownerId: p.ownerId, review: structuredClone(p.review) } : {}),
    };
  }

  // ---- পূর্বনির্ধারিত নিয়ম: সবার জন্য শুধু-পড়া ----
  defaultRules(actor) {
    this.#actor(actor);
    return {
      slug: "platform-default", state: "published", readOnly: true,
      rules: structuredClone(DEFAULT_RULES),
      deviceVerified: false, verificationLevel: "declarative_static_only",
    };
  }

  // ---- প্রোফাইল: তৈরি, সংশোধন, জমা, পর্যালোচনা, প্রকাশ, সংরক্ষণাগার ----
  createProfile(actor, body = {}) {
    this.#role(actor, "developer", "super_admin"); this.#rejectBody(body); this.#writes();
    const allowed = ["slug", "nameBn", "nameEn", "rules", "idempotencyKey"];
    for (const k of Object.keys(body)) if (!allowed.includes(k))
      fail("FORBIDDEN_FIELD", `unknown field: ${k}`);
    const v = validateProfileInput(body);
    if (!v.ok) fail("INVALID_RULES", v.errors.join("; "), 422, { errors: v.errors });
    const payloadHash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    if (body.idempotencyKey !== undefined) {
      if (!isText(body.idempotencyKey, 1, 120)) fail("VALIDATION", "idempotencyKey must be 1-120 chars");
      const prior = this.idempotency.get(`${actor.tenantId}:${actor.actorId}:${body.idempotencyKey}`);
      if (prior) {
        if (prior.hash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", "same idempotency key with different details", 409);
        return structuredClone(prior.result);
      }
    }
    const key = `${actor.tenantId}:${body.slug}`;
    if (this.profiles.has(key)) fail("DUPLICATE_PROFILE", `slug taken: ${body.slug}`, 409);
    const mine = [...this.profiles.values()].filter((p) => p.tenantId === actor.tenantId).length;
    if (mine >= LIMITS.maxProfilesPerTenant) fail("LIMIT_REACHED", "profile limit reached", 409);
    const p = {
      slug: body.slug, tenantId: actor.tenantId, ownerId: actor.actorId,
      nameBn: body.nameBn ?? null, nameEn: body.nameEn ?? null,
      rules: structuredClone(body.rules), state: "draft", revision: 1, review: null,
    };
    this.profiles.set(key, p);
    this.#log(actor, "profile.created", { slug: p.slug });
    const result = this.#view(p, actor);
    if (body.idempotencyKey)
      this.idempotency.set(`${actor.tenantId}:${actor.actorId}:${body.idempotencyKey}`,
        { hash: payloadHash, result: structuredClone(result) });
    return result;
  }
  updateProfile(actor, slug, body = {}) {
    this.#role(actor, "developer", "super_admin"); this.#rejectBody(body); this.#writes();
    for (const k of Object.keys(body)) if (!["nameBn", "nameEn", "rules"].includes(k))
      fail("FORBIDDEN_FIELD", `unknown field: ${k}`);
    const p = this.#ownProfile(actor, slug);
    if (!["draft", "rejected"].includes(p.state))
      fail("INVALID_STATE", `a ${p.state} profile cannot be edited; published rules are immutable`, 409);
    const next = {
      slug: p.slug,
      nameBn: body.nameBn ?? p.nameBn, nameEn: body.nameEn ?? p.nameEn,
      rules: body.rules ?? p.rules,
    };
    const v = validateProfileInput(next);
    if (!v.ok) fail("INVALID_RULES", v.errors.join("; "), 422, { errors: v.errors });
    // সব যাচাই শেষে একবারে বদল; ব্যর্থ সংশোধনে আংশিক বদল থাকে না।
    p.nameBn = next.nameBn; p.nameEn = next.nameEn;
    p.rules = structuredClone(next.rules); p.revision++;
    if (p.state === "rejected") { p.state = "draft"; p.review = null; }
    this.#log(actor, "profile.updated", { slug, revision: p.revision });
    return this.#view(p, actor);
  }
  submitProfile(actor, slug) {
    this.#role(actor, "developer", "super_admin"); this.#writes();
    const p = this.#ownProfile(actor, slug);
    if (p.state !== "draft") fail("INVALID_STATE", `cannot submit from ${p.state}`, 409);
    const v = validateRules(p.rules);
    if (!v.ok) fail("INVALID_RULES", v.errors.join("; "), 422, { errors: v.errors });
    p.state = "submitted";
    this.#log(actor, "profile.submitted", { slug });
    return this.#view(p, actor);
  }
  reviewProfile(actor, slug, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBody(body);
    const p = this.#profile(actor, slug);
    if (p.ownerId === actor.actorId) fail("SELF_REVIEW", "owner cannot review own profile", 403);
    if (p.state !== "submitted") fail("INVALID_STATE", `cannot review from ${p.state}`, 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION", "decision must be approved or rejected");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED", "rejection requires a reason");
    if (body.decision === "approved") this.#writes();
    p.state = body.decision;
    p.review = { reviewerId: actor.actorId, decision: body.decision, reason: body.reason ?? null, at: this.now() };
    this.#log(actor, `profile.${body.decision}`, { slug });
    return this.#view(p, actor);
  }
  publishProfile(actor, slug) {
    this.#role(actor, "developer", "super_admin"); this.#writes();
    const p = this.#ownProfile(actor, slug);
    if (p.state !== "approved")
      fail("INVALID_STATE", `only approved profiles publish (now ${p.state})`, 409);
    p.state = "published";
    this.#log(actor, "profile.published", { slug });
    return this.#view(p, actor);
  }
  archiveProfile(actor, slug, body = {}) {
    // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও সংরক্ষণাগারে পাঠানো চলে।
    this.#role(actor, "developer", "reviewer", "super_admin"); this.#rejectBody(body);
    const p = actor.role === "reviewer" ? this.#profile(actor, slug) : this.#ownProfile(actor, slug);
    if (p.state === "archived") return this.#view(p, actor);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "archiving requires a reason");
    p.state = "archived"; p.archiveReason = body.reason;
    this.#log(actor, "profile.archived", { slug });
    return this.#view(p, actor);
  }
  listProfiles(actor) {
    this.#actor(actor);
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const out = [...this.profiles.values()]
      .filter((p) => p.tenantId === actor.tenantId)
      .filter((p) => staff || p.ownerId === actor.actorId || p.state === "published")
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((p) => this.#view(p, actor));
    return { profiles: out, total: out.length };
  }
  getProfile(actor, slug) {
    this.#actor(actor);
    const p = this.#profile(actor, slug);
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    if (!staff && p.ownerId !== actor.actorId && p.state !== "published")
      fail("NOT_FOUND", "profile not found", 404);
    return this.#view(p, actor);
  }

  // ---- কমপ্লায়েন্স যাচাই: ঘোষণা মেলানো মাত্র, ডিভাইসের দাবি নয় ----
  #runCheck(actor, rules, profileSlug, descriptor) {
    this.#rejectBody(descriptor);
    const result = checkCompliance(rules, descriptor);
    this.checks.push({
      tenantId: actor.tenantId, actorId: actor.actorId, profileSlug,
      screenSlug: result.screenSlug, compliant: result.compliant,
      violationCount: result.violationCount, at: this.now(),
    });
    this.#log(actor, "compliance.checked", {
      profileSlug, screenSlug: result.screenSlug,
      compliant: result.compliant, violationCount: result.violationCount,
    });
    return { profileSlug, ...result };
  }
  checkAgainstDefault(actor, descriptor = {}) {
    this.#actor(actor);
    return this.#runCheck(actor, DEFAULT_RULES, "platform-default", descriptor);
  }
  checkAgainstProfile(actor, slug, descriptor = {}) {
    this.#actor(actor);
    const p = this.#profile(actor, slug);
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    if (!staff && p.ownerId !== actor.actorId && p.state !== "published")
      fail("NOT_FOUND", "profile not found", 404);
    if (p.state !== "published")
      fail("NOT_PUBLISHED", "only a published profile can be checked against", 409);
    return this.#runCheck(actor, p.rules, p.slug, descriptor);
  }

  // ---- অফলাইন খসড়া: মান নয়, শুধু নাম/আকার/ছাপ; সংবেদনশীল কখনো নয় ----
  #draftRules(actor, profileSlug) {
    if (!profileSlug || profileSlug === "platform-default") return DEFAULT_RULES.offlineDraft;
    const p = this.#profile(actor, profileSlug);
    if (p.state !== "published")
      fail("NOT_PUBLISHED", "drafts follow a published profile or the platform default", 409);
    return p.rules.offlineDraft;
  }
  saveDraft(actor, body = {}) {
    this.#actor(actor); this.#rejectBody(body); this.#writes();
    const allowed = ["profileSlug", "screenSlug", "fieldNames", "payloadHash",
      "sizeBytes", "containsSensitive", "encryptedAtRest", "expectedRevision",
      "idempotencyKey"];
    for (const k of Object.keys(body)) if (!allowed.includes(k))
      fail("FORBIDDEN_FIELD", `unknown field: ${k}`);
    if (!isText(body.screenSlug, 1, 80)) fail("VALIDATION", "screenSlug is required");
    if (!Array.isArray(body.fieldNames) || body.fieldNames.length > LIMITS.maxFieldNames
      || body.fieldNames.some((f) => !FIELD_NAME.test(f ?? ""))
      || new Set(body.fieldNames).size !== body.fieldNames.length)
      fail("VALIDATION", `fieldNames must be up to ${LIMITS.maxFieldNames} unique field names`);
    if (body.containsSensitive === true
      || body.fieldNames.some((f) => SENSITIVE_FIELD_NAMES.includes(f)))
      fail("SENSITIVE_DRAFT", "sensitive fields never go into an offline draft", 422);
    if (typeof body.payloadHash !== "string" || !SHA256.test(body.payloadHash))
      fail("VALIDATION", "payloadHash must be a SHA-256 hex digest; draft values are never accepted");
    if (!Number.isInteger(body.sizeBytes) || body.sizeBytes < 0)
      fail("VALIDATION", "sizeBytes must be a non-negative integer");
    if (body.encryptedAtRest !== true)
      fail("VALIDATION", "encryptedAtRest must be declared true for an offline draft");
    const rules = this.#draftRules(actor, body.profileSlug);
    if (!rules.enabled) fail("OFFLINE_DISABLED", "offline drafts are disabled in this profile", 409);
    if (body.sizeBytes > rules.maxDraftBytes)
      fail("DRAFT_TOO_LARGE", `draft exceeds ${rules.maxDraftBytes} bytes`, 422);

    const existing = [...this.drafts.values()].find((d) =>
      d.tenantId === actor.tenantId && d.actorId === actor.actorId
      && d.screenSlug === body.screenSlug && d.state === "saved");
    if (existing && body.expectedRevision !== undefined
      && body.expectedRevision !== existing.revision)
      fail("REVISION_CONFLICT", "the draft changed in the meantime", 409);
    if (!existing) {
      const mine = [...this.drafts.values()]
        .filter((d) => d.tenantId === actor.tenantId && d.actorId === actor.actorId
          && d.state === "saved").length;
      if (mine >= LIMITS.maxDraftsPerActor) fail("LIMIT_REACHED", "draft limit reached", 409);
    }
    const draft = existing ?? {
      id: this.idGen(), tenantId: actor.tenantId, actorId: actor.actorId,
      screenSlug: body.screenSlug, revision: 0,
    };
    draft.profileSlug = body.profileSlug ?? "platform-default";
    draft.fieldNames = [...body.fieldNames];
    draft.payloadHash = body.payloadHash;
    draft.sizeBytes = body.sizeBytes;
    draft.state = "saved"; draft.revision++;
    draft.ttlSeconds = rules.ttlSeconds;
    draft.updatedAt = this.now();
    this.drafts.set(draft.id, draft);
    this.#log(actor, "draft.saved", { screenSlug: draft.screenSlug, revision: draft.revision });
    return this.#draftView(draft);
  }
  #draftView(d) {
    return {
      id: d.id, profileSlug: d.profileSlug, screenSlug: d.screenSlug,
      fieldNames: [...d.fieldNames], payloadHash: d.payloadHash,
      sizeBytes: d.sizeBytes, state: d.state, revision: d.revision,
      ttlSeconds: d.ttlSeconds, containsSensitive: false,
    };
  }
  listDrafts(actor) {
    this.#actor(actor);
    const out = [...this.drafts.values()]
      .filter((d) => d.tenantId === actor.tenantId && d.actorId === actor.actorId)
      .map((d) => this.#draftView(d));
    return { drafts: out, total: out.length };
  }
  #ownDraft(actor, id) {
    const d = this.drafts.get(id);
    if (!d || d.tenantId !== actor.tenantId || d.actorId !== actor.actorId)
      fail("NOT_FOUND", "draft not found", 404);
    return d;
  }
  async syncDraft(actor, id) {
    this.#actor(actor); this.#writes();
    const d = this.#ownDraft(actor, id);
    if (d.state !== "saved") fail("INVALID_STATE", `cannot sync a ${d.state} draft`, 409);
    if (!this.syncPort)
      fail("SYNC_UNBOUND", "draft sync is not connected yet", 503);
    let verdict;
    try {
      verdict = await this.syncPort({
        tenantId: actor.tenantId, actorId: actor.actorId, draftId: d.id,
        screenSlug: d.screenSlug, payloadHash: d.payloadHash, revision: d.revision,
      });
    } catch { fail("SYNC_DENIED", "draft sync failed", 502); }
    if (!verdict || verdict.synced !== true || verdict.payloadHash !== d.payloadHash
      || !isText(verdict.receipt, 1, 200))
      fail("SYNC_DENIED", "sync receipt does not match this exact draft", 502);
    d.state = "synced"; d.syncReceipt = verdict.receipt;
    this.#log(actor, "draft.synced", { screenSlug: d.screenSlug, revision: d.revision });
    return { ...this.#draftView(d), syncReceipt: d.syncReceipt };
  }
  discardDraft(actor, id) {
    // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও খসড়া ফেলা চলে।
    this.#actor(actor);
    const d = this.#ownDraft(actor, id);
    d.state = "discarded"; d.fieldNames = []; d.payloadHash = null; d.sizeBytes = 0;
    this.#log(actor, "draft.discarded", { screenSlug: d.screenSlug });
    return { id: d.id, screenSlug: d.screenSlug, state: d.state };
  }
  purgeDrafts(actor) {
    // সাইন-আউটে সব খসড়া মোছা: লেখা বন্ধ থাকলেও চলে।
    this.#actor(actor);
    let purged = 0;
    for (const d of [...this.drafts.values()])
      if (d.tenantId === actor.tenantId && d.actorId === actor.actorId) {
        this.drafts.delete(d.id); purged++;
      }
    this.#log(actor, "draft.purged", { purged });
    return { purged };
  }

  // ---- ব্যক্তিগত পছন্দ: ঘনত্ব ও নেভিগেশন; স্পর্শ-মাপ কখনো কমে না ----
  setPreference(actor, body = {}) {
    this.#actor(actor); this.#rejectBody(body); this.#writes();
    for (const k of Object.keys(body)) if (!["density", "navigation"].includes(k))
      fail("FORBIDDEN_FIELD", `unknown field: ${k}`);
    if (!DENSITIES.includes(body.density)) fail("VALIDATION", `density must be one of: ${DENSITIES.join(", ")}`);
    if (!["bottom", "top"].includes(body.navigation)) fail("VALIDATION", "navigation must be bottom or top on mobile");
    const pref = {
      density: body.density, navigation: body.navigation,
      // compact হলেও স্পর্শ-লক্ষ্য ৪৪-এর নিচে নামে না — নিয়মই শেষ কথা।
      minTouchTargetPx: DEFAULT_RULES.touch.minTargetPx,
    };
    this.preferences.set(`${actor.tenantId}:${actor.actorId}`, pref);
    this.#log(actor, "preference.set", { density: pref.density, navigation: pref.navigation });
    return { ...pref };
  }
  getPreference(actor) {
    this.#actor(actor);
    return { ...(this.preferences.get(`${actor.tenantId}:${actor.actorId}`)
      ?? { density: "comfortable", navigation: "bottom", minTouchTargetPx: DEFAULT_RULES.touch.minTargetPx }) };
  }

  // ---- অডিট ও গণনা: আসল সংখ্যাই, বাড়ানো নয় ----
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    const entries = this.audit.filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries), total: entries.length, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const profiles = [...this.profiles.values()].filter((p) => p.tenantId === actor.tenantId);
    const checks = this.checks.filter((c) => c.tenantId === actor.tenantId);
    return {
      profiles: profiles.length,
      publishedProfiles: profiles.filter((p) => p.state === "published").length,
      checksRun: checks.length,
      compliantChecks: checks.filter((c) => c.compliant).length,
      savedDrafts: [...this.drafts.values()]
        .filter((d) => d.tenantId === actor.tenantId && d.state === "saved").length,
      syncPortBound: Boolean(this.syncPort),
      deviceVerifiedChecks: 0,
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenueMinor: 0, pilotSites: 0,
    };
  }
}
