#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { createPostgresAdapter } from "./postgres.js";
import { loadMigrations, planMigrations, runMigrations, rollbackMigrations, validateMigrationScope } from "./migrations.js";

/**
 * main-migrate --dir <migrations> [--scope <module>] [--dry-run] [--offline] [--rollback N]
 *
 * Exit codes: 0 = done / dry-run clean, 1 = blocked or failed, 2 = usage.
 * --dry-run with DATABASE_URL reads applied state (SELECTs only) and reports
 * wouldApply; it applies nothing. --offline never touches a DB and labels
 * applied state "unknown" instead of pretending everything is pending.
 * A real run requires DATABASE_URL (or injected adapter in tests).
 * --scope <module> namespaces this directory's rows in the shared
 * schema_migrations table ("<module>/0001_x"), so every apps/api module —
 * each shipping its own 0001_*.sql — can apply to one database.
 */
export async function runCli(argv, { env = process.env, out = console.log, createAdapter } = {}) {
  const args = { dir: null, scope: null, dryRun: false, offline: false, rollback: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") args.dir = argv[++i] ?? null;
    else if (a === "--scope") args.scope = argv[++i] ?? null;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--offline") args.offline = true;
    else if (a === "--rollback") args.rollback = Number(argv[++i]);
    else { out(`unknown argument: ${a}`); return 2; }
  }
  if (!args.dir) { out("usage: main-migrate --dir <migrations> [--scope <module>] [--dry-run] [--offline] [--rollback N]"); return 2; }
  if (args.rollback !== null && (!Number.isInteger(args.rollback) || args.rollback < 1)) {
    out("--rollback needs a positive integer"); return 2;
  }
  try { args.scope = validateMigrationScope(args.scope); }
  catch (err) { out(err.message); return 2; }
  if (args.offline && args.rollback !== null) {
    out("--offline cannot plan a rollback: applied state is unknown without the DB"); return 2;
  }

  let migrations;
  try { migrations = await loadMigrations(args.dir); }
  catch (err) { out(`error [${err.code ?? "LOAD_FAILED"}]: ${err.message}`); return 1; }

  if (args.offline) {
    const plan = planMigrations(migrations, null, { scope: args.scope });
    out(JSON.stringify({
      status: "offline-plan", dryRun: true, mutated: false, scope: args.scope,
      appliedState: plan.appliedState,
      note: "No database was contacted; which migrations are already applied is UNKNOWN. wouldApply is not claimed.",
      migrations: plan.all,
    }, null, 2));
    return 0;
  }

  let adapter;
  try {
    adapter = createAdapter ? createAdapter() : createPostgresAdapter({ env });
  } catch (err) { out(`error [${err.code ?? "CONFIG"}]: ${err.message}`); return 1; }

  try {
    const report = args.rollback !== null
      ? await rollbackMigrations({ adapter, migrations, steps: args.rollback, dryRun: args.dryRun, scope: args.scope })
      : await runMigrations({ adapter, migrations, dryRun: args.dryRun, scope: args.scope });
    out(JSON.stringify(report, null, 2));
    return report.blockers?.length ? 1 : 0;
  } catch (err) {
    if (err.report) out(JSON.stringify(err.report, null, 2));
    out(`error [${err.code ?? "FAILED"}]: ${err.message}`);
    return 1;
  } finally {
    await adapter.close?.().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
