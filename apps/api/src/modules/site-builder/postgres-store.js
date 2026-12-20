import { SiteBuilderError } from "./errors.js";
import { SiteBuilderStore } from "./store.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for SiteBuilder over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresSiteBuilderStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate({ storeOptions }); // SiteBuilderStore
 * Requires migrations 0001 + 0002 applied (0002 persists suspension,
 * domain attach time and the kill-switch history).
 *
 * Honest scope: SiteBuilderStore is synchronous over in-memory Maps,
 * so this adapter is the durable layer beside it, NOT a drop-in
 * store: hydrate() loads a snapshot at boot and the write methods
 * persist each record in the exact shapes the store produces.
 * Wiring every store mutation through to these writes (in FK order:
 * site -> taxonomies/content types -> terms/pages -> entries/menus,
 * homepage last) is host/coordinator work; nothing here claims the
 * live store is already database-backed, no DNS verification happens
 * here (domain status is stored exactly as the store decided it),
 * and no live PostgreSQL has been exercised by the tests (recording
 * fake pool).
 *
 * Isolation: sb_* tables carry no tenant_id and no RLS in 0001
 * (sites are the isolation unit, membership is sb_site_members), so
 * this adapter must only run on the service connection, never a
 * user-facing one. Role checks stay in the store.
 */

const SITE_COLS =
  "id, owner_id, slug, name, template_kind, locale, timezone, " +
  "audience_min_age, status, homepage_page_id, domain_hostname, " +
  "domain_status, domain_txt_name, domain_txt_value, domain_verified_at, " +
  "domain_attached_at, settings, suspension, status_before_suspension, " +
  "created_at, updated_at";
const ENTRY_COLS =
  "id, site_id, type_slug, title, slug, fields, visibility, seo, " +
  "parent_id, status, author_id, publish_at, published_at, created_at, updated_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
const json = (v) => (v === null || v === undefined ? null : JSON.stringify(v));

function toSite(r, members = {}) {
  return {
    id: r.id, ownerId: r.owner_id, slug: r.slug, name: r.name,
    templateKind: r.template_kind, locale: r.locale, timezone: r.timezone,
    audienceMinAge: r.audience_min_age, status: r.status, members,
    homepagePageId: r.homepage_page_id ?? null,
    domain: r.domain_hostname
      ? {
          hostname: r.domain_hostname, status: r.domain_status,
          txtName: r.domain_txt_name, txtValue: r.domain_txt_value,
          attachedAt: isoOpt(r.domain_attached_at),
          verifiedAt: isoOpt(r.domain_verified_at),
        }
      : null,
    settings: structuredClone(r.settings ?? {}),
    ...(r.suspension ? { suspension: structuredClone(r.suspension) } : {}),
    ...(r.status_before_suspension
      ? { statusBeforeSuspension: r.status_before_suspension } : {}),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function siteParams(s) {
  return [s.id, s.ownerId, s.slug, s.name, s.templateKind, s.locale,
    s.timezone, s.audienceMinAge, s.status, s.homepagePageId ?? null,
    s.domain?.hostname ?? null, s.domain?.status ?? null,
    s.domain?.txtName ?? null, s.domain?.txtValue ?? null,
    s.domain?.verifiedAt ?? null, s.domain?.attachedAt ?? null,
    json(s.settings ?? {}), json(s.suspension ?? null),
    s.statusBeforeSuspension ?? null, s.createdAt, s.updatedAt];
}
function toEntry(r, terms = {}, revisions = []) {
  return {
    id: r.id, siteId: r.site_id, typeSlug: r.type_slug, title: r.title,
    slug: r.slug, fields: structuredClone(r.fields ?? {}), terms,
    visibility: r.visibility,
    seo: r.seo ? structuredClone(r.seo) : null,
    parentId: r.parent_id ?? null, status: r.status,
    authorId: r.author_id, publishAt: isoOpt(r.publish_at),
    publishedAt: isoOpt(r.published_at), revisions,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

function mapDbError(err) {
  if (err instanceof SiteBuilderError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("verified_domain")) {
      return new SiteBuilderError("DOMAIN_TAKEN",
        "domain already verified on another site");
    }
    if (constraint.includes("slug")) {
      return new SiteBuilderError("DUPLICATE_SLUG",
        `slug taken (${constraint}); re-read and retry`);
    }
    return new SiteBuilderError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresSiteBuilderStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresSiteBuilderStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  /** Generic upsert by primary key for the simple record tables. */
  async #upsert(table, cols, params, conflict = "id") {
    const sets = cols.split(", ")
      .filter((col) => col !== conflict && col !== "created_at")
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    await this.db.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(params.length)}) ` +
        `ON CONFLICT (${conflict}) DO UPDATE SET ${sets}`,
      params);
  }

  // ---- sites + members ----

  /**
   * Upsert a site and replace its member set atomically. The
   * homepage page must already exist (FK) or homepagePageId must be
   * null until setHomepagePage runs after the pages are saved.
   */
  async upsertSite(site) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const sets = SITE_COLS.split(", ")
        .filter((col) => col !== "id" && col !== "created_at")
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      await tx.query(
        `INSERT INTO sb_sites (${SITE_COLS}) VALUES (${placeholders(21)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${sets}`,
        siteParams(site));
      await tx.query("DELETE FROM sb_site_members WHERE site_id = $1", [site.id]);
      for (const [userId, role] of Object.entries(site.members ?? {})) {
        await tx.query(
          "INSERT INTO sb_site_members (site_id, user_id, role) VALUES ($1,$2,$3)",
          [site.id, userId, role]);
      }
      return structuredClone(site);
    }));
  }

  async setHomepagePage(siteId, pageId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE sb_sites SET homepage_page_id = $2, updated_at = now() " +
          "WHERE id = $1 RETURNING id",
        [siteId, pageId]);
      if (!rows.length) throw new SiteBuilderError("NOT_FOUND", `no site: ${siteId}`);
      return { siteId, homepagePageId: pageId };
    });
  }

  // ---- structure records ----

  async upsertTaxonomy(taxonomy) {
    return this.#guard(async () => {
      await this.#upsert("sb_taxonomies",
        "id, site_id, slug, label, hierarchical, created_at",
        [taxonomy.id, taxonomy.siteId, taxonomy.slug, taxonomy.label,
          Boolean(taxonomy.hierarchical), taxonomy.createdAt]);
      return structuredClone(taxonomy);
    });
  }

  async upsertContentType(type) {
    return this.#guard(async () => {
      await this.#upsert("sb_content_types",
        "id, site_id, slug, label, fields, taxonomy_slugs, hierarchical, " +
          "requires_digital_delivery, created_at, updated_at",
        [type.id, type.siteId, type.slug, type.label,
          json(type.fields ?? []), type.taxonomies ?? [],
          Boolean(type.hierarchical), Boolean(type.requiresDigitalDelivery),
          type.createdAt, type.updatedAt]);
      return structuredClone(type);
    });
  }

  async upsertTerm(term) {
    return this.#guard(async () => {
      await this.#upsert("sb_terms",
        "id, site_id, taxonomy_id, slug, name, description, parent_id, created_at",
        [term.id, term.siteId, term.taxonomyId, term.slug, term.name,
          term.description ?? null, term.parentId ?? null, term.createdAt]);
      return structuredClone(term);
    });
  }

  async upsertPage(page) {
    return this.#guard(async () => {
      await this.#upsert("sb_pages",
        "id, site_id, slug, title, blocks, seo, status, created_at, updated_at",
        [page.id, page.siteId, page.slug, page.title,
          json(page.blocks ?? []), json(page.seo ?? null), page.status,
          page.createdAt, page.updatedAt]);
      return structuredClone(page);
    });
  }

  async upsertMenu(menu) {
    return this.#guard(async () => {
      await this.#upsert("sb_menus",
        "id, site_id, slug, label, items, created_at, updated_at",
        [menu.id, menu.siteId, menu.slug, menu.label,
          json(menu.items ?? []), menu.createdAt, menu.updatedAt]);
      return structuredClone(menu);
    });
  }

  /**
   * Upsert an entry with its term links and revision history
   * replaced atomically. Term slugs resolve to term rows in SQL; a
   * slug with no term row links nothing (the store validated it
   * exists, so a missing row means the term was not saved first).
   */
  async upsertEntry(entry) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const sets = ENTRY_COLS.split(", ")
        .filter((col) => col !== "id" && col !== "created_at")
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      await tx.query(
        `INSERT INTO sb_entries (${ENTRY_COLS}) VALUES (${placeholders(15)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${sets}`,
        [entry.id, entry.siteId, entry.typeSlug, entry.title, entry.slug,
          json(entry.fields ?? {}), entry.visibility, json(entry.seo ?? null),
          entry.parentId ?? null, entry.status, entry.authorId,
          entry.publishAt ?? null, entry.publishedAt ?? null,
          entry.createdAt, entry.updatedAt]);
      await tx.query("DELETE FROM sb_entry_terms WHERE entry_id = $1", [entry.id]);
      for (const [taxonomySlug, termSlugs] of Object.entries(entry.terms ?? {})) {
        if (!termSlugs.length) continue;
        await tx.query(
          "INSERT INTO sb_entry_terms (entry_id, term_id) " +
            "SELECT $1, t.id FROM sb_terms t " +
            "JOIN sb_taxonomies tax ON tax.id = t.taxonomy_id " +
            "WHERE t.site_id = $2 AND tax.slug = $3 AND t.slug = ANY($4::text[]) " +
            "ON CONFLICT DO NOTHING",
          [entry.id, entry.siteId, taxonomySlug, termSlugs]);
      }
      await tx.query(
        "DELETE FROM sb_entry_revisions WHERE entry_id = $1", [entry.id]);
      for (const [index, revision] of (entry.revisions ?? []).entries()) {
        await tx.query(
          "INSERT INTO sb_entry_revisions (id, entry_id, revision_index, " +
            "title, fields, terms, seo, created_by, created_at) " +
            `VALUES (${placeholders(9)})`,
          [`${entry.id}_rev_${index}`, entry.id, index, revision.title,
            json(revision.fields ?? {}), json(revision.terms ?? {}),
            json(revision.seo ?? null), revision.by, revision.at]);
      }
      return structuredClone(entry);
    }));
  }

  /** Delete one structure record by id; false when absent. */
  async deleteRecord(kind, id) {
    const tables = {
      entry: "sb_entries", page: "sb_pages", term: "sb_terms",
      contentType: "sb_content_types", taxonomy: "sb_taxonomies",
      menu: "sb_menus",
    };
    const table = tables[kind];
    if (!table) throw new SiteBuilderError("INVALID_ACTION", `unknown record kind: ${kind}`);
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `DELETE FROM ${table} WHERE id = $1 RETURNING id`, [id]);
      return rows.length > 0;
    });
  }

  async insertAudit(entry) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO sb_audit_log (id, site_id, actor_id, action, detail, created_at) " +
          `VALUES (${placeholders(6)}) ON CONFLICT (id) DO NOTHING`,
        [entry.id, entry.siteId, entry.actorId, entry.action,
          json(entry.detail ?? {}), entry.at]);
    });
  }

  /** Append one kill-switch change (flags derive from newest per flag). */
  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO sb_kill_switch_history (flag, value, actor_id, reason, created_at) " +
          `VALUES (${placeholders(5)})`,
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const sites = await this.db.query(
        `SELECT ${SITE_COLS} FROM sb_sites ORDER BY created_at, id`);
      const members = await this.db.query(
        "SELECT site_id, user_id, role FROM sb_site_members ORDER BY site_id, user_id");
      const taxonomies = await this.db.query(
        "SELECT id, site_id, slug, label, hierarchical, created_at " +
          "FROM sb_taxonomies ORDER BY created_at, id");
      const contentTypes = await this.db.query(
        "SELECT id, site_id, slug, label, fields, taxonomy_slugs, hierarchical, " +
          "requires_digital_delivery, created_at, updated_at " +
          "FROM sb_content_types ORDER BY created_at, id");
      const terms = await this.db.query(
        "SELECT t.id, t.site_id, t.taxonomy_id, tax.slug AS taxonomy_slug, " +
          "t.slug, t.name, t.description, t.parent_id, t.created_at " +
          "FROM sb_terms t JOIN sb_taxonomies tax ON tax.id = t.taxonomy_id " +
          "ORDER BY t.created_at, t.id");
      const pages = await this.db.query(
        "SELECT id, site_id, slug, title, blocks, seo, status, created_at, updated_at " +
          "FROM sb_pages ORDER BY created_at, id");
      const menus = await this.db.query(
        "SELECT id, site_id, slug, label, items, created_at, updated_at " +
          "FROM sb_menus ORDER BY created_at, id");
      const entries = await this.db.query(
        `SELECT ${ENTRY_COLS} FROM sb_entries ORDER BY created_at, id`);
      const entryTerms = await this.db.query(
        "SELECT et.entry_id, tax.slug AS taxonomy_slug, t.slug AS term_slug " +
          "FROM sb_entry_terms et JOIN sb_terms t ON t.id = et.term_id " +
          "JOIN sb_taxonomies tax ON tax.id = t.taxonomy_id " +
          "ORDER BY et.entry_id, tax.slug, t.slug");
      const revisions = await this.db.query(
        "SELECT entry_id, revision_index, title, fields, terms, seo, " +
          "created_by, created_at FROM sb_entry_revisions " +
          "ORDER BY entry_id, revision_index");
      const audit = await this.db.query(
        "SELECT id, site_id, actor_id, action, detail, created_at " +
          "FROM sb_audit_log ORDER BY created_at, id");
      const killSwitch = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM sb_kill_switch_history ORDER BY id");

      const membersBySite = new Map();
      for (const r of members.rows) {
        if (!membersBySite.has(r.site_id)) membersBySite.set(r.site_id, {});
        membersBySite.get(r.site_id)[r.user_id] = r.role;
      }
      const termsByEntry = new Map();
      for (const r of entryTerms.rows) {
        if (!termsByEntry.has(r.entry_id)) termsByEntry.set(r.entry_id, {});
        const byTaxonomy = termsByEntry.get(r.entry_id);
        (byTaxonomy[r.taxonomy_slug] ??= []).push(r.term_slug);
      }
      const revisionsByEntry = new Map();
      for (const r of revisions.rows) {
        if (!revisionsByEntry.has(r.entry_id)) revisionsByEntry.set(r.entry_id, []);
        revisionsByEntry.get(r.entry_id).push({
          at: iso(r.created_at), by: r.created_by, title: r.title,
          fields: structuredClone(r.fields ?? {}),
          terms: structuredClone(r.terms ?? {}),
          seo: r.seo ? structuredClone(r.seo) : null,
        });
      }
      return {
        sites: sites.rows.map((r) => toSite(r, membersBySite.get(r.id) ?? {})),
        taxonomies: taxonomies.rows.map((r) => ({
          id: r.id, siteId: r.site_id, slug: r.slug, label: r.label,
          hierarchical: r.hierarchical, createdAt: iso(r.created_at),
        })),
        contentTypes: contentTypes.rows.map((r) => ({
          id: r.id, siteId: r.site_id, slug: r.slug, label: r.label,
          fields: structuredClone(r.fields ?? []),
          taxonomies: [...(r.taxonomy_slugs ?? [])],
          hierarchical: r.hierarchical,
          requiresDigitalDelivery: r.requires_digital_delivery,
          createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
        })),
        terms: terms.rows.map((r) => ({
          id: r.id, siteId: r.site_id, taxonomyId: r.taxonomy_id,
          taxonomySlug: r.taxonomy_slug, slug: r.slug, name: r.name,
          description: r.description ?? null, parentId: r.parent_id ?? null,
          createdAt: iso(r.created_at),
        })),
        pages: pages.rows.map((r) => ({
          id: r.id, siteId: r.site_id, slug: r.slug, title: r.title,
          blocks: structuredClone(r.blocks ?? []),
          seo: r.seo ? structuredClone(r.seo) : null, status: r.status,
          createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
        })),
        menus: menus.rows.map((r) => ({
          id: r.id, siteId: r.site_id, slug: r.slug, label: r.label,
          items: structuredClone(r.items ?? []),
          createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
        })),
        entries: entries.rows.map((r) => toEntry(r,
          termsByEntry.get(r.id) ?? {}, revisionsByEntry.get(r.id) ?? [])),
        auditLog: audit.rows.map((r) => ({
          id: r.id, siteId: r.site_id, actorId: r.actor_id,
          action: r.action, detail: structuredClone(r.detail ?? {}),
          at: iso(r.created_at),
        })),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor_id,
          reason: r.reason ?? null, at: iso(r.created_at),
        })),
      };
    });
  }

  async hydrate({ storeOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const killSwitch = storeOptions.killSwitch ?? new KillSwitch();
    for (const record of snapshot.killSwitchHistory) {
      killSwitch.flags[record.flag] = record.value;
    }
    killSwitch.history = snapshot.killSwitchHistory;
    const store = new SiteBuilderStore({ ...storeOptions, killSwitch });
    for (const site of snapshot.sites) store.sites.set(site.id, site);
    for (const t of snapshot.taxonomies) store.taxonomies.set(t.id, t);
    for (const c of snapshot.contentTypes) store.contentTypes.set(c.id, c);
    for (const t of snapshot.terms) store.terms.set(t.id, t);
    for (const p of snapshot.pages) store.pages.set(p.id, p);
    for (const m of snapshot.menus) store.menus.set(m.id, m);
    for (const e of snapshot.entries) store.entries.set(e.id, e);
    store.auditLog = snapshot.auditLog;
    // seq mints every record id; never hand one out twice.
    const suffix = (id) => Number(/_(\d+)$/.exec(id)?.[1] ?? 0);
    store.seq = Math.max(0,
      ...[...store.sites.keys(), ...store.taxonomies.keys(),
        ...store.contentTypes.keys(), ...store.terms.keys(),
        ...store.pages.keys(), ...store.menus.keys(),
        ...store.entries.keys(),
        ...snapshot.auditLog.map((a) => a.id)].map(suffix));
    return store;
  }
}

export function createPostgresSiteBuilderStore(db) {
  return new PostgresSiteBuilderStore(db);
}
