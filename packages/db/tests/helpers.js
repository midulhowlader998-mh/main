/** In-memory pg-compatible pool that records every statement and simulates
 *  tracking-table + transaction semantics faithfully enough to prove what
 *  the runner did and did not execute. It is a test double, not persistence. */
export function fakePool({ trackingExists = false, applied = [], lockAvailable = true, failOn = null } = {}) {
  const state = {
    trackingExists,
    applied: new Map(applied.map((r) => [r.id, r.checksum])),
    statements: [],       // every SQL string, in order
    executedDdl: [],      // migration SQL that "ran" (committed or non-tx)
    released: 0, ended: false,
  };
  let staged = null; // { inserts: Map, deletes: Set, ddl: [] } while in tx

  async function query(text, params = []) {
    state.statements.push(text);
    const sql = text.trim();
    if (failOn && sql.includes(failOn)) {
      const err = new Error(`relation does not exist (simulated: ${failOn})`);
      err.code = "42P01";
      throw err;
    }
    if (sql.startsWith("SELECT to_regclass"))
      return { rows: [{ reg: state.trackingExists ? "schema_migrations" : null }], rowCount: 1 };
    if (sql.startsWith('SELECT id, checksum FROM "schema_migrations"'))
      return { rows: [...state.applied].map(([id, checksum]) => ({ id, checksum })),
               rowCount: state.applied.size };
    if (sql.includes("pg_try_advisory_lock"))
      return { rows: [{ locked: lockAvailable }], rowCount: 1 };
    if (sql.includes("pg_advisory_unlock"))
      return { rows: [{ unlocked: true }], rowCount: 1 };
    if (sql.startsWith('CREATE TABLE IF NOT EXISTS "schema_migrations"')) {
      state.trackingExists = true; return { rows: [], rowCount: 0 };
    }
    if (sql === "BEGIN") { staged = { inserts: new Map(), deletes: new Set(), ddl: [] }; return { rows: [], rowCount: 0 }; }
    if (sql === "COMMIT") {
      for (const [id, cs] of staged.inserts) state.applied.set(id, cs);
      for (const id of staged.deletes) state.applied.delete(id);
      state.executedDdl.push(...staged.ddl);
      staged = null; return { rows: [], rowCount: 0 };
    }
    if (sql === "ROLLBACK") { staged = null; return { rows: [], rowCount: 0 }; }
    if (sql.startsWith('INSERT INTO "schema_migrations"')) {
      if (staged) staged.inserts.set(params[0], params[1]);
      else state.applied.set(params[0], params[1]);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM "schema_migrations"')) {
      if (staged) staged.deletes.add(params[0]); else state.applied.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    if (sql === "SELECT 1 AS ok") return { rows: [{ ok: 1 }], rowCount: 1 };
    if (sql.includes("set_config")) return { rows: [{ set_config: params[0] }], rowCount: 1 };
    // Anything else is migration/app SQL.
    if (staged) staged.ddl.push(sql); else state.executedDdl.push(sql);
    return { rows: [], rowCount: 0 };
  }

  const pool = {
    query,
    async connect() { return { query, release: () => { state.released++; } }; },
    async end() { state.ended = true; },
  };
  return { pool, state };
}

export const isReadOnly = (sql) => /^\s*SELECT\b/i.test(sql);
