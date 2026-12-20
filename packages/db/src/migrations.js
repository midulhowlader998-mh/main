import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DbError } from "./errors.js";
import { quoteIdent } from "./postgres.js";

/**
 * Migration discovery, planning and running.
 *
 * File convention (already used by apps/api modules):
 *   0001_wallet.sql        up
 *   0001_wallet.down.sql   down (optional, required to roll that one back)
 * Files may wrap themselves in BEGIN; ... COMMIT; — the runner strips that
 * outer wrapper so the migration and its tracking-row insert commit (or roll
 * back) as ONE transaction. A `-- main:transactional=false` directive in the
 * first lines opts out (e.g. CREATE INDEX CONCURRENTLY); such migrations run
 * without a transaction and a mid-way failure can leave partial DDL behind —
 * the report says so instead of pretending otherwise.
 *
 * Honest dry-run: dryRun only ever issues read-only SELECTs. It does not
 * create the tracking table, does not execute migration SQL, does not insert
 * tracking rows, and its report says mutated:false / appliedNow:[] with the
 * work listed under wouldApply / wouldRollback. If applied state cannot be
 * read (no DB), planning is labelled appliedState:"unknown" — never guessed.
 */

export const TRACKING_TABLE = "schema_migrations";
const ADVISORY_LOCK_KEY = 727272; // arbitrary fixed key, one runner at a time
const SCOPE_RE = /^[a-z][a-z0-9_-]{0,62}$/;

/**
 * A scope namespaces one module's migrations inside the shared tracking
 * table: rows are stored as "<scope>/<id>". This exists because every
 * apps/api module ships its own 0001_*.sql — without a scope, the second
 * module's run sees the first module's row as unknown-applied and blocks,
 * so the modules could never all apply to one database. No scope = the
 * original un-namespaced behaviour (and scoped rows then block as unknown,
 * which is deliberate: an unscoped run must not trample a scoped database).
 */
export function validateMigrationScope(scope) {
  if (scope === null || scope === undefined) return null;
  if (typeof scope !== "string" || !SCOPE_RE.test(scope))
    throw new DbError("MIGRATION_INVALID",
      `migration scope must match ${SCOPE_RE} (e.g. a module name), got ${JSON.stringify(scope)}`);
  return scope;
}

const storedId = (scope, id) => (scope ? `${scope}/${id}` : id);
const FILE_RE = /^(\d{4,})_([a-z0-9]+(?:_[a-z0-9]+)*)(\.down)?\.sql$/;
// Statements PostgreSQL refuses inside a transaction block.
const NON_TX_RE = /\b(CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY|DROP\s+INDEX\s+CONCURRENTLY|REINDEX\s+CONCURRENTLY|VACUUM\b|ALTER\s+TYPE\s+\S+\s+ADD\s+VALUE)/i;

export function checksumOf(sql) {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

export function parseMigrationFilename(filename) {
  const m = FILE_RE.exec(filename);
  if (!m) return null;
  return { version: Number(m[1]), name: m[2], down: Boolean(m[3]),
           id: `${m[1]}_${m[2]}` };
}

function transactionalDirective(sql) {
  for (const line of sql.split("\n").slice(0, 10)) {
    const m = /--\s*main:transactional\s*=\s*(true|false)/.exec(line);
    if (m) return m[1] === "true";
  }
  return true;
}

/** Build one migration object from raw SQL (also used for in-memory tests). */
export function defineMigration({ id, upSql, downSql = null, transactional } = {}) {
  const parsed = typeof id === "string" ? parseMigrationFilename(`${id}.sql`) : null;
  if (!parsed)
    throw new DbError("MIGRATION_INVALID", `migration id must look like 0001_name, got ${JSON.stringify(id)}`);
  if (typeof upSql !== "string" || upSql.trim() === "")
    throw new DbError("MIGRATION_INVALID", `migration ${id} has empty up SQL`);
  return Object.freeze({
    id, version: parsed.version, name: parsed.name,
    upSql, downSql,
    checksum: checksumOf(upSql),
    transactional: transactional ?? transactionalDirective(upSql),
  });
}

/** Load + pair up/down files from a directory. Unknown .sql files are an
 *  error (never silently skipped); non-.sql files are ignored. */
export async function loadMigrations(dir) {
  let entries;
  try { entries = await readdir(dir); }
  catch (err) {
    throw new DbError("MIGRATION_DIR_UNREADABLE",
      `cannot read migrations directory ${dir}: ${err.message}`, { cause: err });
  }
  const ups = new Map(), downs = new Map(), unknown = [];
  for (const file of entries.sort()) {
    if (!file.endsWith(".sql")) continue;
    const parsed = parseMigrationFilename(file);
    if (!parsed) { unknown.push(file); continue; }
    const bucket = parsed.down ? downs : ups;
    if (bucket.has(parsed.id))
      throw new DbError("MIGRATION_DUPLICATE", `duplicate migration file for ${parsed.id}`);
    bucket.set(parsed.id, { ...parsed, file });
  }
  if (unknown.length)
    throw new DbError("MIGRATION_FILENAME_INVALID",
      `unrecognised .sql file(s) in ${dir}: ${unknown.join(", ")} (expected NNNN_name.sql / NNNN_name.down.sql)`);
  const orphanDowns = [...downs.keys()].filter((id) => !ups.has(id));
  if (orphanDowns.length)
    throw new DbError("MIGRATION_ORPHAN_DOWN",
      `down file(s) without a matching up file: ${orphanDowns.join(", ")}`);
  const versions = new Map();
  for (const { version, id } of ups.values()) {
    if (versions.has(version))
      throw new DbError("MIGRATION_DUPLICATE",
        `version ${version} is used by both ${versions.get(version)} and ${id}`);
    versions.set(version, id);
  }
  const migrations = [];
  for (const up of [...ups.values()].sort((a, b) => a.version - b.version)) {
    const upSql = await readFile(join(dir, up.file), "utf8");
    const down = downs.get(up.id);
    const downSql = down ? await readFile(join(dir, down.file), "utf8") : null;
    migrations.push(defineMigration({ id: up.id, upSql, downSql }));
  }
  return migrations;
}

/**
 * Pure plan. `applied` is [{ id, checksum }] read from the DB, or null when
 * the DB state is unknown (offline): then pending/drift are null, not guessed.
 */
export function planMigrations(migrations, applied, { scope = null } = {}) {
  scope = validateMigrationScope(scope);
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  if (applied === null || applied === undefined) {
    return {
      appliedState: "unknown", scope,
      all: sorted.map((m) => m.id),
      pending: null, alreadyApplied: null, drifted: null, unknownApplied: null,
      blockers: [],
    };
  }
  if (scope) {
    // Only this scope's rows are ours to judge; other modules' rows in the
    // shared table are neither pending, drift, nor unknown-applied.
    const prefix = `${scope}/`;
    applied = applied
      .filter((r) => typeof r.id === "string" && r.id.startsWith(prefix))
      .map((r) => ({ ...r, id: r.id.slice(prefix.length) }));
  }
  const appliedById = new Map(applied.map((r) => [r.id, r]));
  const known = new Set(sorted.map((m) => m.id));
  const pending = [], alreadyApplied = [], drifted = [];
  for (const m of sorted) {
    const row = appliedById.get(m.id);
    if (!row) pending.push(m.id);
    else if (row.checksum !== m.checksum)
      drifted.push({ id: m.id, recordedChecksum: row.checksum, fileChecksum: m.checksum });
    else alreadyApplied.push(m.id);
  }
  const unknownApplied = applied.filter((r) => !known.has(r.id)).map((r) => r.id);
  const maxAppliedVersion = Math.max(0,
    ...sorted.filter((m) => appliedById.has(m.id)).map((m) => m.version));
  const outOfOrder = sorted
    .filter((m) => !appliedById.has(m.id) && m.version < maxAppliedVersion)
    .map((m) => m.id);
  const blockers = [
    ...outOfOrder.map((id) => ({ kind: "out-of-order", id,
      detail: "pending migration is older than one already applied; renumber it instead of applying late" })),
    ...drifted.map((d) => ({ kind: "checksum-drift", id: d.id,
      detail: "migration file changed after it was applied; refusing to run anything" })),
    ...unknownApplied.map((id) => ({ kind: "unknown-applied", id,
      detail: "recorded as applied in DB but no such migration file; refusing to run anything" })),
  ];
  return { appliedState: "known", scope, all: sorted.map((m) => m.id),
           pending, alreadyApplied, drifted, unknownApplied, outOfOrder, blockers };
}

/**
 * Strip one outer BEGIN;/COMMIT; wrapper (module files ship with it, after
 * leading `--` header comments — all 33 module up files are shaped that
 * way, so a wrapper check anchored at offset 0 strips none of them and the
 * file's own COMMIT would commit the DDL before the tracking-row insert,
 * breaking migration+tracking atomicity on a real server).
 * Only the outermost pair is removed: the first real statement must be
 * BEGIN; and the last real statement COMMIT;, with blank lines and line /
 * block comments allowed before, between (as trivia) and after them.
 * Anything else is returned untouched.
 */
export function stripTransactionWrapper(sql) {
  if (typeof sql !== "string") return { sql, stripped: false };
  // First code position: skip whitespace, -- line comments, /* */ blocks.
  let i = 0;
  for (;;) {
    const rest = sql.slice(i);
    const trivia = /^\s+|^--[^\n]*(\n|$)|^\/\*[\s\S]*?\*\//.exec(rest);
    if (!trivia) break;
    i += trivia[0].length;
  }
  const begin = /^BEGIN\s*;/i.exec(sql.slice(i));
  if (!begin) return { sql: sql.trim(), stripped: false };
  // Last code position: trim trailing whitespace/comments the same way.
  let end = sql.length;
  for (;;) {
    const head = sql.slice(0, end);
    const trivia = /\s+$|--[^\n]*$|\/\*[\s\S]*?\*\/\s*$/.exec(head);
    if (!trivia || trivia.index === 0) break;
    // A trailing -- comment only counts as trivia if it starts a line or
    // follows whitespace/`;`, so `x--y` inside code is never eaten.
    if (trivia[0].startsWith("--") && trivia.index > 0 &&
        !/[\s;]/.test(head[trivia.index - 1])) break;
    // For a trailing block comment, start from the LAST /* so an earlier
    // comment cannot swallow the COMMIT; between the two.
    end = trivia[0].startsWith("/*") ? head.lastIndexOf("/*") : trivia.index;
  }
  const commit = /COMMIT\s*;$/i.exec(sql.slice(0, end));
  if (!commit) return { sql: sql.trim(), stripped: false };
  const beginEnd = i + begin[0].length;
  const commitStart = commit.index;
  if (beginEnd >= commitStart) return { sql: sql.trim(), stripped: false };
  const body = (sql.slice(0, i) + sql.slice(beginEnd, commitStart) +
    sql.slice(end)).trim();
  return { sql: body, stripped: true };
}

function nonTransactionalBlockers(migrations) {
  return migrations
    .filter((m) => m.transactional && NON_TX_RE.test(m.upSql))
    .map((m) => ({ kind: "non-transactional-statement", id: m.id,
      detail: "contains a statement PostgreSQL cannot run in a transaction; add '-- main:transactional=false' if that is intended" }));
}

async function readApplied(client) {
  const { rows } = await client.query(
    "SELECT to_regclass($1) AS reg", [`public.${TRACKING_TABLE}`]);
  if (!rows[0]?.reg) return { tableExists: false, applied: [] };
  const res = await client.query(
    `SELECT id, checksum FROM ${quoteIdent(TRACKING_TABLE)} ORDER BY id`);
  return { tableExists: true, applied: res.rows };
}

const TRACKING_DDL = `CREATE TABLE IF NOT EXISTS ${quoteIdent(TRACKING_TABLE)} (
  id TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  execution_ms INTEGER
)`;

function baseReport(dryRun, plan) {
  return {
    dryRun,
    scope: plan.scope ?? null,
    mutated: false,
    appliedState: plan.appliedState,
    alreadyApplied: plan.alreadyApplied ?? [],
    pending: plan.pending ?? [],
    drifted: plan.drifted ?? [],
    unknownApplied: plan.unknownApplied ?? [],
    blockers: plan.blockers,
  };
}

/**
 * Apply pending migrations (or, with dryRun, only report what would happen).
 * One checked-out client for the whole run so the session advisory lock
 * actually covers every migration. Real runs abort before any mutation on
 * drift/unknown/blockers; a failing migration rolls back, stops the run,
 * and the thrown DbError carries the honest partial report.
 */
export async function runMigrations({ adapter, migrations, dryRun = false, scope = null } = {}) {
  scope = validateMigrationScope(scope);
  if (!adapter?.withClient)
    throw new DbError("MIGRATION_NO_ADAPTER",
      "runMigrations needs an adapter (see createPostgresAdapter); for an offline plan use planMigrations(migrations, null)");
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const byId = new Map(sorted.map((m) => [m.id, m]));

  return adapter.withClient(async (client) => {
    if (dryRun) {
      // Read-only: two SELECTs at most. No lock, no DDL, no inserts.
      const { tableExists, applied } = await readApplied(client);
      const plan = planMigrations(sorted, applied, { scope });
      const blockers = [...plan.blockers,
        ...nonTransactionalBlockers(plan.pending.map((id) => byId.get(id)))];
      return {
        ...baseReport(true, plan), blockers,
        status: blockers.length ? "blocked" : "dry-run",
        trackingTableExists: tableExists,
        wouldCreateTrackingTable: !tableExists,
        wouldApply: blockers.length ? [] : plan.pending,
        appliedNow: [],
      };
    }

    const { rows: lockRows } = await client.query(
      "SELECT pg_try_advisory_lock($1) AS locked", [ADVISORY_LOCK_KEY]);
    if (lockRows[0]?.locked !== true)
      throw new DbError("MIGRATION_LOCKED",
        "another migration run holds the advisory lock; nothing was applied");
    try {
      // Plan BEFORE any DDL: a blocked run must mutate nothing — not even
      // create the tracking table (the old order created it, then reported
      // mutated:false, which was not true).
      const { tableExists, applied } = await readApplied(client);
      const plan = planMigrations(sorted, applied, { scope });
      const blockers = [...plan.blockers,
        ...nonTransactionalBlockers(plan.pending.map((id) => byId.get(id)))];
      const report = { ...baseReport(false, plan), blockers,
        status: "blocked", trackingTableExists: tableExists,
        trackingTableCreated: false,
        wouldCreateTrackingTable: !tableExists && plan.pending.length > 0,
        wouldApply: [], appliedNow: [] };
      if (blockers.length)
        throw new DbError("MIGRATION_BLOCKED",
          `refusing to apply: ${blockers.map((b) => `${b.kind} ${b.id}`).join("; ")}`,
          { report });
      if (!tableExists && plan.pending.length > 0) {
        await client.execSql(TRACKING_DDL);
        report.trackingTableExists = true;
        report.trackingTableCreated = true;
        report.mutated = true;
      }

      for (const id of plan.pending) {
        const m = byId.get(id);
        const { sql } = stripTransactionWrapper(m.upSql);
        const started = Date.now();
        try {
          if (m.transactional) {
            await client.transaction(async (tx) => {
              await tx.execSql(sql);
              await tx.query(
                `INSERT INTO ${quoteIdent(TRACKING_TABLE)} (id, checksum, execution_ms) VALUES ($1, $2, $3)`,
                [storedId(scope, m.id), m.checksum, Date.now() - started]);
            });
          } else {
            await client.execSql(sql);
            await client.query(
              `INSERT INTO ${quoteIdent(TRACKING_TABLE)} (id, checksum, execution_ms) VALUES ($1, $2, $3)`,
              [storedId(scope, m.id), m.checksum, Date.now() - started]);
          }
        } catch (err) {
          report.status = "failed";
          report.failed = { id, transactional: m.transactional,
            partialDdlPossible: !m.transactional, error: err.message };
          report.mutated = report.appliedNow.length > 0 || !m.transactional || report.trackingTableCreated;
          throw new DbError("MIGRATION_FAILED",
            `migration ${id} failed and the run stopped: ${err.message}`,
            { cause: err, report });
        }
        report.appliedNow.push(id);
        report.mutated = true;
      }
      report.status = plan.pending.length ? "applied" : "up-to-date";
      report.pending = [];
      return report;
    } finally {
      await client.query("SELECT pg_advisory_unlock($1) AS unlocked", [ADVISORY_LOCK_KEY])
        .catch(() => {}); // session end releases it anyway; never mask the real result
    }
  });
}

/** Roll back the most recently applied `steps` migrations (newest first).
 *  Preflight: every target must have down SQL, checked before any mutation.
 *  A real rollback takes the advisory lock FIRST and only then reads applied
 *  state, so targets cannot go stale between preflight and mutation (the
 *  old order planned first and locked after). dryRun stays read-only and
 *  lock-free exactly like runMigrations. Rollback always runs in a
 *  transaction, so a down file containing a non-transactional statement
 *  (e.g. DROP INDEX CONCURRENTLY) is a blocker, not a mid-rollback surprise. */
export async function rollbackMigrations({ adapter, migrations, steps = 1, dryRun = false, scope = null } = {}) {
  scope = validateMigrationScope(scope);
  if (!adapter?.withClient)
    throw new DbError("MIGRATION_NO_ADAPTER", "rollbackMigrations needs an adapter");
  if (!Number.isInteger(steps) || steps < 1)
    throw new DbError("MIGRATION_INVALID", `steps must be a positive integer, got ${steps}`);
  const byId = new Map(migrations.map((m) => [m.id, m]));

  return adapter.withClient(async (client) => {
    async function planRollback() {
      const { tableExists, applied } = await readApplied(client);
      const plan = planMigrations(migrations, applied, { scope });
      const appliedIds = plan.alreadyApplied; // file order, checksum-verified
      const targets = appliedIds.slice(-steps).reverse();
      const blockers = [...plan.blockers,
        ...targets.filter((id) => !byId.get(id)?.downSql)
          .map((id) => ({ kind: "missing-down-sql", id,
            detail: "no .down.sql for this migration; cannot roll it back" })),
        ...targets.filter((id) => byId.get(id)?.downSql &&
            NON_TX_RE.test(byId.get(id).downSql))
          .map((id) => ({ kind: "non-transactional-statement", id,
            detail: "down SQL contains a statement PostgreSQL cannot run in a transaction; rollback always runs in one" }))];
      const report = { ...baseReport(dryRun, plan), blockers,
        status: blockers.length ? "blocked" : dryRun ? "dry-run" : "rolled-back",
        trackingTableExists: tableExists,
        requestedSteps: steps,
        availableToRollback: appliedIds.length,
        wouldRollback: dryRun && !blockers.length ? targets : [],
        rolledBackNow: [] };
      return { report, targets, blockers };
    }

    if (dryRun) return (await planRollback()).report;

    const { rows: lockRows } = await client.query(
      "SELECT pg_try_advisory_lock($1) AS locked", [ADVISORY_LOCK_KEY]);
    if (lockRows[0]?.locked !== true)
      throw new DbError("MIGRATION_LOCKED",
        "another migration run holds the advisory lock; nothing was rolled back");
    try {
      const { report, targets, blockers } = await planRollback();
      if (blockers.length)
        throw new DbError("MIGRATION_BLOCKED",
          `refusing to roll back: ${blockers.map((b) => `${b.kind} ${b.id}`).join("; ")}`,
          { report });
      if (!targets.length) { report.status = "nothing-to-rollback"; return report; }
      for (const id of targets) {
        const m = byId.get(id);
        const { sql } = stripTransactionWrapper(m.downSql);
        try {
          await client.transaction(async (tx) => {
            await tx.execSql(sql);
            await tx.query(
              `DELETE FROM ${quoteIdent(TRACKING_TABLE)} WHERE id = $1`,
              [storedId(scope, id)]);
          });
        } catch (err) {
          report.status = "failed";
          report.failed = { id, error: err.message };
          report.mutated = report.rolledBackNow.length > 0;
          throw new DbError("MIGRATION_FAILED",
            `rollback of ${id} failed and stopped: ${err.message}`,
            { cause: err, report });
        }
        report.rolledBackNow.push(id);
        report.mutated = true;
      }
      return report;
    } finally {
      await client.query("SELECT pg_advisory_unlock($1) AS unlocked", [ADVISORY_LOCK_KEY])
        .catch(() => {});
    }
  });
}
