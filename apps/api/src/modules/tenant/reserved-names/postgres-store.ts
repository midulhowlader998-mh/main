import type { PostgresDbPort } from "../postgres-repository.ts";
import type {
  DynamicReservedName,
  NameContext,
  ReservedAuditRecord,
  ReservedNamesStore,
} from "./types.ts";

/**
 * PostgreSQL ReservedNamesStore (migration reserved-names/0001).
 * Only ops-added dynamic names + audit live in the database; the
 * static catalog is code, so there is no seeded copy to drift.
 * Runs on the service connection: both tables have RLS enabled and
 * forced with no app-role policy, so the app role fails closed.
 * No live PostgreSQL exists in this workspace; verified over a
 * recording fake pool, not claimed as server-proven.
 */

const DYNAMIC_COLS =
  "name, category, contexts, added_by, reason, added_at";
const AUDIT_COLS = "id, at, actor_id, action, name, detail";

function toIso(value: unknown): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value as string).toISOString();
}

function toDynamic(row: any): DynamicReservedName {
  const contexts = Array.isArray(row.contexts)
    ? row.contexts
    : JSON.parse(row.contexts ?? "[]");
  return {
    name: row.name,
    category: row.category,
    contexts: contexts as NameContext[],
    addedBy: row.added_by,
    reason: row.reason,
    addedAt: toIso(row.added_at),
  };
}

function toAudit(row: any): ReservedAuditRecord {
  return {
    id: row.id,
    at: toIso(row.at),
    actorId: row.actor_id,
    action: row.action,
    name: row.name,
    detail:
      typeof row.detail === "string" ? JSON.parse(row.detail) : row.detail,
  };
}

export class PostgresReservedNamesStore implements ReservedNamesStore {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresReservedNamesStore needs a packages/db adapter " +
        "({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async listDynamic(): Promise<DynamicReservedName[]> {
    const { rows } = await this.db.query(
      `SELECT ${DYNAMIC_COLS} FROM tenant_reserved_names ORDER BY name`,
    );
    return rows.map(toDynamic);
  }

  async addDynamicWithAudit(
    record: DynamicReservedName,
    audit: ReservedAuditRecord,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query(
      "INSERT INTO tenant_reserved_names " +
        "(name, category, contexts, added_by, reason, added_at) " +
        "VALUES ($1, $2, $3, $4, $5, $6) " +
        "ON CONFLICT (name) DO NOTHING",
        [
          record.name,
          record.category,
          JSON.stringify(record.contexts),
          record.addedBy,
          record.reason,
          record.addedAt,
        ],
      );
      await this.insertAudit(tx, audit);
    });
  }

  async removeDynamicWithAudit(
    name: string,
    audit: ReservedAuditRecord,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        "DELETE FROM tenant_reserved_names WHERE name = $1",
        [name],
      );
      if (rowCount === 0) return false;
      await this.insertAudit(tx, audit);
      return true;
    });
  }

  private async insertAudit(
    db: PostgresDbPort,
    record: ReservedAuditRecord,
  ): Promise<void> {
    await db.query(
      "INSERT INTO tenant_reserved_names_audit " +
        "(id, at, actor_id, action, name, detail) " +
        "VALUES ($1, $2, $3, $4, $5, $6)",
      [
        record.id,
        record.at,
        record.actorId,
        record.action,
        record.name,
        JSON.stringify(record.detail),
      ],
    );
  }

  async listAudit(): Promise<ReservedAuditRecord[]> {
    const { rows } = await this.db.query(
      `SELECT ${AUDIT_COLS} FROM tenant_reserved_names_audit ORDER BY at, id`,
    );
    return rows.map(toAudit);
  }
}
