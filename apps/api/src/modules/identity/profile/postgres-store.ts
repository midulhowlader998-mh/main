import type { PostgresDbPort } from "../postgres-repository.ts";
import { ProfileError } from "./errors.ts";
import type {
  ProfileAuditRecord,
  ProfileSnapshot,
  ProfileStore,
  ProfileUpdateUnit,
} from "./types.ts";

/**
 * PostgreSQL ProfileStore (migration 0009). commitUpdate is ONE
 * transaction: per-account advisory lock, account row lock + status
 * re-check, profile row lock + version match, name-change limit
 * count, profile upsert (legacy avatar_url untouched), name history
 * and audit outbox — together or not at all. Runs on the identity
 * service connection; the new tables have RLS with no app-role
 * policy, so the app role fails closed on them.
 * No live PostgreSQL exists in this workspace; verified over a
 * recording fake pool, not claimed as server-proven.
 */

const SNAPSHOT_SQL =
  "SELECT a.id AS account_id, a.handle, a.status, a.verification_level, " +
  "p.display_name, p.bio, p.locale, p.bio_visibility, p.locale_visibility, " +
  "p.avatar_visibility, p.version, p.updated_at, p.avatar_url " +
  "FROM identity_accounts a " +
  "LEFT JOIN identity_profiles p ON p.account_id = a.id ";

function iso(value: unknown): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value as string).toISOString();
}

function toSnapshot(row: any, nameChangeAts: string[]): ProfileSnapshot {
  return {
    account: {
      id: row.account_id,
      handle: row.handle,
      status: row.status,
      verificationLevel: row.verification_level,
    },
    profile: row.display_name === null || row.display_name === undefined
      ? null
      : {
          accountId: row.account_id,
          displayName: row.display_name,
          bio: row.bio,
          locale: row.locale,
          bioVisibility: row.bio_visibility,
          localeVisibility: row.locale_visibility,
          avatarVisibility: row.avatar_visibility,
          version: Number(row.version),
          updatedAt: iso(row.updated_at),
          legacyAvatarUrl: row.avatar_url ?? null,
        },
    nameChangeAts,
  };
}

export class PostgresProfileStore implements ProfileStore {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresProfileStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  private async nameChangeAts(
    db: PostgresDbPort,
    accountId: string,
  ): Promise<string[]> {
    const { rows } = await db.query(
      "SELECT changed_at FROM identity_profile_name_changes " +
        "WHERE account_id = $1 ORDER BY changed_at, id",
      [accountId]);
    return rows.map((row: any) => iso(row.changed_at));
  }

  async findByAccountId(
    accountId: string,
  ): Promise<ProfileSnapshot | undefined> {
    const { rows } = await this.db.query(
      SNAPSHOT_SQL + "WHERE a.id = $1", [accountId]);
    if (!rows.length) return undefined;
    return toSnapshot(rows[0], await this.nameChangeAts(this.db, accountId));
  }

  async findByHandle(
    handle: string,
  ): Promise<ProfileSnapshot | undefined> {
    const { rows } = await this.db.query(
      SNAPSHOT_SQL + "WHERE a.handle = $1", [handle]);
    if (!rows.length) return undefined;
    return toSnapshot(
      rows[0], await this.nameChangeAts(this.db, rows[0].account_id));
  }

  reserveAttempt(
    accountId: string,
    max: number,
    sinceMs: number,
    nowMs: number,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtext($1))",
        [`profile-update-attempt:${accountId}`]);
      const { rows } = await tx.query(
        "SELECT count(*)::int AS n FROM identity_profile_update_attempts " +
          "WHERE account_id = $1 AND created_at >= $2",
        [accountId, new Date(sinceMs).toISOString()]);
      if (Number(rows[0]?.n ?? 0) >= max) return false;
      await tx.query(
        "INSERT INTO identity_profile_update_attempts (account_id, created_at) " +
          "VALUES ($1,$2)",
        [accountId, new Date(nowMs).toISOString()]);
      return true;
    });
  }

  async commitUpdate(unit: ProfileUpdateUnit): Promise<ProfileSnapshot> {
    try {
      return await this.db.transaction(async (tx) => {
        await tx.query(
          "SELECT pg_advisory_xact_lock(hashtext($1))",
          [`profile-update:${unit.accountId}`]);
        const account = await tx.query(
          "SELECT id, handle, status, verification_level " +
            "FROM identity_accounts WHERE id = $1 FOR UPDATE",
          [unit.accountId]);
        if (!account.rows.length) {
          throw new ProfileError("PROFILE_NOT_FOUND");
        }
        if (account.rows[0].status === "closed") {
          throw new ProfileError("ACCOUNT_CLOSED");
        }
        const profile = await tx.query(
          "SELECT version FROM identity_profiles WHERE account_id = $1 FOR UPDATE",
          [unit.accountId]);
        const currentVersion = profile.rows.length
          ? Number(profile.rows[0].version)
          : 0;
        if (currentVersion !== unit.expectedVersion) {
          throw new ProfileError("PROFILE_VERSION_CONFLICT", {
            currentVersion,
          });
        }
        if (unit.nameChange) {
          const { rows } = await tx.query(
            "SELECT count(*)::int AS n FROM identity_profile_name_changes " +
              "WHERE account_id = $1 AND changed_at >= $2",
            [unit.accountId, new Date(unit.nameLimit.sinceMs).toISOString()]);
          if (Number(rows[0]?.n ?? 0) >= unit.nameLimit.max) {
            throw new ProfileError("PROFILE_NAME_CHANGE_LIMITED");
          }
        }
        const next = unit.next;
        await tx.query(
          "INSERT INTO identity_profiles (account_id, display_name, bio, " +
            "locale, avatar_url, bio_visibility, locale_visibility, " +
            "avatar_visibility, version, updated_at) " +
            "VALUES ($1,$2,$3,$4,NULL,$5,$6,$7,$8,$9) " +
            "ON CONFLICT (account_id) DO UPDATE SET " +
            "display_name = EXCLUDED.display_name, bio = EXCLUDED.bio, " +
            "locale = EXCLUDED.locale, " +
            "bio_visibility = EXCLUDED.bio_visibility, " +
            "locale_visibility = EXCLUDED.locale_visibility, " +
            "avatar_visibility = EXCLUDED.avatar_visibility, " +
            "version = EXCLUDED.version, updated_at = EXCLUDED.updated_at",
          [next.accountId, next.displayName, next.bio, next.locale,
           next.bioVisibility, next.localeVisibility, next.avatarVisibility,
           next.version, next.updatedAt]);
        if (unit.nameChange) {
          await tx.query(
            "INSERT INTO identity_profile_name_changes (id, account_id, changed_at) " +
              "VALUES ($1,$2,$3)",
            [unit.nameChange.id, unit.accountId, unit.nameChange.at]);
        }
        await this.insertAudit(tx, unit.audit);
        const { rows } = await tx.query(
          SNAPSHOT_SQL + "WHERE a.id = $1", [unit.accountId]);
        return toSnapshot(
          rows[0], await this.nameChangeAts(tx, unit.accountId));
      });
    } catch (error) {
      if (error instanceof ProfileError) throw error;
      const cause: any = (error as any)?.cause ?? error;
      if (cause?.code === "23505" || cause?.code === "23503" ||
          cause?.code === "23514") {
        throw new ProfileError("PROFILE_FAILED", { reason: "constraint" });
      }
      throw error;
    }
  }

  private async insertAudit(
    db: PostgresDbPort,
    record: ProfileAuditRecord,
  ): Promise<void> {
    await db.query(
      "INSERT INTO identity_profile_audit_outbox (id, account_id, " +
        "actor_account_id, event, changed_fields, version_before, " +
        "version_after, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)",
      [record.id, record.accountId, record.actorAccountId, record.event,
       JSON.stringify(record.changedFields), record.versionBefore,
       record.versionAfter, record.createdAt]);
  }

  async appendAudit(record: ProfileAuditRecord): Promise<void> {
    try {
      await this.insertAudit(this.db, record);
    } catch (error) {
      const cause: any = (error as any)?.cause ?? error;
      if (cause?.code === "23505") {
        throw new ProfileError("PROFILE_FAILED", { reason: "id collision" });
      }
      throw error;
    }
  }

  async listAuditRecords(accountId: string): Promise<ProfileAuditRecord[]> {
    const { rows } = await this.db.query(
      "SELECT id, account_id, actor_account_id, event, changed_fields, " +
        "version_before, version_after, created_at " +
        "FROM identity_profile_audit_outbox WHERE account_id = $1 " +
        "ORDER BY created_at, id",
      [accountId]);
    return rows.map((row: any) => ({
      id: row.id,
      accountId: row.account_id,
      actorAccountId: row.actor_account_id,
      event: row.event,
      changedFields: typeof row.changed_fields === "string"
        ? JSON.parse(row.changed_fields)
        : row.changed_fields,
      versionBefore: row.version_before === null
        ? null
        : Number(row.version_before),
      versionAfter: row.version_after === null
        ? null
        : Number(row.version_after),
      createdAt: iso(row.created_at),
    }));
  }
}
