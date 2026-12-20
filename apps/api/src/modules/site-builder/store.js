import { randomBytes } from "node:crypto";
import { DIGITAL_DELIVERY_TYPES, SITE_ROLES, VISIBILITIES, getTemplate } from "./catalog.js";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import {
  digitalOnlyErrors, isHostname, isValidSlug, slugify, validateBlocks,
  validateFieldDef, validateFieldValue, validateMenuItems, validateSeo,
} from "./validation.js";

const ROLE_RANK = { viewer: 0, author: 1, editor: 2, admin: 3, owner: 4 };
const clone = (v) => structuredClone(v);

/**
 * In-memory reference store. Production swaps the Maps for the tables in
 * migrations/ keeping these transitions/ownership rules as the contract.
 * Nothing here claims a live site, DNS verification or payment: domains stay
 * `pending_dns` until an injected external checker confirms the TXT token,
 * and imported/blueprint content always lands as drafts.
 */
export class SiteBuilderStore {
  constructor({ now = () => new Date().toISOString(), killSwitch = new KillSwitch(), limits = {} } = {}) {
    this.now = now; this.killSwitch = killSwitch;
    this.limits = { sitesPerOwner: 20, entriesPerSite: 10000, contentTypesPerSite: 50,
      taxonomiesPerSite: 30, termsPerTaxonomy: 2000, pagesPerSite: 500, ...limits };
    this.sites = new Map(); this.contentTypes = new Map(); this.taxonomies = new Map();
    this.terms = new Map(); this.entries = new Map(); this.pages = new Map();
    this.menus = new Map(); this.auditLog = [];
    this.seq = 0;
  }
  #id(prefix) { this.seq += 1; return `${prefix}_${this.seq}`; }
  #audit(siteId, actorId, action, detail = {}) {
    this.auditLog.push({ id: this.#id("audit"), siteId, actorId, action, detail, at: this.now() });
  }
  auditFor(siteId) { return clone(this.auditLog.filter((a) => a.siteId === siteId)); }

  // ---- sites & membership -------------------------------------------------
  #site(siteId) { const s = this.sites.get(siteId); if (!s) fail("NOT_FOUND", `no site: ${siteId}`); return s; }
  getSite(siteId) { return clone(this.#site(siteId)); }
  roleOf(site, actorId) {
    if (!actorId) return null;
    if (site.ownerId === actorId) return "owner";
    return site.members[actorId] ?? null;
  }
  #require(site, actorId, minRole) {
    const role = this.roleOf(site, actorId);
    if (!role || ROLE_RANK[role] < ROLE_RANK[minRole])
      fail("FORBIDDEN", `requires ${minRole} on this site`);
    return role;
  }
  #mutable(flag = "module") { this.killSwitch.assertEnabled(flag); }

  createSite({ ownerId, slug, name, templateKind, locale = "en", timezone = "UTC", audienceMinAge = 18 } = {}) {
    this.#mutable("siteCreation");
    if (!ownerId) fail("INVALID_SITE", "ownerId is required");
    if (!isValidSlug(slug) || slug.length < 3) fail("INVALID_SLUG", `invalid or reserved site slug: ${slug}`);
    if (typeof name !== "string" || name.trim().length < 2 || name.length > 100) fail("INVALID_SITE", "name must be 2-100 chars");
    if (!Number.isInteger(audienceMinAge) || audienceMinAge < 18 || audienceMinAge > 60)
      fail("INVALID_AUDIENCE", "audienceMinAge must be 18-60 (adult platform)");
    const template = getTemplate(templateKind);
    if (!template) {
      const errs = digitalOnlyErrors(templateKind);
      fail("UNKNOWN_TEMPLATE", errs[0] ?? `unknown template kind: ${templateKind}`);
    }
    if ([...this.sites.values()].some((s) => s.slug === slug)) fail("DUPLICATE_SLUG", `site slug taken: ${slug}`);
    if ([...this.sites.values()].filter((s) => s.ownerId === ownerId && s.status !== "archived").length >= this.limits.sitesPerOwner)
      fail("LIMIT_EXCEEDED", "sites per owner limit reached");
    const site = { id: this.#id("site"), ownerId, slug, name: name.trim(), templateKind, locale, timezone,
      audienceMinAge, status: "draft", members: {}, homepagePageId: null, domain: null,
      settings: { commentsEnabled: false, searchIndexable: true }, createdAt: this.now(), updatedAt: this.now() };
    this.sites.set(site.id, site);
    for (const t of template.taxonomies) this.#insertTaxonomy(site, t);
    for (const c of template.contentTypes) this.#insertContentType(site, c);
    for (const p of template.pages) {
      const pg = this.#insertPage(site, p);
      if (p.homepage) site.homepagePageId = pg.id;
    }
    this.#insertMenu(site, { slug: "main", label: "Main menu",
      items: template.pages.map((p) => ({ label: p.title, pageSlug: p.slug })) });
    this.#audit(site.id, ownerId, "site.created", { templateKind, slug });
    return this.getSite(site.id);
  }
  updateSite(actorId, siteId, patch = {}) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    if (patch.name !== undefined) {
      if (typeof patch.name !== "string" || patch.name.trim().length < 2 || patch.name.length > 100) fail("INVALID_SITE", "name must be 2-100 chars");
      site.name = patch.name.trim();
    }
    if (patch.locale !== undefined) site.locale = patch.locale;
    if (patch.timezone !== undefined) site.timezone = patch.timezone;
    if (patch.settings !== undefined) {
      if (typeof patch.settings !== "object" || Array.isArray(patch.settings)) fail("INVALID_SITE", "settings must be an object");
      site.settings = { ...site.settings, ...patch.settings };
    }
    if (patch.slug !== undefined && patch.slug !== site.slug) fail("IMMUTABLE_SLUG", "site slug is immutable (breaks links/SEO)");
    site.updatedAt = this.now();
    this.#audit(siteId, actorId, "site.updated");
    return this.getSite(siteId);
  }
  addMember(actorId, siteId, { userId, role } = {}) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    if (!userId || userId === site.ownerId) fail("INVALID_MEMBER", "userId required and must not be the owner");
    if (!SITE_ROLES.includes(role) || role === "owner") fail("INVALID_ROLE", `role must be one of: ${SITE_ROLES.slice(1).join(", ")}`);
    site.members[userId] = role;
    this.#audit(siteId, actorId, "member.added", { userId, role });
    return this.getSite(siteId);
  }
  removeMember(actorId, siteId, userId) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    if (userId === site.ownerId) fail("FORBIDDEN", "the owner cannot be removed");
    delete site.members[userId];
    this.#audit(siteId, actorId, "member.removed", { userId });
    return this.getSite(siteId);
  }
  publishSite(actorId, siteId) {
    this.#mutable("publishing");
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    if (site.status === "suspended") fail("INVALID_TRANSITION", "suspended sites cannot publish; ops must lift the suspension");
    if (site.status === "archived") fail("INVALID_TRANSITION", "archived sites cannot publish");
    const home = site.homepagePageId ? this.pages.get(site.homepagePageId) : null;
    if (!home || home.status !== "published")
      fail("HOMEPAGE_REQUIRED", "publish the homepage page before publishing the site");
    site.status = "published"; site.updatedAt = this.now();
    this.#audit(siteId, actorId, "site.published");
    return this.getSite(siteId);
  }
  unpublishSite(actorId, siteId) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    if (site.status !== "published") fail("INVALID_TRANSITION", `cannot unpublish from ${site.status}`);
    site.status = "draft"; site.updatedAt = this.now();
    this.#audit(siteId, actorId, "site.unpublished");
    return this.getSite(siteId);
  }
  /** Ops-only moderation. Suspended sites serve nothing publicly. */
  suspendSite(siteId, { opsId, reason } = {}) {
    const site = this.#site(siteId);
    if (!opsId || !reason) fail("REASON_REQUIRED", "suspension requires opsId and reason");
    site.statusBeforeSuspension = site.status === "suspended" ? site.statusBeforeSuspension : site.status;
    site.status = "suspended"; site.suspension = { by: opsId, reason, at: this.now() };
    this.#audit(siteId, opsId, "site.suspended", { reason });
    return this.getSite(siteId);
  }
  liftSuspension(siteId, { opsId } = {}) {
    const site = this.#site(siteId);
    if (!opsId) fail("ACTOR_REQUIRED", "opsId is required");
    if (site.status !== "suspended") fail("INVALID_TRANSITION", "site is not suspended");
    site.status = site.statusBeforeSuspension ?? "draft";
    delete site.suspension; delete site.statusBeforeSuspension;
    this.#audit(siteId, opsId, "site.suspension_lifted");
    return this.getSite(siteId);
  }
  attachDomain(actorId, siteId, domain) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "owner");
    if (!isHostname(domain)) fail("INVALID_DOMAIN", `invalid hostname: ${domain}`);
    if ([...this.sites.values()].some((s) => s.id !== siteId && s.domain?.hostname === domain && s.domain.status === "verified"))
      fail("DOMAIN_TAKEN", `domain already verified on another site: ${domain}`);
    // Honest: attaching never verifies. A TXT token must be proven externally.
    site.domain = { hostname: domain, status: "pending_dns",
      txtName: `_site-verify.${domain}`, txtValue: `site-verify=${randomBytes(16).toString("hex")}`,
      attachedAt: this.now(), verifiedAt: null };
    this.#audit(siteId, actorId, "domain.attached", { domain });
    return clone(site.domain);
  }
  /** checker(hostname, txtName, txtValue) must return true from a real DNS lookup. */
  verifyDomain(siteId, checker) {
    const site = this.#site(siteId);
    if (!site.domain) fail("NOT_FOUND", "no domain attached");
    if (typeof checker !== "function")
      fail("CHECKER_REQUIRED", "domain verification needs an external DNS checker; it is never assumed");
    const ok = checker(site.domain.hostname, site.domain.txtName, site.domain.txtValue) === true;
    if (ok) { site.domain.status = "verified"; site.domain.verifiedAt = this.now();
      this.#audit(siteId, "system", "domain.verified", { domain: site.domain.hostname }); }
    return clone(site.domain);
  }

  // ---- content types --------------------------------------------------------
  #typesOf(siteId) { return [...this.contentTypes.values()].filter((c) => c.siteId === siteId); }
  #type(siteId, slug) {
    const t = this.#typesOf(siteId).find((c) => c.slug === slug);
    if (!t) fail("NOT_FOUND", `no content type ${slug} on this site`);
    return t;
  }
  listContentTypes(siteId) { this.#site(siteId); return clone(this.#typesOf(siteId)); }
  #validateContentTypeDef(site, def) {
    const errors = [...digitalOnlyErrors(def?.kind ?? def?.slug)];
    if (!def || typeof def !== "object") return ["content type must be an object"];
    if (!isValidSlug(def.slug, { allowReserved: true })) errors.push(`invalid content type slug: ${def.slug}`);
    if (typeof def.label !== "string" || !def.label.trim() || def.label.length > 80) errors.push("label must be 1-80 chars");
    const fields = def.fields ?? [];
    if (!Array.isArray(fields) || fields.length > 60) errors.push("fields must be an array of at most 60");
    else {
      const seen = new Set();
      for (const fld of fields) {
        errors.push(...validateFieldDef(fld));
        if (seen.has(fld?.slug)) errors.push(`duplicate field slug: ${fld.slug}`);
        seen.add(fld?.slug);
        if (fld?.slug === "delivery-type" && fld.type === "select" &&
            fld.options?.some((o) => !DIGITAL_DELIVERY_TYPES.includes(o)))
          errors.push("delivery-type options must all be digital delivery types");
      }
    }
    for (const taxSlug of def.taxonomies ?? [])
      if (!this.#taxonomiesOf(site.id).some((t) => t.slug === taxSlug)) errors.push(`taxonomy not found: ${taxSlug}`);
    return errors;
  }
  #insertContentType(site, def) {
    const errors = this.#validateContentTypeDef(site, def);
    if (errors.length) fail("INVALID_CONTENT_TYPE", errors.join("; "));
    if (this.#typesOf(site.id).some((c) => c.slug === def.slug)) fail("DUPLICATE_SLUG", `content type exists: ${def.slug}`);
    if (this.#typesOf(site.id).length >= this.limits.contentTypesPerSite) fail("LIMIT_EXCEEDED", "content types per site limit reached");
    const rec = { id: this.#id("ctype"), siteId: site.id, slug: def.slug, label: def.label,
      fields: clone(def.fields ?? []), taxonomies: [...(def.taxonomies ?? [])],
      hierarchical: Boolean(def.hierarchical), requiresDigitalDelivery: Boolean(def.requiresDigitalDelivery),
      createdAt: this.now(), updatedAt: this.now() };
    this.contentTypes.set(rec.id, rec);
    return rec;
  }
  createContentType(actorId, siteId, def) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    const rec = this.#insertContentType(site, def);
    this.#audit(siteId, actorId, "content_type.created", { slug: def.slug });
    return clone(rec);
  }
  updateContentType(actorId, siteId, slug, patch = {}) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    const type = this.#type(siteId, slug);
    const next = { ...clone(type), ...patch, slug: type.slug };
    const errors = this.#validateContentTypeDef(site, next);
    if (errors.length) fail("INVALID_CONTENT_TYPE", errors.join("; "));
    const entries = [...this.entries.values()].filter((e) => e.siteId === siteId && e.typeSlug === slug);
    for (const old of type.fields) {
      const updated = next.fields.find((x) => x.slug === old.slug);
      const hasValues = entries.some((e) => e.fields[old.slug] !== undefined && e.fields[old.slug] !== null);
      if (!updated && hasValues) fail("FIELD_IN_USE", `field ${old.slug} has values and cannot be removed`);
      if (updated && updated.type !== old.type && hasValues) fail("FIELD_IN_USE", `field ${old.slug} has values; its type cannot change`);
    }
    Object.assign(type, { label: next.label, fields: clone(next.fields), taxonomies: [...next.taxonomies],
      hierarchical: Boolean(next.hierarchical), requiresDigitalDelivery: Boolean(next.requiresDigitalDelivery),
      updatedAt: this.now() });
    this.#audit(siteId, actorId, "content_type.updated", { slug });
    return clone(type);
  }
  deleteContentType(actorId, siteId, slug) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    const type = this.#type(siteId, slug);
    if ([...this.entries.values()].some((e) => e.siteId === siteId && e.typeSlug === slug))
      fail("TYPE_IN_USE", "content type has entries; archive/delete them first");
    this.contentTypes.delete(type.id);
    this.#audit(siteId, actorId, "content_type.deleted", { slug });
    return { deleted: slug };
  }

  // ---- taxonomies & terms ---------------------------------------------------
  #taxonomiesOf(siteId) { return [...this.taxonomies.values()].filter((t) => t.siteId === siteId); }
  #taxonomy(siteId, slug) {
    const t = this.#taxonomiesOf(siteId).find((x) => x.slug === slug);
    if (!t) fail("NOT_FOUND", `no taxonomy ${slug} on this site`);
    return t;
  }
  listTaxonomies(siteId) { this.#site(siteId); return clone(this.#taxonomiesOf(siteId)); }
  #insertTaxonomy(site, def) {
    if (!isValidSlug(def?.slug, { allowReserved: true })) fail("INVALID_TAXONOMY", `invalid taxonomy slug: ${def?.slug}`);
    if (typeof def.label !== "string" || !def.label.trim()) fail("INVALID_TAXONOMY", "label is required");
    if (this.#taxonomiesOf(site.id).some((t) => t.slug === def.slug)) fail("DUPLICATE_SLUG", `taxonomy exists: ${def.slug}`);
    if (this.#taxonomiesOf(site.id).length >= this.limits.taxonomiesPerSite) fail("LIMIT_EXCEEDED", "taxonomies per site limit reached");
    const rec = { id: this.#id("tax"), siteId: site.id, slug: def.slug, label: def.label,
      hierarchical: Boolean(def.hierarchical), createdAt: this.now() };
    this.taxonomies.set(rec.id, rec);
    return rec;
  }
  createTaxonomy(actorId, siteId, def) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    const rec = this.#insertTaxonomy(site, def);
    this.#audit(siteId, actorId, "taxonomy.created", { slug: def.slug });
    return clone(rec);
  }
  #termsOf(taxonomyId) { return [...this.terms.values()].filter((t) => t.taxonomyId === taxonomyId); }
  listTerms(siteId, taxonomySlug) {
    this.#site(siteId);
    return clone(this.#termsOf(this.#taxonomy(siteId, taxonomySlug).id));
  }
  createTerm(actorId, siteId, taxonomySlug, { name, slug, parentSlug = null, description = null } = {}) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "editor");
    const taxonomy = this.#taxonomy(siteId, taxonomySlug);
    if (typeof name !== "string" || !name.trim() || name.length > 100) fail("INVALID_TERM", "name must be 1-100 chars");
    const termSlug = slug ?? slugify(name);
    if (!isValidSlug(termSlug, { allowReserved: true })) fail("INVALID_SLUG", `invalid term slug: ${termSlug}`);
    const siblings = this.#termsOf(taxonomy.id);
    if (siblings.some((t) => t.slug === termSlug)) fail("DUPLICATE_SLUG", `term exists: ${termSlug}`);
    if (siblings.length >= this.limits.termsPerTaxonomy) fail("LIMIT_EXCEEDED", "terms per taxonomy limit reached");
    let parent = null;
    if (parentSlug) {
      if (!taxonomy.hierarchical) fail("NOT_HIERARCHICAL", `taxonomy ${taxonomySlug} is flat; terms cannot have parents`);
      parent = siblings.find((t) => t.slug === parentSlug);
      if (!parent) fail("NOT_FOUND", `no parent term: ${parentSlug}`);
    }
    const rec = { id: this.#id("term"), siteId, taxonomyId: taxonomy.id, taxonomySlug, slug: termSlug,
      name: name.trim(), description, parentId: parent?.id ?? null, createdAt: this.now() };
    this.terms.set(rec.id, rec);
    this.#audit(siteId, actorId, "term.created", { taxonomySlug, slug: termSlug });
    return clone(rec);
  }
  reparentTerm(actorId, siteId, taxonomySlug, termSlug, parentSlug) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "editor");
    const taxonomy = this.#taxonomy(siteId, taxonomySlug);
    if (!taxonomy.hierarchical) fail("NOT_HIERARCHICAL", `taxonomy ${taxonomySlug} is flat`);
    const terms = this.#termsOf(taxonomy.id);
    const term = terms.find((t) => t.slug === termSlug);
    if (!term) fail("NOT_FOUND", `no term: ${termSlug}`);
    let parent = null;
    if (parentSlug) {
      parent = terms.find((t) => t.slug === parentSlug);
      if (!parent) fail("NOT_FOUND", `no parent term: ${parentSlug}`);
      // Cycle check: walk up from the new parent; meeting the term means a loop.
      let cur = parent;
      while (cur) { if (cur.id === term.id) fail("TERM_CYCLE", "a term cannot be its own ancestor"); cur = terms.find((t) => t.id === cur.parentId); }
    }
    term.parentId = parent?.id ?? null;
    this.#audit(siteId, actorId, "term.reparented", { taxonomySlug, slug: termSlug, parentSlug });
    return clone(term);
  }
  deleteTerm(actorId, siteId, taxonomySlug, termSlug) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "editor");
    const taxonomy = this.#taxonomy(siteId, taxonomySlug);
    const term = this.#termsOf(taxonomy.id).find((t) => t.slug === termSlug);
    if (!term) fail("NOT_FOUND", `no term: ${termSlug}`);
    if (this.#termsOf(taxonomy.id).some((t) => t.parentId === term.id)) fail("TERM_IN_USE", "term has child terms");
    for (const e of this.entries.values())
      if (e.siteId === siteId && e.terms[taxonomySlug]?.includes(termSlug))
        e.terms[taxonomySlug] = e.terms[taxonomySlug].filter((s) => s !== termSlug);
    this.terms.delete(term.id);
    this.#audit(siteId, actorId, "term.deleted", { taxonomySlug, slug: termSlug });
    return { deleted: termSlug };
  }

  // ---- entries ---------------------------------------------------------------
  #validateEntryFields(site, type, fields, { selfId = null } = {}) {
    const errors = [...digitalOnlyErrors(type.slug, fields)];
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return ["fields must be an object"];
    const known = new Map(type.fields.map((x) => [x.slug, x]));
    for (const key of Object.keys(fields)) if (!known.has(key)) errors.push(`unknown field for ${type.slug}: ${key}`);
    for (const field of type.fields) {
      errors.push(...validateFieldValue(field, fields[field.slug]));
      const value = fields[field.slug];
      if (value === undefined || value === null || value === "") continue;
      if (field.unique && [...this.entries.values()].some((e) => e.id !== selfId && e.siteId === site.id &&
          e.typeSlug === type.slug && e.status !== "archived" && JSON.stringify(e.fields[field.slug]) === JSON.stringify(value)))
        errors.push(`${field.slug} must be unique within ${type.slug}`);
      if (field.type === "relation") {
        const target = this.entries.get(value);
        if (!target || target.siteId !== site.id || target.typeSlug !== field.relationType)
          errors.push(`${field.slug} must reference a ${field.relationType} entry on this site`);
      }
    }
    if (type.requiresDigitalDelivery && !DIGITAL_DELIVERY_TYPES.includes(fields["delivery-type"]))
      errors.push(`${type.slug} requires a digital delivery-type (${DIGITAL_DELIVERY_TYPES.join(", ")})`);
    return errors;
  }
  #validateEntryTerms(site, type, terms) {
    const errors = [];
    for (const [taxSlug, termSlugs] of Object.entries(terms ?? {})) {
      if (!type.taxonomies.includes(taxSlug)) { errors.push(`taxonomy ${taxSlug} is not attached to ${type.slug}`); continue; }
      const taxonomy = this.#taxonomy(site.id, taxSlug);
      const existing = new Set(this.#termsOf(taxonomy.id).map((t) => t.slug));
      if (!Array.isArray(termSlugs)) { errors.push(`terms.${taxSlug} must be an array`); continue; }
      for (const s of termSlugs) if (!existing.has(s)) errors.push(`term not found: ${taxSlug}/${s}`);
    }
    return errors;
  }
  #uniqueEntrySlug(siteId, typeSlug, base, selfId = null) {
    const taken = new Set([...this.entries.values()]
      .filter((e) => e.siteId === siteId && e.typeSlug === typeSlug && e.id !== selfId).map((e) => e.slug));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
  createEntry(actorId, siteId, { typeSlug, title, slug, fields = {}, terms = {}, visibility = "public", seo = null, parentId = null } = {}) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "author");
    const type = this.#type(siteId, typeSlug);
    if (typeof title !== "string" || !title.trim() || title.length > 200) fail("INVALID_ENTRY", "title must be 1-200 chars");
    if (!VISIBILITIES.includes(visibility)) fail("INVALID_ENTRY", `visibility must be one of: ${VISIBILITIES.join(", ")}`);
    if ([...this.entries.values()].filter((e) => e.siteId === siteId).length >= this.limits.entriesPerSite)
      fail("LIMIT_EXCEEDED", "entries per site limit reached");
    const errors = [...this.#validateEntryFields(site, type, fields),
      ...this.#validateEntryTerms(site, type, terms), ...validateSeo(seo)];
    if (parentId) {
      if (!type.hierarchical) fail("NOT_HIERARCHICAL", `${typeSlug} entries cannot have parents`);
      const parent = this.entries.get(parentId);
      if (!parent || parent.siteId !== siteId || parent.typeSlug !== typeSlug) fail("NOT_FOUND", "parent entry not found on this site/type");
    }
    if (errors.length) fail("INVALID_ENTRY", errors.join("; "));
    const baseSlug = slug ?? slugify(title);
    if (!isValidSlug(baseSlug, { allowReserved: true })) fail("INVALID_SLUG", `invalid entry slug: ${baseSlug}`);
    const rec = { id: this.#id("entry"), siteId, typeSlug, title: title.trim(),
      slug: slug ? baseSlug : this.#uniqueEntrySlug(siteId, typeSlug, baseSlug),
      fields: clone(fields), terms: clone(terms), visibility, seo: clone(seo), parentId,
      status: "draft", authorId: actorId, publishAt: null, publishedAt: null,
      revisions: [], createdAt: this.now(), updatedAt: this.now() };
    if (slug && [...this.entries.values()].some((e) => e.siteId === siteId && e.typeSlug === typeSlug && e.slug === slug))
      fail("DUPLICATE_SLUG", `entry slug taken in ${typeSlug}: ${slug}`);
    this.entries.set(rec.id, rec);
    this.#audit(siteId, actorId, "entry.created", { typeSlug, slug: rec.slug });
    return clone(rec);
  }
  #entry(entryId) { const e = this.entries.get(entryId); if (!e) fail("NOT_FOUND", `no entry: ${entryId}`); return e; }
  getEntry(entryId) { return clone(this.#entry(entryId)); }
  #canEditEntry(site, actorId, entry) {
    const role = this.#require(site, actorId, "author");
    if (ROLE_RANK[role] < ROLE_RANK.editor && entry.authorId !== actorId)
      fail("FORBIDDEN", "authors can only edit their own entries");
  }
  updateEntry(actorId, entryId, patch = {}) {
    this.#mutable();
    const entry = this.#entry(entryId);
    const site = this.#site(entry.siteId);
    this.#canEditEntry(site, actorId, entry);
    const type = this.#type(entry.siteId, entry.typeSlug);
    const nextFields = patch.fields !== undefined ? patch.fields : entry.fields;
    const nextTerms = patch.terms !== undefined ? patch.terms : entry.terms;
    const errors = [...this.#validateEntryFields(site, type, nextFields, { selfId: entryId }),
      ...this.#validateEntryTerms(site, type, nextTerms), ...validateSeo(patch.seo ?? entry.seo)];
    if (patch.title !== undefined && (typeof patch.title !== "string" || !patch.title.trim() || patch.title.length > 200))
      errors.push("title must be 1-200 chars");
    if (patch.visibility !== undefined && !VISIBILITIES.includes(patch.visibility)) errors.push("invalid visibility");
    if (errors.length) fail("INVALID_ENTRY", errors.join("; "));
    entry.revisions.push({ at: this.now(), by: actorId, title: entry.title,
      fields: clone(entry.fields), terms: clone(entry.terms), seo: clone(entry.seo) });
    if (patch.title !== undefined) entry.title = patch.title.trim();
    entry.fields = clone(nextFields); entry.terms = clone(nextTerms);
    if (patch.seo !== undefined) entry.seo = clone(patch.seo);
    if (patch.visibility !== undefined) entry.visibility = patch.visibility;
    entry.updatedAt = this.now();
    this.#audit(entry.siteId, actorId, "entry.updated", { entryId, revision: entry.revisions.length });
    return clone(entry);
  }
  restoreRevision(actorId, entryId, revisionIndex) {
    const entry = this.#entry(entryId);
    const rev = entry.revisions[revisionIndex];
    if (!rev) fail("NOT_FOUND", `no revision ${revisionIndex}`);
    return this.updateEntry(actorId, entryId, { title: rev.title, fields: clone(rev.fields), terms: clone(rev.terms), seo: clone(rev.seo) });
  }
  transitionEntry(actorId, entryId, action, { publishAt = null } = {}) {
    this.#mutable(action === "publish" ? "publishing" : "module");
    const entry = this.#entry(entryId);
    const site = this.#site(entry.siteId);
    const role = this.#require(site, actorId, "author");
    const editor = ROLE_RANK[role] >= ROLE_RANK.editor;
    const from = entry.status;
    const go = (to, allowed) => {
      if (!allowed.includes(from)) fail("INVALID_TRANSITION", `cannot ${action} from ${from}`);
      entry.status = to;
    };
    switch (action) {
      case "submit": this.#canEditEntry(site, actorId, entry); go("in_review", ["draft"]); break;
      case "reject": if (!editor) fail("FORBIDDEN", "only editors can reject"); go("draft", ["in_review"]); break;
      case "publish": {
        if (!editor) fail("FORBIDDEN", "only editors/admins/owner can publish");
        if (publishAt && Number.isNaN(Date.parse(publishAt))) fail("INVALID_ENTRY", "publishAt must be an ISO datetime");
        const future = publishAt && Date.parse(publishAt) > Date.parse(this.now());
        go(future ? "scheduled" : "published", ["draft", "in_review", "scheduled"]);
        entry.publishAt = publishAt;
        if (!future) entry.publishedAt = this.now();
        break;
      }
      case "unpublish": if (!editor) fail("FORBIDDEN", "only editors can unpublish"); go("draft", ["published", "scheduled"]); entry.publishAt = null; break;
      case "archive": if (!editor && entry.authorId !== actorId) fail("FORBIDDEN", "not your entry");
        go("archived", ["draft", "in_review", "scheduled", "published"]); break;
      case "restore": if (!editor) fail("FORBIDDEN", "only editors can restore"); go("draft", ["archived"]); break;
      default: fail("INVALID_ACTION", `unknown action: ${action}`);
    }
    entry.updatedAt = this.now();
    this.#audit(entry.siteId, actorId, `entry.${action}`, { entryId, from, to: entry.status });
    return clone(entry);
  }
  /** System job: publish scheduled entries whose time has come. Returns count. */
  publishDue(atIso = this.now()) {
    this.killSwitch.assertEnabled("publishing");
    let count = 0;
    for (const e of this.entries.values())
      if (e.status === "scheduled" && e.publishAt && Date.parse(e.publishAt) <= Date.parse(atIso)) {
        e.status = "published"; e.publishedAt = atIso; count += 1;
        this.#audit(e.siteId, "system", "entry.publish", { entryId: e.id, scheduled: true });
      }
    return count;
  }
  deleteEntry(actorId, entryId) {
    this.#mutable();
    const entry = this.#entry(entryId);
    const site = this.#site(entry.siteId);
    const role = this.#require(site, actorId, "author");
    if (ROLE_RANK[role] < ROLE_RANK.editor && !(entry.authorId === actorId && entry.status === "draft"))
      fail("FORBIDDEN", "authors can only delete their own drafts");
    this.entries.delete(entryId);
    this.#audit(entry.siteId, actorId, "entry.deleted", { entryId });
    return { deleted: entryId };
  }
  /**
   * Public/member-aware query. Drafts etc. only with includeDrafts + editor
   * role. Members-visibility needs a site member (or isMember flag from the
   * membership module); private needs editor+.
   */
  queryEntries(siteId, { typeSlug = null, viewerId = null, isMember = false, taxonomy = null,
    termSlug = null, search = null, sort = "newest", limit = 20, offset = 0, includeDrafts = false } = {}) {
    const site = this.#site(siteId);
    const role = this.roleOf(site, viewerId);
    const staff = role && ROLE_RANK[role] >= ROLE_RANK.editor;
    if (includeDrafts && !staff) fail("FORBIDDEN", "includeDrafts requires editor role");
    if (!includeDrafts && site.status !== "published" && !staff) return { total: 0, items: [] };
    const cappedLimit = Math.min(Math.max(1, limit), 100);
    let items = [...this.entries.values()].filter((e) => e.siteId === siteId);
    if (typeSlug) items = items.filter((e) => e.typeSlug === typeSlug);
    if (!includeDrafts) items = items.filter((e) => e.status === "published" &&
      (e.visibility === "public" || (e.visibility === "members" && (isMember || role)) ||
       (e.visibility === "private" && staff)));
    if (taxonomy && termSlug) items = items.filter((e) => e.terms[taxonomy]?.includes(termSlug));
    if (search) {
      const q = String(search).toLowerCase();
      items = items.filter((e) => e.title.toLowerCase().includes(q) ||
        Object.values(e.fields).some((v) => typeof v === "string" && v.toLowerCase().includes(q)));
    }
    items.sort((a, b) => sort === "title" ? a.title.localeCompare(b.title)
      : sort === "oldest" ? a.createdAt.localeCompare(b.createdAt)
      : b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const total = items.length;
    return { total, items: clone(items.slice(offset, offset + cappedLimit)) };
  }

  // ---- pages & menus ----------------------------------------------------------
  #pagesOf(siteId) { return [...this.pages.values()].filter((p) => p.siteId === siteId); }
  listPages(siteId) { this.#site(siteId); return clone(this.#pagesOf(siteId)); }
  #insertPage(site, def) {
    if (!isValidSlug(def?.slug, { allowReserved: true })) fail("INVALID_PAGE", `invalid page slug: ${def?.slug}`);
    if (typeof def.title !== "string" || !def.title.trim() || def.title.length > 200) fail("INVALID_PAGE", "title must be 1-200 chars");
    if (this.#pagesOf(site.id).some((p) => p.slug === def.slug)) fail("DUPLICATE_SLUG", `page exists: ${def.slug}`);
    if (this.#pagesOf(site.id).length >= this.limits.pagesPerSite) fail("LIMIT_EXCEEDED", "pages per site limit reached");
    const contentTypes = new Set(this.#typesOf(site.id).map((c) => c.slug));
    const v = validateBlocks(def.blocks ?? [], { contentTypes });
    if (!v.ok) fail("INVALID_BLOCKS", v.errors.join("; "));
    const seoErrors = validateSeo(def.seo);
    if (seoErrors.length) fail("INVALID_PAGE", seoErrors.join("; "));
    const rec = { id: this.#id("page"), siteId: site.id, slug: def.slug, title: def.title.trim(),
      blocks: clone(def.blocks ?? []), seo: clone(def.seo ?? null), status: "draft",
      createdAt: this.now(), updatedAt: this.now() };
    this.pages.set(rec.id, rec);
    return rec;
  }
  createPage(actorId, siteId, def) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "editor");
    const rec = this.#insertPage(site, def);
    if (def.homepage) site.homepagePageId = rec.id;
    this.#audit(siteId, actorId, "page.created", { slug: def.slug });
    return clone(rec);
  }
  #page(siteId, slug) {
    const p = this.#pagesOf(siteId).find((x) => x.slug === slug);
    if (!p) fail("NOT_FOUND", `no page ${slug} on this site`);
    return p;
  }
  updatePage(actorId, siteId, slug, patch = {}) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "editor");
    const pg = this.#page(siteId, slug);
    if (patch.blocks !== undefined) {
      const v = validateBlocks(patch.blocks, { contentTypes: new Set(this.#typesOf(siteId).map((c) => c.slug)) });
      if (!v.ok) fail("INVALID_BLOCKS", v.errors.join("; "));
      pg.blocks = clone(patch.blocks);
    }
    if (patch.title !== undefined) {
      if (typeof patch.title !== "string" || !patch.title.trim() || patch.title.length > 200) fail("INVALID_PAGE", "title must be 1-200 chars");
      pg.title = patch.title.trim();
    }
    if (patch.seo !== undefined) {
      const errs = validateSeo(patch.seo);
      if (errs.length) fail("INVALID_PAGE", errs.join("; "));
      pg.seo = clone(patch.seo);
    }
    if (patch.homepage) site.homepagePageId = pg.id;
    pg.updatedAt = this.now();
    this.#audit(siteId, actorId, "page.updated", { slug });
    return clone(pg);
  }
  transitionPage(actorId, siteId, slug, action) {
    this.#mutable(action === "publish" ? "publishing" : "module");
    const site = this.#site(siteId); this.#require(site, actorId, "editor");
    const pg = this.#page(siteId, slug);
    const map = { publish: ["published", ["draft", "archived"]], unpublish: ["draft", ["published"]],
      archive: ["archived", ["draft", "published"]] };
    const rule = map[action];
    if (!rule) fail("INVALID_ACTION", `unknown action: ${action}`);
    if (!rule[1].includes(pg.status)) fail("INVALID_TRANSITION", `cannot ${action} a ${pg.status} page`);
    if (action === "archive" && site.homepagePageId === pg.id && site.status === "published")
      fail("HOMEPAGE_REQUIRED", "cannot archive the homepage of a published site");
    pg.status = rule[0]; pg.updatedAt = this.now();
    this.#audit(siteId, actorId, `page.${action}`, { slug });
    return clone(pg);
  }
  deletePage(actorId, siteId, slug) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    const pg = this.#page(siteId, slug);
    if (site.homepagePageId === pg.id) fail("HOMEPAGE_REQUIRED", "set another homepage before deleting this page");
    this.pages.delete(pg.id);
    this.#audit(siteId, actorId, "page.deleted", { slug });
    return { deleted: slug };
  }
  #insertMenu(site, def) {
    if (!isValidSlug(def?.slug, { allowReserved: true })) fail("INVALID_MENU", `invalid menu slug: ${def?.slug}`);
    if ([...this.menus.values()].some((m) => m.siteId === site.id && m.slug === def.slug))
      fail("DUPLICATE_SLUG", `menu exists: ${def.slug}`);
    const v = validateMenuItems(def.items ?? [], { pageSlugs: new Set(this.#pagesOf(site.id).map((p) => p.slug)) });
    if (!v.ok) fail("INVALID_MENU", v.errors.join("; "));
    const rec = { id: this.#id("menu"), siteId: site.id, slug: def.slug, label: def.label ?? def.slug,
      items: clone(def.items ?? []), createdAt: this.now(), updatedAt: this.now() };
    this.menus.set(rec.id, rec);
    return rec;
  }
  upsertMenu(actorId, siteId, def) {
    this.#mutable();
    const site = this.#site(siteId); this.#require(site, actorId, "editor");
    const existing = [...this.menus.values()].find((m) => m.siteId === siteId && m.slug === def?.slug);
    if (!existing) { const rec = this.#insertMenu(site, def); this.#audit(siteId, actorId, "menu.created", { slug: def.slug }); return clone(rec); }
    const v = validateMenuItems(def.items ?? [], { pageSlugs: new Set(this.#pagesOf(siteId).map((p) => p.slug)) });
    if (!v.ok) fail("INVALID_MENU", v.errors.join("; "));
    existing.items = clone(def.items ?? []);
    if (def.label) existing.label = def.label;
    existing.updatedAt = this.now();
    this.#audit(siteId, actorId, "menu.updated", { slug: def.slug });
    return clone(existing);
  }
  listMenus(siteId) { this.#site(siteId); return clone([...this.menus.values()].filter((m) => m.siteId === siteId)); }

  // ---- export / import ---------------------------------------------------------
  exportSite(actorId, siteId) {
    const site = this.#site(siteId); this.#require(site, actorId, "admin");
    return { format: "site-builder-blueprint", version: 1, exportedAt: this.now(),
      site: { name: site.name, templateKind: site.templateKind, locale: site.locale,
        timezone: site.timezone, audienceMinAge: site.audienceMinAge, settings: clone(site.settings) },
      taxonomies: this.listTaxonomies(siteId).map(({ slug, label, hierarchical }) => ({ slug, label, hierarchical })),
      terms: [...this.terms.values()].filter((t) => t.siteId === siteId)
        .map((t) => ({ taxonomySlug: t.taxonomySlug, slug: t.slug, name: t.name, description: t.description,
          parentSlug: [...this.terms.values()].find((x) => x.id === t.parentId)?.slug ?? null })),
      contentTypes: this.listContentTypes(siteId).map(({ slug, label, fields, taxonomies, hierarchical, requiresDigitalDelivery }) =>
        ({ slug, label, fields, taxonomies, hierarchical, requiresDigitalDelivery })),
      pages: this.listPages(siteId).map((p) => ({ slug: p.slug, title: p.title, blocks: p.blocks, seo: p.seo,
        homepage: site.homepagePageId === p.id })),
      menus: this.listMenus(siteId).map(({ slug, label, items }) => ({ slug, label, items })),
      entries: [...this.entries.values()].filter((e) => e.siteId === siteId)
        .map((e) => ({ typeSlug: e.typeSlug, title: e.title, slug: e.slug, fields: clone(e.fields),
          terms: clone(e.terms), visibility: e.visibility, seo: clone(e.seo) })) };
  }
  /** Import a blueprint as a NEW draft site. Content never imports as published. */
  importSite(ownerId, { slug, name, blueprint } = {}) {
    if (!blueprint || blueprint.format !== "site-builder-blueprint" || blueprint.version !== 1)
      fail("INVALID_BLUEPRINT", "expected a site-builder-blueprint v1");
    const site = this.createSite({ ownerId, slug, name: name ?? blueprint.site?.name,
      templateKind: blueprint.site?.templateKind, locale: blueprint.site?.locale,
      timezone: blueprint.site?.timezone, audienceMinAge: blueprint.site?.audienceMinAge ?? 18 });
    const siteRec = this.#site(site.id);
    // Replace template scaffolding with blueprint structure (still all draft).
    for (const c of this.#typesOf(site.id)) this.contentTypes.delete(c.id);
    for (const t of this.#taxonomiesOf(site.id)) this.taxonomies.delete(t.id);
    for (const p of this.#pagesOf(site.id)) this.pages.delete(p.id);
    for (const m of [...this.menus.values()].filter((x) => x.siteId === site.id)) this.menus.delete(m.id);
    siteRec.homepagePageId = null;
    for (const t of blueprint.taxonomies ?? []) this.#insertTaxonomy(siteRec, t);
    for (const c of blueprint.contentTypes ?? []) this.#insertContentType(siteRec, c);
    const pendingTerms = [...(blueprint.terms ?? [])];
    for (let guard = 0; pendingTerms.length && guard < 10; guard += 1)
      for (let i = pendingTerms.length - 1; i >= 0; i -= 1) {
        const t = pendingTerms[i];
        try { this.createTerm(ownerId, site.id, t.taxonomySlug, t); pendingTerms.splice(i, 1); }
        catch (err) { if (err.code !== "NOT_FOUND") throw err; }
      }
    if (pendingTerms.length) fail("INVALID_BLUEPRINT", "terms reference missing parents/taxonomies");
    for (const p of blueprint.pages ?? []) {
      const rec = this.#insertPage(siteRec, p);
      if (p.homepage) siteRec.homepagePageId = rec.id;
    }
    for (const m of blueprint.menus ?? []) this.#insertMenu(siteRec, m);
    for (const e of blueprint.entries ?? []) this.createEntry(ownerId, site.id, e);
    this.#audit(site.id, ownerId, "site.imported", { entries: (blueprint.entries ?? []).length });
    return this.getSite(site.id);
  }
}
