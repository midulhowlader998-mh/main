import { TenantError } from "../errors.ts";
import type { PostgresDbPort } from "../postgres-repository.ts";
import { CreationError } from "./errors.ts";
import type {
  AttemptKind,
  CreationAttempt,
  CreationAuditRecord,
  CreationRecord,
  CreationUnit,
  TenantCreationStore,
} from "./types.ts";

/**
 * PostgreSQL TenantCreationStore (migration 0006). commitCreation is
 * ONE transaction: tenant, owner membership, settings seed,
 * idempotency record and audit outbox land together or not at all —
 * an ownerless tenant or a tenant without its creation record cannot
 * exist. Races are decided by unique constraints (slug, account+key,
 * tenant+account membership); the loser is mapped to SUBDOMAIN_TAKEN
 * or IDEMPOTENCY_CONFLICT and the service re-reads for replay.
 *
 * Runs on the pre-context service connection (no tenant exists yet),
 * like create/slug-lookup in 0001/0003: the account-scoped tables have
 * no app-role policy, so the app role fails closed on them.
 * No live PostgreSQL exists in this workspace; verified over a
 * recording fake pool, not claimed as server-proven.
 */

function pgCause(err: any): any {
  return err?.cause ?? err;
}

function mapCommitError(err: any): Error | null {
  const cause = pgCause(err);
  const constraint = String(cause?.constraint ?? "");
  const message = String(cause?.message ?? err?.message ?? "");
  if (cause?.code === "23505") {
    if (constraint.includes("slug") || message.includes("tenant_tenants_slug")) {
      return new TenantError("SUBDOMAIN_TAKEN");
    }
    if (constraint.includes("creation_requests") ||
        message.includes("tenant_creation_requests")) {
      return new CreationError("IDEMPOTENCY_CONFLICT");
    }
    if (constraint.includes("memberships")) {
      return new TenantError("MEMBER_DUPLICATE");
    }
    if (constraint.includes("tenant_tenants_pkey") ||
        constraint.includes("audit_outbox") ||
        constraint.includes("tenant_settings")) {
      // Generated-id collision: honest failure, never an overwrite
      // (PKs make overwrite impossible) and never a raw DB error.
      return new CreationError("CREATION_FAILED", {
        reason: "id collision",
      });
    }
  }
  return null;
}

const RECORD_COLS =
  "account_id, idempotency_key, fingerprint, status, tenant_id, slug, " +
  "failure, created_at";

function toRecord(row: any): CreationRecord {
  return {
    accountId: row.account_id,
    idempotencyKey: row.idempotency_key,
    fingerprint: row.fingerprint,
    status: row.status,
    tenantId: row.tenant_id ?? undefined,
    slug: row.slug,
    failure: row.failure ?? undefined,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString(),
  };
}

export class PostgresTenantCreationStore implements TenantCreationStore {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresTenantCreationStore needs a packages/db adapter " +
        "({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async findRecord(
    accountId: string,
    idempotencyKey: string,
  ): Promise<CreationRecord | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${RECORD_COLS} FROM tenant_creation_requests ` +
        "WHERE account_id = $1 AND idempotency_key = $2",
      [accountId, idempotencyKey]);
    return rows.length ? toRecord(rows[0]) : undefined;
  }

  async commitCreation(unit: CreationUnit): Promise<void> {
    const { tenant, ownerMembership, seed, record, audit } = unit;
    try {
      await this.db.transaction(async (tx) => {
        // Serialise creates by one account, then re-check quota inside
        // the transaction: a stale service-side count cannot overshoot.
        await tx.query(
          "SELECT pg_advisory_xact_lock(hashtext($1))",
          [`tenant-creation:${record.accountId}`]);
        // Concurrent double-submit: the loser must replay, not hit
        // slug/quota errors. Same account lock serialises both, so
        // the winner's record is visible here.
        const prior = await tx.query(
          "SELECT account_id FROM tenant_creation_requests " +
            "WHERE account_id = $1 AND idempotency_key = $2",
          [record.accountId, record.idempotencyKey]);
        if (prior.rows.length) {
          throw new CreationError("IDEMPOTENCY_CONFLICT");
        }
        // Lifetime from creator history (created_by is immutable,
        // 0006 trigger): transferring ownership away and leaving
        // cannot reset the anti-squatting cap.
        const { rows } = await tx.query(
          "SELECT (SELECT count(*) FROM tenant_tenants " +
            "WHERE created_by_account_id = $1)::int AS lifetime, " +
            "(SELECT count(*) FROM tenant_memberships m " +
            "JOIN tenant_tenants t ON t.id = m.tenant_id " +
            "WHERE m.account_id = $1 AND m.role = 'owner' " +
            "AND t.status <> 'closed')::int AS open",
          [record.accountId]);
        if (Number(rows[0]?.open ?? 0) >= unit.quota.maxOpenOwned ||
            Number(rows[0]?.lifetime ?? 0) >= unit.quota.maxLifetimeOwned) {
          throw new TenantError("QUOTA_EXCEEDED", {
            tenantCount: Number(rows[0]?.open ?? 0),
            maxTenants: unit.quota.maxOpenOwned,
          });
        }
        await tx.query(
          "INSERT INTO tenant_tenants (id, slug, kind, status, " +
            "suspended_from, display_name, brand_color, locale, timezone, " +
            "max_members, created_by_account_id, created_at, updated_at) " +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
          [tenant.id, tenant.slug, tenant.kind, tenant.status,
           tenant.suspendedFrom ?? null, tenant.settings.displayName,
           tenant.settings.brandColor, tenant.settings.locale,
           tenant.settings.timezone, tenant.maxMembers,
           tenant.createdByAccountId, tenant.createdAt, tenant.updatedAt]);
        await tx.query(
          "INSERT INTO tenant_memberships (id, tenant_id, account_id, " +
            "role, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
          [ownerMembership.id, ownerMembership.tenantId,
           ownerMembership.accountId, ownerMembership.role,
           ownerMembership.createdAt, ownerMembership.updatedAt]);
        await tx.query(
          "INSERT INTO tenant_settings (tenant_id, seed_version, " +
            "settings, role_seed, created_at, updated_at) " +
            "VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$5)",
          [tenant.id, seed.seedVersion, JSON.stringify(seed.settings),
           JSON.stringify(seed.roles), tenant.createdAt]);
        await tx.query(
          "INSERT INTO tenant_creation_requests (account_id, " +
            "idempotency_key, fingerprint, status, tenant_id, slug, " +
            "failure, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [record.accountId, record.idempotencyKey, record.fingerprint,
           record.status, record.tenantId ?? null, record.slug,
           record.failure ?? null, record.createdAt]);
        await tx.query(
          "INSERT INTO tenant_creation_audit_outbox (id, tenant_id, " +
            "account_id, slug, kind, event, created_at) " +
            "VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [audit.id, audit.tenantId, audit.accountId, audit.slug,
           audit.kind, audit.event, audit.createdAt]);
      });
    } catch (err) {
      throw mapCommitError(err) ?? err;
    }
  }

  async recordFailure(record: CreationRecord): Promise<void> {
    // First writer wins; an existing record is never overwritten.
    await this.db.query(
      "INSERT INTO tenant_creation_requests (account_id, " +
        "idempotency_key, fingerprint, status, tenant_id, slug, failure, " +
        "created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) " +
        "ON CONFLICT (account_id, idempotency_key) DO NOTHING",
      [record.accountId, record.idempotencyKey, record.fingerprint,
       record.status, record.tenantId ?? null, record.slug,
       record.failure ?? null, record.createdAt]);
  }

  async reserveAttempt(
    accountId: string,
    kind: AttemptKind,
    max: number,
    sinceMs: number,
    nowMs: number,
  ): Promise<boolean> {
    // Count-and-record under a per-account advisory lock: a concurrent
    // burst serialises here instead of all passing a stale count.
    return this.db.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtext($1))",
        [`tenant-creation-attempt:${accountId}:${kind}`]);
      const { rows } = await tx.query(
        "SELECT count(*)::int AS n FROM tenant_creation_attempts " +
          "WHERE account_id = $1 AND kind = $2 AND created_at >= $3",
        [accountId, kind, new Date(sinceMs).toISOString()]);
      if (Number(rows[0]?.n ?? 0) >= max) return false;
      await tx.query(
        "INSERT INTO tenant_creation_attempts (account_id, kind, " +
          "outcome, created_at) VALUES ($1,$2,'attempted',$3)",
        [accountId, kind, new Date(nowMs).toISOString()]);
      return true;
    });
  }

  async countCreationsByAccount(accountId: string): Promise<number> {
    const { rows } = await this.db.query(
      "SELECT count(*)::int AS n FROM tenant_tenants " +
        "WHERE created_by_account_id = $1",
      [accountId]);
    return Number(rows[0]?.n ?? 0);
  }

  async getSeed(tenantId: string) {
    const { rows } = await this.db.query(
      "SELECT seed_version, settings, role_seed FROM tenant_settings " +
        "WHERE tenant_id = $1",
      [tenantId]);
    if (!rows.length) return undefined;
    const settings = typeof rows[0].settings === "string"
      ? JSON.parse(rows[0].settings) : rows[0].settings;
    const roles = typeof rows[0].role_seed === "string"
      ? JSON.parse(rows[0].role_seed) : rows[0].role_seed;
    return {
      seedVersion: Number(rows[0].seed_version),
      settings,
      ownerRole: "owner" as const,
      roles,
    };
  }

  async countAttempts(
    accountId: string,
    kind: AttemptKind,
    sinceMs: number,
  ): Promise<number> {
    const { rows } = await this.db.query(
      "SELECT count(*)::int AS n FROM tenant_creation_attempts " +
        "WHERE account_id = $1 AND kind = $2 AND created_at >= $3",
      [accountId, kind, new Date(sinceMs).toISOString()]);
    return Number(rows[0]?.n ?? 0);
  }

  async listAuditRecords(tenantId: string): Promise<CreationAuditRecord[]> {
    const { rows } = await this.db.query(
      "SELECT id, tenant_id, account_id, slug, kind, event, created_at " +
        "FROM tenant_creation_audit_outbox WHERE tenant_id = $1 " +
        "ORDER BY created_at, id",
      [tenantId]);
    return rows.map((row: any) => ({
      id: row.id,
      tenantId: row.tenant_id,
      accountId: row.account_id,
      slug: row.slug,
      kind: row.kind,
      event: row.event,
      createdAt: row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
    }));
  }
}
