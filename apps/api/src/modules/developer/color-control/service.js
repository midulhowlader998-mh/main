// ধাপ ৭০৭–৭১০ রং নিয়ন্ত্রণ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও মালিকানার
// নিয়মই চুক্তি। অবস্থা: draft -> submitted -> approved|rejected ->
// published -> yanked; প্রত্যাখ্যাত সম্পাদনায় আবার draft। বৈপরীত্য
// ব্যর্থ হলে সংরক্ষণই হয় না (আগে পূর্বরূপে দেখে ঠিক করুন);
// রং-অন্ধ সতর্কতা থাকলে প্রকাশ ও ব্র্যান্ড-প্রয়োগে স্পষ্ট স্বীকার
// লাগে। প্রতিষ্ঠান শুধু ব্র্যান্ড উপসেট বদলায়। প্রয়োগ মানে
// বরাদ্দ-রেকর্ড; আসল পর্দায় রং বসানোর পোর্ট যুক্ত নয় বলে live
// সবসময় false ও materialization অপেক্ষমাণ ঘোষিত।
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import {
  MODES, TOKENS, BRAND_TOKENS, CONTRAST_PAIRS, CHART_TOKENS, CHART_PATTERNS,
  validatePalette, contrastReport, colorblindWarnings, checkContrastPair,
  resolveBrandOverrides,
} from "./palette.js";

export const ROLES = Object.freeze(["member", "tenant_admin", "reviewer", "super_admin"]);
export const PALETTE_STATUSES = Object.freeze(
  ["draft", "submitted", "approved", "rejected", "published", "yanked"]);
const BODY_ACTOR_FIELDS = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "ownerId",
  "owner_id", "status", "approved", "reviewerId", "contrastPassed",
  "warningsAcknowledgedBy",
];
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

export class ColorControlService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = () => randomUUID(),
    writesEnabled = true,
    maxPalettesPerTenant = 50,
  } = {}) {
    this.now = now; this.idGen = idGen; this.writesEnabled = writesEnabled;
    this.maxPalettesPerTenant = maxPalettesPerTenant;
    this.palettes = new Map();
    this.brandAssignments = new Map();
    this.idempotency = new Map();
    this.audit = [];
    this.contrastLog = [];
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
    if (!this.writesEnabled) fail("MODULE_DISABLED", "new colour writes are disabled", 503);
  }
  #log(actor, action, detail) {
    this.audit.push({
      seq: ++this.seq, at: this.now(), tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail,
    });
  }
  #logContrast(actor, slug, report, warnings) {
    this.contrastLog.push({
      id: this.idGen(), at: this.now(), tenantId: actor.tenantId, slug,
      totalPairs: report.total, passedPairs: report.passed,
      failedPairs: report.failures.length, warningCount: warnings.length,
    });
  }
  #palette(slug) {
    const p = this.palettes.get(slug);
    if (!p) fail("NOT_FOUND", "palette not found", 404);
    return p;
  }
  #visible(actor, palette) {
    const own = palette.ownerTenantId === actor.tenantId;
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const publishedPublic = palette.visibility === "public" && palette.status === "published";
    const assignedHere = this.brandAssignments.get(actor.tenantId)?.slug === palette.slug;
    if (own || staff || publishedPublic || assignedHere) return true;
    fail("NOT_FOUND", "palette not found", 404);
  }
  #own(actor, slug) {
    const palette = this.#palette(slug);
    if (palette.ownerTenantId !== actor.tenantId)
      fail("NOT_FOUND", "palette not found", 404);
    return palette;
  }
  #validateOrFail(input) {
    const v = validatePalette(input);
    if (v.ok) return v;
    const contrastOnly = v.errors.every((e) => e.startsWith("contrast "));
    if (contrastOnly)
      fail("CONTRAST_FAILED", v.errors.join("; "), 422,
        { errors: v.errors, failures: v.contrast.failures, warnings: v.warnings });
    if (v.errors.some((e) => e.includes("#rgb")))
      fail("INVALID_COLOR", v.errors.join("; "), 422, { errors: v.errors });
    fail("INVALID_PALETTE", v.errors.join("; "), 422, { errors: v.errors });
  }
  #ackGate(warnings, acknowledged) {
    if (warnings.length > 0 && acknowledged !== true)
      fail("COLORBLIND_ACK_REQUIRED",
        `${warnings.length} colour-vision warning(s) must be acknowledged explicitly`,
        422, { warnings });
  }

  catalog(actor) {
    this.#actor(actor);
    return {
      modes: structuredClone(MODES), tokens: structuredClone(TOKENS),
      brandTokens: [...BRAND_TOKENS],
      contrastPairs: structuredClone(CONTRAST_PAIRS),
      chartPatterns: [...CHART_PATTERNS],
    };
  }

  /** একক জোড়া যাচাই: আসল অনুপাত, AA/AAA, বড় লেখায় ৩:১। */
  contrastCheck(actor, body = {}) {
    this.#actor(actor); this.#rejectBodyActor(body);
    const pairs = body.pairs;
    if (!Array.isArray(pairs) || pairs.length < 1 || pairs.length > 20)
      fail("VALIDATION", "pairs must contain 1-20 entries");
    const results = pairs.map((pair) => {
      if (!pair || typeof pair !== "object")
        fail("VALIDATION", "each pair needs foreground and background");
      for (const k of Object.keys(pair))
        if (!["foreground", "background", "largeText", "labelBn", "labelEn"].includes(k))
          fail("VALIDATION", `unknown pair field: ${k}`);
      return {
        ...checkContrastPair(pair.foreground, pair.background,
          { largeText: pair.largeText === true }),
        labelBn: isText(pair.labelBn, 1, 80) ? pair.labelBn : null,
        labelEn: isText(pair.labelEn, 1, 80) ? pair.labelEn : null,
      };
    });
    return { results, total: results.length,
      passed: results.filter((r) => r.pass).length };
  }

  /**
   * সংরক্ষণের আগের পূর্বরূপ: ব্যর্থ বৈপরীত্য ও সতর্কতাসহ হুবহু
   * ফল দেখায়, কিছুই লেখে না। ভুল রং-কোডে ক্ষেত্রভিত্তিক ত্রুটি।
   */
  previewDraft(actor, input = {}) {
    this.#role(actor, "tenant_admin"); this.#rejectBodyActor(input);
    const v = validatePalette({ slug: "preview-draft", nameEn: "Preview", ...input,
      ...(input.slug ? { slug: input.slug } : {}) });
    return this.#previewOf(v.normalized, v);
  }
  #previewOf(normalized, v) {
    return {
      slug: normalized.slug, nameBn: normalized.nameBn, nameEn: normalized.nameEn,
      modes: structuredClone(normalized.modes),
      statusIndicators: structuredClone(normalized.statusIndicators),
      chartSeries: CHART_TOKENS.map((token, i) => ({
        token, pattern: CHART_PATTERNS[i],
        labelBn: `শ্রেণি ${i + 1}`, labelEn: `Series ${i + 1}`,
      })),
      contrast: {
        total: v.contrast.total, passed: v.contrast.passed,
        failures: structuredClone(v.contrast.failures),
        pairs: structuredClone(v.contrast.pairs),
      },
      warnings: structuredClone(v.warnings),
      filledTokens: [...v.filledTokens],
      errors: [...v.errors], ok: v.ok, live: false,
    };
  }
  previewPalette(actor, slug) {
    this.#actor(actor);
    const palette = this.#palette(slug);
    this.#visible(actor, palette);
    const v = validatePalette({ ...palette.data });
    return { ...this.#previewOf(palette.data, v), status: palette.status };
  }

  createPalette(actor, input = {}) {
    this.#role(actor, "tenant_admin"); this.#rejectBodyActor(input); this.#writes();
    const v = this.#validateOrFail(input);
    if (this.palettes.has(v.normalized.slug))
      fail("DUPLICATE_SLUG", `slug taken: ${v.normalized.slug}`, 409);
    const mine = [...this.palettes.values()]
      .filter((p) => p.ownerTenantId === actor.tenantId).length;
    if (mine >= this.maxPalettesPerTenant) fail("LIMIT_REACHED", "palette limit reached", 409);
    const palette = {
      slug: v.normalized.slug, ownerId: actor.actorId,
      ownerTenantId: actor.tenantId, visibility: v.normalized.visibility,
      status: "draft", revision: 1, data: v.normalized,
      warnings: v.warnings, filledTokens: v.filledTokens,
      review: null, yankReason: null,
    };
    this.palettes.set(palette.slug, palette);
    this.#logContrast(actor, palette.slug, v.contrast, v.warnings);
    this.#log(actor, "palette.created",
      { slug: palette.slug, warningCount: v.warnings.length, filledCount: v.filledTokens.length });
    return this.#view(actor, palette);
  }

  updatePalette(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin"); this.#rejectBodyActor(body); this.#writes();
    const palette = this.#own(actor, slug);
    if (!["draft", "rejected"].includes(palette.status))
      fail("INVALID_STATE", `only draft or rejected palettes can be edited (now ${palette.status})`, 409);
    if (body.expectedRevision !== palette.revision)
      fail("REVISION_CONFLICT", "expectedRevision must match the current revision", 409);
    const { expectedRevision, ...input } = body;
    if (input.slug !== undefined && input.slug !== slug)
      fail("INVALID_PALETTE", "slug cannot change", 422);
    const v = this.#validateOrFail({ ...input, slug });
    if (v.normalized.visibility !== palette.visibility)
      fail("INVALID_PALETTE", "visibility cannot change after creation", 422);
    palette.data = v.normalized;
    palette.warnings = v.warnings;
    palette.filledTokens = v.filledTokens;
    palette.status = "draft";
    palette.review = null;
    palette.revision += 1;
    this.#logContrast(actor, slug, v.contrast, v.warnings);
    this.#log(actor, "palette.updated", { slug, revision: palette.revision });
    return this.#view(actor, palette);
  }

  submitPalette(actor, slug) {
    this.#role(actor, "tenant_admin"); this.#writes();
    const palette = this.#own(actor, slug);
    if (palette.status !== "draft")
      fail("INVALID_STATE", `only draft palettes can be submitted (now ${palette.status})`, 409);
    const v = this.#validateOrFail({ ...palette.data });
    palette.warnings = v.warnings;
    palette.status = "submitted";
    this.#logContrast(actor, slug, v.contrast, v.warnings);
    this.#log(actor, "palette.submitted", { slug, warningCount: v.warnings.length });
    return this.#view(actor, palette);
  }

  reviewPalette(actor, slug, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBodyActor(body);
    const palette = this.#palette(slug);
    if (palette.ownerId === actor.actorId)
      fail("SELF_REVIEW", "owner cannot review own palette", 403);
    if (palette.status !== "submitted")
      fail("INVALID_STATE", `cannot review from status ${palette.status}`, 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION", "decision must be approved or rejected");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED", "rejection requires a reason");
    palette.status = body.decision;
    palette.review = {
      reviewerId: actor.actorId, decision: body.decision,
      reason: body.reason ?? null, at: this.now(),
    };
    this.#log(actor, `palette.${body.decision}`, { slug });
    return this.#view(actor, palette);
  }

  publishPalette(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin"); this.#rejectBodyActor(body); this.#writes();
    const palette = this.#own(actor, slug);
    if (palette.status !== "approved")
      fail("INVALID_STATE", `only approved palettes publish (now ${palette.status})`, 409);
    // প্রকাশ-দরজায় আবার গোনা: সংরক্ষিত দাবিতে ভরসা নয়।
    const v = this.#validateOrFail({ ...palette.data });
    this.#ackGate(v.warnings, body.acknowledgeColorblindWarnings);
    palette.warnings = v.warnings;
    palette.status = "published";
    palette.colorblindAcknowledged = v.warnings.length > 0;
    this.#logContrast(actor, slug, v.contrast, v.warnings);
    this.#log(actor, "palette.published",
      { slug, warningCount: v.warnings.length, acknowledged: palette.colorblindAcknowledged });
    return this.#view(actor, palette);
  }

  yankPalette(actor, slug, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBodyActor(body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "withdrawal requires a reason");
    const palette = this.#palette(slug);
    if (palette.status !== "published")
      fail("INVALID_STATE", `only published palettes can be withdrawn (now ${palette.status})`, 409);
    palette.status = "yanked";
    palette.yankReason = body.reason;
    let affected = 0;
    for (const a of this.brandAssignments.values())
      if (a.slug === slug) { a.fallbackRequired = true; affected++; }
    this.#log(actor, "palette.yanked", { slug, affectedAssignments: affected });
    return { ...this.#view(actor, palette), affectedAssignments: affected };
  }

  #view(actor, palette) {
    const own = palette.ownerTenantId === actor.tenantId;
    const staff = actor.role === "reviewer" || actor.role === "super_admin";
    const report = contrastReport(palette.data.modes);
    return {
      slug: palette.slug, visibility: palette.visibility, status: palette.status,
      revision: palette.revision,
      nameBn: palette.data.nameBn, nameEn: palette.data.nameEn,
      descriptionBn: palette.data.descriptionBn,
      descriptionEn: palette.data.descriptionEn,
      modes: structuredClone(palette.data.modes),
      statusIndicators: structuredClone(palette.data.statusIndicators),
      contrast: { total: report.total, passed: report.passed, failures: report.failures },
      warnings: structuredClone(palette.warnings),
      filledTokens: [...palette.filledTokens],
      ...(own || staff ? {
        ownerId: palette.ownerId, review: structuredClone(palette.review),
        yankReason: palette.yankReason,
      } : {}),
    };
  }
  listPalettes(actor, { status } = {}) {
    this.#actor(actor);
    if (status !== undefined && !PALETTE_STATUSES.includes(status))
      fail("VALIDATION", `status must be one of: ${PALETTE_STATUSES.join(", ")}`);
    const out = [];
    for (const palette of this.palettes.values()) {
      const own = palette.ownerTenantId === actor.tenantId;
      const staff = actor.role === "reviewer" || actor.role === "super_admin";
      if (!(own || staff
        || (palette.visibility === "public" && palette.status === "published"))) continue;
      if (status && palette.status !== status) continue;
      out.push(this.#view(actor, palette));
    }
    out.sort((a, b) => a.slug.localeCompare(b.slug));
    return { palettes: out, total: out.length };
  }
  getPalette(actor, slug) {
    this.#actor(actor);
    const palette = this.#palette(slug);
    this.#visible(actor, palette);
    return this.#view(actor, palette);
  }

  #publishedPalette(actor, slug) {
    if (!isText(slug, 1, 60)) fail("VALIDATION", "slug is required");
    const palette = this.#palette(slug);
    this.#visible(actor, palette);
    if (palette.status === "yanked")
      fail("PALETTE_YANKED", "this palette has been withdrawn", 409);
    if (palette.status !== "published")
      fail("NOT_PUBLISHED", "only a reviewed, approved and published palette can be applied", 409);
    return palette;
  }
  #brandPreview(actor, slug, overrides) {
    const palette = this.#publishedPalette(actor, slug);
    const { overrides: clean, resolvedModes } =
      resolveBrandOverrides(palette.data.modes, overrides ?? {});
    const report = contrastReport(resolvedModes);
    const warnings = colorblindWarnings(resolvedModes);
    return { palette, clean, resolvedModes, report, warnings };
  }
  /** ব্র্যান্ড পূর্বরূপ: উপসেট বাইরে গেলে প্রত্যাখ্যান, ব্যর্থতা দেখায়, লেখে না। */
  previewBrand(actor, body = {}) {
    this.#role(actor, "tenant_admin"); this.#rejectBodyActor(body);
    const { palette, clean, resolvedModes, report, warnings } =
      this.#brandPreview(actor, body.slug, body.overrides);
    return {
      slug: palette.slug, overrides: clean, modes: resolvedModes,
      statusIndicators: structuredClone(palette.data.statusIndicators),
      chartSeries: CHART_TOKENS.map((token, i) => ({
        token, pattern: CHART_PATTERNS[i],
        labelBn: `শ্রেণি ${i + 1}`, labelEn: `Series ${i + 1}`,
      })),
      contrast: { total: report.total, passed: report.passed,
        failures: report.failures, pairs: report.pairs },
      warnings, ok: report.failures.length === 0, live: false,
    };
  }

  applyBrand(actor, body = {}) {
    this.#role(actor, "tenant_admin"); this.#rejectBodyActor(body); this.#writes();
    if (body.idempotencyKey !== undefined && !isText(body.idempotencyKey, 1, 120))
      fail("VALIDATION", "idempotencyKey must be 1-120 chars");
    const { palette, clean, resolvedModes, report, warnings } =
      this.#brandPreview(actor, body.slug, body.overrides);
    if (report.failures.length > 0)
      fail("CONTRAST_FAILED",
        report.failures.map((f) =>
          `contrast ${f.mode} ${f.foreground} on ${f.background} is ${f.ratio}:1, below ${f.required}:1`)
          .join("; "),
        422, { failures: report.failures, warnings });
    this.#ackGate(warnings, body.acknowledgeColorblindWarnings);
    const payloadHash = JSON.stringify({ slug: palette.slug, overrides: clean });
    if (body.idempotencyKey) {
      const prior = this.idempotency.get(`${actor.tenantId}:${body.idempotencyKey}`);
      if (prior) {
        if (prior.hash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", "same idempotency key with different details", 409);
        return structuredClone(prior.result);
      }
    }
    const current = this.brandAssignments.get(actor.tenantId) ?? null;
    if (current && current.slug === palette.slug
      && JSON.stringify(current.overrides) === JSON.stringify(clean)
      && !current.fallbackRequired) {
      const result = { ...this.#brandView(current), alreadyApplied: true };
      if (body.idempotencyKey)
        this.idempotency.set(`${actor.tenantId}:${body.idempotencyKey}`,
          { hash: payloadHash, result: structuredClone(result) });
      return result;
    }
    // সব যাচাই শেষ — এখন একবারে বদল; ব্যর্থতায় আগের ব্র্যান্ড অক্ষত।
    const next = {
      tenantId: actor.tenantId, slug: palette.slug, overrides: clean,
      resolvedModes, warnings, fallbackRequired: false,
      previous: current ? {
        slug: current.slug, overrides: structuredClone(current.overrides),
        resolvedModes: structuredClone(current.resolvedModes),
        warnings: structuredClone(current.warnings),
      } : null,
      appliedBy: actor.actorId, appliedAt: this.now(),
    };
    this.brandAssignments.set(actor.tenantId, next);
    this.#logContrast(actor, palette.slug, report, warnings);
    this.#log(actor, "brand.applied", { slug: palette.slug, warningCount: warnings.length });
    const result = { ...this.#brandView(next), alreadyApplied: false };
    if (body.idempotencyKey)
      this.idempotency.set(`${actor.tenantId}:${body.idempotencyKey}`,
        { hash: payloadHash, result: structuredClone(result) });
    return result;
  }
  #brandView(a) {
    if (!a) return {
      slug: null, overrides: {}, modes: null, warnings: [],
      previous: null, fallbackRequired: false, live: false,
      materialization: "none",
    };
    return {
      slug: a.slug, overrides: structuredClone(a.overrides),
      modes: structuredClone(a.resolvedModes),
      warnings: structuredClone(a.warnings),
      previous: a.previous
        ? { slug: a.previous.slug, overrides: structuredClone(a.previous.overrides) }
        : null,
      fallbackRequired: a.fallbackRequired,
      // বরাদ্দ-রেকর্ড পর্যন্তই প্রমাণিত; পর্দায় বসানোর পোর্ট অযুক্ত।
      live: false, materialization: "pending_unbound",
    };
  }
  getBrand(actor) {
    this.#role(actor, "tenant_admin", "super_admin");
    return this.#brandView(this.brandAssignments.get(actor.tenantId) ?? null);
  }
  rollbackBrand(actor) {
    this.#role(actor, "tenant_admin");
    const current = this.brandAssignments.get(actor.tenantId);
    if (!current || !current.previous)
      fail("NO_PREVIOUS_BRAND", "there are no previous brand colours", 409);
    // প্রত্যাহৃত প্যালেটে ফেরা নয়; মূল রঙে ফেরা খোলা থাকে।
    this.#publishedPalette(actor, current.previous.slug);
    const next = {
      tenantId: actor.tenantId, slug: current.previous.slug,
      overrides: structuredClone(current.previous.overrides),
      resolvedModes: structuredClone(current.previous.resolvedModes),
      warnings: structuredClone(current.previous.warnings),
      fallbackRequired: false,
      previous: {
        slug: current.slug, overrides: structuredClone(current.overrides),
        resolvedModes: structuredClone(current.resolvedModes),
        warnings: structuredClone(current.warnings),
      },
      appliedBy: actor.actorId, appliedAt: this.now(),
    };
    this.brandAssignments.set(actor.tenantId, next);
    this.#log(actor, "brand.rolled_back", { slug: next.slug });
    return this.#brandView(next);
  }
  revertBrandToDefault(actor) {
    this.#role(actor, "tenant_admin");
    const had = this.brandAssignments.delete(actor.tenantId);
    this.#log(actor, "brand.reverted_to_default", { hadBrand: had });
    return { ...this.#brandView(null), hadBrand: had };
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
    const byStatus = Object.fromEntries(PALETTE_STATUSES.map((s) => [s, 0]));
    let warnings = 0;
    for (const p of this.palettes.values()) {
      byStatus[p.status] += 1;
      warnings += p.warnings.length;
    }
    return {
      palettes: this.palettes.size, byStatus, warnings,
      brandAssignments: this.brandAssignments.size,
      contrastChecksLogged: this.contrastLog.length,
      materializationPort: "unbound_pending", auditChain: false,
      customers: 0, revenueMinor: 0, pilotTenants: 0,
    };
  }
}
