import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  CV_ENTRY_TYPES, SKILL_LEVELS, VISIBILITY, SITE_THEMES, SITE_SECTIONS,
  LINK_KINDS, REPORT_REASONS, VERIFIED_PROVENANCE,
  validateSlug, slugify, assertNotSelfVerified,
} from "./catalog.js";
import {
  reqString, optString, optHttpsUrl, dateOnly, dateRange,
  intInRange, bool, email, phone, slugList, enumValue,
} from "./validation.js";

export const PORTFOLIO_STATUSES = Object.freeze(["draft", "published", "unpublished", "suspended", "archived"]);
export const ITEM_STATUSES = Object.freeze(["draft", "published", "archived"]);
export const REPORT_STATUSES = Object.freeze(["open", "dismissed", "actioned", "withdrawn"]);
export const VERIFIABLE_KINDS = Object.freeze(["project", "cv", "skill"]);

const clone = (v) => structuredClone(v);
const canonical = (v) => Array.isArray(v)
  ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
    : JSON.stringify(v);
const hashOf = (v) => createHash("sha256").update(canonical(v)).digest("hex");
const bySort = (a, b) => (b.featured === a.featured ? 0 : b.featured ? 1 : -1)
  || a.sortOrder - b.sortOrder || String(a.createdAt).localeCompare(String(b.createdAt));

/**
 * Portfolio + CV + public site, in-memory reference implementation.
 *
 * Honesty rules:
 *  - Provenance: owner-written claims are `self_reported`. Only a non-owner
 *    verifier with an evidence reference can stamp `platform_verified`
 *    (ops) or `institution_confirmed` (an institution actor). Editing a
 *    verified item's substance resets it to `self_reported`.
 *  - Contact details are private by default and enter the public snapshot
 *    only when the owner explicitly opts in per field.
 *  - Publishing freezes an immutable snapshot (version + SHA-256 of its
 *    canonical content). Later edits, drafts and private items never leak
 *    into the public site/CV until the owner republishes; unpublishing or
 *    suspension takes the snapshot offline immediately.
 *  - CV export is structured JSON/text generated from recorded entries —
 *    no PDF is claimed, and no entry, skill or metric is invented.
 * actorId/isOps/institutionId are inputs, not proof of identity or role;
 * the parent app must wire auth, HTTP routes, file storage, DNS/hosting
 * for the public site and persistence (see migrations/).
 */
export class PortfolioService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (prefix) => `${prefix}_${randomUUID()}`,
    killSwitch = new KillSwitch({ now }),
    limits = {},
  } = {}) {
    this.now = now;
    this.idGen = idGen;
    this.killSwitch = killSwitch;
    this.limits = {
      maxProjectsPerPortfolio: limits.maxProjectsPerPortfolio ?? 100,
      maxCvEntriesPerPortfolio: limits.maxCvEntriesPerPortfolio ?? 100,
      maxSkillsPerPortfolio: limits.maxSkillsPerPortfolio ?? 50,
      maxLinksPerPortfolio: limits.maxLinksPerPortfolio ?? 10,
      maxMediaPerProject: limits.maxMediaPerProject ?? 10,
    };
    for (const [k, v] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `limit ${k} must be a positive integer`);
    }
    this.portfolios = new Map();
    this.projects = new Map();
    this.cvEntries = new Map();
    this.skills = new Map();
    this.reports = new Map();
    this.idempotency = new Map();
    this.audit = [];
  }

  // ---------- helpers ----------
  #audit(actorId, action, portfolioId, entityKind, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), actorId, action, portfolioId, entityKind, entityId, detail, at: this.now() });
  }
  listAudit({ portfolioId, actorId, isOps = false } = {}) {
    const p = this.#portfolio(portfolioId);
    if (!isOps && p.ownerId !== actorId) fail("FORBIDDEN", "audit is visible to the owner or ops only");
    return clone(this.audit.filter((a) => a.portfolioId === portfolioId));
  }
  #portfolio(id) { const p = this.portfolios.get(id); if (!p) fail("NOT_FOUND", `portfolio not found: ${id}`); return p; }
  #project(id) { const p = this.projects.get(id); if (!p) fail("NOT_FOUND", `project not found: ${id}`); return p; }
  #cv(id) { const p = this.cvEntries.get(id); if (!p) fail("NOT_FOUND", `cv entry not found: ${id}`); return p; }
  #skill(id) { const p = this.skills.get(id); if (!p) fail("NOT_FOUND", `skill not found: ${id}`); return p; }
  #report(id) { const p = this.reports.get(id); if (!p) fail("NOT_FOUND", `report not found: ${id}`); return p; }
  #actor(actorId) { if (!actorId) fail("ACTOR_REQUIRED", "actorId is required"); return actorId; }
  #owner(p, actorId) {
    this.#actor(actorId);
    if (p.ownerId !== actorId) fail("FORBIDDEN", "actor does not own this portfolio");
  }
  #editable(p) {
    if (p.status === "suspended") fail("INVALID_STATE", "portfolio is suspended; edits are blocked until ops restores it");
    if (p.status === "archived") fail("INVALID_STATE", "portfolio is archived; unarchive it before editing");
  }
  #touch(e) { e.version += 1; e.updatedAt = this.now(); }
  #checkVersion(e, expectedVersion) {
    if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== e.version) {
      fail("VERSION_CONFLICT", `expected version ${expectedVersion} but current version is ${e.version}; reload and retry`);
    }
  }
  #idem(ownerId, kind, key, input, create) {
    if (!key) return create();
    const mapKey = `${ownerId}:${kind}:${reqString(key, "idempotencyKey", { max: 128 })}`;
    const fingerprint = hashOf(input);
    const prior = this.idempotency.get(mapKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        fail("IDEMPOTENCY_CONFLICT", "idempotencyKey was already used with a different payload");
      }
      return clone(prior.result);
    }
    const result = create();
    this.idempotency.set(mapKey, { fingerprint, result: clone(result) });
    return result;
  }
  #links(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) fail("VALIDATION", "links must be an array");
    if (value.length > this.limits.maxLinksPerPortfolio) {
      fail("LIMIT_EXCEEDED", `at most ${this.limits.maxLinksPerPortfolio} links per portfolio`);
    }
    const seen = new Set();
    return value.map((l) => {
      if (!l || typeof l !== "object") fail("VALIDATION", "each link must be an object");
      const kind = enumValue(l.kind, "link.kind", LINK_KINDS, { fallback: "other" });
      const url = optHttpsUrl(l.url, "link.url");
      if (!url) fail("VALIDATION", "link.url is required (https)");
      if (seen.has(url)) fail("VALIDATION", `duplicate link url: ${url}`);
      seen.add(url);
      return { kind, url, label: optString(l.label, "link.label", { max: 60 }) };
    });
  }
  #sections(value) {
    if (value === undefined || value === null) {
      return SITE_SECTIONS.map((key) => ({ key, visible: true }));
    }
    if (!Array.isArray(value) || value.length === 0) fail("VALIDATION", "sections must be a non-empty array");
    const seen = new Set();
    const out = value.map((s) => {
      const key = enumValue(typeof s === "string" ? s : s?.key, "section.key", SITE_SECTIONS);
      if (seen.has(key)) fail("VALIDATION", `duplicate section: ${key}`);
      seen.add(key);
      return { key, visible: bool(typeof s === "object" ? s.visible : undefined, "section.visible", true) };
    });
    for (const key of SITE_SECTIONS) if (!seen.has(key)) out.push({ key, visible: false });
    if (!out.some((s) => s.visible)) fail("VALIDATION", "at least one site section must be visible");
    return out;
  }
  #media(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) fail("VALIDATION", "media must be an array");
    if (value.length > this.limits.maxMediaPerProject) {
      fail("LIMIT_EXCEEDED", `at most ${this.limits.maxMediaPerProject} media items per project`);
    }
    return value.map((m) => {
      if (!m || typeof m !== "object") fail("VALIDATION", "each media item must be an object");
      const url = optHttpsUrl(m.url, "media.url");
      const fileRef = optString(m.fileRef, "media.fileRef", { max: 512 });
      if (Boolean(url) === Boolean(fileRef)) fail("VALIDATION", "media needs exactly one of url (https) or fileRef");
      return { url, fileRef, alt: reqString(m.alt, "media.alt", { min: 3, max: 200 }) };
    });
  }
  #provenanceReset(item, actorId, portfolioId, kind) {
    if (item.provenance === "self_reported") return false;
    item.provenance = "self_reported";
    item.verifiedBy = null; item.verifiedAt = null; item.evidenceRef = null;
    this.#audit(actorId, "verification.reset_by_edit", portfolioId, kind, item.id, {});
    return true;
  }
  #itemsOf(map, portfolioId) {
    return [...map.values()].filter((i) => i.portfolioId === portfolioId);
  }

  // ---------- portfolio profile ----------
  createPortfolio(input = {}) {
    this.killSwitch.assertEnabled("profileCreation");
    const ownerId = this.#actor(input.ownerId);
    assertNotSelfVerified(input);
    return this.#idem(ownerId, "portfolio", input.idempotencyKey, input, () => {
      const active = [...this.portfolios.values()]
        .find((p) => p.ownerId === ownerId && p.status !== "archived");
      if (active) fail("CONFLICT", "owner already has a portfolio; archive it before creating another");
      const slug = validateSlug(input.slug);
      if ([...this.portfolios.values()].some((p) => p.slug === slug)) {
        fail("SLUG_TAKEN", `slug '${slug}' is already taken (slugs are never reused, even after archiving)`);
      }
      const contactEmail = email(input.contactEmail, "contactEmail");
      const contactPhone = phone(input.contactPhone, "contactPhone");
      const showEmail = bool(input.showEmail, "showEmail", false);
      const showPhone = bool(input.showPhone, "showPhone", false);
      if (showEmail && !contactEmail) fail("VALIDATION", "showEmail requires contactEmail");
      if (showPhone && !contactPhone) fail("VALIDATION", "showPhone requires contactPhone");
      const at = this.now();
      const p = {
        id: this.idGen("portfolio"), ownerId, slug,
        displayName: reqString(input.displayName, "displayName", { min: 2, max: 80 }),
        headline: optString(input.headline, "headline", { max: 160 }),
        bio: optString(input.bio, "bio", { max: 3000 }),
        locationText: optString(input.locationText, "locationText", { max: 120 }),
        avatarFileRef: optString(input.avatarFileRef, "avatarFileRef", { max: 512 }),
        contactEmail, contactPhone, showEmail, showPhone,
        links: this.#links(input.links),
        theme: enumValue(input.theme, "theme", SITE_THEMES, { fallback: "minimal" }),
        sections: this.#sections(input.sections),
        status: "draft", version: 1,
        publishVersion: 0, publishedSnapshot: null, publishHistory: [],
        firstPublishedAt: null, publishedAt: null,
        suspensionReason: null, createdAt: at, updatedAt: at,
      };
      this.portfolios.set(p.id, p);
      this.#audit(ownerId, "portfolio.created", p.id, "portfolio", p.id, { slug });
      return clone(p);
    });
  }
  getPortfolio({ portfolioId, actorId, isOps = false } = {}) {
    const p = this.#portfolio(portfolioId);
    if (!isOps) this.#owner(p, actorId);
    return clone(p);
  }
  getPortfolioByOwner(ownerId) {
    const p = [...this.portfolios.values()]
      .find((x) => x.ownerId === ownerId && x.status !== "archived");
    return p ? clone(p) : null;
  }
  updatePortfolio({ portfolioId, actorId, expectedVersion, patch = {} } = {}) {
    this.killSwitch.assertEnabled("module");
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId); this.#editable(p); this.#checkVersion(p, expectedVersion);
    assertNotSelfVerified(patch);
    const allowed = ["displayName", "headline", "bio", "locationText", "avatarFileRef",
      "contactEmail", "contactPhone", "links", "theme", "sections", "slug"];
    for (const k of Object.keys(patch)) {
      if (!allowed.includes(k)) fail("VALIDATION", `field cannot be updated here: ${k}`);
    }
    const next = { ...p };
    if ("slug" in patch) {
      if (p.firstPublishedAt) fail("INVALID_STATE", "slug is immutable after first publish (public links must not break or be impersonated)");
      const slug = validateSlug(patch.slug);
      if ([...this.portfolios.values()].some((x) => x.id !== p.id && x.slug === slug)) {
        fail("SLUG_TAKEN", `slug '${slug}' is already taken`);
      }
      next.slug = slug;
    }
    if ("displayName" in patch) next.displayName = reqString(patch.displayName, "displayName", { min: 2, max: 80 });
    if ("headline" in patch) next.headline = optString(patch.headline, "headline", { max: 160 });
    if ("bio" in patch) next.bio = optString(patch.bio, "bio", { max: 3000 });
    if ("locationText" in patch) next.locationText = optString(patch.locationText, "locationText", { max: 120 });
    if ("avatarFileRef" in patch) next.avatarFileRef = optString(patch.avatarFileRef, "avatarFileRef", { max: 512 });
    if ("contactEmail" in patch) next.contactEmail = email(patch.contactEmail, "contactEmail");
    if ("contactPhone" in patch) next.contactPhone = phone(patch.contactPhone, "contactPhone");
    if ("links" in patch) next.links = this.#links(patch.links);
    if ("theme" in patch) next.theme = enumValue(patch.theme, "theme", SITE_THEMES);
    if ("sections" in patch) next.sections = this.#sections(patch.sections);
    if (next.showEmail && !next.contactEmail) next.showEmail = false;
    if (next.showPhone && !next.contactPhone) next.showPhone = false;
    Object.assign(p, next);
    this.#touch(p);
    this.#audit(actorId, "portfolio.updated", p.id, "portfolio", p.id, { fields: Object.keys(patch) });
    return clone(p);
  }
  /** Contact exposure: hiding is a safety exit (module flag only); showing
   *  is gated by `publishing` and still only takes effect on republish. */
  setContactVisibility({ portfolioId, actorId, showEmail, showPhone } = {}) {
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId);
    const nextEmail = showEmail === undefined ? p.showEmail : bool(showEmail, "showEmail");
    const nextPhone = showPhone === undefined ? p.showPhone : bool(showPhone, "showPhone");
    if ((nextEmail && !p.showEmail) || (nextPhone && !p.showPhone)) {
      this.killSwitch.assertEnabled("publishing");
      this.#editable(p);
    } else {
      this.killSwitch.assertEnabled("module");
    }
    if (nextEmail && !p.contactEmail) fail("VALIDATION", "showEmail requires contactEmail");
    if (nextPhone && !p.contactPhone) fail("VALIDATION", "showPhone requires contactPhone");
    p.showEmail = nextEmail; p.showPhone = nextPhone;
    this.#touch(p);
    this.#audit(actorId, "portfolio.contact_visibility", p.id, "portfolio", p.id,
      { showEmail: nextEmail, showPhone: nextPhone });
    return clone(p);
  }
  archivePortfolio({ portfolioId, actorId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit: taking a page down
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId);
    if (p.status === "archived") fail("INVALID_STATE", "portfolio is already archived");
    p.status = "archived"; p.publishedAt = null;
    this.#touch(p);
    this.#audit(actorId, "portfolio.archived", p.id, "portfolio", p.id, {});
    return clone(p);
  }
  unarchivePortfolio({ portfolioId, actorId } = {}) {
    this.killSwitch.assertEnabled("profileCreation");
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId);
    if (p.status !== "archived") fail("INVALID_STATE", "only an archived portfolio can be unarchived");
    const active = [...this.portfolios.values()]
      .find((x) => x.ownerId === p.ownerId && x.id !== p.id && x.status !== "archived");
    if (active) fail("CONFLICT", "owner already has another active portfolio");
    p.status = "draft";
    this.#touch(p);
    this.#audit(actorId, "portfolio.unarchived", p.id, "portfolio", p.id, {});
    return clone(p);
  }
  /** Completeness is counted from present fields only — never padded. */
  completeness({ portfolioId, actorId, isOps = false } = {}) {
    const p = this.#portfolio(portfolioId);
    if (!isOps) this.#owner(p, actorId);
    const projects = this.#itemsOf(this.projects, p.id).filter((i) => i.status !== "archived");
    const cv = this.#itemsOf(this.cvEntries, p.id).filter((i) => i.status !== "archived");
    const skills = this.#itemsOf(this.skills, p.id);
    const checks = {
      displayName: Boolean(p.displayName), headline: Boolean(p.headline),
      bio: Boolean(p.bio && p.bio.length >= 40), avatar: Boolean(p.avatarFileRef),
      links: p.links.length > 0, contact: Boolean(p.contactEmail || p.contactPhone),
      project: projects.length > 0, publishedProject: projects.some((i) => i.status === "published"),
      cvEntry: cv.length > 0, skills: skills.length >= 3,
    };
    const done = Object.values(checks).filter(Boolean).length;
    const total = Object.keys(checks).length;
    return { portfolioId: p.id, checks, done, total, percent: Math.round((done / total) * 100), source: "counted_fields_only" };
  }

  // ---------- projects ----------
  createProject(input = {}) {
    this.killSwitch.assertEnabled("projects");
    const p = this.#portfolio(input.portfolioId);
    this.#owner(p, input.actorId); this.#editable(p);
    assertNotSelfVerified(input);
    return this.#idem(p.ownerId, "project", input.idempotencyKey, input, () => {
      const live = this.#itemsOf(this.projects, p.id).filter((i) => i.status !== "archived");
      if (live.length >= this.limits.maxProjectsPerPortfolio) {
        fail("LIMIT_EXCEEDED", `at most ${this.limits.maxProjectsPerPortfolio} projects per portfolio`);
      }
      const title = reqString(input.title, "title", { min: 3, max: 140 });
      let slug = input.slug ? validateSlug(input.slug, "project slug") : slugify(title);
      if (!slug) fail("VALIDATION", "project slug could not be derived from the title; provide slug");
      if (live.some((i) => i.slug === slug)) {
        if (input.slug) fail("SLUG_TAKEN", `project slug '${slug}' already exists in this portfolio`);
        let n = 2;
        while (live.some((i) => i.slug === `${slug}-${n}`)) n += 1;
        slug = `${slug}-${n}`;
      }
      const startDate = dateOnly(input.startDate, "startDate");
      const endDate = dateOnly(input.endDate, "endDate");
      const current = bool(input.current, "current", false);
      dateRange(startDate, endDate, { current });
      const at = this.now();
      const item = {
        id: this.idGen("project"), portfolioId: p.id, ownerId: p.ownerId, slug, title,
        summary: optString(input.summary, "summary", { max: 300 }),
        description: optString(input.description, "description", { max: 8000 }),
        role: optString(input.role, "role", { max: 120 }),
        skills: slugList(input.skills, "skills", { max: 20 }),
        liveUrl: optHttpsUrl(input.liveUrl, "liveUrl"),
        repoUrl: optHttpsUrl(input.repoUrl, "repoUrl"),
        media: this.#media(input.media),
        startDate, endDate, current,
        featured: bool(input.featured, "featured", false),
        visibility: enumValue(input.visibility, "visibility", VISIBILITY, { fallback: "public" }),
        sortOrder: intInRange(input.sortOrder, "sortOrder", { min: 0, max: 100000, fallback: live.length }),
        status: "draft", provenance: "self_reported",
        verifiedBy: null, verifiedAt: null, evidenceRef: null,
        version: 1, createdAt: at, updatedAt: at,
      };
      this.projects.set(item.id, item);
      this.#audit(p.ownerId, "project.created", p.id, "project", item.id, { slug });
      return clone(item);
    });
  }
  updateProject({ projectId, actorId, expectedVersion, patch = {} } = {}) {
    this.killSwitch.assertEnabled("projects");
    const item = this.#project(projectId);
    const p = this.#portfolio(item.portfolioId);
    this.#owner(p, actorId); this.#editable(p); this.#checkVersion(item, expectedVersion);
    if (item.status === "archived") fail("INVALID_STATE", "archived project cannot be edited");
    assertNotSelfVerified(patch);
    const allowed = ["title", "summary", "description", "role", "skills", "liveUrl",
      "repoUrl", "media", "startDate", "endDate", "current", "featured", "visibility", "sortOrder"];
    for (const k of Object.keys(patch)) if (!allowed.includes(k)) fail("VALIDATION", `field cannot be updated here: ${k}`);
    const next = { ...item };
    if ("title" in patch) next.title = reqString(patch.title, "title", { min: 3, max: 140 });
    if ("summary" in patch) next.summary = optString(patch.summary, "summary", { max: 300 });
    if ("description" in patch) next.description = optString(patch.description, "description", { max: 8000 });
    if ("role" in patch) next.role = optString(patch.role, "role", { max: 120 });
    if ("skills" in patch) next.skills = slugList(patch.skills, "skills", { max: 20 });
    if ("liveUrl" in patch) next.liveUrl = optHttpsUrl(patch.liveUrl, "liveUrl");
    if ("repoUrl" in patch) next.repoUrl = optHttpsUrl(patch.repoUrl, "repoUrl");
    if ("media" in patch) next.media = this.#media(patch.media);
    if ("startDate" in patch) next.startDate = dateOnly(patch.startDate, "startDate");
    if ("endDate" in patch) next.endDate = dateOnly(patch.endDate, "endDate");
    if ("current" in patch) next.current = bool(patch.current, "current");
    if ("featured" in patch) next.featured = bool(patch.featured, "featured");
    if ("visibility" in patch) next.visibility = enumValue(patch.visibility, "visibility", VISIBILITY);
    if ("sortOrder" in patch) next.sortOrder = intInRange(patch.sortOrder, "sortOrder", { min: 0, max: 100000 });
    dateRange(next.startDate, next.endDate, { current: next.current });
    const substantive = ["title", "summary", "description", "role", "skills", "liveUrl", "repoUrl", "startDate", "endDate"]
      .some((k) => k in patch && canonical(next[k]) !== canonical(item[k]));
    Object.assign(item, next);
    if (substantive) this.#provenanceReset(item, actorId, p.id, "project");
    this.#touch(item);
    this.#audit(actorId, "project.updated", p.id, "project", item.id, { fields: Object.keys(patch) });
    return clone(item);
  }
  #itemTransition(map, id, actorId, { flag, from, to, action, kind, require }) {
    const item = map.get(id);
    if (!item) fail("NOT_FOUND", `${kind} not found: ${id}`);
    const p = this.#portfolio(item.portfolioId);
    this.#owner(p, actorId);
    if (flag === "module") this.killSwitch.assertEnabled("module");
    else { this.killSwitch.assertEnabled(flag); this.#editable(p); }
    if (!from.includes(item.status)) fail("INVALID_STATE", `${kind} in status ${item.status} cannot become ${to}`);
    if (require) require(item);
    item.status = to;
    this.#touch(item);
    this.#audit(actorId, action, p.id, kind, item.id, {});
    return clone(item);
  }
  publishProject({ projectId, actorId } = {}) {
    return this.#itemTransition(this.projects, projectId, actorId, {
      flag: "projects", from: ["draft"], to: "published", action: "project.published", kind: "project",
      require: (i) => {
        if (!i.summary) fail("VALIDATION", "a published project needs a summary");
        if (i.skills.length === 0) fail("VALIDATION", "a published project needs at least one skill");
      },
    });
  }
  unpublishProject({ projectId, actorId } = {}) {
    return this.#itemTransition(this.projects, projectId, actorId,
      { flag: "module", from: ["published"], to: "draft", action: "project.unpublished", kind: "project" });
  }
  archiveProject({ projectId, actorId } = {}) {
    return this.#itemTransition(this.projects, projectId, actorId,
      { flag: "module", from: ["draft", "published"], to: "archived", action: "project.archived", kind: "project" });
  }
  listProjects({ portfolioId, actorId, isOps = false } = {}) {
    const p = this.#portfolio(portfolioId);
    if (!isOps) this.#owner(p, actorId);
    return clone(this.#itemsOf(this.projects, p.id).sort(bySort));
  }
  reorderProjects({ portfolioId, actorId, orderedIds } = {}) {
    this.killSwitch.assertEnabled("projects");
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId); this.#editable(p);
    const live = this.#itemsOf(this.projects, p.id).filter((i) => i.status !== "archived");
    if (!Array.isArray(orderedIds) || orderedIds.length !== live.length
        || new Set(orderedIds).size !== orderedIds.length
        || !orderedIds.every((id) => live.some((i) => i.id === id))) {
      fail("VALIDATION", "orderedIds must list every non-archived project exactly once");
    }
    orderedIds.forEach((id, idx) => { const i = this.#project(id); i.sortOrder = idx; this.#touch(i); });
    this.#audit(actorId, "project.reordered", p.id, "portfolio", p.id, { count: orderedIds.length });
    return this.listProjects({ portfolioId, actorId });
  }

  // ---------- CV entries ----------
  createCvEntry(input = {}) {
    this.killSwitch.assertEnabled("cv");
    const p = this.#portfolio(input.portfolioId);
    this.#owner(p, input.actorId); this.#editable(p);
    assertNotSelfVerified(input);
    return this.#idem(p.ownerId, "cv", input.idempotencyKey, input, () => {
      const live = this.#itemsOf(this.cvEntries, p.id).filter((i) => i.status !== "archived");
      if (live.length >= this.limits.maxCvEntriesPerPortfolio) {
        fail("LIMIT_EXCEEDED", `at most ${this.limits.maxCvEntriesPerPortfolio} CV entries per portfolio`);
      }
      const type = enumValue(input.type, "type", CV_ENTRY_TYPES);
      const startDate = dateOnly(input.startDate, "startDate");
      const endDate = dateOnly(input.endDate, "endDate");
      const current = bool(input.current, "current", false);
      dateRange(startDate, endDate, { current });
      const expiresDate = dateOnly(input.expiresDate, "expiresDate");
      if (expiresDate && type !== "certification") fail("VALIDATION", "expiresDate is only valid for certifications");
      if (expiresDate && startDate && expiresDate < startDate) fail("VALIDATION", "expiresDate cannot be before startDate");
      if (type === "language" && !input.level) fail("VALIDATION", "a language entry needs a level (e.g. native, B2)");
      const at = this.now();
      const item = {
        id: this.idGen("cv"), portfolioId: p.id, ownerId: p.ownerId, type,
        title: reqString(input.title, "title", { min: 2, max: 160 }),
        organization: optString(input.organization, "organization", { max: 160 }),
        locationText: optString(input.locationText, "locationText", { max: 120 }),
        description: optString(input.description, "description", { max: 4000 }),
        highlights: slugList(input.highlights, "highlights", { max: 20 }),
        level: optString(input.level, "level", { max: 40 }),
        credentialId: optString(input.credentialId, "credentialId", { max: 120 }),
        credentialUrl: optHttpsUrl(input.credentialUrl, "credentialUrl"),
        startDate, endDate, current, expiresDate,
        visibility: enumValue(input.visibility, "visibility", VISIBILITY, { fallback: "public" }),
        sortOrder: intInRange(input.sortOrder, "sortOrder", { min: 0, max: 100000, fallback: live.length }),
        status: "draft", provenance: "self_reported",
        verifiedBy: null, verifiedAt: null, evidenceRef: null,
        version: 1, createdAt: at, updatedAt: at,
      };
      this.cvEntries.set(item.id, item);
      this.#audit(p.ownerId, "cv.created", p.id, "cv", item.id, { type });
      return clone(item);
    });
  }
  updateCvEntry({ cvEntryId, actorId, expectedVersion, patch = {} } = {}) {
    this.killSwitch.assertEnabled("cv");
    const item = this.#cv(cvEntryId);
    const p = this.#portfolio(item.portfolioId);
    this.#owner(p, actorId); this.#editable(p); this.#checkVersion(item, expectedVersion);
    if (item.status === "archived") fail("INVALID_STATE", "archived CV entry cannot be edited");
    assertNotSelfVerified(patch);
    const allowed = ["title", "organization", "locationText", "description", "highlights",
      "level", "credentialId", "credentialUrl", "startDate", "endDate", "current",
      "expiresDate", "visibility", "sortOrder"];
    for (const k of Object.keys(patch)) if (!allowed.includes(k)) fail("VALIDATION", `field cannot be updated here: ${k}`);
    const next = { ...item };
    if ("title" in patch) next.title = reqString(patch.title, "title", { min: 2, max: 160 });
    if ("organization" in patch) next.organization = optString(patch.organization, "organization", { max: 160 });
    if ("locationText" in patch) next.locationText = optString(patch.locationText, "locationText", { max: 120 });
    if ("description" in patch) next.description = optString(patch.description, "description", { max: 4000 });
    if ("highlights" in patch) next.highlights = slugList(patch.highlights, "highlights", { max: 20 });
    if ("level" in patch) next.level = optString(patch.level, "level", { max: 40 });
    if ("credentialId" in patch) next.credentialId = optString(patch.credentialId, "credentialId", { max: 120 });
    if ("credentialUrl" in patch) next.credentialUrl = optHttpsUrl(patch.credentialUrl, "credentialUrl");
    if ("startDate" in patch) next.startDate = dateOnly(patch.startDate, "startDate");
    if ("endDate" in patch) next.endDate = dateOnly(patch.endDate, "endDate");
    if ("current" in patch) next.current = bool(patch.current, "current");
    if ("expiresDate" in patch) next.expiresDate = dateOnly(patch.expiresDate, "expiresDate");
    if ("visibility" in patch) next.visibility = enumValue(patch.visibility, "visibility", VISIBILITY);
    if ("sortOrder" in patch) next.sortOrder = intInRange(patch.sortOrder, "sortOrder", { min: 0, max: 100000 });
    dateRange(next.startDate, next.endDate, { current: next.current });
    if (next.expiresDate && next.type !== "certification") fail("VALIDATION", "expiresDate is only valid for certifications");
    const substantive = ["title", "organization", "description", "level", "credentialId", "credentialUrl", "startDate", "endDate", "expiresDate"]
      .some((k) => k in patch && canonical(next[k]) !== canonical(item[k]));
    Object.assign(item, next);
    if (substantive) this.#provenanceReset(item, actorId, p.id, "cv");
    this.#touch(item);
    this.#audit(actorId, "cv.updated", p.id, "cv", item.id, { fields: Object.keys(patch) });
    return clone(item);
  }
  publishCvEntry({ cvEntryId, actorId } = {}) {
    return this.#itemTransition(this.cvEntries, cvEntryId, actorId,
      { flag: "cv", from: ["draft"], to: "published", action: "cv.published", kind: "cv" });
  }
  unpublishCvEntry({ cvEntryId, actorId } = {}) {
    return this.#itemTransition(this.cvEntries, cvEntryId, actorId,
      { flag: "module", from: ["published"], to: "draft", action: "cv.unpublished", kind: "cv" });
  }
  archiveCvEntry({ cvEntryId, actorId } = {}) {
    return this.#itemTransition(this.cvEntries, cvEntryId, actorId,
      { flag: "module", from: ["draft", "published"], to: "archived", action: "cv.archived", kind: "cv" });
  }
  listCvEntries({ portfolioId, actorId, isOps = false, type = null } = {}) {
    const p = this.#portfolio(portfolioId);
    if (!isOps) this.#owner(p, actorId);
    return clone(this.#itemsOf(this.cvEntries, p.id)
      .filter((i) => !type || i.type === enumValue(type, "type", CV_ENTRY_TYPES))
      .sort((a, b) => a.sortOrder - b.sortOrder || String(b.startDate ?? "").localeCompare(String(a.startDate ?? ""))));
  }

  // ---------- skills ----------
  addSkill(input = {}) {
    this.killSwitch.assertEnabled("cv");
    const p = this.#portfolio(input.portfolioId);
    this.#owner(p, input.actorId); this.#editable(p);
    assertNotSelfVerified(input);
    const name = slugList([input.name], "skill name", { max: 1 })[0];
    const existing = this.#itemsOf(this.skills, p.id);
    if (existing.some((s) => s.name === name)) fail("CONFLICT", `skill '${name}' already exists`);
    if (existing.length >= this.limits.maxSkillsPerPortfolio) {
      fail("LIMIT_EXCEEDED", `at most ${this.limits.maxSkillsPerPortfolio} skills per portfolio`);
    }
    const at = this.now();
    const item = {
      id: this.idGen("skill"), portfolioId: p.id, ownerId: p.ownerId, name,
      level: enumValue(input.level, "level", SKILL_LEVELS, { fallback: "intermediate" }),
      yearsExperience: intInRange(input.yearsExperience, "yearsExperience", { min: 0, max: 60, fallback: null }),
      visibility: enumValue(input.visibility, "visibility", VISIBILITY, { fallback: "public" }),
      provenance: "self_reported", verifiedBy: null, verifiedAt: null, evidenceRef: null,
      version: 1, createdAt: at, updatedAt: at,
    };
    this.skills.set(item.id, item);
    this.#audit(p.ownerId, "skill.added", p.id, "skill", item.id, { name });
    return clone(item);
  }
  updateSkill({ skillId, actorId, patch = {} } = {}) {
    this.killSwitch.assertEnabled("cv");
    const item = this.#skill(skillId);
    const p = this.#portfolio(item.portfolioId);
    this.#owner(p, actorId); this.#editable(p);
    assertNotSelfVerified(patch);
    let substantive = false;
    if ("level" in patch) {
      const level = enumValue(patch.level, "level", SKILL_LEVELS);
      substantive ||= level !== item.level; item.level = level;
    }
    if ("yearsExperience" in patch) {
      const y = intInRange(patch.yearsExperience, "yearsExperience", { min: 0, max: 60, fallback: null });
      substantive ||= y !== item.yearsExperience; item.yearsExperience = y;
    }
    if ("visibility" in patch) item.visibility = enumValue(patch.visibility, "visibility", VISIBILITY);
    for (const k of Object.keys(patch)) {
      if (!["level", "yearsExperience", "visibility"].includes(k)) fail("VALIDATION", `field cannot be updated here: ${k}`);
    }
    if (substantive) this.#provenanceReset(item, actorId, p.id, "skill");
    this.#touch(item);
    this.#audit(actorId, "skill.updated", p.id, "skill", item.id, { fields: Object.keys(patch) });
    return clone(item);
  }
  removeSkill({ skillId, actorId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit
    const item = this.#skill(skillId);
    const p = this.#portfolio(item.portfolioId);
    this.#owner(p, actorId);
    this.skills.delete(skillId);
    this.#audit(actorId, "skill.removed", p.id, "skill", skillId, { name: item.name });
    return { removed: true, skillId, name: item.name };
  }
  listSkills({ portfolioId, actorId, isOps = false } = {}) {
    const p = this.#portfolio(portfolioId);
    if (!isOps) this.#owner(p, actorId);
    return clone(this.#itemsOf(this.skills, p.id).sort((a, b) => a.name.localeCompare(b.name)));
  }

  // ---------- verification (never self-service) ----------
  #verifiable(kind, id) {
    if (kind === "project") return this.#project(id);
    if (kind === "cv") return this.#cv(id);
    if (kind === "skill") return this.#skill(id);
    fail("VALIDATION", `kind must be one of: ${VERIFIABLE_KINDS.join(", ")}`);
  }
  verifyItem({ kind, itemId, actorId, isOps = false, institutionId = null, provenance, evidenceRef, note = null } = {}) {
    this.killSwitch.assertEnabled("verification");
    const item = this.#verifiable(kind, itemId);
    const p = this.#portfolio(item.portfolioId);
    this.#actor(actorId);
    if (actorId === p.ownerId) fail("PROVENANCE_FORBIDDEN", "an owner can never verify their own claim");
    const prov = enumValue(provenance, "provenance", VERIFIED_PROVENANCE);
    if (prov === "platform_verified" && !isOps) fail("FORBIDDEN", "platform_verified requires an ops verifier");
    if (prov === "institution_confirmed" && !institutionId) {
      fail("FORBIDDEN", "institution_confirmed requires an institution actor (institutionId)");
    }
    const evidence = reqString(evidenceRef, "evidenceRef", { min: 3, max: 512 });
    if (item.status === "archived") fail("INVALID_STATE", "an archived item cannot be verified");
    item.provenance = prov;
    item.verifiedBy = institutionId ?? actorId;
    item.verifiedAt = this.now();
    item.evidenceRef = evidence;
    this.#touch(item);
    this.#audit(actorId, "item.verified", p.id, kind, item.id,
      { provenance: prov, evidenceRef: evidence, note: optString(note, "note", { max: 500 }) });
    return clone(item);
  }
  revokeVerification({ kind, itemId, actorId, isOps = false, institutionId = null, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    const item = this.#verifiable(kind, itemId);
    const p = this.#portfolio(item.portfolioId);
    this.#actor(actorId);
    if (actorId === p.ownerId) fail("FORBIDDEN", "an owner cannot revoke verification; edit the item or ask ops");
    if (!isOps && !institutionId) fail("FORBIDDEN", "revoking verification requires ops or an institution actor");
    const why = reqString(reason, "reason", { min: 3, max: 500 });
    if (item.provenance === "self_reported") fail("INVALID_STATE", "item is not verified");
    item.provenance = "self_reported";
    item.verifiedBy = null; item.verifiedAt = null; item.evidenceRef = null;
    this.#touch(item);
    this.#audit(actorId, "item.verification_revoked", p.id, kind, item.id, { reason: why });
    return clone(item);
  }

  // ---------- site publish (immutable snapshot) ----------
  #buildSnapshot(p) {
    const visible = new Set(p.sections.filter((s) => s.visible).map((s) => s.key));
    const projects = visible.has("projects")
      ? this.#itemsOf(this.projects, p.id)
        .filter((i) => i.status === "published" && i.visibility === "public").sort(bySort)
        .map((i) => ({
          slug: i.slug, title: i.title, summary: i.summary, description: i.description,
          role: i.role, skills: [...i.skills], liveUrl: i.liveUrl, repoUrl: i.repoUrl,
          media: clone(i.media), startDate: i.startDate, endDate: i.endDate, current: i.current,
          featured: i.featured, provenance: i.provenance,
        }))
      : [];
    const cv = visible.has("cv")
      ? this.#itemsOf(this.cvEntries, p.id)
        .filter((i) => i.status === "published" && i.visibility === "public")
        .sort((a, b) => a.sortOrder - b.sortOrder || String(b.startDate ?? "").localeCompare(String(a.startDate ?? "")))
        .map((i) => ({
          type: i.type, title: i.title, organization: i.organization, locationText: i.locationText,
          description: i.description, highlights: [...i.highlights], level: i.level,
          credentialUrl: i.credentialUrl, startDate: i.startDate, endDate: i.endDate,
          current: i.current, expiresDate: i.expiresDate, provenance: i.provenance,
        }))
      : [];
    const skills = visible.has("skills")
      ? this.#itemsOf(this.skills, p.id).filter((i) => i.visibility === "public")
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((i) => ({ name: i.name, level: i.level, yearsExperience: i.yearsExperience, provenance: i.provenance }))
      : [];
    const contact = {};
    if (visible.has("contact")) {
      if (p.showEmail && p.contactEmail) contact.email = p.contactEmail;
      if (p.showPhone && p.contactPhone) contact.phone = p.contactPhone;
    }
    return {
      slug: p.slug, displayName: p.displayName, headline: p.headline,
      bio: visible.has("about") ? p.bio : null,
      locationText: p.locationText, avatarFileRef: p.avatarFileRef,
      links: clone(p.links), theme: p.theme,
      sections: p.sections.filter((s) => s.visible).map((s) => s.key),
      contact, projects, cv, skills,
    };
  }
  previewSite({ portfolioId, actorId } = {}) {
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId);
    const content = this.#buildSnapshot(p);
    const contentHash = hashOf(content);
    return {
      portfolioId: p.id, status: p.status, content, contentHash,
      publishedVersion: p.publishVersion,
      hasUnpublishedChanges: !p.publishedSnapshot || p.publishedSnapshot.contentHash !== contentHash,
      counts: { projects: content.projects.length, cvEntries: content.cv.length, skills: content.skills.length },
    };
  }
  publishSite({ portfolioId, actorId } = {}) {
    this.killSwitch.assertEnabled("publishing");
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId); this.#editable(p);
    if (!p.headline) fail("VALIDATION", "publishing requires a headline");
    if (!p.bio || p.bio.length < 40) fail("VALIDATION", "publishing requires a bio of at least 40 characters");
    const content = this.#buildSnapshot(p);
    if (content.projects.length === 0 && content.cv.length === 0) {
      fail("VALIDATION", "publishing requires at least one published public project or CV entry in a visible section");
    }
    const contentHash = hashOf(content);
    if (p.status === "published" && p.publishedSnapshot?.contentHash === contentHash) {
      return { portfolioId: p.id, slug: p.slug, publishVersion: p.publishVersion,
        contentHash, publishedAt: p.publishedAt, unchanged: true };
    }
    const at = this.now();
    p.publishVersion += 1;
    p.publishedSnapshot = { publishVersion: p.publishVersion, contentHash, publishedAt: at, content };
    p.publishHistory.push({ publishVersion: p.publishVersion, contentHash, publishedAt: at, by: actorId });
    p.status = "published";
    p.publishedAt = at;
    p.firstPublishedAt = p.firstPublishedAt ?? at;
    this.#touch(p);
    this.#audit(actorId, "site.published", p.id, "portfolio", p.id,
      { publishVersion: p.publishVersion, contentHash });
    return { portfolioId: p.id, slug: p.slug, publishVersion: p.publishVersion,
      contentHash, publishedAt: at, unchanged: false };
  }
  unpublishSite({ portfolioId, actorId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId);
    if (p.status !== "published") fail("INVALID_STATE", `site in status ${p.status} is not published`);
    p.status = "unpublished"; p.publishedAt = null;
    this.#touch(p);
    this.#audit(actorId, "site.unpublished", p.id, "portfolio", p.id, {});
    return clone(p);
  }
  #publicPortfolio(slug) {
    const s = typeof slug === "string" ? slug.trim().toLowerCase() : "";
    const p = [...this.portfolios.values()].find((x) => x.slug === s);
    if (!p || p.status !== "published" || !p.publishedSnapshot) {
      fail("NOT_FOUND", "no published portfolio site at this slug");
    }
    return p;
  }
  getPublicSite(slug) {
    const p = this.#publicPortfolio(slug);
    return clone({
      slug: p.slug, publishVersion: p.publishedSnapshot.publishVersion,
      contentHash: p.publishedSnapshot.contentHash,
      publishedAt: p.publishedSnapshot.publishedAt,
      ...p.publishedSnapshot.content,
    });
  }
  listPublicPortfolios({ skill = null, text = null, theme = null, limit = 20, offset = 0 } = {}) {
    const lim = intInRange(limit, "limit", { required: true, min: 1, max: 100 });
    const off = intInRange(offset, "offset", { required: true, min: 0, max: 100000 });
    const skillSlug = skill ? slugList([skill], "skill", { max: 1 })[0] : null;
    const needle = text ? reqString(text, "text", { max: 120 }).toLowerCase() : null;
    const themeFilter = theme ? enumValue(theme, "theme", SITE_THEMES) : null;
    const rows = [...this.portfolios.values()]
      .filter((p) => p.status === "published" && p.publishedSnapshot)
      .map((p) => p.publishedSnapshot.content)
      .filter((c) => !themeFilter || c.theme === themeFilter)
      .filter((c) => !skillSlug || c.skills.some((s) => s.name === skillSlug)
        || c.projects.some((pr) => pr.skills.includes(skillSlug)))
      .filter((c) => !needle || [c.displayName, c.headline, c.bio]
        .some((v) => v && v.toLowerCase().includes(needle)))
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map((c) => ({
        slug: c.slug, displayName: c.displayName, headline: c.headline, theme: c.theme,
        skills: c.skills.map((s) => s.name), projectCount: c.projects.length,
      }));
    return { total: rows.length, items: rows.slice(off, off + lim) };
  }

  // ---------- CV export (structured, from recorded entries only) ----------
  #cvDocument({ basics, projects, cv, skills, source }) {
    const pick = (type) => cv.filter((i) => i.type === type).map((i) => ({
      title: i.title, organization: i.organization, locationText: i.locationText ?? null,
      description: i.description, level: i.level ?? null,
      credentialUrl: i.credentialUrl ?? null, credentialId: i.credentialId ?? null,
      startDate: i.startDate, endDate: i.current ? null : i.endDate, current: i.current,
      expiresDate: i.expiresDate ?? null, provenance: i.provenance,
    }));
    return {
      basics,
      work: pick("experience"), education: pick("education"),
      certificates: pick("certification"), awards: pick("award"),
      publications: pick("publication"), languages: pick("language"),
      volunteer: pick("volunteering"), courses: pick("course"),
      skills: skills.map((s) => ({ name: s.name, level: s.level,
        yearsExperience: s.yearsExperience, provenance: s.provenance })),
      projects: projects.map((pr) => ({ slug: pr.slug, title: pr.title, summary: pr.summary,
        role: pr.role, skills: [...pr.skills], liveUrl: pr.liveUrl, repoUrl: pr.repoUrl,
        startDate: pr.startDate, endDate: pr.current ? null : pr.endDate,
        current: pr.current, provenance: pr.provenance })),
      meta: {
        source, generatedAt: this.now(), format: "json",
        provenanceNote: "self_reported entries are the owner's own claims; platform_verified / institution_confirmed were stamped by a non-owner verifier with evidence.",
      },
    };
  }
  exportCv({ portfolioId, actorId, includeDrafts = false } = {}) {
    const p = this.#portfolio(portfolioId);
    this.#owner(p, actorId);
    const keep = (i) => i.status === "published" || (includeDrafts && i.status === "draft");
    return this.#cvDocument({
      basics: {
        name: p.displayName, headline: p.headline, summary: p.bio,
        locationText: p.locationText, email: p.contactEmail, phone: p.contactPhone,
        slug: p.slug, links: clone(p.links),
      },
      projects: this.#itemsOf(this.projects, p.id).filter(keep).sort(bySort),
      cv: this.#itemsOf(this.cvEntries, p.id).filter(keep)
        .sort((a, b) => String(b.startDate ?? "").localeCompare(String(a.startDate ?? ""))),
      skills: this.#itemsOf(this.skills, p.id),
      source: includeDrafts ? "owner_current_with_drafts" : "owner_current_published_items",
    });
  }
  exportPublicCv(slug) {
    const site = this.getPublicSite(slug);
    return this.#cvDocument({
      basics: {
        name: site.displayName, headline: site.headline, summary: site.bio,
        locationText: site.locationText,
        email: site.contact.email ?? null, phone: site.contact.phone ?? null,
        slug: site.slug, links: site.links,
      },
      projects: site.projects, cv: site.cv, skills: site.skills,
      source: `published_snapshot_v${site.publishVersion}`,
    });
  }

  // ---------- reports & moderation ----------
  reportPortfolio({ portfolioId = null, slug = null, reporterId, reason, detail } = {}) {
    this.killSwitch.assertEnabled("reports");
    this.#actor(reporterId);
    const p = portfolioId ? this.#portfolio(portfolioId)
      : [...this.portfolios.values()].find((x) => x.slug === String(slug ?? "").toLowerCase());
    if (!p) fail("NOT_FOUND", "portfolio not found");
    if (p.ownerId === reporterId) fail("VALIDATION", "you cannot report your own portfolio");
    const open = [...this.reports.values()]
      .find((r) => r.portfolioId === p.id && r.reporterId === reporterId && r.status === "open");
    if (open) fail("CONFLICT", "you already have an open report on this portfolio");
    const at = this.now();
    const report = {
      id: this.idGen("report"), portfolioId: p.id, reporterId,
      reason: enumValue(reason, "reason", REPORT_REASONS),
      detail: reqString(detail, "detail", { min: 10, max: 2000 }),
      status: "open", resolution: null, resolvedBy: null, resolvedAt: null,
      createdAt: at, updatedAt: at,
    };
    this.reports.set(report.id, report);
    this.#audit(reporterId, "portfolio.reported", p.id, "report", report.id, { reason: report.reason });
    return clone(report);
  }
  withdrawReport({ reportId, reporterId } = {}) {
    this.killSwitch.assertEnabled("module"); // safety exit
    const r = this.#report(reportId);
    if (r.reporterId !== reporterId) fail("FORBIDDEN", "only the reporter can withdraw this report");
    if (r.status !== "open") fail("INVALID_STATE", `report in status ${r.status} cannot be withdrawn`);
    r.status = "withdrawn"; r.updatedAt = this.now();
    this.#audit(reporterId, "report.withdrawn", r.portfolioId, "report", r.id, {});
    return clone(r);
  }
  listReports({ actorId, isOps = false, status = null } = {}) {
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "reports are visible to ops only");
    return clone([...this.reports.values()]
      .filter((r) => !status || r.status === enumValue(status, "status", REPORT_STATUSES))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }
  resolveReport({ reportId, actorId, isOps = false, outcome, note } = {}) {
    this.killSwitch.assertEnabled("reports");
    const r = this.#report(reportId);
    const p = this.#portfolio(r.portfolioId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can resolve reports");
    if (actorId === p.ownerId) fail("FORBIDDEN", "the portfolio owner can never resolve a report on their own portfolio");
    if (r.status !== "open") fail("INVALID_STATE", `report in status ${r.status} cannot be resolved`);
    const out = enumValue(outcome, "outcome", ["dismiss", "suspend"]);
    r.resolution = reqString(note, "note", { min: 3, max: 1000 });
    r.resolvedBy = actorId; r.resolvedAt = this.now(); r.updatedAt = this.now();
    r.status = out === "dismiss" ? "dismissed" : "actioned";
    if (out === "suspend") this.#suspend(p, actorId, r.resolution);
    this.#audit(actorId, "report.resolved", p.id, "report", r.id, { outcome: out });
    return clone(r);
  }
  #suspend(p, actorId, reason) {
    p.status = "suspended"; p.suspensionReason = reason; p.publishedAt = null;
    this.#touch(p);
    this.#audit(actorId, "portfolio.suspended", p.id, "portfolio", p.id, { reason });
  }
  suspendPortfolio({ portfolioId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    const p = this.#portfolio(portfolioId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can suspend a portfolio");
    if (actorId === p.ownerId) fail("FORBIDDEN", "the owner cannot suspend their own portfolio via ops action");
    if (p.status === "suspended" || p.status === "archived") {
      fail("INVALID_STATE", `portfolio in status ${p.status} cannot be suspended`);
    }
    this.#suspend(p, actorId, reqString(reason, "reason", { min: 3, max: 1000 }));
    return clone(p);
  }
  restorePortfolio({ portfolioId, actorId, isOps = false } = {}) {
    this.killSwitch.assertEnabled("module");
    const p = this.#portfolio(portfolioId);
    this.#actor(actorId);
    if (!isOps) fail("FORBIDDEN", "only ops can restore a suspended portfolio");
    if (p.status !== "suspended") fail("INVALID_STATE", "only a suspended portfolio can be restored");
    // Restores to unpublished: the owner must consciously republish, the old
    // snapshot never silently goes live again.
    p.status = "unpublished"; p.suspensionReason = null;
    this.#touch(p);
    this.#audit(actorId, "portfolio.restored", p.id, "portfolio", p.id, {});
    return clone(p);
  }
  summaryForOwner(ownerId) {
    const p = [...this.portfolios.values()]
      .find((x) => x.ownerId === ownerId && x.status !== "archived");
    if (!p) return { ownerId, portfolio: null, source: "recorded_rows_only" };
    const count = (map) => {
      const items = this.#itemsOf(map, p.id);
      return {
        total: items.length,
        published: items.filter((i) => i.status === "published").length,
        draft: items.filter((i) => i.status === "draft").length,
        verified: items.filter((i) => i.provenance !== "self_reported").length,
      };
    };
    return {
      ownerId, portfolioId: p.id, slug: p.slug, status: p.status,
      publishVersion: p.publishVersion,
      projects: count(this.projects), cvEntries: count(this.cvEntries),
      skills: {
        total: this.#itemsOf(this.skills, p.id).length,
        verified: this.#itemsOf(this.skills, p.id).filter((i) => i.provenance !== "self_reported").length,
      },
      source: "recorded_rows_only",
    };
  }
}
