import { DbError } from "./errors.js";
import { resolveDbConfig, toPgPoolOptions, describeConfig } from "./config.js";

/**
 * PostgreSQL adapter over a pg-compatible pool.
 *
 * Zero runtime dependencies (project convention): inject a pool
 * (`createPostgresAdapter({ pool })`, e.g. `new pg.Pool(...)`) or let the
 * adapter lazily `import("pg")` on first use. If the driver is not installed
 * or the server is unreachable, calls fail with a typed DbError — the adapter
 * never reports connected/healthy/applied without the server saying so.
 *
 * App queries go through query(): single statement, $n placeholders must
 * match params exactly. Multi-statement SQL is only available as execSql(),
 * which exists for trusted migration files and must never receive user input.
 */

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** Quote a SQL identifier, or refuse. For dynamic table/column names only. */
export function quoteIdent(name) {
  if (typeof name !== "string" || !IDENT.test(name))
    throw new DbError("DB_IDENT_INVALID",
      `identifier must match ${IDENT} (lowercase snake_case), got ${JSON.stringify(name)}`);
  return `"${name}"`;
}

/** Remove '...' literals and -- / block comments so scans see only code. */
function stripLiteralsAndComments(sql) {
  return sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

export function validateQuery(text, params = []) {
  if (typeof text !== "string" || text.trim() === "")
    throw new DbError("DB_QUERY_INVALID", "query text must be a non-empty string");
  if (!Array.isArray(params))
    throw new DbError("DB_QUERY_INVALID", "params must be an array");
  const code = stripLiteralsAndComments(text);
  const body = code.trim().replace(/;$/, "");
  if (body.includes(";"))
    throw new DbError("DB_QUERY_INVALID",
      "query() takes a single statement; use a transaction or (trusted SQL only) execSql()");
  const found = new Set();
  for (const m of body.matchAll(/\$(\d+)/g)) found.add(Number(m[1]));
  if (found.has(0))
    throw new DbError("DB_QUERY_INVALID", "$0 is not a valid placeholder (numbering starts at $1)");
  const max = found.size ? Math.max(...found) : 0;
  for (let i = 1; i <= max; i++)
    if (!found.has(i))
      throw new DbError("DB_QUERY_INVALID", `placeholder $${i} is missing (gap in numbering)`);
  if (max !== params.length)
    throw new DbError("DB_QUERY_INVALID",
      `query uses ${max} placeholder(s) but ${params.length} param(s) were given`);
  return true;
}

function wrapQueryError(err, text) {
  if (err instanceof DbError) return err;
  const firstLine = String(text).trim().split("\n")[0].slice(0, 120);
  return new DbError("DB_QUERY_FAILED",
    `query failed (${err?.code ?? "no sqlstate"}): ${err?.message ?? err} [${firstLine}]`,
    { cause: err });
}

class PgClient {
  #raw; #onRelease; #inTx = false; #released = false;
  constructor(raw, onRelease) { this.#raw = raw; this.#onRelease = onRelease; }

  async query(text, params = []) {
    this.#assertUsable();
    validateQuery(text, params);
    try {
      const r = await this.#raw.query(text, params);
      return { rows: r.rows ?? [], rowCount: r.rowCount ?? (r.rows?.length ?? 0) };
    } catch (err) { throw wrapQueryError(err, text); }
  }

  /** Trusted multi-statement SQL (migration files). Never user input. */
  async execSql(sql) {
    this.#assertUsable();
    if (typeof sql !== "string" || sql.trim() === "")
      throw new DbError("DB_QUERY_INVALID", "execSql needs non-empty SQL");
    try { await this.#raw.query(sql); }
    catch (err) { throw wrapQueryError(err, sql); }
  }

  async transaction(fn) {
    this.#assertUsable();
    if (this.#inTx)
      throw new DbError("DB_TX_NESTED", "nested transactions are not supported; use savepoints explicitly via query()");
    await this.query("BEGIN");
    this.#inTx = true;
    try {
      const out = await fn(this);
      await this.query("COMMIT");
      this.#inTx = false;
      return out;
    } catch (err) {
      this.#inTx = false;
      try { await this.query("ROLLBACK"); }
      catch (rbErr) {
        throw new DbError("DB_TX_ROLLBACK_FAILED",
          `transaction failed and ROLLBACK also failed: ${rbErr.message}; original: ${err.message}`,
          { cause: err });
      }
      throw err;
    }
  }

  /** Run fn in a transaction with app.tenant_id set (RLS policies key on it). */
  async withTenant(tenantId, fn) {
    if (typeof tenantId !== "string" || tenantId.trim() === "")
      throw new DbError("DB_TENANT_INVALID", "tenantId must be a non-empty string; refusing to run unscoped");
    return this.transaction(async (tx) => {
      await tx.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      return fn(tx);
    });
  }

  release() {
    if (this.#released) return;
    this.#released = true;
    this.#onRelease?.();
  }
  #assertUsable() {
    if (this.#released) throw new DbError("DB_CLIENT_RELEASED", "client already released to the pool");
  }
}

export function createPostgresAdapter(options = {}) {
  const config = options.pool ? null : resolveDbConfig(options.config ?? options, options.env);
  let pool = options.pool ?? null;
  let closed = false;

  async function ensurePool() {
    if (closed) throw new DbError("DB_CLOSED", "adapter is closed");
    if (pool) return pool;
    let pg;
    try { pg = await import("pg"); }
    catch (err) {
      throw new DbError("DB_DRIVER_MISSING",
        "the 'pg' driver is not installed and no pool was injected; install pg or pass { pool }. Nothing was connected.",
        { cause: err });
    }
    const Pool = pg.Pool ?? pg.default?.Pool;
    if (!Pool) throw new DbError("DB_DRIVER_MISSING", "installed 'pg' module exposes no Pool constructor");
    pool = new Pool(toPgPoolOptions(config));
    return pool;
  }

  const adapter = {
    /** Redacted config summary, or null when a pool was injected. */
    describe: () => (config ? describeConfig(config) : null),

    async query(text, params = []) {
      validateQuery(text, params);
      const p = await ensurePool();
      try {
        const r = await p.query(text, params);
        return { rows: r.rows ?? [], rowCount: r.rowCount ?? (r.rows?.length ?? 0) };
      } catch (err) { throw wrapQueryError(err, text); }
    },

    /** Check out one connection. Caller must release() it. */
    async connect() {
      const p = await ensurePool();
      let raw;
      try { raw = await p.connect(); }
      catch (err) {
        throw new DbError("DB_CONNECT_FAILED",
          `could not connect to PostgreSQL: ${err?.message ?? err}`, { cause: err });
      }
      return new PgClient(raw, () => raw.release());
    },

    async withClient(fn) {
      const client = await adapter.connect();
      try { return await fn(client); }
      finally { client.release(); }
    },

    async transaction(fn) {
      return adapter.withClient((client) => client.transaction(fn));
    },

    async withTenant(tenantId, fn) {
      if (typeof tenantId !== "string" || tenantId.trim() === "")
        throw new DbError("DB_TENANT_INVALID", "tenantId must be a non-empty string; refusing to run unscoped");
      return adapter.withClient((client) => client.withTenant(tenantId, fn));
    },

    /**
     * Real round-trip health check. Resolves { ok:true, latencyMs } only if
     * the server answered SELECT 1; otherwise { ok:false, code, error }.
     * It never throws and never invents a healthy result.
     */
    async healthCheck() {
      const started = Date.now();
      try {
        const { rows } = await adapter.query("SELECT 1 AS ok");
        if (rows[0]?.ok !== 1)
          return { ok: false, code: "DB_HEALTH_UNEXPECTED", error: "SELECT 1 returned an unexpected result" };
        return { ok: true, latencyMs: Date.now() - started };
      } catch (err) {
        return { ok: false, code: err.code ?? "DB_HEALTH_FAILED", error: err.message };
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      if (pool) { const p = pool; pool = null; await p.end(); }
    },
  };
  return adapter;
}
