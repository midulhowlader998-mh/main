// ধাপ ৬৭৬–৬৮০ প্লাগইন ছাঁচ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও মালিকানার
// নিয়মই চুক্তি।
//
// সীমানা সৎভাবে: ছাঁচ ঘোষণামূলক মাত্র — ঘোষিত ক্ষমতা, হোস্ট-
// নিবন্ধিত হ্যান্ডলারের নামে বাঁধা হুক, ঘোষণামূলক কনফিগ। কোড,
// সরাসরি ডেটাবেস, কাঁচা নেটওয়ার্ক, ফাইল/প্রসেস/গোপন তথ্যের কোনো
// পথ নেই; কখনো-নয় ক্ষমতা নাম ধরে প্রত্যাখ্যান হয়।
//
// প্রবাহ: খসড়া -> জমা (কাঠামো-মিলে নকল-আটক) -> পর্যালোচনা
// (নিজেরটা নিজে নয়, আটক থাকলে অনুমোদন নয়) -> প্রকাশ -> মালিকের
// সম্মতির উপসেটে বসানো -> আহ্বান। হ্যান্ডলার হোস্টে যুক্ত না
// থাকলে আহ্বান সৎ ৫০৩ HANDLER_UNBOUND — ভুয়া সাফল্য কখনো নয়।
// স্টার্টার থেকে নতুন ছাঁচ বানালে (instantiate) তা নিজের খসড়া
// হয় এবং একই অ্যাটেস্টেশন/আটক/পর্যালোচনা গেট পেরোয়; হুবহু
// অপরিবর্তিত নকল আটকে যায়।
import { fail } from "./errors.js";
import {
  CAPABILITIES, NEVER_CAPABILITIES, STARTER_TEMPLATES,
  validateManifest, validateCapabilities, validateConfigValues,
  templateFingerprint, compareVersion, assertClean, isObj, isText,
  byteLen,
} from "./manifest.js";

export const ROLES = Object.freeze([
  "plugin_developer", "site_owner", "reviewer",
  "security_operator", "super_admin",
]);
export const VERSION_STATES = Object.freeze([
  "draft", "submitted", "approved", "rejected", "published", "yanked",
]);
export const INSTALLATION_STATES = Object.freeze([
  "enabled", "disabled", "circuit_open",
]);
const BODY_ACTOR_FIELDS = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "ownerId",
  "owner_id", "ownerTenantId", "state", "status", "copyHold",
  "copySuspectOf", "fingerprint", "reviewerId", "grantedBy",
  "failureCount", "invocationCount", "origin",
];
const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;

export class PluginTemplatesService {
  constructor({
    writesEnabled = true,
    handlers = {},   // হোস্ট-নিবন্ধিত: handlerName -> async (ctx, input)
    hostApi = {},    // হোস্ট-নিবন্ধিত: capability -> async (scope, ...)
    maxTemplatesPerDeveloper = 50,
    maxVersionsPerTemplate = 20,
    maxInstallationsPerTenant = 200,
    quotaPerInstallation = 10000,
    failureThreshold = 3,
    maxPayloadBytes = 16384,
    maxOutputBytes = 16384,
  } = {}) {
    for (const [k, v] of Object.entries({
      maxTemplatesPerDeveloper, maxVersionsPerTemplate,
      maxInstallationsPerTenant, quotaPerInstallation,
      failureThreshold, maxPayloadBytes, maxOutputBytes }))
      if (!Number.isInteger(v) || v <= 0) fail("VALIDATION", 400);
    this.writesEnabled = writesEnabled !== false;
    this.handlers = handlers;
    this.hostApi = hostApi;
    this.maxTemplatesPerDeveloper = maxTemplatesPerDeveloper;
    this.maxVersionsPerTemplate = maxVersionsPerTemplate;
    this.maxInstallationsPerTenant = maxInstallationsPerTenant;
    this.quotaPerInstallation = quotaPerInstallation;
    this.failureThreshold = failureThreshold;
    this.maxPayloadBytes = maxPayloadBytes;
    this.maxOutputBytes = maxOutputBytes;
    this.templates = new Map();     // slug -> template
    this.installations = new Map(); // id -> installation
    this.invocations = [];          // আহ্বানের খাতা (সফল/ব্যর্থ দুটোই)
    this.idempotency = new Map();   // tenant:actor:key -> {hash, result}
    this.audit = [];
    this.seq = 0;
    this.installSeq = 0;
    // মৌলিক স্টার্টার: প্ল্যাটফর্মের নিজের, প্রকাশিত, অপরিবর্তনীয়।
    for (const m of STARTER_TEMPLATES) {
      this.templates.set(m.slug, {
        slug: m.slug, origin: "builtin",
        ownerId: null, ownerTenantId: null,
        currentPublished: m.version,
        versions: new Map([[m.version, {
          version: m.version, manifest: structuredClone(m),
          fingerprint: templateFingerprint(m), state: "published",
          copyHold: false, copySuspectOf: null,
          reviewNote: null, yankReason: null,
        }]]),
      });
    }
  }

  // ---- পরিচয় ও সীমানা: ভাড়াটে/অভিনেতা/ভূমিকা শুধু হোস্ট অধিবেশন থেকে ----
  #actor(actor) {
    if (!actor || !isText(actor.tenantId, 1, 80)
      || !isText(actor.actorId, 1, 80) || !ROLES.includes(actor.role))
      fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
  }
  #rejectBody(body, allowed) {
    if (!isObj(body)) fail("VALIDATION", 400);
    assertClean(body);
    for (const f of BODY_ACTOR_FIELDS)
      if (Object.hasOwn(body, f)) fail("FORBIDDEN_FIELD", 400);
    if (allowed) for (const k of Object.keys(body))
      if (!allowed.includes(k)) fail("FORBIDDEN_FIELD", 400);
  }
  #writes() {
    if (!this.writesEnabled) fail("MODULE_DISABLED", 503);
  }
  #log(actor, action, detail = {}) {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail });
  }
  #isStaff(actor) {
    return ["reviewer", "security_operator", "super_admin"]
      .includes(actor.role);
  }
  #isOwner(actor, t) {
    return t.origin === "developer"
      && t.ownerTenantId === actor.tenantId
      && t.ownerId === actor.actorId;
  }
  #template(slug) {
    const t = this.templates.get(slug);
    if (!t) fail("NOT_FOUND", 404);
    return t;
  }
  /** দৃশ্যমানতা: স্টার্টার ও প্রকাশিত সংস্করণ সবার; অপ্রকাশিত শুধু
   *  মালিকের ও একই ভাড়াটের কর্মীর। অন্যের কাছে NOT_FOUND। */
  #visible(actor, t) {
    if (t.origin === "builtin") return true;
    if (this.#isOwner(actor, t)) return true;
    if (this.#isStaff(actor) && t.ownerTenantId === actor.tenantId)
      return true;
    if ([...t.versions.values()].some((v) => v.state === "published"))
      return true;
    fail("NOT_FOUND", 404);
  }
  #ownTemplate(actor, slug) {
    const t = this.#template(slug);
    if (!this.#isOwner(actor, t)) fail("NOT_FOUND", 404);
    return t;
  }
  #version(t, version) {
    const v = t.versions.get(version);
    if (!v) fail("NOT_FOUND", 404);
    return v;
  }
  /** অন্য মালিকের জমা/অনুমোদিত/প্রকাশিত সংস্করণ বা স্টার্টারের
   *  সঙ্গে হুবহু কাঠামো-মিল = নকল-সন্দেহ আটক। প্রমাণ নয়। */
  #copySuspectOf(actor, slug, fingerprint) {
    for (const other of this.templates.values()) {
      if (other.slug === slug) continue;
      if (other.origin === "developer"
        && other.ownerId === actor.actorId
        && other.ownerTenantId === actor.tenantId) continue;
      for (const v of other.versions.values())
        if (v.fingerprint === fingerprint
          && ["submitted", "approved", "published"].includes(v.state))
          return other.slug;
    }
    return null;
  }
  #idem(actor, key, hash, produce) {
    if (key === undefined) return produce();
    if (!isText(key, 1, 128)) fail("VALIDATION", 400);
    const id = `${actor.tenantId}:${actor.actorId}:${key}`;
    const prior = this.idempotency.get(id);
    if (prior) {
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return structuredClone(prior.result);
    }
    const result = produce();
    this.idempotency.set(id,
      { hash, result: structuredClone(result) });
    return result;
  }
  #view(actor, t) {
    const privileged = this.#isOwner(actor, t)
      || (this.#isStaff(actor) && t.ownerTenantId === actor.tenantId);
    const versions = [...t.versions.values()]
      .filter((v) => privileged || v.state === "published"
        || v.state === "yanked")
      .map((v) => ({
        version: v.version, state: v.state,
        titleBn: v.manifest.titleBn, titleEn: v.manifest.titleEn,
        descriptionBn: v.manifest.descriptionBn,
        descriptionEn: v.manifest.descriptionEn,
        category: v.manifest.category,
        declaredCapabilities: [...v.manifest.declaredCapabilities],
        capabilityRisk: Object.fromEntries(
          v.manifest.declaredCapabilities
            .map((c) => [c, CAPABILITIES[c].risk])),
        hooks: v.manifest.hooks.map((h) => ({
          hook: h.hook, handler: h.handler,
          requires: [...h.requires],
          handlerBound: typeof this.handlers[h.handler] === "function",
        })),
        configSchema: structuredClone(v.manifest.configSchema),
        copyHold: privileged ? v.copyHold : false,
        copySuspectOf: privileged ? v.copySuspectOf : null,
        reviewNote: privileged ? v.reviewNote : null,
        yankReason: v.yankReason,
      }));
    return {
      slug: t.slug, origin: t.origin,
      ownerTenantId: privileged ? t.ownerTenantId : null,
      currentPublished: t.currentPublished,
      neverCapabilities: [...NEVER_CAPABILITIES],
      versions,
    };
  }

  // ---- ক্যাটালগ ও পড়া ----
  listTemplates(actor) {
    this.#actor(actor);
    const rows = [];
    for (const t of this.templates.values()) {
      try { this.#visible(actor, t); } catch { continue; }
      const view = this.#view(actor, t);
      if (view.versions.length) rows.push(view);
    }
    rows.sort((a, b) => a.slug.localeCompare(b.slug));
    return { total: rows.length, templates: rows };
  }
  getTemplate(actor, slug) {
    this.#actor(actor);
    const t = this.#template(slug);
    this.#visible(actor, t);
    return this.#view(actor, t);
  }

  // ---- খসড়া তৈরি / নতুন সংস্করণ (ডেভেলপার) ----
  createTemplate(actor, body = {}) {
    this.#role(actor, "plugin_developer");
    this.#rejectBody(body);
    this.#writes();
    const manifest = validateManifest(body);
    if (this.templates.has(manifest.slug)) fail("DUPLICATE", 409);
    const mine = [...this.templates.values()]
      .filter((t) => this.#isOwner(actor, t)).length;
    if (mine >= this.maxTemplatesPerDeveloper)
      fail("QUOTA_EXCEEDED", 409);
    const t = {
      slug: manifest.slug, origin: "developer",
      ownerId: actor.actorId, ownerTenantId: actor.tenantId,
      currentPublished: null,
      versions: new Map([[manifest.version, {
        version: manifest.version, manifest,
        fingerprint: templateFingerprint(manifest), state: "draft",
        copyHold: false, copySuspectOf: null,
        reviewNote: null, yankReason: null,
      }]]),
    };
    this.templates.set(t.slug, t);
    this.#log(actor, "template.draft_created",
      { slug: t.slug, version: manifest.version });
    return this.#view(actor, t);
  }
  createVersion(actor, slug, body = {}) {
    this.#role(actor, "plugin_developer");
    this.#rejectBody(body);
    this.#writes();
    const t = this.#ownTemplate(actor, slug);
    const manifest = validateManifest(body);
    if (manifest.slug !== slug) fail("INVALID_MANIFEST", 422);
    if (t.versions.has(manifest.version))
      fail("VERSION_IMMUTABLE", 409);
    if (t.versions.size >= this.maxVersionsPerTemplate)
      fail("QUOTA_EXCEEDED", 409);
    for (const existing of t.versions.keys())
      if (compareVersion(manifest.version, existing) <= 0)
        fail("VERSION_NOT_NEWER", 409);
    t.versions.set(manifest.version, {
      version: manifest.version, manifest,
      fingerprint: templateFingerprint(manifest), state: "draft",
      copyHold: false, copySuspectOf: null,
      reviewNote: null, yankReason: null,
    });
    this.#log(actor, "template.version_draft_created",
      { slug, version: manifest.version });
    return this.#view(actor, t);
  }

  /** প্রকাশিত/স্টার্টার ছাঁচ থেকে নিজের খসড়া: ক্ষমতা ও হুক শুধু
   *  উপসেটে কমানো যায়, বাড়ানো যায় না। অ্যাটেস্টেশন বাধ্যতামূলক;
   *  হুবহু নকল জমার সময় আটকে যাবে। */
  instantiate(actor, slug, body = {}) {
    this.#role(actor, "plugin_developer");
    this.#rejectBody(body, ["version", "newSlug", "titleBn", "titleEn",
      "newVersion", "selectedCapabilities", "selectedHooks",
      "configDefaults", "originalWorkAttestation",
      "sourceDeclaration", "idempotencyKey"]);
    this.#writes();
    const source = this.#template(slug);
    this.#visible(actor, source);
    const version = body.version ?? source.currentPublished;
    const rec = version ? source.versions.get(version) : null;
    if (!rec || rec.state !== "published")
      fail("NOT_PUBLISHED", 409);
    if (!SLUG.test(body.newSlug ?? "")) fail("VALIDATION", 400);
    const hash = JSON.stringify({ slug, version, body });
    return this.#idem(actor, body.idempotencyKey, hash, () => {
      if (this.templates.has(body.newSlug)) fail("DUPLICATE", 409);
      const mine = [...this.templates.values()]
        .filter((t) => this.#isOwner(actor, t)).length;
      if (mine >= this.maxTemplatesPerDeveloper)
        fail("QUOTA_EXCEEDED", 409);
      const src = rec.manifest;
      const caps = body.selectedCapabilities === undefined
        ? [...src.declaredCapabilities]
        : validateCapabilities(body.selectedCapabilities);
      for (const c of caps)
        if (!src.declaredCapabilities.includes(c))
          fail("CAPABILITY_NOT_DECLARED", 422);
      const hookNames = body.selectedHooks === undefined
        ? src.hooks.map((h) => h.hook) : body.selectedHooks;
      if (!Array.isArray(hookNames) || hookNames.length === 0
        || hookNames.some((h) => typeof h !== "string"))
        fail("VALIDATION", 400);
      const hooks = hookNames.map((name) => {
        const h = src.hooks.find((x) => x.hook === name);
        if (!h) fail("VALIDATION", 400);
        for (const c of h.requires)
          if (!caps.includes(c))
            fail("CAPABILITY_NOT_DECLARED", 422);
        return structuredClone(h);
      });
      const configSchema = structuredClone(src.configSchema);
      if (body.configDefaults !== undefined) {
        // আংশিক ডিফল্ট চলবে: আবশ্যক ক্ষেত্র বসানোর সময়েই লাগবে।
        const values = validateConfigValues(
          configSchema.map((f) => ({ ...f, required: false })),
          body.configDefaults);
        for (const f of configSchema)
          if (values[f.key] !== undefined) f.default = values[f.key];
      }
      const manifest = validateManifest({
        slug: body.newSlug,
        version: body.newVersion ?? "0.1.0",
        titleBn: body.titleBn ?? src.titleBn,
        titleEn: body.titleEn ?? src.titleEn,
        descriptionBn: src.descriptionBn,
        descriptionEn: src.descriptionEn,
        category: src.category,
        declaredCapabilities: caps,
        hooks, configSchema,
        originalWorkAttestation: body.originalWorkAttestation,
        sourceDeclaration: body.sourceDeclaration,
      });
      const t = {
        slug: manifest.slug, origin: "developer",
        ownerId: actor.actorId, ownerTenantId: actor.tenantId,
        currentPublished: null,
        versions: new Map([[manifest.version, {
          version: manifest.version, manifest,
          fingerprint: templateFingerprint(manifest), state: "draft",
          copyHold: false, copySuspectOf: null,
          reviewNote: null, yankReason: null,
        }]]),
      };
      this.templates.set(t.slug, t);
      this.#log(actor, "template.instantiated",
        { slug: t.slug, fromSlug: slug, fromVersion: version });
      return { ...this.#view(actor, t),
        derivedFrom: { slug, version } };
    });
  }

  // ---- জমা: এখানেই নকল-সন্দেহ আটক বসে ----
  submit(actor, slug, version) {
    this.#role(actor, "plugin_developer");
    this.#writes();
    const t = this.#ownTemplate(actor, slug);
    const rec = this.#version(t, version);
    if (rec.state !== "draft") fail("INVALID_STATE", 409);
    rec.copySuspectOf = this.#copySuspectOf(actor, slug,
      rec.fingerprint);
    rec.copyHold = Boolean(rec.copySuspectOf);
    rec.state = "submitted";
    this.#log(actor, "template.submitted",
      { slug, version, copyHold: rec.copyHold });
    return this.#view(actor, t);
  }

  // ---- পর্যালোচনা গেট: নিজেরটা নিজে নয়, আটকে অনুমোদন নয় ----
  #staffTemplate(actor, slug) {
    const t = this.#template(slug);
    if (t.origin !== "developer"
      || t.ownerTenantId !== actor.tenantId)
      fail("NOT_FOUND", 404);
    if (this.#isOwner(actor, t)) fail("SELF_REVIEW", 403);
    return t;
  }
  clearCopyHold(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    this.#rejectBody(body, ["note"]);
    this.#writes();
    const t = this.#staffTemplate(actor, slug);
    const rec = this.#version(t, version);
    if (!rec.copyHold) fail("INVALID_STATE", 409);
    if (!isText(body.note, 3, 500)) fail("REASON_REQUIRED", 400);
    rec.copyHold = false;
    rec.reviewNote = body.note;
    this.#log(actor, "template.copy_hold_cleared", { slug, version });
    return this.#view(actor, t);
  }
  review(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    this.#rejectBody(body, ["decision", "note"]);
    this.#writes();
    const t = this.#staffTemplate(actor, slug);
    const rec = this.#version(t, version);
    if (rec.state !== "submitted") fail("INVALID_STATE", 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION", 400);
    if (body.decision === "approved" && rec.copyHold)
      fail("COPY_HOLD", 409);
    if (body.decision === "rejected" && !isText(body.note, 3, 500))
      fail("REASON_REQUIRED", 400);
    rec.state = body.decision;
    rec.reviewNote = body.note ?? rec.reviewNote;
    this.#log(actor, `template.${body.decision}`, { slug, version });
    return this.#view(actor, t);
  }
  publish(actor, slug, version) {
    this.#role(actor, "plugin_developer");
    this.#writes();
    const t = this.#ownTemplate(actor, slug);
    const rec = this.#version(t, version);
    if (rec.state !== "approved") fail("INVALID_STATE", 409);
    if (rec.copyHold) fail("COPY_HOLD", 409);
    rec.state = "published";
    t.currentPublished = version;
    this.#log(actor, "template.published", { slug, version });
    return this.#view(actor, t);
  }
  /** প্রত্যাহার নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে। */
  yank(actor, slug, version, body = {}) {
    this.#role(actor, "plugin_developer", "security_operator",
      "super_admin");
    this.#rejectBody(body, ["reason"]);
    const t = this.#template(slug);
    const allowed = this.#isOwner(actor, t)
      || (actor.role !== "plugin_developer"
        && t.origin === "developer"
        && t.ownerTenantId === actor.tenantId);
    if (!allowed) fail("NOT_FOUND", 404);
    const rec = this.#version(t, version);
    if (rec.state !== "published") fail("INVALID_STATE", 409);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 400);
    rec.state = "yanked";
    rec.yankReason = body.reason;
    if (t.currentPublished === version) {
      const remaining = [...t.versions.values()]
        .filter((v) => v.state === "published")
        .map((v) => v.version)
        .sort(compareVersion);
      t.currentPublished = remaining.at(-1) ?? null;
    }
    this.#log(actor, "template.yanked", { slug, version });
    return this.#view(actor, t);
  }

  // ---- বসানো: মালিকের সম্মতি, ঘোষিত ক্ষমতার উপসেট মাত্র ----
  #installationView(i) {
    const t = this.templates.get(i.templateSlug);
    const rec = t?.versions.get(i.version);
    return {
      id: i.id, tenantId: i.tenantId, siteId: i.siteId,
      templateSlug: i.templateSlug, version: i.version,
      state: i.state,
      templateState: rec?.state ?? null,
      declaredCapabilities:
        [...(rec?.manifest.declaredCapabilities ?? [])],
      grantedCapabilities: [...i.grantedCapabilities],
      config: structuredClone(i.config),
      invocationCount: i.invocationCount,
      failureCount: i.failureCount,
      consecutiveFailures: i.consecutiveFailures,
      quota: this.quotaPerInstallation,
    };
  }
  #ownInstallation(actor, id) {
    const i = this.installations.get(id);
    // অন্য ভাড়াটের ইনস্টলেশন অনুপস্থিতের মতোই — কর্মী হলেও।
    if (!i || i.tenantId !== actor.tenantId) fail("NOT_FOUND", 404);
    return i;
  }
  install(actor, body = {}) {
    this.#role(actor, "site_owner", "super_admin");
    this.#rejectBody(body, ["templateSlug", "version", "siteId",
      "grantedCapabilities", "consent", "config", "idempotencyKey"]);
    this.#writes();
    if (!isText(body.siteId, 1, 80)) fail("VALIDATION", 400);
    if (body.consent !== true) fail("CONSENT_REQUIRED", 422);
    const t = this.#template(body.templateSlug);
    this.#visible(actor, t);
    const version = body.version ?? t.currentPublished;
    const rec = version ? t.versions.get(version) : null;
    if (!rec || rec.state !== "published")
      fail("NOT_PUBLISHED", 409);
    const granted = validateCapabilities(
      body.grantedCapabilities, { allowEmpty: true });
    for (const c of granted)
      if (!rec.manifest.declaredCapabilities.includes(c))
        fail("CAPABILITY_NOT_DECLARED", 422);
    const config = validateConfigValues(rec.manifest.configSchema,
      body.config ?? {});
    const hash = JSON.stringify(body);
    return this.#idem(actor, body.idempotencyKey, hash, () => {
      // একই সাইটে একই ছাঁচের দুই সংস্করণ একসঙ্গে চালু নয়।
      for (const i of this.installations.values())
        if (i.tenantId === actor.tenantId
          && i.siteId === body.siteId
          && i.templateSlug === t.slug && i.version !== version
          && i.state !== "disabled")
          fail("INVALID_STATE", 409);
      for (const i of this.installations.values())
        if (i.tenantId === actor.tenantId
          && i.siteId === body.siteId
          && i.templateSlug === t.slug && i.version === version) {
          if (i.state === "circuit_open") fail("CIRCUIT_OPEN", 409);
          if (i.state === "disabled") {
            i.state = "enabled"; i.consecutiveFailures = 0;
            this.#log(actor, "installation.enabled", { id: i.id });
          }
          return this.#installationView(i);
        }
      const mine = [...this.installations.values()]
        .filter((i) => i.tenantId === actor.tenantId).length;
      if (mine >= this.maxInstallationsPerTenant)
        fail("QUOTA_EXCEEDED", 409);
      const i = {
        id: `ptinst_${++this.installSeq}`,
        tenantId: actor.tenantId, siteId: body.siteId,
        templateSlug: t.slug, version, state: "enabled",
        grantedCapabilities: granted, config,
        invocationCount: 0, failureCount: 0, consecutiveFailures: 0,
      };
      this.installations.set(i.id, i);
      this.#log(actor, "installation.created",
        { id: i.id, slug: t.slug, version,
          grantedCapabilities: granted });
      return this.#installationView(i);
    });
  }
  listInstallations(actor, siteId = null) {
    this.#role(actor, "site_owner", "security_operator", "super_admin");
    const rows = [...this.installations.values()]
      .filter((i) => i.tenantId === actor.tenantId
        && (siteId === null || i.siteId === siteId))
      .map((i) => this.#installationView(i));
    return { total: rows.length, installations: rows };
  }
  setGrants(actor, id, body = {}) {
    this.#role(actor, "site_owner", "super_admin");
    this.#rejectBody(body, ["grantedCapabilities", "consent"]);
    this.#writes();
    if (body.consent !== true) fail("CONSENT_REQUIRED", 422);
    const i = this.#ownInstallation(actor, id);
    const rec = this.#version(this.#template(i.templateSlug),
      i.version);
    const granted = validateCapabilities(
      body.grantedCapabilities, { allowEmpty: true });
    for (const c of granted)
      if (!rec.manifest.declaredCapabilities.includes(c))
        fail("CAPABILITY_NOT_DECLARED", 422);
    i.grantedCapabilities = granted;
    this.#log(actor, "installation.grants_set",
      { id: i.id, grantedCapabilities: granted });
    return this.#installationView(i);
  }
  /** বন্ধ করা নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে। */
  disableInstallation(actor, id, body = {}) {
    this.#role(actor, "site_owner", "security_operator", "super_admin");
    this.#rejectBody(body, ["reason"]);
    const i = this.#ownInstallation(actor, id);
    i.state = "disabled";
    this.#log(actor, "installation.disabled", { id: i.id });
    return this.#installationView(i);
  }
  resetCircuit(actor, id) {
    this.#role(actor, "site_owner", "security_operator", "super_admin");
    this.#writes();
    const i = this.#ownInstallation(actor, id);
    if (i.state !== "circuit_open") fail("INVALID_STATE", 409);
    i.state = "enabled"; i.consecutiveFailures = 0;
    this.#log(actor, "installation.circuit_reset", { id: i.id });
    return this.#installationView(i);
  }

  // ---- আহ্বান: সম্মত ক্ষমতার ভিতরে, হ্যান্ডলার অসংযুক্তে সৎ ৫০৩ ----
  async invoke(actor, id, body = {}) {
    this.#role(actor, "site_owner", "super_admin");
    this.#rejectBody(body, ["hook", "input"]);
    this.#writes();
    const i = this.#ownInstallation(actor, id);
    const rec = this.#version(this.#template(i.templateSlug),
      i.version);
    if (rec.state === "yanked") fail("TEMPLATE_YANKED", 409);
    if (rec.state !== "published") fail("NOT_PUBLISHED", 409);
    if (i.state === "circuit_open") fail("CIRCUIT_OPEN", 409);
    if (i.state !== "enabled") fail("INSTALLATION_DISABLED", 409);
    const hookDef = rec.manifest.hooks
      .find((h) => h.hook === body.hook);
    if (!hookDef) fail("VALIDATION", 400);
    for (const c of hookDef.requires)
      if (!i.grantedCapabilities.includes(c))
        fail("CAPABILITY_NOT_GRANTED", 403);
    const input = body.input ?? {};
    if (!isObj(input)) fail("VALIDATION", 400);
    if (byteLen(input) > this.maxPayloadBytes)
      fail("PAYLOAD_TOO_LARGE", 413);
    if (i.invocationCount >= this.quotaPerInstallation)
      fail("QUOTA_EXCEEDED", 429);
    const record = (outcome, code = null) => {
      this.invocations.push({ seq: ++this.seq,
        tenantId: i.tenantId, installationId: i.id,
        templateSlug: i.templateSlug, hook: hookDef.hook,
        outcome, code });
    };
    const handler = this.handlers[hookDef.handler];
    if (typeof handler !== "function") {
      // হোস্টের ঘাটতি, প্লাগইনের দোষ নয়: গণনায় ব্যর্থতা নয়,
      // সার্কিট খোলে না, ভুয়া সাফল্যও নয়।
      record("failed", "HANDLER_UNBOUND");
      fail("HANDLER_UNBOUND", 503);
    }
    // প্রসঙ্গে শুধু সম্মত ও হোস্টে যুক্ত ক্ষমতাই থাকে; বাকিগুলো
    // অনুপস্থিত, শুধু প্রত্যাখ্যাত নয়।
    const host = {};
    for (const c of i.grantedCapabilities)
      if (typeof this.hostApi[c] === "function") {
        const fn = this.hostApi[c];
        host[c] = (...args) => fn(Object.freeze({
          tenantId: i.tenantId, siteId: i.siteId,
          installationId: i.id }), ...args);
      }
    const ctx = Object.freeze({
      tenantId: i.tenantId, siteId: i.siteId, installationId: i.id,
      templateSlug: i.templateSlug, version: i.version,
      hook: hookDef.hook,
      grantedCapabilities: Object.freeze([...i.grantedCapabilities]),
      config: Object.freeze(structuredClone(i.config)),
      host: Object.freeze(host),
    });
    i.invocationCount += 1;
    try {
      const output = await handler(ctx, structuredClone(input));
      if (output === undefined || typeof output === "function")
        fail("OUTPUT_INVALID", 422);
      assertClean(output);
      if (byteLen(output) > this.maxOutputBytes)
        fail("OUTPUT_INVALID", 422);
      i.consecutiveFailures = 0;
      record("succeeded");
      return { installationId: i.id, hook: hookDef.hook,
        output: structuredClone(output),
        invocationCount: i.invocationCount };
    } catch (e) {
      const code = ["OUTPUT_INVALID", "CODE_NOT_ALLOWED",
        "FORBIDDEN_FIELD"].includes(e.code)
        ? e.code : "HANDLER_FAILED";
      i.failureCount += 1; i.consecutiveFailures += 1;
      record("failed", code);
      if (i.consecutiveFailures >= this.failureThreshold
        && i.state === "enabled") {
        i.state = "circuit_open";
        this.#log(actor, "installation.circuit_open", { id: i.id });
      }
      // ভিতরের বিবরণ ডাককারীর কাছে ফাঁস নয়।
      fail(code, code === "HANDLER_FAILED" ? 502 : (e.status ?? 422));
    }
  }
  invocationLedger(actor, id) {
    this.#role(actor, "site_owner", "security_operator", "super_admin");
    const i = this.#ownInstallation(actor, id);
    const rows = this.invocations
      .filter((r) => r.installationId === i.id)
      .map((r) => ({ ...r }));
    return { total: rows.length, invocations: rows };
  }

  // ---- পরিচালনা ----
  setModuleWrites(actor, body = {}) {
    this.#role(actor, "security_operator", "super_admin");
    this.#rejectBody(body, ["enabled", "reason"]);
    if (typeof body.enabled !== "boolean") fail("VALIDATION", 400);
    if (!body.enabled && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED", 400);
    this.writesEnabled = body.enabled;
    this.#log(actor, "module.writes_set",
      { enabled: this.writesEnabled });
    return { writesEnabled: this.writesEnabled };
  }
  isFrozen() { return !this.writesEnabled; }
  auditTrail(actor) {
    this.#role(actor, "reviewer", "security_operator", "super_admin");
    const rows = this.audit
      .filter((a) => a.tenantId === actor.tenantId)
      .map((a) => ({ ...a }));
    // বাইরের অডিট শৃঙ্খল যুক্ত নয় — সৎ ঘোষণা।
    return { total: rows.length, entries: rows, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "security_operator", "super_admin");
    const mine = [...this.templates.values()].filter((t) =>
      t.origin === "developer"
      && t.ownerTenantId === actor.tenantId);
    const byState = {};
    let copyHolds = 0;
    for (const t of mine) for (const v of t.versions.values()) {
      byState[v.state] = (byState[v.state] ?? 0) + 1;
      if (v.copyHold) copyHolds += 1;
    }
    const installations = [...this.installations.values()]
      .filter((i) => i.tenantId === actor.tenantId);
    return {
      writesEnabled: this.writesEnabled,
      starterTemplates: STARTER_TEMPLATES.length,
      templates: mine.length, versionsByState: byState, copyHolds,
      installations: installations.length,
      invocations: this.invocations
        .filter((r) => r.tenantId === actor.tenantId).length,
      handlersBound: Object.values(this.handlers)
        .filter((h) => typeof h === "function").length,
      auditChain: false,
      customers: 0, revenue: 0, pilot: 0,
    };
  }
}
export { CAPABILITIES, NEVER_CAPABILITIES, STARTER_TEMPLATES };
