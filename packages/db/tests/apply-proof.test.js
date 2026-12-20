import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPostgresAdapter, defineMigration, loadMigrations, planMigrations,
  stripTransactionWrapper, runMigrations, rollbackMigrations,
  validateMigrationScope,
} from "../src/index.js";
import { runCli } from "../src/cli.js";
import { fakePool, isReadOnly } from "./helpers.js";

/**
 * Wave-10 apply proof. No live PostgreSQL exists in this workspace (no
 * server binary, no pg driver, nothing on 5432/5433), so these tests prove
 * statement-level behaviour against the recording fake pool and load the
 * REAL apps/api module migrations. They do NOT prove a real server accepts
 * the SQL — docs/db/migration-apply-proof-plan.md is the plan for that.
 */

test("wrapper: comment-headed BEGIN/COMMIT (the real module shape) is stripped", () => {
  const real = "-- Wallet module schema (PostgreSQL).\n-- tenant_id + RLS.\n" +
    "BEGIN;\nCREATE TABLE wallet_x (id text);\nCOMMIT;\n";
  const out = stripTransactionWrapper(real);
  assert.equal(out.stripped, true);
  assert.ok(!/^\s*BEGIN\s*;/m.test(out.sql), "inner BEGIN would no-op in the runner tx");
  assert.ok(!/^\s*COMMIT\s*;/m.test(out.sql), "inner COMMIT would commit DDL before the tracking insert");
  assert.ok(out.sql.includes("CREATE TABLE wallet_x"));

  // Block comments and trailing comments are trivia too.
  const fancy = "/* header */\nBEGIN; -- open\nCREATE TABLE t (id text);\n" +
    "COMMIT;\n-- done\n";
  assert.equal(stripTransactionWrapper(fancy).stripped, true);
  assert.ok(!stripTransactionWrapper(fancy).sql.includes("COMMIT"));

  // No wrapper / half wrapper / function body: untouched, never mangled.
  assert.equal(stripTransactionWrapper("CREATE TABLE t (id text);").stripped, false);
  assert.equal(stripTransactionWrapper("-- c\nBEGIN;\nCREATE TABLE t (id text);").stripped, false);
  const fn = "CREATE FUNCTION f() RETURNS void AS $$ BEGIN RAISE NOTICE 'x'; END $$ LANGUAGE plpgsql;";
  assert.deepEqual(stripTransactionWrapper(fn), { sql: fn, stripped: false });
  const wrappedFn = `-- c\nBEGIN;\n${fn}\nCOMMIT;`;
  const strippedFn = stripTransactionWrapper(wrappedFn);
  assert.equal(strippedFn.stripped, true);
  assert.ok(strippedFn.sql.includes("$$ BEGIN RAISE NOTICE 'x'; END $$"));
});

test("scope: two modules both shipping 0001_* apply to one shared tracking table", async () => {
  const wallet = [defineMigration({ id: "0001_wallet",
    upSql: "-- w\nBEGIN;\nCREATE TABLE wallet_x (id text);\nCOMMIT;",
    downSql: "-- w\nBEGIN;\nDROP TABLE wallet_x;\nCOMMIT;" })];
  const billing = [defineMigration({ id: "0001_billing",
    upSql: "-- b\nBEGIN;\nCREATE TABLE billing_x (id text);\nCOMMIT;",
    downSql: "-- b\nBEGIN;\nDROP TABLE billing_x;\nCOMMIT;" })];
  const { pool, state } = fakePool();
  const adapter = createPostgresAdapter({ pool });

  const r1 = await runMigrations({ adapter, migrations: wallet, scope: "wallet" });
  assert.equal(r1.status, "applied"); assert.equal(r1.scope, "wallet");
  // Without scope this second run blocked as unknown-applied (pre-fix proof).
  const r2 = await runMigrations({ adapter, migrations: billing, scope: "billing" });
  assert.equal(r2.status, "applied");
  assert.deepEqual([...state.applied.keys()].sort(),
    ["billing/0001_billing", "wallet/0001_wallet"]);
  assert.ok(state.executedDdl.every((sql) => !/^\s*(BEGIN|COMMIT)\s*;/m.test(sql)));

  // Idempotent per scope; the other scope's rows are invisible, not blockers.
  const again = await runMigrations({ adapter, migrations: wallet, scope: "wallet" });
  assert.equal(again.status, "up-to-date");
  const dry = await runMigrations({ adapter, migrations: billing, scope: "billing", dryRun: true });
  assert.deepEqual(dry.alreadyApplied, ["0001_billing"]);
  assert.deepEqual(dry.wouldApply, []);

  // Drift inside a scope still blocks that scope; unknown row inside the
  // scope blocks; an unscoped run against scoped rows blocks (no trampling).
  const drifted = fakePool({ trackingExists: true, applied: [
    { id: "wallet/0001_wallet", checksum: "tampered" },
    { id: "billing/0001_billing", checksum: billing[0].checksum }] });
  await assert.rejects(() => runMigrations({
    adapter: createPostgresAdapter({ pool: drifted.pool }),
    migrations: wallet, scope: "wallet" }),
    (e) => e.code === "MIGRATION_BLOCKED" &&
      e.report.blockers[0].kind === "checksum-drift");
  const okOther = await runMigrations({
    adapter: createPostgresAdapter({ pool: drifted.pool }),
    migrations: billing, scope: "billing" });
  assert.equal(okOther.status, "up-to-date");
  await assert.rejects(() => runMigrations({
    adapter: createPostgresAdapter({ pool: drifted.pool }), migrations: wallet }),
    (e) => e.code === "MIGRATION_BLOCKED" &&
      e.report.blockers.some((b) => b.kind === "unknown-applied"));

  // Scoped rollback removes only its own row.
  const rb = await rollbackMigrations({ adapter, migrations: wallet, scope: "wallet" });
  assert.deepEqual(rb.rolledBackNow, ["0001_wallet"]);
  assert.deepEqual([...state.applied.keys()], ["billing/0001_billing"]);

  assert.equal(validateMigrationScope("site-builder"), "site-builder");
  assert.equal(validateMigrationScope(null), null);
  for (const bad of ["Wallet", "a/b", "", "-x", "a b", 42])
    assert.throws(() => validateMigrationScope(bad), /scope/);
  assert.equal(planMigrations(wallet, null, { scope: "wallet" }).scope, "wallet");
});

test("blocked / up-to-date real run creates no tracking table and mutates nothing", async () => {
  const concurrent = [defineMigration({ id: "0001_alpha",
    upSql: "CREATE INDEX CONCURRENTLY i ON alpha (id);" })];
  const blocked = fakePool({ trackingExists: false });
  await assert.rejects(() => runMigrations({
    adapter: createPostgresAdapter({ pool: blocked.pool }), migrations: concurrent }),
    (e) => e.code === "MIGRATION_BLOCKED" && e.report.mutated === false &&
      e.report.trackingTableCreated === false);
  assert.equal(blocked.state.trackingExists, false); // no DDL before blockers
  assert.deepEqual(blocked.state.executedDdl, []);

  const empty = fakePool({ trackingExists: false });
  const report = await runMigrations({
    adapter: createPostgresAdapter({ pool: empty.pool }), migrations: [] });
  assert.equal(report.status, "up-to-date");
  assert.equal(report.mutated, false);
  assert.equal(empty.state.trackingExists, false);

  // First real apply creates it and says so.
  const fresh = fakePool({ trackingExists: false });
  const applied = await runMigrations({
    adapter: createPostgresAdapter({ pool: fresh.pool }),
    migrations: [defineMigration({ id: "0001_alpha", upSql: "CREATE TABLE alpha (id text);" })] });
  assert.equal(applied.trackingTableCreated, true);
  assert.equal(applied.mutated, true);
});

test("rollback: lock is taken before reading applied state; concurrent down blocks", async () => {
  const ms = [defineMigration({ id: "0001_alpha",
    upSql: "CREATE TABLE alpha (id text);", downSql: "DROP TABLE alpha;" })];
  const applied = [{ id: "0001_alpha", checksum: ms[0].checksum }];
  const real = fakePool({ trackingExists: true, applied });
  await rollbackMigrations({
    adapter: createPostgresAdapter({ pool: real.pool }), migrations: ms });
  const lockAt = real.state.statements.findIndex((s) => s.includes("pg_try_advisory_lock"));
  const readAt = real.state.statements.findIndex((s) => s.includes("to_regclass"));
  assert.ok(lockAt >= 0 && readAt > lockAt,
    `targets must be planned under the lock: ${real.state.statements.join(" | ")}`);

  const dry = fakePool({ trackingExists: true, applied });
  const dryReport = await rollbackMigrations({
    adapter: createPostgresAdapter({ pool: dry.pool }), migrations: ms, dryRun: true });
  assert.ok(dry.state.statements.every(isReadOnly));
  assert.equal(dryReport.requestedSteps, 1);
  assert.equal(dryReport.availableToRollback, 1);

  const concurrentDown = [defineMigration({ id: "0001_alpha",
    upSql: "CREATE TABLE alpha (id text);",
    downSql: "DROP INDEX CONCURRENTLY i;" })];
  const blocked = fakePool({ trackingExists: true,
    applied: [{ id: "0001_alpha", checksum: concurrentDown[0].checksum }] });
  await assert.rejects(() => rollbackMigrations({
    adapter: createPostgresAdapter({ pool: blocked.pool }), migrations: concurrentDown }),
    (e) => e.code === "MIGRATION_BLOCKED" &&
      e.report.blockers[0].kind === "non-transactional-statement");
  assert.deepEqual(blocked.state.executedDdl, []);
});

test("CLI: --scope is honoured in offline/dry-run reports; bad scope is usage (2)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "main-db-scope-"));
  await writeFile(join(dir, "0001_wallet.sql"),
    "-- w\nBEGIN;\nCREATE TABLE wallet_x (id text);\nCOMMIT;\n");
  const lines = []; const out = (s) => lines.push(s);

  assert.equal(await runCli(["--dir", dir, "--scope", "wallet", "--offline"],
    { env: {}, out }), 0);
  assert.equal(JSON.parse(lines.at(-1)).scope, "wallet");

  const { pool, state } = fakePool({ trackingExists: true, applied: [
    { id: "billing/0001_billing", checksum: "whatever" }] });
  assert.equal(await runCli(["--dir", dir, "--scope", "wallet", "--dry-run"],
    { env: {}, out, createAdapter: () => createPostgresAdapter({ pool }) }), 0);
  const dry = JSON.parse(lines.at(-1));
  assert.equal(dry.scope, "wallet");
  assert.deepEqual(dry.wouldApply, ["0001_wallet"]); // billing row not a blocker
  assert.ok(state.statements.every(isReadOnly));

  assert.equal(await runCli(["--dir", dir, "--scope", "Bad Scope", "--offline"],
    { env: {}, out }), 2);
});

test("REAL repo inventory: every module migration loads, strips, applies scoped, reruns clean", async (t) => {
  const modulesDir = join(dirname(fileURLToPath(import.meta.url)),
    "..", "..", "..", "apps", "api", "src", "modules");
  let names;
  try { names = (await readdir(modulesDir)).sort(); }
  catch { t.skip("apps/api modules not present next to packages/db"); return; }
  const sets = [];
  for (const name of names) {
    try {
      const migrations = await loadMigrations(join(modulesDir, name, "migrations"));
      if (migrations.length) sets.push({ name, migrations });
    } catch (err) {
      if (err.code !== "MIGRATION_DIR_UNREADABLE") throw err; // module w/o migrations
    }
  }
  assert.ok(sets.length >= 30, `expected the module fleet, found ${sets.length}`);

  // Every real up/down file's wrapper must strip, or atomicity is broken.
  for (const { name, migrations } of sets)
    for (const m of migrations) {
      assert.equal(stripTransactionWrapper(m.upSql).stripped, true,
        `${name}/${m.id} up wrapper not stripped`);
      assert.ok(m.downSql, `${name}/${m.id} has no down file`);
      assert.equal(stripTransactionWrapper(m.downSql).stripped, true,
        `${name}/${m.id} down wrapper not stripped`);
    }

  // All modules apply (scoped) to one shared tracking table, then a full
  // second pass is up-to-date everywhere, then each rolls back cleanly.
  const { pool, state } = fakePool();
  const adapter = createPostgresAdapter({ pool });
  let total = 0;
  for (const { name, migrations } of sets) {
    const report = await runMigrations({ adapter, migrations, scope: name });
    assert.equal(report.status, "applied", `${name}: ${JSON.stringify(report.blockers)}`);
    total += migrations.length;
  }
  assert.equal(state.applied.size, total);
  for (const { name, migrations } of sets) {
    const report = await runMigrations({ adapter, migrations, scope: name });
    assert.equal(report.status, "up-to-date", name);
  }
  assert.ok(state.executedDdl.every((sql) => !/^\s*(BEGIN|COMMIT)\s*;/m.test(sql)),
    "a module file reached the DB with its own BEGIN/COMMIT still inside");
  for (const { name, migrations } of [...sets].reverse()) {
    const report = await rollbackMigrations({
      adapter, migrations, scope: name, steps: migrations.length });
    assert.equal(report.rolledBackNow.length, migrations.length, name);
  }
  assert.equal(state.applied.size, 0);
});
