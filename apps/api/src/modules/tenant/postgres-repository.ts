import { TenantError } from "./errors.ts";
import { KillSwitch, type KillSwitchRecord } from "./kill-switch.ts";
import type {
  Membership,
  PlatformTenantListFilter,
  PlatformTenantRow,
  Tenant,
  TenantInvite,
  TenantRepository,
} from "./types.ts";

/**
 * PostgreSQL TenantRepository over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const repo = new PostgresTenantRepository(
 *     createPostgresAdapter({ env: process.env }));
 * Requires migrations 0001 + 0002 (invites) + 0005 (SEC-37 blind
 * identifier invites) applied.
 *
 * RLS: tenant_tenants / tenant_memberships / tenant_invites carry the
 * tenant_isolation policy keyed on app.tenant_id. Every operation that
 * knows its tenant runs through db.withTenant(tenantId, ...) when the
 * adapter provides it (packages/db does), so the policy actually binds.
 * Pre-context lookups cannot: findTenantBySlug (host resolution / slug
 * availability), listMembershipsForAccount (list-my-tenants),
 * listTenantsForPlatform (platform.tenant.read-gated in the service)
 * and findInviteById (the invitee is not a member yet) run on the plain
 * connection, which must therefore be the service/owner role described
 * in 0001 -- these tables are never exposed to user APIs directly.
 * Every tenant-scoped query ALSO filters by tenant_id in SQL, so
 * isolation does not depend on RLS alone.
 *
 * Database backstops mapped to port errors: slug unique ->
 * SUBDOMAIN_TAKEN, one-membership unique -> MEMBER_DUPLICATE, quota
 * trigger -> QUOTA_EXCEEDED, last-owner trigger -> LAST_OWNER, one
 * pending invite -> INVITE_INVALID. packages/db wraps pg errors in a
 * DbError with the original as `cause`; mapping reads either layer.
 */

export interface PostgresDbPort {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
  transaction<T>(fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
  withTenant?<T>(tenantId: string, fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
}

const TENANT_COLS =
  "id, slug, kind, status, suspended_from, display_name, brand_color, locale, " +
  "timezone, max_members, created_by_account_id, created_at, updated_at";
const MEMBERSHIP_COLS = "id, tenant_id, account_id, role, created_at, updated_at";
const INVITE_COLS =
  "id, tenant_id, account_id, role, invited_by_account_id, status, " +
  "created_at, expires_at, responded_at, source, identifier, blind";

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value as string).toISOString();
}
function isoOpt(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : iso(value);
}

function toTenant(r: any): Tenant {
  return {
    id: r.id, slug: r.slug, kind: r.kind, status: r.status,
    suspendedFrom: r.suspended_from ?? undefined,
    settings: {
      displayName: r.display_name, brandColor: r.brand_color,
      locale: r.locale, timezone: r.timezone,
    },
    maxMembers: r.max_members, createdByAccountId: r.created_by_account_id,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function tenantParams(t: Tenant): unknown[] {
  return [t.id, t.slug, t.kind, t.status, t.suspendedFrom ?? null,
    t.settings.displayName, t.settings.brandColor, t.settings.locale,
    t.settings.timezone, t.maxMembers, t.createdByAccountId,
    t.createdAt, t.updatedAt];
}
function toMembership(r: any): Membership {
  return {
    id: r.id, tenantId: r.tenant_id, accountId: r.account_id, role: r.role,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toInvite(r: any): TenantInvite {
  return {
    id: r.id, tenantId: r.tenant_id, accountId: r.account_id, role: r.role,
    invitedByAccountId: r.invited_by_account_id, status: r.status,
    createdAt: iso(r.created_at), expiresAt: iso(r.expires_at),
    respondedAt: isoOpt(r.responded_at),
    // SEC-37: source/identifier NULL on pre-0005 rows stays undefined
    // (service anonymizes fail-closed); blind defaults false in SQL.
    source: r.source ?? undefined,
    identifier: r.identifier ?? undefined,
    blind: r.blind ?? undefined,
  };
}

function pgCause(err: any): any {
  return err?.cause ?? err;
}

/** Map DB backstop violations to port errors; null = propagate original. */
function mapDbError(err: any): TenantError | null {
  const cause = pgCause(err);
  const constraint = String(cause?.constraint ?? "");
  const message = String(cause?.message ?? err?.message ?? "");
  if (cause?.code === "23505") {
    if (constraint.includes("slug")) return new TenantError("SUBDOMAIN_TAKEN");
    if (constraint.includes("memberships")) return new TenantError("MEMBER_DUPLICATE");
    if (constraint.includes("invites_one_pending")) return new TenantError("INVITE_INVALID");
  }
  if (cause?.code === "23514") {
    if (message.includes("member quota")) return new TenantError("QUOTA_EXCEEDED");
    if (message.includes("at least one owner")) return new TenantError("LAST_OWNER");
  }
  return null;
}

export class PostgresTenantRepository implements TenantRepository {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresTenantRepository needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  /** Run inside the tenant's RLS context when the adapter supports it. */
  private async scoped<T>(
    tenantId: string,
    fn: (q: PostgresDbPort) => Promise<T>,
  ): Promise<T> {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await fn(this.db);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }
  private async plain<T>(fn: (q: PostgresDbPort) => Promise<T>): Promise<T> {
    try {
      return await fn(this.db);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  async listTenantsForPlatform(
    filter: PlatformTenantListFilter,
  ): Promise<{ rows: PlatformTenantRow[]; total: number }> {
    // Platform read (Wave 30): cross-tenant by definition, so plain()
    // on the service connection like findTenantBySlug — there is no
    // single tenant context to scope to. The service gates the call
    // on platform.tenant.read before it reaches here; this query must
    // never be exposed without that gate. Filter values are bound
    // parameters, never interpolated. Count and page are separate
    // queries so `total` stays honest when offset runs past the end
    // (a COUNT(*) OVER() page would return no row to read it from).
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.status !== undefined) {
      params.push(filter.status);
      conditions.push(`t.status = $${params.length}`);
    }
    if (filter.kind !== undefined) {
      params.push(filter.kind);
      conditions.push(`t.kind = $${params.length}`);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
    return this.plain(async (q) => {
      const counted = await q.query(
        `SELECT COUNT(*)::int AS total FROM tenant_tenants t${where}`, params);
      const total = Number(counted.rows[0]?.total ?? 0);
      const page = await q.query(
        `SELECT ${TENANT_COLS.split(", ").map((c) => `t.${c}`).join(", ")}, ` +
          "COUNT(m.id)::int AS member_count " +
          "FROM tenant_tenants t " +
          "LEFT JOIN tenant_memberships m ON m.tenant_id = t.id" +
          `${where} GROUP BY t.id ` +
          "ORDER BY t.created_at DESC, t.id DESC " +
          `LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, filter.limit, filter.offset]);
      return {
        rows: page.rows.map((r: any) => ({
          tenant: toTenant(r),
          memberCount: Number(r.member_count ?? 0),
        })),
        total,
      };
    });
  }

  async insertTenant(tenant: Tenant): Promise<void> {
    await this.scoped(tenant.id, (q) => q.query(
      `INSERT INTO tenant_tenants (${TENANT_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      tenantParams(tenant)));
  }
  async updateTenant(tenant: Tenant): Promise<void> {
    await this.scoped(tenant.id, (q) => q.query(
      "UPDATE tenant_tenants SET slug = $2, kind = $3, status = $4, " +
        "suspended_from = $5, display_name = $6, brand_color = $7, locale = $8, " +
        "timezone = $9, max_members = $10, created_by_account_id = $11, " +
        "created_at = $12, updated_at = $13 WHERE id = $1",
      tenantParams(tenant)));
  }
  async findTenantById(id: string): Promise<Tenant | undefined> {
    const { rows } = await this.scoped(id, (q) => q.query(
      `SELECT ${TENANT_COLS} FROM tenant_tenants WHERE id = $1`, [id]));
    return rows.length ? toTenant(rows[0]) : undefined;
  }
  async findTenantBySlug(slug: string): Promise<Tenant | undefined> {
    // Pre-context (host resolution): no tenant id exists yet.
    const { rows } = await this.plain((q) => q.query(
      `SELECT ${TENANT_COLS} FROM tenant_tenants WHERE slug = $1`, [slug]));
    return rows.length ? toTenant(rows[0]) : undefined;
  }

  // Plain INSERT/UPDATE, never INSERT .. ON CONFLICT DO UPDATE: the
  // quota trigger is BEFORE INSERT and would count the row being
  // "updated" against itself, refusing role changes in a full tenant.
  async insertMembership(membership: Membership): Promise<void> {
    await this.scoped(membership.tenantId, (q) => q.query(
      `INSERT INTO tenant_memberships (${MEMBERSHIP_COLS}) VALUES ($1,$2,$3,$4,$5,$6)`,
      [membership.id, membership.tenantId, membership.accountId, membership.role,
        membership.createdAt, membership.updatedAt]));
  }
  async updateMembership(membership: Membership): Promise<void> {
    await this.scoped(membership.tenantId, (q) => q.query(
      "UPDATE tenant_memberships SET tenant_id = $2, account_id = $3, role = $4, " +
        "created_at = $5, updated_at = $6 WHERE id = $1",
      [membership.id, membership.tenantId, membership.accountId, membership.role,
        membership.createdAt, membership.updatedAt]));
  }
  async deleteMembership(tenantId: string, accountId: string): Promise<void> {
    await this.scoped(tenantId, (q) => q.query(
      "DELETE FROM tenant_memberships WHERE tenant_id = $1 AND account_id = $2",
      [tenantId, accountId]));
  }
  async findMembership(
    tenantId: string,
    accountId: string,
  ): Promise<Membership | undefined> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      `SELECT ${MEMBERSHIP_COLS} FROM tenant_memberships ` +
        "WHERE tenant_id = $1 AND account_id = $2",
      [tenantId, accountId]));
    return rows.length ? toMembership(rows[0]) : undefined;
  }
  async listMemberships(tenantId: string): Promise<Membership[]> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      `SELECT ${MEMBERSHIP_COLS} FROM tenant_memberships WHERE tenant_id = $1 ` +
        "ORDER BY created_at, id",
      [tenantId]));
    return rows.map(toMembership);
  }
  async listMembershipsForAccount(accountId: string): Promise<Membership[]> {
    // Cross-tenant by definition (list-my-tenants): pre-context read.
    const { rows } = await this.plain((q) => q.query(
      `SELECT ${MEMBERSHIP_COLS} FROM tenant_memberships WHERE account_id = $1 ` +
        "ORDER BY created_at, id",
      [accountId]));
    return rows.map(toMembership);
  }

  async insertInvite(invite: TenantInvite): Promise<void> {
    await this.scoped(invite.tenantId, (q) => q.query(
      `INSERT INTO tenant_invites (${INVITE_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      [invite.id, invite.tenantId, invite.accountId, invite.role,
        invite.invitedByAccountId, invite.status, invite.createdAt,
        invite.expiresAt, invite.respondedAt ?? null,
        invite.source ?? null, invite.identifier ?? null,
        invite.blind ?? false]));
  }
  async updateInvite(invite: TenantInvite): Promise<void> {
    await this.scoped(invite.tenantId, (q) => q.query(
      "UPDATE tenant_invites SET tenant_id = $2, account_id = $3, role = $4, " +
        "invited_by_account_id = $5, status = $6, created_at = $7, " +
        "expires_at = $8, responded_at = $9, source = $10, " +
        "identifier = $11, blind = $12 WHERE id = $1",
      [invite.id, invite.tenantId, invite.accountId, invite.role,
        invite.invitedByAccountId, invite.status, invite.createdAt,
        invite.expiresAt, invite.respondedAt ?? null,
        invite.source ?? null, invite.identifier ?? null,
        invite.blind ?? false]));
  }
  async findInviteById(id: string): Promise<TenantInvite | undefined> {
    // Pre-context: the invitee is not a member yet (see header).
    const { rows } = await this.plain((q) => q.query(
      `SELECT ${INVITE_COLS} FROM tenant_invites WHERE id = $1`, [id]));
    return rows.length ? toInvite(rows[0]) : undefined;
  }
  async listInvitesForAccount(accountId: string): Promise<TenantInvite[]> {
    // Pre-context like findInviteById: the invitee is not a member of
    // the inviting tenants yet, and the query is bound to the caller's
    // own account id, so it can only ever return their own invites.
    const { rows } = await this.plain((q) => q.query(
      `SELECT ${INVITE_COLS} FROM tenant_invites WHERE account_id = $1 ` +
        "ORDER BY expires_at, id",
      [accountId]));
    return rows.map(toInvite);
  }
  async listInvites(tenantId: string): Promise<TenantInvite[]> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      `SELECT ${INVITE_COLS} FROM tenant_invites WHERE tenant_id = $1 ` +
        "ORDER BY created_at, id",
      [tenantId]));
    return rows.map(toInvite);
  }
  // ---- kill switch (0004; deny-all RLS, service connection only) ----
  // Platform-global: deliberately NOT scoped() — there is no tenant
  // context for a platform toggle, and the table has no tenant_id.

  async setKillSwitchFlag(record: KillSwitchRecord): Promise<KillSwitchRecord> {
    await this.plain((q) => q.query(
      "INSERT INTO tenant_kill_switch_history " +
        "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
      [record.flag, Boolean(record.value), record.by,
        record.reason ?? null, record.at]));
    return { ...record };
  }

  async loadKillSwitchHistory(): Promise<KillSwitchRecord[]> {
    const { rows } = await this.plain((q) => q.query(
      "SELECT flag, value, actor_id, reason, created_at " +
        "FROM tenant_kill_switch_history ORDER BY id"));
    return rows.map((r: any) => ({
      flag: r.flag, value: r.value, by: r.actor_id,
      reason: r.reason ?? null,
      at: r.created_at instanceof Date
        ? r.created_at.toISOString() : String(r.created_at),
    }));
  }

  /** KillSwitch with persisted flags replayed (latest per flag wins). */
  async hydrateKillSwitch(): Promise<KillSwitch> {
    const killSwitch = new KillSwitch();
    killSwitch.restoreHistory(await this.loadKillSwitchHistory());
    return killSwitch;
  }
}

export function createPostgresTenantRepository(db: PostgresDbPort): PostgresTenantRepository {
  return new PostgresTenantRepository(db);
}
