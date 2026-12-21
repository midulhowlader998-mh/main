import { MiniAppError } from "./errors.js";
import { MiniAppRegistry } from "./registry.js";
import { InstallService } from "./installs.js";

/**
 * PostgreSQL persistence for MiniApps over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresMiniAppsStore(createPostgresAdapter({ env }));
 *   const { registry, installs } = await pg.hydrate({ registryOptions });
 * Requires migrations 0001 + 0002 applied.
 *
 * Honest scope: MiniAppRegistry/InstallService are synchronous over
 * in-memory Maps, so this adapter is the durable layer beside them,
 * NOT a drop-in store: hydrate() loads a snapshot at boot and the
 * write methods persist each record in the exact shapes the services
 * produce. Wiring every mutation through to these writes is
 * host/coordinator work; nothing here claims the live services are
 * already database-backed, and no live PostgreSQL has been
 * exercised by the tests (recording fake pool).
 *
 * Isolation: installs/consent/audit are FORCE RLS by tenant_id
 * (0002, text tenant ids); install writes run through
 * db.withTenant(tenantId) -- the consent-history append inside
 * saveInstall is the install audit trail, and it rides the same
 * tenant transaction. Registry audit entries carry no tenant
 * (publisher/platform events), so insertAudit writes them with
 * tenant_id NULL on the plain connection; an entry that does
 * carry a tenantId is written through db.withTenant(tenantId)
 * with tenant_id set, per the 0002 adapter contract -- the
 * split createTenantModuleAdapter routes on (Wave 29).
 * Apps/versions/platform kill-switch are
 * platform catalogue with tenant SELECT policies only, so their
 * writes and the whole-store hydrate run on the plain connection,
 * which must be the BYPASSRLS service role. publishedHistory has no
 * column: it is rebuilt from the append-only audit log's
 * version.published entries in order, which is exactly the order
 * publish() appended them.
 */

const APP_COLS =
  "slug, publisher_id, current_version, killed_at, killed_by, kill_reason, created_at";
const VERSION_COLS = "slug, version, status, manifest, review, yank, created_at";
const INSTALL_COLS =
  "tenant_id, user_id, slug, version, status, granted_scopes, " +
  "installed_by, installed_at, uninstalled_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}

function toVersionRecord(r) {
  return {
    manifest: structuredClone(r.manifest), status: r.status,
    createdAt: iso(r.created_at),
    review: r.review ? structuredClone(r.review) : null,
    ...(r.yank ? { yank: structuredClone(r.yank) } : {}),
  };
}
function toInstall(r, consentHistory = []) {
  return {
    tenantId: r.tenant_id, userId: r.user_id ?? null, slug: r.slug,
    scope: r.user_id === null || r.user_id === undefined ? "tenant" : "user",
    installedAt: iso(r.installed_at), consentHistory,
    status: r.status, version: r.version,
    grantedScopes: [...(r.granted_scopes ?? [])],
    installedBy: r.installed_by, uninstalledAt: isoOpt(r.uninstalled_at),
  };
}

function mapDbError(err) {
  if (err instanceof MiniAppError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("miniapps_apps")) {
      return new MiniAppError("DUPLICATE_SLUG", "slug taken");
    }
    if (constraint.includes("miniapps_versions")) {
      return new MiniAppError("VERSION_IMMUTABLE", "version already exists");
    }
    return new MiniAppError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresMiniAppsStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresMiniAppsStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---- apps + versions (platform catalogue; service connection) ----

  async createApp(publisherId, record, { at } = {}) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const m = record.manifest;
      await tx.query(
        "INSERT INTO miniapps_apps (slug, publisher_id, current_version, created_at) " +
          "VALUES ($1,$2,NULL,$3)",
        [m.slug, publisherId, at ?? record.createdAt]);
      await this.#insertVersion(tx, record);
      return { slug: m.slug, publisherId, currentVersion: null };
    }));
  }

  async #insertVersion(tx, record) {
    if (record.status !== "draft" || record.review) {
      throw new MiniAppError("INVALID_TRANSITION",
        "only a fresh draft version can be inserted; review/publish/yank move it afterwards");
    }
    const m = record.manifest;
    await tx.query(
      "INSERT INTO miniapps_versions (slug, version, status, manifest, review, yank, created_at) " +
        `VALUES (${placeholders(7)})`,
      [m.slug, m.version, "draft", JSON.stringify(m), null, null,
        record.createdAt]);
  }

  async insertVersion(record) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      await this.#insertVersion(tx, record);
      return structuredClone(record);
    }));
  }

  /** Conditional version transition; a racing writer loses honestly. */
  async #transition(slug, version, from, setSql, params, message) {
    const { rows } = await this.db.query(
      `UPDATE miniapps_versions SET ${setSql} ` +
        "WHERE slug = $1 AND version = $2 AND status = ANY($3::text[]) " +
        `RETURNING ${VERSION_COLS}`,
      [slug, version, from, ...params]);
    if (!rows.length) throw new MiniAppError("INVALID_TRANSITION", message);
    return toVersionRecord(rows[0]);
  }

  async submitForReview(slug, version) {
    return this.#guard(() => this.#transition(slug, version,
      ["draft", "rejected"], "status = 'submitted', review = NULL", [],
      `cannot submit ${slug}@${version} for review from its current status`));
  }

  async startReview(slug, version) {
    return this.#guard(() => this.#transition(slug, version,
      ["submitted"], "status = 'in_review'", [],
      `cannot start review of ${slug}@${version} from its current status`));
  }

  async reviewVersion(slug, version, review) {
    return this.#guard(() => this.#transition(slug, version,
      ["submitted", "in_review"], "status = $4, review = $5",
      [review.decision, JSON.stringify(review)],
      `cannot review ${slug}@${version} from its current status`));
  }

  /** approved -> published + current_version, one transaction. */
  async publishVersion(slug, version) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        "UPDATE miniapps_versions SET status = 'published' " +
          "WHERE slug = $1 AND version = $2 AND status = 'approved' " +
          `RETURNING ${VERSION_COLS}`,
        [slug, version]);
      if (!rows.length) {
        throw new MiniAppError("INVALID_TRANSITION",
          `cannot publish ${slug}@${version}; approval required`);
      }
      await tx.query(
        "UPDATE miniapps_apps SET current_version = $2 WHERE slug = $1",
        [slug, version]);
      return toVersionRecord(rows[0]);
    }));
  }

  /**
   * published -> yanked; current falls back to the newest audit-log
   * publication still published (the registry's publishedHistory rule).
   */
  async yankVersion(slug, version, yank) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        "UPDATE miniapps_versions SET status = 'yanked', yank = $3 " +
          "WHERE slug = $1 AND version = $2 AND status = 'published' " +
          `RETURNING ${VERSION_COLS}`,
        [slug, version, JSON.stringify(yank)]);
      if (!rows.length) {
        throw new MiniAppError("INVALID_TRANSITION",
          `cannot yank ${slug}@${version} from its current status`);
      }
      const app = await tx.query(
        "SELECT current_version FROM miniapps_apps WHERE slug = $1", [slug]);
      let currentVersion = app.rows[0]?.current_version ?? null;
      if (currentVersion === version) {
        const fallback = await tx.query(
          "SELECT a.detail ->> 'version' AS version FROM miniapps_audit_log a " +
            "JOIN miniapps_versions v ON v.slug = a.slug " +
            "AND v.version = a.detail ->> 'version' " +
            "WHERE a.slug = $1 AND a.action = 'version.published' " +
            "AND v.status = 'published' ORDER BY a.id DESC LIMIT 1",
          [slug]);
        currentVersion = fallback.rows[0]?.version ?? null;
        await tx.query(
          "UPDATE miniapps_apps SET current_version = $2 WHERE slug = $1",
          [slug, currentVersion]);
      }
      return { ...toVersionRecord(rows[0]), currentVersion };
    }));
  }

  async killApp(slug, killed) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE miniapps_apps SET killed_at = $2, killed_by = $3, " +
          "kill_reason = $4 WHERE slug = $1 AND killed_at IS NULL " +
          `RETURNING ${APP_COLS}`,
        [slug, killed.at, killed.actorId, killed.reason]);
      if (!rows.length) {
        throw new MiniAppError("ALREADY_KILLED",
          `app is already kill-switched or missing: ${slug}`);
      }
      return { slug, killed: { ...killed } };
    });
  }

  async reviveApp(slug) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE miniapps_apps SET killed_at = NULL, killed_by = NULL, " +
          "kill_reason = NULL WHERE slug = $1 AND killed_at IS NOT NULL " +
          `RETURNING ${APP_COLS}`,
        [slug]);
      if (!rows.length) {
        throw new MiniAppError("NOT_KILLED",
          `app is not kill-switched or missing: ${slug}`);
      }
      return { slug, killed: null };
    });
  }

  async setPlatformKillSwitch({ actorId, reason, killed, at } = {}) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO miniapps_platform_kill_switch " +
          "(id, killed, actor_id, reason, changed_at) VALUES (1,$1,$2,$3,$4) " +
          "ON CONFLICT (id) DO UPDATE SET killed = EXCLUDED.killed, " +
          "actor_id = EXCLUDED.actor_id, reason = EXCLUDED.reason, " +
          "changed_at = EXCLUDED.changed_at",
        [Boolean(killed), actorId, reason, at ?? new Date().toISOString()]);
      return { platformKilled: killed
        ? { actorId, reason, at: at ?? new Date().toISOString() } : null };
    });
  }

  /**
   * Append one registry audit entry
   * ({ at, actorId, action, slug, tenantId?, ...detail }).
   * Tenantless (publisher/platform) entries write tenant_id NULL
   * on the plain connection; a tenant entry runs through
   * db.withTenant(tenantId) so the audit row lands inside that
   * tenant's RLS boundary (0002 contract), never as a NULL row
   * the app role cannot see and the service role must not fake.
   */
  async insertAudit(entry) {
    return this.#guard(async () => {
      const { at, actorId, action, slug, tenantId, ...detail } = entry;
      const run = (q) => q.query(
        "INSERT INTO miniapps_audit_log " +
          "(actor_id, action, slug, tenant_id, detail, created_at) " +
          `VALUES (${placeholders(6)})`,
        [actorId, action, slug ?? null, tenantId ?? null,
          JSON.stringify(detail), at]);
      if (tenantId && typeof this.db.withTenant === "function") {
        await this.db.withTenant(tenantId, run);
      } else {
        await run(this.db);
      }
    });
  }

  // ---- installs + consent (tenant RLS) ----

  /**
   * Upsert an install record and append its newest consent entry in
   * one tenant-scoped transaction. `consent` is the consentHistory
   * entry the service just pushed; omit it for uninstall.
   */
  async saveInstall(record, { consent = null } = {}) {
    return this.#guard(async () => {
      const run = async (tx) => {
        const conflict = record.userId === null || record.userId === undefined
          ? "(tenant_id, slug) WHERE user_id IS NULL"
          : "(tenant_id, user_id, slug) WHERE user_id IS NOT NULL";
        const { rows } = await tx.query(
          `INSERT INTO miniapps_installs (${INSTALL_COLS}) ` +
            `VALUES (${placeholders(9)}) ON CONFLICT ${conflict} DO UPDATE SET ` +
            "version = EXCLUDED.version, status = EXCLUDED.status, " +
            "granted_scopes = EXCLUDED.granted_scopes, " +
            "installed_by = EXCLUDED.installed_by, " +
            "uninstalled_at = EXCLUDED.uninstalled_at " +
            `RETURNING ${INSTALL_COLS}`,
          [record.tenantId, record.userId ?? null, record.slug,
            record.version, record.status, record.grantedScopes ?? [],
            record.installedBy, record.installedAt,
            record.uninstalledAt ?? null]);
        if (consent) {
          await tx.query(
            "INSERT INTO miniapps_consent_history (tenant_id, user_id, slug, " +
              "version, granted_scopes, sensitive_scopes, consented_at) " +
              `VALUES (${placeholders(7)})`,
            [record.tenantId, record.userId ?? null, record.slug,
              consent.version, consent.grantedScopes,
              consent.sensitiveScopes ?? [], consent.at]);
        }
        return toInstall(rows[0], structuredClone(record.consentHistory ?? []));
      };
      if (typeof this.db.withTenant === "function") {
        return this.db.withTenant(record.tenantId, run);
      }
      return this.db.transaction(run);
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const apps = await this.db.query(
        `SELECT ${APP_COLS} FROM miniapps_apps ORDER BY created_at, slug`);
      const versions = await this.db.query(
        `SELECT ${VERSION_COLS} FROM miniapps_versions ORDER BY slug, created_at, version`);
      const audit = await this.db.query(
        "SELECT actor_id, action, slug, tenant_id, detail, created_at " +
          "FROM miniapps_audit_log ORDER BY id");
      const platform = await this.db.query(
        "SELECT killed, actor_id, reason, changed_at " +
          "FROM miniapps_platform_kill_switch WHERE id = 1");
      const installs = await this.db.query(
        `SELECT ${INSTALL_COLS} FROM miniapps_installs ORDER BY installed_at, slug`);
      const consent = await this.db.query(
        "SELECT tenant_id, user_id, slug, version, granted_scopes, " +
          "sensitive_scopes, consented_at FROM miniapps_consent_history ORDER BY id");
      const auditEntries = audit.rows.map((r) => ({
        at: iso(r.created_at), actorId: r.actor_id, action: r.action,
        slug: r.slug ?? null,
        // Tenant audit rows keep their tenant; platform rows stay
        // tenantless in shape, exactly as the registry emits them.
        ...(r.tenant_id ? { tenantId: r.tenant_id } : {}),
        ...structuredClone(r.detail ?? {}),
      }));
      const consentFor = (install) => consent.rows
        .filter((c) => c.tenant_id === install.tenant_id &&
          (c.user_id ?? null) === (install.user_id ?? null) &&
          c.slug === install.slug)
        .map((c) => ({
          at: iso(c.consented_at), version: c.version,
          grantedScopes: [...(c.granted_scopes ?? [])],
          sensitiveScopes: [...(c.sensitive_scopes ?? [])],
        }));
      const platformRow = platform.rows[0];
      return {
        apps: apps.rows.map((r) => ({
          slug: r.slug, publisherId: r.publisher_id,
          createdAt: iso(r.created_at),
          currentVersion: r.current_version ?? null,
          publishedHistory: auditEntries
            .filter((e) => e.slug === r.slug && e.action === "version.published")
            .map((e) => e.version),
          killed: r.killed_at
            ? { actorId: r.killed_by, reason: r.kill_reason, at: iso(r.killed_at) }
            : null,
          versions: versions.rows.filter((v) => v.slug === r.slug)
            .map((v) => ({ version: v.version, record: toVersionRecord(v) })),
        })),
        audit: auditEntries,
        platformKilled: platformRow?.killed
          ? { actorId: platformRow.actor_id, reason: platformRow.reason,
              at: iso(platformRow.changed_at) }
          : null,
        installs: installs.rows.map((r) => toInstall(r, consentFor(r))),
      };
    });
  }

  async hydrate({ registryOptions = {}, installOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const registry = new MiniAppRegistry(registryOptions);
    for (const app of snapshot.apps) {
      registry.apps.set(app.slug, {
        slug: app.slug, publisherId: app.publisherId,
        createdAt: app.createdAt, currentVersion: app.currentVersion,
        publishedHistory: [...app.publishedHistory],
        versions: new Map(app.versions.map((v) => [v.version, v.record])),
        killed: app.killed,
      });
    }
    registry.audit = snapshot.audit;
    registry.platformKilled = snapshot.platformKilled;
    const installs = new InstallService(registry, installOptions);
    for (const record of snapshot.installs) {
      installs.installs.set(
        `${record.tenantId}\u0000${record.userId ?? ""}\u0000${record.slug}`,
        record);
    }
    return { registry, installs };
  }
}

export function createPostgresMiniAppsStore(db) {
  return new PostgresMiniAppsStore(db);
}
