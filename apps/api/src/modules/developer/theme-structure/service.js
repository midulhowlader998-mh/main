// ধাপ ৫৫২–৫৫৫ থিম কাঠামো মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও মালিকানার নিয়মই চুক্তি।
// অবস্থা: submitted -> approved|rejected -> published -> yanked।
// প্রয়োগ পারমাণবিক: সব যাচাই শেষে একবারে বদল; ব্যর্থতায় আগের থিম অক্ষত।
// থিম বিষয়বস্তু ছোঁয় না — সাইটের contentFingerprint প্রয়োগ/প্রত্যাহারে বদলায় না।
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import {
  SITE_TYPES, validateThemeManifest, themeFingerprint,
  checkCompatibility, resolveSettings, compareVersion, parseVersion,
} from "./manifest.js";

export const ROLES = Object.freeze(["site_owner", "theme_developer", "reviewer", "super_admin"]);
const BODY_ACTOR_FIELDS = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "ownerId",
  "owner_id", "status", "approved", "reviewerId", "entitlement",
];
const isText = (v, min, max) => typeof v === "string" && v.trim().length >= min && v.length <= max;

export class ThemeStructureService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = () => randomUUID(),
    writesEnabled = true,
    entitlementVerifier = null, // মূল্যসহ থিমের অধিকার-যাচাই পোর্ট; অযুক্ত = সৎ ব্যর্থতা
    maxThemesPerDeveloper = 50,
    maxPreviewsPerSite = 20,
  } = {}) {
    this.now = now; this.idGen = idGen; this.writesEnabled = writesEnabled;
    this.entitlementVerifier = entitlementVerifier;
    this.maxThemesPerDeveloper = maxThemesPerDeveloper;
    this.maxPreviewsPerSite = maxPreviewsPerSite;
    this.sites = new Map();        // `${tenantId}:${siteId}` -> site
    this.themes = new Map();       // slug -> theme
    this.installations = new Map();// `${tenantId}:${siteId}` -> installation
    this.previews = new Map();     // previewId -> preview (ভাড়াটে-বাঁধা)
    this.idempotency = new Map();  // `${tenantId}:${siteId}:${key}` -> {hash, result}
    this.audit = [];
    this.seq = 0;
  }

  // ---- পরিচয় ও সীমানা: ভাড়াটে/অভিনেতা/ভূমিকা শুধু হোস্ট অধিবেশন থেকে ----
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
    if (!this.writesEnabled) fail("MODULE_DISABLED", "new theme writes are disabled", 503);
  }
  #log(actor, action, detail) {
    this.audit.push({
      seq: ++this.seq, at: this.now(), tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail,
    });
  }
  #site(actor, siteId) {
    const site = this.sites.get(`${actor.tenantId}:${siteId}`);
    // অন্য ভাড়াটের সাইট = নেই বলেই উত্তর, অস্তিত্ব ফাঁস নয়।
    if (!site) fail("NOT_FOUND", "site not found", 404);
    return site;
  }
  #theme(slug) {
    const t = this.themes.get(slug);
    if (!t) fail("NOT_FOUND", "theme not found", 404);
    return t;
  }
  /** কে কোন থিম দেখতে পারে: প্রকাশিত সবার (private হলে শুধু মালিক-ভাড়াটে),
   *  অপ্রকাশিত শুধু মালিক, পর্যালোচক ও সুপার-অ্যাডমিন। বাকিদের কাছে NOT_FOUND। */
  #visible(actor, theme) {
    const own = theme.ownerTenantId === actor.tenantId;
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const publishedPublic = theme.visibility === "public"
      && [...theme.versions.values()].some((v) => v.status === "published");
    // যার সাইটে থিমটি চলছে (প্রত্যাহারের পরও) তিনি অবস্থা জানতে পারবেন।
    const installedHere = [...this.installations.values()]
      .some((i) => i.tenantId === actor.tenantId && i.slug === theme.slug);
    if (own || staff || publishedPublic || installedHere) return true;
    fail("NOT_FOUND", "theme not found", 404);
  }
  #version(theme, version) {
    const v = theme.versions.get(version);
    if (!v) fail("NOT_FOUND", `no version ${version}`, 404);
    return v;
  }
  #publishedVersion(theme, version) {
    const v = version ? this.#version(theme, version)
      : theme.currentPublished ? theme.versions.get(theme.currentPublished) : null;
    if (!v) {
      if ([...theme.versions.values()].some((x) => x.status === "yanked"))
        fail("THEME_YANKED", "this theme has been withdrawn", 409);
      fail("NOT_PUBLISHED", "theme has no published version", 409);
    }
    if (v.status === "yanked") fail("THEME_YANKED", "this theme version has been withdrawn", 409);
    if (v.status !== "published")
      fail("NOT_PUBLISHED", "only a reviewed, approved and published theme can be used", 409);
    return v;
  }

  // ---- সাইট নিবন্ধন (হোস্টের সাইট-রেজিস্ট্রির রেফারেন্স রূপ) ----
  registerSite(actor, body = {}) {
    this.#role(actor, "site_owner"); this.#rejectBodyActor(body); this.#writes();
    if (!isText(body.id, 1, 80)) fail("VALIDATION", "site id is required");
    if (!SITE_TYPES.includes(body.siteType)) fail("VALIDATION", `siteType must be one of: ${SITE_TYPES.join(", ")}`);
    if (!parseVersion(body.platformVersion)) fail("VALIDATION", "platformVersion must be x.y.z");
    if (!isText(body.nameBn, 1, 160) && !isText(body.nameEn, 1, 160))
      fail("VALIDATION", "site nameBn or nameEn is required");
    if (!isText(body.contentFingerprint, 1, 200))
      fail("VALIDATION", "contentFingerprint is required so theme changes can prove content is untouched");
    const key = `${actor.tenantId}:${body.id}`;
    if (this.sites.has(key)) fail("VALIDATION", "site already registered for this tenant", 409);
    const site = {
      id: body.id, tenantId: actor.tenantId, ownerId: actor.actorId,
      siteType: body.siteType, platformVersion: body.platformVersion,
      nameBn: body.nameBn ?? null, nameEn: body.nameEn ?? null,
      contentFingerprint: body.contentFingerprint,
    };
    this.sites.set(key, site);
    this.#log(actor, "site.registered", { siteId: site.id });
    return { ...site };
  }

  // ---- থিম জমা ও সংস্করণ (ডেভেলপার) ----
  #addVersion(actor, theme, manifest) {
    if (theme.versions.has(manifest.version))
      fail("VERSION_IMMUTABLE", `version already exists: ${manifest.version}`, 409);
    for (const existing of theme.versions.keys())
      if (compareVersion(manifest.version, existing) <= 0)
        fail("VERSION_NOT_NEWER", `version ${manifest.version} must exceed ${existing}`, 409);
    const fingerprint = themeFingerprint(manifest);
    // অন্য ডেভেলপারের হুবহু কাঠামো-মিল = নকল-সন্দেহ; প্রমাণ নয়, পর্যালোচনা-বাধা।
    let copySuspectOf = null;
    for (const other of this.themes.values()) {
      if (other.slug === theme.slug || other.ownerId === actor.actorId) continue;
      for (const v of other.versions.values())
        if (v.fingerprint === fingerprint) copySuspectOf = other.slug;
    }
    theme.versions.set(manifest.version, {
      version: manifest.version, manifest: structuredClone(manifest),
      fingerprint, status: "submitted", submittedAt: this.now(),
      review: null, copySuspectOf,
    });
    return fingerprint;
  }
  #validateManifestOrFail(manifest) {
    const v = validateThemeManifest(manifest);
    if (v.ok) return;
    if (v.errors.some((e) => e.includes("originalWorkAttestation") || e.includes("sourceDeclaration")))
      fail("ORIGINALITY_REQUIRED", v.errors.join("; "), 422, { errors: v.errors });
    if (v.errors.some((e) => e.includes("not allowed") || e.includes("dangerous")))
      fail("DECLARATIVE_ONLY", v.errors.join("; "), 422, { errors: v.errors });
    fail("INVALID_MANIFEST", v.errors.join("; "), 422, { errors: v.errors });
  }
  submitTheme(actor, manifest = {}) {
    this.#role(actor, "theme_developer"); this.#rejectBodyActor(manifest); this.#writes();
    this.#validateManifestOrFail(manifest);
    if (this.themes.has(manifest.slug))
      fail("DUPLICATE_SLUG", `slug taken: ${manifest.slug}`, 409);
    const mine = [...this.themes.values()].filter((t) => t.ownerId === actor.actorId).length;
    if (mine >= this.maxThemesPerDeveloper) fail("LIMIT_REACHED", "theme limit reached", 409);
    const theme = {
      slug: manifest.slug, ownerId: actor.actorId, ownerTenantId: actor.tenantId,
      visibility: manifest.visibility ?? "public",
      currentPublished: null, versions: new Map(),
    };
    this.themes.set(theme.slug, theme);
    try { this.#addVersion(actor, theme, manifest); }
    catch (e) { this.themes.delete(theme.slug); throw e; }
    const rec = theme.versions.get(manifest.version);
    this.#log(actor, "theme.submitted", {
      slug: theme.slug, version: manifest.version, copySuspect: Boolean(rec.copySuspectOf),
    });
    return this.#themeView(actor, theme);
  }
  submitVersion(actor, slug, manifest = {}) {
    this.#role(actor, "theme_developer"); this.#rejectBodyActor(manifest); this.#writes();
    const theme = this.#theme(slug);
    if (theme.ownerId !== actor.actorId || theme.ownerTenantId !== actor.tenantId)
      fail("NOT_FOUND", "theme not found", 404);
    this.#validateManifestOrFail(manifest);
    if (manifest.slug !== slug) fail("INVALID_MANIFEST", "slug must match the theme", 422);
    if ((manifest.visibility ?? "public") !== theme.visibility)
      fail("INVALID_MANIFEST", "visibility cannot change between versions", 422);
    this.#addVersion(actor, theme, manifest);
    this.#log(actor, "theme.version_submitted", { slug, version: manifest.version });
    return this.#themeView(actor, theme);
  }

  // ---- পর্যালোচনা-গেট: নিজের থিম নিজে নয়, প্রত্যাখ্যানে কারণ বাধ্যতামূলক ----
  reviewTheme(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBodyActor(body);
    const theme = this.#theme(slug);
    if (theme.ownerId === actor.actorId) fail("SELF_REVIEW", "owner cannot review own theme", 403);
    const rec = this.#version(theme, version);
    if (rec.status !== "submitted")
      fail("INVALID_STATE", `cannot review from status ${rec.status}`, 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION", "decision must be approved or rejected");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED", "rejection requires a reason");
    if (body.decision === "approved" && rec.copySuspectOf) {
      const cleared = body.copyReview?.cleared === true && isText(body.copyReview?.reason, 3, 500);
      if (!cleared)
        fail("COPY_REVIEW_REQUIRED",
          `structure matches ${rec.copySuspectOf}; a reviewer must clear copy review with a reason`, 409);
    }
    rec.status = body.decision;
    rec.review = {
      reviewerId: actor.actorId, decision: body.decision,
      reason: body.reason ?? null,
      copyReview: rec.copySuspectOf
        ? { cleared: body.copyReview?.cleared === true, reason: body.copyReview?.reason ?? null }
        : null,
      at: this.now(),
    };
    this.#log(actor, `theme.${body.decision}`, { slug, version });
    return this.#themeView(actor, theme);
  }
  publishTheme(actor, slug, version) {
    this.#role(actor, "theme_developer"); this.#writes();
    const theme = this.#theme(slug);
    if (theme.ownerId !== actor.actorId || theme.ownerTenantId !== actor.tenantId)
      fail("NOT_FOUND", "theme not found", 404);
    const rec = this.#version(theme, version);
    if (rec.status !== "approved")
      fail("INVALID_STATE", `only approved versions publish (now ${rec.status})`, 409);
    rec.status = "published"; theme.currentPublished = version;
    this.#log(actor, "theme.published", { slug, version });
    return this.#themeView(actor, theme);
  }
  yankTheme(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBodyActor(body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "withdrawal requires a reason");
    const theme = this.#theme(slug);
    const rec = this.#version(theme, version);
    if (rec.status !== "published")
      fail("INVALID_STATE", `only published versions can be withdrawn (now ${rec.status})`, 409);
    rec.status = "yanked"; rec.yankReason = body.reason;
    if (theme.currentPublished === version) {
      const rest = [...theme.versions.values()].filter((v) => v.status === "published");
      theme.currentPublished = rest.length ? rest[rest.length - 1].version : null;
    }
    // যেসব সাইটে চলছিল তারা চিহ্নিত থাকে; বিষয়বস্তু ছোঁয়া হয় না, মূল রূপের পথ খোলা।
    let affected = 0;
    for (const inst of this.installations.values())
      if (inst.slug === slug && inst.version === version) { inst.fallbackRequired = true; affected++; }
    this.#log(actor, "theme.yanked", { slug, version, affectedInstallations: affected });
    return { ...this.#themeView(actor, theme), affectedInstallations: affected };
  }

  // ---- গ্যালারি ও বিবরণ ----
  #themeView(actor, theme) {
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const own = theme.ownerTenantId === actor.tenantId;
    const versions = [...theme.versions.values()]
      .filter((v) => own || staff || v.status === "published")
      .map((v) => ({
        version: v.version, status: v.status,
        nameBn: v.manifest.nameBn ?? null, nameEn: v.manifest.nameEn ?? null,
        license: v.manifest.license,
        minPlatformVersion: v.manifest.minPlatformVersion,
        maxPlatformVersion: v.manifest.maxPlatformVersion ?? null,
        supportedSiteTypes: [...v.manifest.supportedSiteTypes],
        layouts: structuredClone(v.manifest.layouts),
        components: structuredClone(v.manifest.components),
        templates: structuredClone(v.manifest.templates),
        tokens: structuredClone(v.manifest.tokens ?? {}),
        settingsSchema: structuredClone(v.manifest.settingsSchema ?? []),
        priceMinor: v.manifest.priceMinor ?? 0,
        currency: v.manifest.currency ?? null,
        screenshotAltBn: v.manifest.screenshotAltBn ?? null,
        screenshotAltEn: v.manifest.screenshotAltEn ?? null,
        // নকল-সন্দেহ ও পর্যালোচনার ভিতরের তথ্য শুধু মালিক ও কর্মীদের কাছে।
        ...(own || staff ? {
          copySuspectOf: v.copySuspectOf, review: structuredClone(v.review),
          fingerprint: v.fingerprint,
        } : {}),
      }));
    return {
      slug: theme.slug, visibility: theme.visibility,
      currentPublished: theme.currentPublished, versions,
      ...(own || staff ? { ownerId: theme.ownerId } : {}),
    };
  }
  listThemes(actor, { siteType } = {}) {
    this.#actor(actor);
    const out = [];
    for (const theme of this.themes.values()) {
      const own = theme.ownerTenantId === actor.tenantId;
      const staff = actor.role === "reviewer" || actor.role === "super_admin";
      const hasPublished = [...theme.versions.values()].some((v) => v.status === "published");
      const inGallery = own || staff || (theme.visibility === "public" && hasPublished);
      if (!inGallery) continue;
      const view = this.#themeView(actor, theme);
      if (siteType && !view.versions.some((v) => v.supportedSiteTypes.includes(siteType))) continue;
      out.push(view);
    }
    out.sort((a, b) => a.slug.localeCompare(b.slug));
    return { themes: out, total: out.length };
  }
  getTheme(actor, slug) {
    this.#actor(actor);
    const theme = this.#theme(slug);
    this.#visible(actor, theme);
    return this.#themeView(actor, theme);
  }

  // ---- পূর্বরূপ: আলাদা, ভাড়াটে-বাঁধা, আসল সাইটে কোনো বদল নয় ----
  previewTheme(actor, siteId, body = {}) {
    this.#role(actor, "site_owner"); this.#rejectBodyActor(body); this.#writes();
    const site = this.#site(actor, siteId);
    if (!isText(body.slug, 1, 60)) fail("VALIDATION", "slug is required");
    const theme = this.#theme(body.slug);
    this.#visible(actor, theme);
    const rec = this.#publishedVersion(theme, body.version);
    const compat = checkCompatibility(rec.manifest, site);
    if (!compat.ok) fail("INCOMPATIBLE", compat.reasons.join("; "), 409, { reasons: compat.reasons });
    const settings = resolveSettings(rec.manifest.settingsSchema ?? [], body.settings ?? {});
    const mine = [...this.previews.values()]
      .filter((p) => p.tenantId === actor.tenantId && p.siteId === siteId).length;
    if (mine >= this.maxPreviewsPerSite) fail("LIMIT_REACHED", "preview limit reached for this site", 409);
    const preview = {
      id: this.idGen(), tenantId: actor.tenantId, siteId, actorId: actor.actorId,
      slug: theme.slug, version: rec.version, settings,
      siteNameBn: site.nameBn, siteNameEn: site.nameEn,
      contentFingerprint: site.contentFingerprint,
      tokens: structuredClone(rec.manifest.tokens ?? {}),
      layouts: structuredClone(rec.manifest.layouts),
      createdAt: this.now(),
    };
    this.previews.set(preview.id, preview);
    this.#log(actor, "theme.previewed", { siteId, slug: theme.slug, version: rec.version });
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

  // ---- প্রয়োগ: পারমাণবিক, পুনরাবৃত্তি-নিরাপদ, বিষয়বস্তু অক্ষত ----
  async applyTheme(actor, siteId, body = {}) {
    this.#role(actor, "site_owner"); this.#rejectBodyActor(body); this.#writes();
    const site = this.#site(actor, siteId);
    if (!isText(body.slug, 1, 60)) fail("VALIDATION", "slug is required");
    if (body.idempotencyKey !== undefined && !isText(body.idempotencyKey, 1, 120))
      fail("VALIDATION", "idempotencyKey must be 1-120 chars");
    const theme = this.#theme(body.slug);
    this.#visible(actor, theme);
    const rec = this.#publishedVersion(theme, body.version);
    const compat = checkCompatibility(rec.manifest, site);
    if (!compat.ok) fail("INCOMPATIBLE", compat.reasons.join("; "), 409, { reasons: compat.reasons });
    const settings = resolveSettings(rec.manifest.settingsSchema ?? [], body.settings ?? {});
    const priceMinor = rec.manifest.priceMinor ?? 0;
    if (priceMinor > 0) {
      if (!this.entitlementVerifier)
        fail("ENTITLEMENT_UNBOUND", "paid-theme entitlement checking is not connected", 503);
      const verdict = await this.entitlementVerifier({
        tenantId: actor.tenantId, siteId, slug: theme.slug,
        version: rec.version, priceMinor, currency: rec.manifest.currency,
      });
      if (!verdict || verdict.entitled !== true || verdict.slug !== theme.slug
        || verdict.priceMinor !== priceMinor || verdict.currency !== rec.manifest.currency)
        fail("ENTITLEMENT_DENIED", "entitlement was not verified for this exact theme and price", 403);
    }
    const payloadHash = JSON.stringify({ slug: theme.slug, version: rec.version, settings });
    if (body.idempotencyKey) {
      const prior = this.idempotency.get(`${actor.tenantId}:${siteId}:${body.idempotencyKey}`);
      if (prior) {
        if (prior.hash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", "same idempotency key with different details", 409);
        return structuredClone(prior.result);
      }
    }
    const key = `${actor.tenantId}:${siteId}`;
    const current = this.installations.get(key) ?? null;
    if (current && current.slug === theme.slug && current.version === rec.version
      && JSON.stringify(current.settings) === JSON.stringify(settings)
      && !current.fallbackRequired) {
      const result = { ...this.#installationView(site, current), alreadyApplied: true };
      if (body.idempotencyKey)
        this.idempotency.set(`${actor.tenantId}:${siteId}:${body.idempotencyKey}`,
          { hash: payloadHash, result: structuredClone(result) });
      return result;
    }
    // সব যাচাই শেষ — এখন একবারে বদল; মাঝপথে অর্ধেক অবস্থা নেই।
    const next = {
      tenantId: actor.tenantId, siteId, slug: theme.slug, version: rec.version,
      settings, fallbackRequired: false,
      previous: current
        ? { slug: current.slug, version: current.version, settings: structuredClone(current.settings) }
        : null,
      appliedBy: actor.actorId, appliedAt: this.now(),
    };
    this.installations.set(key, next);
    this.#log(actor, "theme.applied", { siteId, slug: theme.slug, version: rec.version });
    const result = { ...this.#installationView(site, next), alreadyApplied: false };
    if (body.idempotencyKey)
      this.idempotency.set(`${actor.tenantId}:${siteId}:${body.idempotencyKey}`,
        { hash: payloadHash, result: structuredClone(result) });
    return result;
  }
  #installationView(site, inst) {
    if (!inst) return {
      siteId: site.id, slug: null, version: null, settings: {},
      previous: null, fallbackRequired: false,
      contentFingerprint: site.contentFingerprint,
    };
    return {
      siteId: site.id, slug: inst.slug, version: inst.version,
      settings: structuredClone(inst.settings),
      previous: structuredClone(inst.previous),
      fallbackRequired: inst.fallbackRequired,
      contentFingerprint: site.contentFingerprint,
    };
  }
  getSiteTheme(actor, siteId) {
    this.#role(actor, "site_owner", "super_admin");
    const site = actor.role === "super_admin"
      ? [...this.sites.values()].find((s) => s.id === siteId)
      : this.#site(actor, siteId);
    if (!site) fail("NOT_FOUND", "site not found", 404);
    const inst = this.installations.get(`${site.tenantId}:${siteId}`) ?? null;
    return this.#installationView(site, inst);
  }
  updateSettings(actor, siteId, body = {}) {
    this.#role(actor, "site_owner"); this.#rejectBodyActor(body); this.#writes();
    const site = this.#site(actor, siteId);
    const inst = this.installations.get(`${actor.tenantId}:${siteId}`);
    if (!inst) fail("INVALID_STATE", "no theme is applied to this site", 409);
    if (inst.fallbackRequired) fail("THEME_YANKED", "applied theme was withdrawn; return to default first", 409);
    const theme = this.#theme(inst.slug);
    const rec = this.#version(theme, inst.version);
    if (!body.settings || typeof body.settings !== "object" || Array.isArray(body.settings))
      fail("INVALID_SETTINGS", "settings object is required");
    const merged = resolveSettings(
      rec.manifest.settingsSchema ?? [], { ...inst.settings, ...body.settings });
    inst.settings = merged;
    this.#log(actor, "theme.settings_updated", { siteId, slug: inst.slug });
    return this.#installationView(site, inst);
  }
  rollbackTheme(actor, siteId) {
    this.#role(actor, "site_owner");
    const site = this.#site(actor, siteId);
    const key = `${actor.tenantId}:${siteId}`;
    const inst = this.installations.get(key);
    if (!inst || !inst.previous) fail("NO_PREVIOUS_THEME", "there is no previous theme", 409);
    const prevTheme = this.#theme(inst.previous.slug);
    this.#visible(actor, prevTheme);
    const rec = this.#publishedVersion(prevTheme, inst.previous.version); // প্রত্যাহৃত হলে সৎ ব্যর্থতা
    const settings = resolveSettings(rec.manifest.settingsSchema ?? [], inst.previous.settings);
    const next = {
      tenantId: actor.tenantId, siteId, slug: prevTheme.slug, version: rec.version,
      settings, fallbackRequired: false,
      previous: { slug: inst.slug, version: inst.version, settings: structuredClone(inst.settings) },
      appliedBy: actor.actorId, appliedAt: this.now(),
    };
    this.installations.set(key, next);
    this.#log(actor, "theme.rolled_back", { siteId, slug: next.slug, version: next.version });
    return this.#installationView(site, next);
  }
  revertToDefault(actor, siteId) {
    this.#role(actor, "site_owner");
    const site = this.#site(actor, siteId);
    const key = `${actor.tenantId}:${siteId}`;
    const had = this.installations.delete(key);
    this.#log(actor, "theme.reverted_to_default", { siteId, hadTheme: had });
    return { ...this.#installationView(site, null), hadTheme: had };
  }

  // ---- অডিট ও গণনা: আসল সংখ্যাই, বাড়ানো নয় ----
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { entries: structuredClone(this.audit), total: this.audit.length };
  }
  myAudit(actor) {
    this.#actor(actor);
    const entries = this.audit.filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries), total: entries.length };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    let published = 0, submitted = 0, yanked = 0;
    for (const t of this.themes.values())
      for (const v of t.versions.values()) {
        if (v.status === "published") published++;
        if (v.status === "submitted") submitted++;
        if (v.status === "yanked") yanked++;
      }
    return {
      themes: this.themes.size, publishedVersions: published,
      awaitingReview: submitted, yankedVersions: yanked,
      sites: this.sites.size, installations: this.installations.size,
      previews: this.previews.size,
      customers: 0, revenueMinor: 0, pilotSites: 0,
    };
  }
}
