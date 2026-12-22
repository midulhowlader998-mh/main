// ধাপ ৬৭২–৬৭৫ থিম ছাঁচ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও মালিকানার
// নিয়মই চুক্তি। অবস্থা: submitted -> approved|rejected -> published
// -> yanked। প্রয়োগ পারমাণবিক ও পুনরাবৃত্তি-নিরাপদ: সব যাচাই শেষে
// একবারে বদল, ব্যর্থতায় আগের ছাঁচ অক্ষত। প্রয়োগ মানে বরাদ্দ-রেকর্ড;
// আসল সাইটে পৃষ্ঠা বসানোর পোর্ট যুক্ত নয় বলে live সবসময় false ও
// materialization অপেক্ষমাণ ঘোষিত — ভুয়া "চালু" দাবি নয়। ছাঁচ
// বিষয়বস্তু ছোঁয় না: সাইটের contentFingerprint বদলায় না।
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import {
  CATEGORIES, CATEGORY_CODES, SITE_TYPES, validateTemplateManifest,
  templateFingerprint, checkCompatibility, resolveSettings,
  compareVersion, parseVersion,
} from "./manifest.js";

export const ROLES = Object.freeze(["site_owner", "theme_developer", "reviewer", "super_admin"]);
const BODY_ACTOR_FIELDS = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "ownerId",
  "owner_id", "status", "approved", "reviewerId", "entitlement",
  "copyHold", "copyReview",
];
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

export class ThemeTemplateService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = () => randomUUID(),
    writesEnabled = true,
    entitlementVerifier = null, // মূল্যসহ ছাঁচের অধিকার-পোর্ট; অযুক্ত = অপেক্ষমাণ
    maxTemplatesPerDeveloper = 50,
    maxPreviewsPerSite = 20,
  } = {}) {
    this.now = now; this.idGen = idGen; this.writesEnabled = writesEnabled;
    this.entitlementVerifier = entitlementVerifier;
    this.maxTemplatesPerDeveloper = maxTemplatesPerDeveloper;
    this.maxPreviewsPerSite = maxPreviewsPerSite;
    this.sites = new Map();
    this.templates = new Map();
    this.assignments = new Map();
    this.previews = new Map();
    this.idempotency = new Map();
    this.audit = [];
    this.seq = 0;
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
  #rejectBodyActor(body) {
    if (!body || typeof body !== "object") return;
    for (const f of BODY_ACTOR_FIELDS)
      if (Object.hasOwn(body, f)) fail("FORBIDDEN_FIELD", `${f} must come from the host session, not the body`);
  }
  #writes() {
    if (!this.writesEnabled) fail("MODULE_DISABLED", "new template writes are disabled", 503);
  }
  #log(actor, action, detail) {
    this.audit.push({
      seq: ++this.seq, at: this.now(), tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail,
    });
  }
  #site(actor, siteId) {
    const site = this.sites.get(`${actor.tenantId}:${siteId}`);
    if (!site) fail("NOT_FOUND", "site not found", 404);
    return site;
  }
  #template(slug) {
    const t = this.templates.get(slug);
    if (!t) fail("NOT_FOUND", "template not found", 404);
    return t;
  }
  #visible(actor, template) {
    const own = template.ownerTenantId === actor.tenantId;
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const publishedPublic = template.visibility === "public"
      && [...template.versions.values()].some((v) => v.status === "published");
    const assignedHere = [...this.assignments.values()]
      .some((a) => a.tenantId === actor.tenantId && a.slug === template.slug);
    if (own || staff || publishedPublic || assignedHere) return true;
    fail("NOT_FOUND", "template not found", 404);
  }
  #version(template, version) {
    const v = template.versions.get(version);
    if (!v) fail("NOT_FOUND", `no version ${version}`, 404);
    return v;
  }
  #publishedVersion(template, version) {
    const v = version ? this.#version(template, version)
      : template.currentPublished ? template.versions.get(template.currentPublished) : null;
    if (!v) {
      if ([...template.versions.values()].some((x) => x.status === "yanked"))
        fail("TEMPLATE_YANKED", "this template has been withdrawn", 409);
      fail("NOT_PUBLISHED", "template has no published version", 409);
    }
    if (v.status === "yanked") fail("TEMPLATE_YANKED", "this template version has been withdrawn", 409);
    if (v.status !== "published")
      fail("NOT_PUBLISHED", "only a reviewed, approved and published template can be used", 409);
    return v;
  }
  #entitlementState(manifest) {
    if ((manifest.priceMinor ?? 0) === 0) return "free";
    return this.entitlementVerifier ? "check_required" : "pending";
  }

  categories(actor) {
    this.#actor(actor);
    return { categories: structuredClone(CATEGORIES), total: CATEGORIES.length };
  }

  registerSite(actor, body = {}) {
    this.#role(actor, "site_owner"); this.#rejectBodyActor(body); this.#writes();
    if (!isText(body.id, 1, 80)) fail("VALIDATION", "site id is required");
    if (!SITE_TYPES.includes(body.siteType))
      fail("VALIDATION", `siteType must be one of: ${SITE_TYPES.join(", ")}`);
    if (!parseVersion(body.platformVersion)) fail("VALIDATION", "platformVersion must be x.y.z");
    if (!isText(body.nameBn, 1, 160) && !isText(body.nameEn, 1, 160))
      fail("VALIDATION", "site nameBn or nameEn is required");
    if (!isText(body.contentFingerprint, 1, 200))
      fail("VALIDATION", "contentFingerprint is required so template changes can prove content is untouched");
    const key = `${actor.tenantId}:${body.id}`;
    if (this.sites.has(key)) fail("VALIDATION", "site already registered for this tenant", 409);
    const site = {
      id: body.id, tenantId: actor.tenantId, ownerId: actor.actorId,
      siteType: body.siteType, platformVersion: body.platformVersion,
      nameBn: body.nameBn ?? null, nameEn: body.nameEn ?? null,
      contentFingerprint: body.contentFingerprint,
    };
    this.sites.set(key, site);
    this.#log(actor, "template_site.registered", { siteId: site.id });
    return { ...site };
  }

  #validateOrFail(manifest) {
    const v = validateTemplateManifest(manifest);
    if (v.ok) return;
    if (v.errors.some((e) => e.includes("originalWorkAttestation") || e.includes("sourceDeclaration")))
      fail("ORIGINALITY_REQUIRED", v.errors.join("; "), 422, { errors: v.errors });
    if (v.errors.some((e) => e.includes("not allowed") || e.includes("dangerous")))
      fail("DECLARATIVE_ONLY", v.errors.join("; "), 422, { errors: v.errors });
    fail("INVALID_MANIFEST", v.errors.join("; "), 422, { errors: v.errors });
  }
  #addVersion(actor, template, manifest) {
    if (template.versions.has(manifest.version))
      fail("VERSION_IMMUTABLE", `version already exists: ${manifest.version}`, 409);
    for (const existing of template.versions.keys())
      if (compareVersion(manifest.version, existing) <= 0)
        fail("VERSION_NOT_NEWER", `version ${manifest.version} must exceed ${existing}`, 409);
    const fingerprint = templateFingerprint(manifest);
    // অন্য মালিকের হুবহু কাঠামো-মিল = নকল-আটক; প্রমাণ নয়, পর্যালোচনা-বাধা।
    let copyHoldOf = null;
    for (const other of this.templates.values()) {
      if (other.slug === template.slug || other.ownerId === actor.actorId) continue;
      for (const v of other.versions.values())
        if (v.fingerprint === fingerprint) copyHoldOf = other.slug;
    }
    template.versions.set(manifest.version, {
      version: manifest.version, manifest: structuredClone(manifest),
      fingerprint, status: "submitted", submittedAt: this.now(),
      review: null, copyHoldOf,
    });
    return fingerprint;
  }
  submitTemplate(actor, manifest = {}) {
    this.#role(actor, "theme_developer"); this.#rejectBodyActor(manifest); this.#writes();
    this.#validateOrFail(manifest);
    if (this.templates.has(manifest.slug))
      fail("DUPLICATE_SLUG", `slug taken: ${manifest.slug}`, 409);
    const mine = [...this.templates.values()].filter((t) => t.ownerId === actor.actorId).length;
    if (mine >= this.maxTemplatesPerDeveloper) fail("LIMIT_REACHED", "template limit reached", 409);
    const template = {
      slug: manifest.slug, ownerId: actor.actorId, ownerTenantId: actor.tenantId,
      category: manifest.category, visibility: manifest.visibility ?? "public",
      currentPublished: null, versions: new Map(),
    };
    this.templates.set(template.slug, template);
    try { this.#addVersion(actor, template, manifest); }
    catch (e) { this.templates.delete(template.slug); throw e; }
    const rec = template.versions.get(manifest.version);
    this.#log(actor, "template.submitted", {
      slug: template.slug, version: manifest.version,
      category: template.category, copyHold: Boolean(rec.copyHoldOf),
    });
    return this.#view(actor, template);
  }
  submitVersion(actor, slug, manifest = {}) {
    this.#role(actor, "theme_developer"); this.#rejectBodyActor(manifest); this.#writes();
    const template = this.#template(slug);
    if (template.ownerId !== actor.actorId || template.ownerTenantId !== actor.tenantId)
      fail("NOT_FOUND", "template not found", 404);
    this.#validateOrFail(manifest);
    if (manifest.slug !== slug) fail("INVALID_MANIFEST", "slug must match the template", 422);
    if (manifest.category !== template.category)
      fail("INVALID_MANIFEST", "category cannot change between versions", 422);
    if ((manifest.visibility ?? "public") !== template.visibility)
      fail("INVALID_MANIFEST", "visibility cannot change between versions", 422);
    this.#addVersion(actor, template, manifest);
    this.#log(actor, "template.version_submitted", { slug, version: manifest.version });
    return this.#view(actor, template);
  }

  reviewTemplate(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION", "review body is required");
    for (const f of ["tenantId", "actorId", "role", "ownerId", "status", "approved"])
      if (Object.hasOwn(body, f)) fail("FORBIDDEN_FIELD", `${f} must come from the host session, not the body`);
    const template = this.#template(slug);
    if (template.ownerId === actor.actorId) fail("SELF_REVIEW", "owner cannot review own template", 403);
    const rec = this.#version(template, version);
    if (rec.status !== "submitted")
      fail("INVALID_STATE", `cannot review from status ${rec.status}`, 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION", "decision must be approved or rejected");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED", "rejection requires a reason");
    if (body.decision === "approved" && rec.copyHoldOf) {
      const cleared = body.copyReview?.cleared === true && isText(body.copyReview?.reason, 3, 500);
      if (!cleared)
        fail("COPY_HOLD",
          `structure exactly matches ${rec.copyHoldOf}; a reviewer must clear copy review with a reason`, 409);
    }
    rec.status = body.decision;
    rec.review = {
      reviewerId: actor.actorId, decision: body.decision,
      reason: body.reason ?? null,
      copyReview: rec.copyHoldOf
        ? { cleared: body.copyReview?.cleared === true, reason: body.copyReview?.reason ?? null }
        : null,
      at: this.now(),
    };
    this.#log(actor, `template.${body.decision}`, { slug, version });
    return this.#view(actor, template);
  }
  publishTemplate(actor, slug, version) {
    this.#role(actor, "theme_developer"); this.#writes();
    const template = this.#template(slug);
    if (template.ownerId !== actor.actorId || template.ownerTenantId !== actor.tenantId)
      fail("NOT_FOUND", "template not found", 404);
    const rec = this.#version(template, version);
    if (rec.status !== "approved")
      fail("INVALID_STATE", `only approved versions publish (now ${rec.status})`, 409);
    rec.status = "published"; template.currentPublished = version;
    this.#log(actor, "template.published", { slug, version });
    return this.#view(actor, template);
  }
  yankTemplate(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBodyActor(body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "withdrawal requires a reason");
    const template = this.#template(slug);
    const rec = this.#version(template, version);
    if (rec.status !== "published")
      fail("INVALID_STATE", `only published versions can be withdrawn (now ${rec.status})`, 409);
    rec.status = "yanked"; rec.yankReason = body.reason;
    if (template.currentPublished === version) {
      const rest = [...template.versions.values()].filter((v) => v.status === "published");
      template.currentPublished = rest.length ? rest[rest.length - 1].version : null;
    }
    let affected = 0;
    for (const a of this.assignments.values())
      if (a.slug === slug && a.version === version) { a.fallbackRequired = true; affected++; }
    this.#log(actor, "template.yanked", { slug, version, affectedAssignments: affected });
    return { ...this.#view(actor, template), affectedAssignments: affected };
  }

  #view(actor, template) {
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const own = template.ownerTenantId === actor.tenantId;
    const versions = [...template.versions.values()]
      .filter((v) => own || staff || v.status === "published")
      .map((v) => ({
        version: v.version, status: v.status,
        nameBn: v.manifest.nameBn ?? null, nameEn: v.manifest.nameEn ?? null,
        descriptionBn: v.manifest.descriptionBn ?? null,
        descriptionEn: v.manifest.descriptionEn ?? null,
        category: template.category, license: v.manifest.license,
        siteTypes: [...v.manifest.siteTypes],
        minPlatformVersion: v.manifest.minPlatformVersion,
        maxPlatformVersion: v.manifest.maxPlatformVersion ?? null,
        pages: structuredClone(v.manifest.pages),
        layout: structuredClone(v.manifest.layout),
        tokens: structuredClone(v.manifest.tokens ?? {}),
        contrastPairs: structuredClone(v.manifest.contrastPairs),
        settingsSchema: structuredClone(v.manifest.settingsSchema ?? []),
        priceMinor: v.manifest.priceMinor ?? 0,
        currency: v.manifest.currency ?? null,
        entitlementState: this.#entitlementState(v.manifest),
        screenshotAltBn: v.manifest.screenshotAltBn ?? null,
        screenshotAltEn: v.manifest.screenshotAltEn ?? null,
        ...(own || staff ? {
          copyHoldOf: v.copyHoldOf, review: structuredClone(v.review),
          fingerprint: v.fingerprint,
        } : {}),
      }));
    return {
      slug: template.slug, category: template.category,
      visibility: template.visibility,
      currentPublished: template.currentPublished, versions,
      ...(own || staff ? { ownerId: template.ownerId } : {}),
    };
  }
  listTemplates(actor, { category, siteType } = {}) {
    this.#actor(actor);
    if (category !== undefined && !CATEGORY_CODES.includes(category))
      fail("VALIDATION", `category must be one of: ${CATEGORY_CODES.join(", ")}`);
    if (siteType !== undefined && !SITE_TYPES.includes(siteType))
      fail("VALIDATION", `siteType must be one of: ${SITE_TYPES.join(", ")}`);
    const out = [];
    for (const template of this.templates.values()) {
      const own = template.ownerTenantId === actor.tenantId;
      const staff = actor.role === "reviewer" || actor.role === "super_admin";
      const hasPublished = [...template.versions.values()].some((v) => v.status === "published");
      if (!(own || staff || (template.visibility === "public" && hasPublished))) continue;
      if (category && template.category !== category) continue;
      const view = this.#view(actor, template);
      if (siteType && !view.versions.some((v) => v.siteTypes.includes(siteType))) continue;
      out.push(view);
    }
    out.sort((a, b) => a.slug.localeCompare(b.slug));
    return { templates: out, total: out.length };
  }
  getTemplate(actor, slug) {
    this.#actor(actor);
    const template = this.#template(slug);
    this.#visible(actor, template);
    return this.#view(actor, template);
  }

  // পূর্বরূপ স্ন্যাপশট: ভাড়াটে ও সাইটে বাঁধা গভীর অনুলিপি; আসল
  // বরাদ্দে কোনো বদল নয়, ফেরত দেওয়া অনুলিপি বদলালে ভিতরেরটা বদলায় না।
  previewTemplate(actor, siteId, body = {}) {
    this.#role(actor, "site_owner"); this.#rejectBodyActor(body); this.#writes();
    const site = this.#site(actor, siteId);
    if (!isText(body.slug, 1, 60)) fail("VALIDATION", "slug is required");
    const template = this.#template(body.slug);
    this.#visible(actor, template);
    const rec = this.#publishedVersion(template, body.version);
    const compat = checkCompatibility(rec.manifest, site);
    if (!compat.ok) fail("INCOMPATIBLE", compat.reasons.join("; "), 409, { reasons: compat.reasons });
    const settings = resolveSettings(rec.manifest.settingsSchema ?? [], body.settings ?? {});
    const mine = [...this.previews.values()]
      .filter((p) => p.tenantId === actor.tenantId && p.siteId === siteId).length;
    if (mine >= this.maxPreviewsPerSite) fail("LIMIT_REACHED", "preview limit reached for this site", 409);
    const preview = {
      id: this.idGen(), tenantId: actor.tenantId, siteId, actorId: actor.actorId,
      slug: template.slug, version: rec.version, category: template.category,
      settings, siteNameBn: site.nameBn, siteNameEn: site.nameEn,
      contentFingerprint: site.contentFingerprint,
      snapshot: {
        pages: structuredClone(rec.manifest.pages),
        layout: structuredClone(rec.manifest.layout),
        tokens: structuredClone(rec.manifest.tokens ?? {}),
        contrastPairs: structuredClone(rec.manifest.contrastPairs),
      },
      entitlementState: this.#entitlementState(rec.manifest),
      live: false, createdAt: this.now(),
    };
    this.previews.set(preview.id, preview);
    this.#log(actor, "template.previewed", { siteId, slug: template.slug, version: rec.version });
    return this.#previewView(preview);
  }
  #previewView(p) {
    const { tenantId, actorId, ...rest } = p;
    return structuredClone(rest);
  }
  getPreview(actor, siteId, previewId) {
    this.#role(actor, "site_owner", "super_admin");
    const p = this.previews.get(previewId);
    if (!p || p.siteId !== siteId
      || (actor.role !== "super_admin" && p.tenantId !== actor.tenantId))
      fail("NOT_FOUND", "preview not found", 404);
    return this.#previewView(p);
  }

  async applyTemplate(actor, siteId, body = {}) {
    this.#role(actor, "site_owner"); this.#rejectBodyActor(body); this.#writes();
    const site = this.#site(actor, siteId);
    if (!isText(body.slug, 1, 60)) fail("VALIDATION", "slug is required");
    if (body.idempotencyKey !== undefined && !isText(body.idempotencyKey, 1, 120))
      fail("VALIDATION", "idempotencyKey must be 1-120 chars");
    const template = this.#template(body.slug);
    this.#visible(actor, template);
    const rec = this.#publishedVersion(template, body.version);
    const compat = checkCompatibility(rec.manifest, site);
    if (!compat.ok) fail("INCOMPATIBLE", compat.reasons.join("; "), 409, { reasons: compat.reasons });
    const settings = resolveSettings(rec.manifest.settingsSchema ?? [], body.settings ?? {});
    const priceMinor = rec.manifest.priceMinor ?? 0;
    if (priceMinor > 0) {
      if (!this.entitlementVerifier)
        fail("ENTITLEMENT_UNBOUND",
          "paid-template entitlement checking is not connected; entitlement pending, nothing applied",
          503, { entitlementState: "pending", slug: template.slug, priceMinor });
      const verdict = await this.entitlementVerifier({
        tenantId: actor.tenantId, siteId, slug: template.slug,
        version: rec.version, priceMinor, currency: rec.manifest.currency,
      });
      if (!verdict || verdict.entitled !== true || verdict.slug !== template.slug
        || verdict.priceMinor !== priceMinor || verdict.currency !== rec.manifest.currency)
        fail("ENTITLEMENT_DENIED", "entitlement was not verified for this exact template and price", 403);
    }
    const payloadHash = JSON.stringify({ slug: template.slug, version: rec.version, settings });
    if (body.idempotencyKey) {
      const prior = this.idempotency.get(`${actor.tenantId}:${siteId}:${body.idempotencyKey}`);
      if (prior) {
        if (prior.hash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", "same idempotency key with different details", 409);
        return structuredClone(prior.result);
      }
    }
    const key = `${actor.tenantId}:${siteId}`;
    const current = this.assignments.get(key) ?? null;
    if (current && current.slug === template.slug && current.version === rec.version
      && JSON.stringify(current.settings) === JSON.stringify(settings)
      && !current.fallbackRequired) {
      const result = { ...this.#assignmentView(site, current), alreadyApplied: true };
      if (body.idempotencyKey)
        this.idempotency.set(`${actor.tenantId}:${siteId}:${body.idempotencyKey}`,
          { hash: payloadHash, result: structuredClone(result) });
      return result;
    }
    // সব যাচাই শেষ — এখন একবারে বদল; মাঝপথে অর্ধেক অবস্থা নেই।
    const next = {
      tenantId: actor.tenantId, siteId, slug: template.slug, version: rec.version,
      category: template.category, settings, fallbackRequired: false,
      previous: current
        ? { slug: current.slug, version: current.version, settings: structuredClone(current.settings) }
        : null,
      appliedBy: actor.actorId, appliedAt: this.now(),
    };
    this.assignments.set(key, next);
    this.#log(actor, "template.applied", { siteId, slug: template.slug, version: rec.version });
    const result = { ...this.#assignmentView(site, next), alreadyApplied: false };
    if (body.idempotencyKey)
      this.idempotency.set(`${actor.tenantId}:${siteId}:${body.idempotencyKey}`,
        { hash: payloadHash, result: structuredClone(result) });
    return result;
  }
  #assignmentView(site, a) {
    if (!a) return {
      siteId: site.id, slug: null, version: null, category: null, settings: {},
      previous: null, fallbackRequired: false, live: false,
      materialization: "none", contentFingerprint: site.contentFingerprint,
    };
    return {
      siteId: site.id, slug: a.slug, version: a.version, category: a.category,
      settings: structuredClone(a.settings),
      previous: structuredClone(a.previous),
      fallbackRequired: a.fallbackRequired,
      // বরাদ্দ-রেকর্ড পর্যন্তই প্রমাণিত; পৃষ্ঠা বসানোর পোর্ট অযুক্ত।
      live: false, materialization: "pending_unbound",
      contentFingerprint: site.contentFingerprint,
    };
  }
  getSiteTemplate(actor, siteId) {
    this.#role(actor, "site_owner", "super_admin");
    const site = actor.role === "super_admin"
      ? [...this.sites.values()].find((s) => s.id === siteId)
      : this.#site(actor, siteId);
    if (!site) fail("NOT_FOUND", "site not found", 404);
    return this.#assignmentView(site, this.assignments.get(`${site.tenantId}:${siteId}`) ?? null);
  }
  rollbackTemplate(actor, siteId) {
    this.#role(actor, "site_owner");
    const site = this.#site(actor, siteId);
    const key = `${actor.tenantId}:${siteId}`;
    const current = this.assignments.get(key);
    if (!current || !current.previous) fail("NO_PREVIOUS_TEMPLATE", "there is no previous template", 409);
    const prevTemplate = this.#template(current.previous.slug);
    this.#visible(actor, prevTemplate);
    const rec = this.#publishedVersion(prevTemplate, current.previous.version);
    const settings = resolveSettings(rec.manifest.settingsSchema ?? [], current.previous.settings);
    const next = {
      tenantId: actor.tenantId, siteId, slug: prevTemplate.slug, version: rec.version,
      category: prevTemplate.category, settings, fallbackRequired: false,
      previous: { slug: current.slug, version: current.version, settings: structuredClone(current.settings) },
      appliedBy: actor.actorId, appliedAt: this.now(),
    };
    this.assignments.set(key, next);
    this.#log(actor, "template.rolled_back", { siteId, slug: next.slug, version: next.version });
    return this.#assignmentView(site, next);
  }
  revertToDefault(actor, siteId) {
    this.#role(actor, "site_owner");
    const site = this.#site(actor, siteId);
    const had = this.assignments.delete(`${actor.tenantId}:${siteId}`);
    this.#log(actor, "template.reverted_to_default", { siteId, hadTemplate: had });
    return { ...this.#assignmentView(site, null), hadTemplate: had };
  }

  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { entries: structuredClone(this.audit), total: this.audit.length, auditChain: false };
  }
  myAudit(actor) {
    this.#actor(actor);
    const entries = this.audit.filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries), total: entries.length, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    let published = 0, submitted = 0, yanked = 0, copyHolds = 0;
    for (const t of this.templates.values())
      for (const v of t.versions.values()) {
        if (v.status === "published") published++;
        if (v.status === "submitted") submitted++;
        if (v.status === "yanked") yanked++;
        if (v.copyHoldOf && v.status === "submitted") copyHolds++;
      }
    return {
      templates: this.templates.size, publishedVersions: published,
      awaitingReview: submitted, yankedVersions: yanked, copyHolds,
      sites: this.sites.size, assignments: this.assignments.size,
      previews: this.previews.size,
      entitlementPort: this.entitlementVerifier ? "bound" : "unbound_pending",
      materializationPort: "unbound_pending", auditChain: false,
      customers: 0, revenueMinor: 0, pilotSites: 0,
    };
  }
}
