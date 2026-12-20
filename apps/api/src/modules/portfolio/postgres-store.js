import { PortfolioError } from "./errors.js";
import { PortfolioService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Portfolio over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresPortfolioStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate();  // PortfolioService, restored
 * Requires migrations 0001 + 0002 applied (0002 adds the kill-switch
 * and create-idempotency tables 0001 lacked).
 *
 * Honest scope: PortfolioService is synchronous over in-memory Maps,
 * so this adapter is the durable layer beside it, NOT a drop-in
 * store: hydrate() loads a snapshot at boot and the write methods
 * persist each record in the exact shapes the service produces.
 * Wiring every service mutation through to these writes (or making
 * the service async) is host/coordinator work; nothing here claims
 * the live service is already database-backed, and no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * Public-site honesty is preserved structurally: publish snapshots
 * are immutable rows (insert-only, one per publish version);
 * hydrate() re-attaches the latest as publishedSnapshot and the
 * full publishHistory, and the service still serves the public
 * site/CV only from that snapshot while status is 'published' --
 * drafts, private items and contact fields the owner did not opt
 * in never enter it. upsertPortfolio also inserts the current
 * snapshot row when one exists, so call it after publishSite.
 *
 * Isolation: portfolio tables have no tenant_id and no RLS in 0001
 * (rows are owner-scoped by the service, contact fields private by
 * default), so this adapter must only run on the service
 * connection, never a user-facing one. A taken slug maps to
 * SLUG_TAKEN (slugs are never reused, even after archiving).
 */

const PORTFOLIO_COLS =
  "id, owner_id, slug, display_name, headline, bio, location_text, " +
  "avatar_file_ref, contact_email, contact_phone, show_email, show_phone, " +
  "links, theme, sections, status, publish_version, first_published_at, " +
  "published_at, suspension_reason, version, created_at, updated_at";
const SNAPSHOT_COLS =
  "portfolio_id, publish_version, content_hash, content, published_by, published_at";
const PROJECT_COLS =
  "id, portfolio_id, owner_id, slug, title, summary, description, role, " +
  "skills, live_url, repo_url, media, start_date, end_date, current, " +
  "featured, visibility, sort_order, status, provenance, verified_by, " +
  "verified_at, evidence_ref, version, created_at, updated_at";
const CV_COLS =
  "id, portfolio_id, owner_id, type, title, organization, location_text, " +
  "description, highlights, level, credential_id, credential_url, " +
  "start_date, end_date, current, expires_date, visibility, sort_order, " +
  "status, provenance, verified_by, verified_at, evidence_ref, version, " +
  "created_at, updated_at";
const SKILL_COLS =
  "id, portfolio_id, owner_id, name, level, years_experience, visibility, " +
  "provenance, verified_by, verified_at, evidence_ref, version, " +
  "created_at, updated_at";
const REPORT_COLS =
  "id, portfolio_id, reporter_id, reason, detail, status, resolution, " +
  "resolved_by, resolved_at, created_at, updated_at";
const AUDIT_COLS = "id, portfolio_id, actor_id, action, entity_kind, entity_id, detail, at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
/** DATE column -> YYYY-MM-DD (pg parses DATE to local-midnight Date). */
function dateOnly(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (n) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}
function num(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`portfolio ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value, field) {
  return value === null || value === undefined ? null : num(value, field);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

function provenance(r) {
  return {
    provenance: r.provenance, verifiedBy: r.verified_by ?? null,
    verifiedAt: isoOpt(r.verified_at), evidenceRef: r.evidence_ref ?? null,
  };
}
function toPortfolio(r, publishedSnapshot = null, publishHistory = []) {
  return {
    id: r.id, ownerId: r.owner_id, slug: r.slug,
    displayName: r.display_name, headline: r.headline ?? null,
    bio: r.bio ?? null, locationText: r.location_text ?? null,
    avatarFileRef: r.avatar_file_ref ?? null,
    contactEmail: r.contact_email ?? null,
    contactPhone: r.contact_phone ?? null,
    showEmail: Boolean(r.show_email), showPhone: Boolean(r.show_phone),
    links: json(r.links) ?? [], theme: r.theme,
    sections: json(r.sections) ?? [], status: r.status,
    version: num(r.version, "version"),
    publishVersion: num(r.publish_version, "publish_version"),
    publishedSnapshot, publishHistory,
    firstPublishedAt: isoOpt(r.first_published_at),
    publishedAt: isoOpt(r.published_at),
    suspensionReason: r.suspension_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function portfolioParams(p) {
  return [p.id, p.ownerId, p.slug, p.displayName, p.headline ?? null,
    p.bio ?? null, p.locationText ?? null, p.avatarFileRef ?? null,
    p.contactEmail ?? null, p.contactPhone ?? null, Boolean(p.showEmail),
    Boolean(p.showPhone), JSON.stringify(p.links ?? []), p.theme,
    JSON.stringify(p.sections ?? []), p.status, p.publishVersion,
    p.firstPublishedAt ?? null, p.publishedAt ?? null,
    p.suspensionReason ?? null, p.version, p.createdAt, p.updatedAt];
}
function toProject(r) {
  return {
    id: r.id, portfolioId: r.portfolio_id, ownerId: r.owner_id, slug: r.slug,
    title: r.title, summary: r.summary ?? null,
    description: r.description ?? null, role: r.role ?? null,
    skills: [...(r.skills ?? [])], liveUrl: r.live_url ?? null,
    repoUrl: r.repo_url ?? null, media: json(r.media) ?? [],
    startDate: dateOnly(r.start_date), endDate: dateOnly(r.end_date),
    current: Boolean(r.current), featured: Boolean(r.featured),
    visibility: r.visibility, sortOrder: num(r.sort_order, "sort_order"),
    status: r.status, ...provenance(r), version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function projectParams(i) {
  return [i.id, i.portfolioId, i.ownerId, i.slug, i.title, i.summary ?? null,
    i.description ?? null, i.role ?? null, [...(i.skills ?? [])],
    i.liveUrl ?? null, i.repoUrl ?? null, JSON.stringify(i.media ?? []),
    i.startDate ?? null, i.endDate ?? null, Boolean(i.current),
    Boolean(i.featured), i.visibility, i.sortOrder, i.status, i.provenance,
    i.verifiedBy ?? null, i.verifiedAt ?? null, i.evidenceRef ?? null,
    i.version, i.createdAt, i.updatedAt];
}
function toCvEntry(r) {
  return {
    id: r.id, portfolioId: r.portfolio_id, ownerId: r.owner_id, type: r.type,
    title: r.title, organization: r.organization ?? null,
    locationText: r.location_text ?? null, description: r.description ?? null,
    highlights: [...(r.highlights ?? [])], level: r.level ?? null,
    credentialId: r.credential_id ?? null,
    credentialUrl: r.credential_url ?? null,
    startDate: dateOnly(r.start_date), endDate: dateOnly(r.end_date),
    current: Boolean(r.current), expiresDate: dateOnly(r.expires_date),
    visibility: r.visibility, sortOrder: num(r.sort_order, "sort_order"),
    status: r.status, ...provenance(r), version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function cvParams(i) {
  return [i.id, i.portfolioId, i.ownerId, i.type, i.title,
    i.organization ?? null, i.locationText ?? null, i.description ?? null,
    [...(i.highlights ?? [])], i.level ?? null, i.credentialId ?? null,
    i.credentialUrl ?? null, i.startDate ?? null, i.endDate ?? null,
    Boolean(i.current), i.expiresDate ?? null, i.visibility, i.sortOrder,
    i.status, i.provenance, i.verifiedBy ?? null, i.verifiedAt ?? null,
    i.evidenceRef ?? null, i.version, i.createdAt, i.updatedAt];
}
function toSkill(r) {
  return {
    id: r.id, portfolioId: r.portfolio_id, ownerId: r.owner_id, name: r.name,
    level: r.level, yearsExperience: numOpt(r.years_experience, "years_experience"),
    visibility: r.visibility, ...provenance(r),
    version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function skillParams(i) {
  return [i.id, i.portfolioId, i.ownerId, i.name, i.level,
    i.yearsExperience ?? null, i.visibility, i.provenance,
    i.verifiedBy ?? null, i.verifiedAt ?? null, i.evidenceRef ?? null,
    i.version, i.createdAt, i.updatedAt];
}
function toReport(r) {
  return {
    id: r.id, portfolioId: r.portfolio_id, reporterId: r.reporter_id,
    reason: r.reason, detail: r.detail, status: r.status,
    resolution: r.resolution ?? null, resolvedBy: r.resolved_by ?? null,
    resolvedAt: isoOpt(r.resolved_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function reportParams(r) {
  return [r.id, r.portfolioId, r.reporterId, r.reason, r.detail, r.status,
    r.resolution ?? null, r.resolvedBy ?? null, r.resolvedAt ?? null,
    r.createdAt, r.updatedAt];
}
function toAudit(r) {
  return {
    id: r.id, actorId: r.actor_id, action: r.action,
    portfolioId: r.portfolio_id, entityKind: r.entity_kind,
    entityId: r.entity_id, detail: json(r.detail) ?? {}, at: iso(r.at),
  };
}

function mapDbError(err) {
  if (err instanceof PortfolioError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("slug")) {
      return new PortfolioError("SLUG_TAKEN",
        "slug is already taken (slugs are never reused, even after archiving)");
    }
    return new PortfolioError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

export class PostgresPortfolioStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresPortfolioStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #run(fn) {
    try { return await fn(this.db); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #upsert(q, table, cols, params) {
    const list = cols.split(", ");
    const sets = list.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
    await q.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(list.length)}) ` +
        `ON CONFLICT (id) DO UPDATE SET ${sets}`,
      params);
  }

  /**
   * Upsert the portfolio row and, when it carries a published
   * snapshot, insert that immutable snapshot row (insert-only: an
   * existing publish version is never rewritten). The snapshot's
   * publisher comes from publishHistory when recorded.
   */
  async upsertPortfolio(portfolio) {
    return this.#run(() => this.db.transaction(async (tx) => {
      await this.#upsert(tx, "portfolios", PORTFOLIO_COLS, portfolioParams(portfolio));
      const snap = portfolio.publishedSnapshot;
      if (snap) {
        const history = (portfolio.publishHistory ?? [])
          .find((h) => h.publishVersion === snap.publishVersion);
        await tx.query(
          `INSERT INTO portfolio_publish_snapshots (${SNAPSHOT_COLS}) ` +
            `VALUES (${placeholders(6)}) ` +
            "ON CONFLICT (portfolio_id, publish_version) DO NOTHING",
          [portfolio.id, snap.publishVersion, snap.contentHash,
            JSON.stringify(snap.content), history?.by ?? portfolio.ownerId,
            snap.publishedAt]);
      }
      return structuredClone(portfolio);
    }));
  }

  async upsertProject(project) {
    return this.#run(async (q) => {
      await this.#upsert(q, "portfolio_projects", PROJECT_COLS, projectParams(project));
      return structuredClone(project);
    });
  }

  async upsertCvEntry(entry) {
    return this.#run(async (q) => {
      await this.#upsert(q, "portfolio_cv_entries", CV_COLS, cvParams(entry));
      return structuredClone(entry);
    });
  }

  async upsertSkill(skill) {
    return this.#run(async (q) => {
      await this.#upsert(q, "portfolio_skills", SKILL_COLS, skillParams(skill));
      return structuredClone(skill);
    });
  }

  /** Hard delete, exactly like removeSkill's Map delete. */
  async deleteSkill(skillId) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        "DELETE FROM portfolio_skills WHERE id = $1 RETURNING id", [skillId]);
      return rows.length > 0;
    });
  }

  async upsertReport(report) {
    return this.#run(async (q) => {
      await this.#upsert(q, "portfolio_reports", REPORT_COLS, reportParams(report));
      return structuredClone(report);
    });
  }

  async insertAudit(event) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO portfolio_audit_log (${AUDIT_COLS}) VALUES (${placeholders(8)}) ` +
          "ON CONFLICT (id) DO NOTHING RETURNING id",
        [event.id, event.portfolioId, event.actorId, event.action,
          event.entityKind, event.entityId,
          JSON.stringify(event.detail ?? {}), event.at]);
      return rows.length > 0;
    });
  }

  /** Persist one create-idempotency record (map key -> fingerprint+result). */
  async putIdempotency(mapKey, record) {
    return this.#run(async (q) => {
      await q.query(
        "INSERT INTO portfolio_idempotency (map_key, fingerprint, result) " +
          "VALUES ($1,$2,$3) ON CONFLICT (map_key) DO NOTHING",
        [mapKey, record.fingerprint, JSON.stringify(record.result)]);
    });
  }

  async setKillSwitchFlag(flag, enabled, { by = null, reason = null, at } = {}) {
    return this.#run(async (q) => {
      await q.query(
        "INSERT INTO portfolio_kill_switch (flag, enabled, changed_by, reason, changed_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (flag) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, " +
          "reason = EXCLUDED.reason, changed_at = EXCLUDED.changed_at",
        [flag, Boolean(enabled), by, reason, at ?? new Date().toISOString()]);
    });
  }

  // ---------- snapshot / hydrate ----------

  async loadSnapshot() {
    return this.#run(async (q) => {
      const portfolios = await q.query(
        `SELECT ${PORTFOLIO_COLS} FROM portfolios ORDER BY created_at, id`);
      const snapshots = await q.query(
        `SELECT ${SNAPSHOT_COLS} FROM portfolio_publish_snapshots ` +
          "ORDER BY portfolio_id, publish_version");
      const projects = await q.query(
        `SELECT ${PROJECT_COLS} FROM portfolio_projects ORDER BY created_at, id`);
      const cvEntries = await q.query(
        `SELECT ${CV_COLS} FROM portfolio_cv_entries ORDER BY created_at, id`);
      const skills = await q.query(
        `SELECT ${SKILL_COLS} FROM portfolio_skills ORDER BY created_at, id`);
      const reports = await q.query(
        `SELECT ${REPORT_COLS} FROM portfolio_reports ORDER BY created_at, id`);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM portfolio_audit_log ORDER BY at, id`);
      const idempotency = await q.query(
        "SELECT map_key, fingerprint, result FROM portfolio_idempotency ORDER BY map_key");
      const killSwitch = await q.query(
        "SELECT flag, enabled FROM portfolio_kill_switch ORDER BY flag");
      const historyBy = new Map();
      const latestBy = new Map();
      for (const r of snapshots.rows) {
        const history = historyBy.get(r.portfolio_id) ?? [];
        history.push({
          publishVersion: num(r.publish_version, "publish_version"),
          contentHash: r.content_hash, publishedAt: iso(r.published_at),
          by: r.published_by,
        });
        historyBy.set(r.portfolio_id, history);
        latestBy.set(r.portfolio_id, {
          publishVersion: num(r.publish_version, "publish_version"),
          contentHash: r.content_hash, publishedAt: iso(r.published_at),
          content: json(r.content),
        });
      }
      return {
        portfolios: portfolios.rows.map((r) => toPortfolio(
          r, latestBy.get(r.id) ?? null, historyBy.get(r.id) ?? [])),
        projects: projects.rows.map(toProject),
        cvEntries: cvEntries.rows.map(toCvEntry),
        skills: skills.rows.map(toSkill),
        reports: reports.rows.map(toReport),
        audit: audit.rows.map(toAudit),
        idempotency: idempotency.rows.map((r) => ({
          key: r.map_key, fingerprint: r.fingerprint, result: json(r.result),
        })),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.flag, Boolean(r.enabled)])),
      };
    });
  }

  /** Load a ready-to-use PortfolioService (pass one to fill it instead). */
  async hydrate(service = null, serviceOptions = {}) {
    const snapshot = await this.loadSnapshot();
    const svc = service ?? new PortfolioService({
      ...serviceOptions,
      killSwitch: serviceOptions.killSwitch ??
        new KillSwitch({ flags: snapshot.killSwitchFlags }),
    });
    for (const p of snapshot.portfolios) svc.portfolios.set(p.id, p);
    for (const i of snapshot.projects) svc.projects.set(i.id, i);
    for (const i of snapshot.cvEntries) svc.cvEntries.set(i.id, i);
    for (const i of snapshot.skills) svc.skills.set(i.id, i);
    for (const r of snapshot.reports) svc.reports.set(r.id, r);
    for (const rec of snapshot.idempotency) {
      svc.idempotency.set(rec.key,
        { fingerprint: rec.fingerprint, result: rec.result });
    }
    svc.audit.push(...snapshot.audit);
    return svc;
  }
}

export function createPostgresPortfolioStore(db) {
  return new PostgresPortfolioStore(db);
}
