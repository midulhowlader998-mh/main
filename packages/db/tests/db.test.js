import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPostgresAdapter, resolveDbConfig, describeConfig, quoteIdent,
  toPgPoolOptions, isLoopbackHost,
  defineMigration, loadMigrations, planMigrations, stripTransactionWrapper,
  runMigrations, rollbackMigrations, checksumOf,
} from "../src/index.js";
import { runCli } from "../src/cli.js";
import { fakePool, isReadOnly } from "./helpers.js";

const mig = (id, extra = {}) => defineMigration({
  id, upSql: `CREATE TABLE ${id.slice(5)} (id text);`,
  downSql: `DROP TABLE ${id.slice(5)};`, ...extra });
const three = () => [mig("0001_alpha"), mig("0002_beta"), mig("0003_gamma")];

test("config: missing/invalid refused, password never described, ssl honest", () => {
  assert.throws(() => resolveDbConfig({}, {}), /No database configured/);
  assert.throws(() => resolveDbConfig({ connectionString: "mysql://h/db" }, {}), /postgres/);
  assert.throws(() => resolveDbConfig({ connectionString: "postgres://h" }, {}), /host and a database/);
  assert.throws(() => resolveDbConfig({ host: "h", database: "d", sslMode: "prefer" }, {}), /sslMode/);
  const c = resolveDbConfig(
    { connectionString: "postgres://user:s3cret@db.example.com:6543/app?sslmode=require" }, {});
  assert.equal(c.port, 6543); assert.equal(c.sslMode, "require");
  const described = describeConfig(c);
  assert.equal(described.sslVerified, false); // require != verified, said plainly
  assert.ok(!JSON.stringify(described).includes("s3cret"));
});

test("adapter: missing pg driver is an honest error, health never fakes ok", async () => {
  const adapter = createPostgresAdapter({
    config: { host: "127.0.0.1", database: "nope", user: "u" }, env: {} });
  const health = await adapter.healthCheck();
  assert.equal(health.ok, false);
  assert.ok(["DB_DRIVER_MISSING", "DB_CONNECT_FAILED", "DB_QUERY_FAILED"].includes(health.code),
    `unexpected code ${health.code}`);
  await assert.rejects(() => adapter.query("SELECT 1"), (e) => e.code === health.code || e.code === "DB_DRIVER_MISSING");
  await adapter.close(); await adapter.close(); // idempotent
  await assert.rejects(() => adapter.query("SELECT 1"), /closed/);
});

test("query guard: placeholders must match, single statement, idents strict", async () => {
  const { pool } = fakePool();
  const adapter = createPostgresAdapter({ pool });
  await assert.rejects(() => adapter.query("SELECT $1, $2", [1]), /2 placeholder\(s\) but 1/);
  await assert.rejects(() => adapter.query("SELECT $2", [1, 2]), /\$1 is missing/);
  await assert.rejects(() => adapter.query("SELECT 1; DROP TABLE x"), /single statement/);
  await assert.rejects(() => adapter.query("  "), /non-empty/);
  assert.equal(quoteIdent("schema_migrations"), '"schema_migrations"');
  assert.throws(() => quoteIdent('x"; DROP TABLE y; --'), /identifier/);
  assert.throws(() => quoteIdent("CamelCase"), /identifier/);
  const ok = await adapter.query("SELECT '$9 not a placeholder' AS s, $1 AS v", [7]);
  assert.equal(ok.rowCount, 0); // fake pool: accepted, no rows invented
});

test("transaction + tenant: BEGIN/set_config/COMMIT, rollback on error, no nesting", async () => {
  const { pool, state } = fakePool();
  const adapter = createPostgresAdapter({ pool });
  await adapter.withTenant("tenant-1", async (tx) => {
    await tx.query("SELECT $1", ["x"]);
    await assert.rejects(() => tx.transaction(async () => {}), /nested/);
  });
  assert.deepEqual(state.statements.slice(0, 2),
    ["BEGIN", "SELECT set_config('app.tenant_id', $1, true)"]);
  assert.equal(state.statements.at(-1), "COMMIT");
  await assert.rejects(() => adapter.withTenant("", async () => {}), /unscoped/);
  await assert.rejects(
    () => adapter.transaction(async () => { throw new Error("boom"); }), /boom/);
  assert.equal(state.statements.at(-1), "ROLLBACK");
  assert.equal(state.released, 2); // clients always returned
});

test("loadMigrations: pairs down files, sorts, rejects unknown/orphan/duplicate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "main-db-"));
  await writeFile(join(dir, "0002_beta.sql"), "CREATE TABLE beta (id text);");
  await writeFile(join(dir, "0001_alpha.sql"), "-- main:transactional=false\nCREATE INDEX CONCURRENTLY i ON alpha (id);");
  await writeFile(join(dir, "0001_alpha.down.sql"), "DROP INDEX i;");
  await writeFile(join(dir, "README.md"), "ignored");
  const loaded = await loadMigrations(dir);
  assert.deepEqual(loaded.map((m) => m.id), ["0001_alpha", "0002_beta"]);
  assert.equal(loaded[0].transactional, false);
  assert.equal(loaded[1].downSql, null);
  assert.equal(loaded[0].checksum, checksumOf(loaded[0].upSql));

  await writeFile(join(dir, "oops.sql"), "SELECT 1;");
  await assert.rejects(() => loadMigrations(dir), /unrecognised .sql/);
  await assert.rejects(() => loadMigrations(join(dir, "nope")), /cannot read/);
});

test("plan: offline state is unknown (not guessed); drift/unknown/out-of-order block", () => {
  const ms = three();
  const offline = planMigrations(ms, null);
  assert.equal(offline.appliedState, "unknown");
  assert.equal(offline.pending, null);
  const drift = planMigrations(ms, [{ id: "0001_alpha", checksum: "deadbeef" }]);
  assert.deepEqual(drift.blockers.map((b) => b.kind), ["checksum-drift"]);
  const unknown = planMigrations(ms, [{ id: "0009_ghost", checksum: "x" }]);
  assert.deepEqual(unknown.blockers.map((b) => b.kind), ["unknown-applied"]);
  const ooo = planMigrations(ms, [{ id: "0003_gamma", checksum: ms[2].checksum }]);
  assert.deepEqual(ooo.blockers.map((b) => b.kind),
    ["out-of-order", "out-of-order"]);
});

test("DRY-RUN HONEST: read-only SELECTs only, mutated:false, wouldApply, nothing applied", async () => {
  const ms = three();
  const { pool, state } = fakePool({
    trackingExists: true,
    applied: [{ id: "0001_alpha", checksum: ms[0].checksum }] });
  const report = await runMigrations({
    adapter: createPostgresAdapter({ pool }), migrations: ms, dryRun: true });
  assert.equal(report.status, "dry-run");
  assert.equal(report.mutated, false);
  assert.deepEqual(report.appliedNow, []);
  assert.deepEqual(report.wouldApply, ["0002_beta", "0003_gamma"]);
  assert.deepEqual(report.alreadyApplied, ["0001_alpha"]);
  assert.ok(state.statements.length > 0 && state.statements.every(isReadOnly),
    `dry-run issued a non-SELECT: ${state.statements.join(" | ")}`);
  assert.deepEqual(state.executedDdl, []);
  assert.deepEqual([...state.applied.keys()], ["0001_alpha"]); // unchanged
});

test("DRY-RUN HONEST: no tracking table -> wouldCreate, still creates nothing", async () => {
  const { pool, state } = fakePool({ trackingExists: false });
  const report = await runMigrations({
    adapter: createPostgresAdapter({ pool }), migrations: three(), dryRun: true });
  assert.equal(report.trackingTableExists, false);
  assert.equal(report.wouldCreateTrackingTable, true);
  assert.deepEqual(report.wouldApply, ["0001_alpha", "0002_beta", "0003_gamma"]);
  assert.equal(state.trackingExists, false);
  assert.ok(state.statements.every(isReadOnly));
});

test("DRY-RUN HONEST: drift blocks and wouldApply is empty, not a promise", async () => {
  const ms = three();
  const { pool, state } = fakePool({
    trackingExists: true, applied: [{ id: "0001_alpha", checksum: "tampered" }] });
  const report = await runMigrations({
    adapter: createPostgresAdapter({ pool }), migrations: ms, dryRun: true });
  assert.equal(report.status, "blocked");
  assert.deepEqual(report.wouldApply, []);
  assert.equal(report.blockers[0].kind, "checksum-drift");
  assert.ok(state.statements.every(isReadOnly));
});

test("real run: lock, tracking table, one tx per migration, wrapper stripped, idempotent", async () => {
  const ms = [defineMigration({
      id: "0001_alpha",
      upSql: "BEGIN;\nCREATE TABLE alpha (id text);\nCOMMIT;",
      downSql: "BEGIN;\nDROP TABLE alpha;\nCOMMIT;" }),
    mig("0002_beta")];
  assert.deepEqual(stripTransactionWrapper(ms[0].upSql),
    { sql: "CREATE TABLE alpha (id text);", stripped: true });
  const { pool, state } = fakePool();
  const adapter = createPostgresAdapter({ pool });
  const report = await runMigrations({ adapter, migrations: ms });
  assert.equal(report.status, "applied");
  assert.equal(report.mutated, true);
  assert.deepEqual(report.appliedNow, ["0001_alpha", "0002_beta"]);
  assert.deepEqual(state.executedDdl,
    ["CREATE TABLE alpha (id text);", "CREATE TABLE beta (id text);"]);
  assert.deepEqual([...state.applied.keys()], ["0001_alpha", "0002_beta"]);
  const again = await runMigrations({ adapter, migrations: ms });
  assert.equal(again.status, "up-to-date");
  assert.deepEqual(again.appliedNow, []);
  assert.equal(state.executedDdl.length, 2); // nothing re-ran
});

test("real run: failure rolls that migration back, stops, report tells the truth", async () => {
  const ms = three();
  const { pool, state } = fakePool({ failOn: "CREATE TABLE beta" });
  const adapter = createPostgresAdapter({ pool });
  await assert.rejects(() => runMigrations({ adapter, migrations: ms }), (err) => {
    assert.equal(err.code, "MIGRATION_FAILED");
    assert.deepEqual(err.report.appliedNow, ["0001_alpha"]);
    assert.equal(err.report.failed.id, "0002_beta");
    assert.equal(err.report.failed.partialDdlPossible, false);
    return true;
  });
  assert.deepEqual([...state.applied.keys()], ["0001_alpha"]); // beta not recorded
  assert.deepEqual(state.executedDdl, ["CREATE TABLE alpha (id text);"]); // gamma never ran
  assert.ok(state.statements.includes("ROLLBACK"));
  assert.ok(state.statements.at(-1).includes("pg_advisory_unlock")); // lock released
});

test("real run: lock held / drift / non-transactional statement -> nothing applied", async () => {
  const ms = three();
  const locked = fakePool({ lockAvailable: false });
  await assert.rejects(
    () => runMigrations({ adapter: createPostgresAdapter({ pool: locked.pool }), migrations: ms }),
    (e) => e.code === "MIGRATION_LOCKED");
  assert.deepEqual(locked.state.executedDdl, []);

  const drifted = fakePool({ trackingExists: true,
    applied: [{ id: "0001_alpha", checksum: "tampered" }] });
  await assert.rejects(
    () => runMigrations({ adapter: createPostgresAdapter({ pool: drifted.pool }), migrations: ms }),
    (e) => e.code === "MIGRATION_BLOCKED" && e.report.appliedNow.length === 0);
  assert.deepEqual(drifted.state.executedDdl, []);

  const concurrent = [defineMigration({ id: "0001_alpha",
    upSql: "CREATE INDEX CONCURRENTLY i ON alpha (id);" })];
  const nt = fakePool();
  const dry = await runMigrations({
    adapter: createPostgresAdapter({ pool: nt.pool }), migrations: concurrent, dryRun: true });
  assert.equal(dry.status, "blocked");
  assert.equal(dry.blockers[0].kind, "non-transactional-statement");
  assert.ok(nt.state.statements.every(isReadOnly));
});

test("rollback: dry-run read-only wouldRollback; real run newest-first; missing down blocks preflight", async () => {
  const ms = three();
  const applied = ms.map((m) => ({ id: m.id, checksum: m.checksum }));
  const dryFake = fakePool({ trackingExists: true, applied });
  const dry = await rollbackMigrations({
    adapter: createPostgresAdapter({ pool: dryFake.pool }), migrations: ms, steps: 2, dryRun: true });
  assert.equal(dry.mutated, false);
  assert.deepEqual(dry.wouldRollback, ["0003_gamma", "0002_beta"]);
  assert.deepEqual(dry.rolledBackNow, []);
  assert.ok(dryFake.state.statements.every(isReadOnly));
  assert.equal(dryFake.state.applied.size, 3);

  const realFake = fakePool({ trackingExists: true, applied });
  const real = await rollbackMigrations({
    adapter: createPostgresAdapter({ pool: realFake.pool }), migrations: ms, steps: 2 });
  assert.deepEqual(real.rolledBackNow, ["0003_gamma", "0002_beta"]);
  assert.deepEqual([...realFake.state.applied.keys()], ["0001_alpha"]);
  assert.deepEqual(realFake.state.executedDdl,
    ["DROP TABLE gamma;", "DROP TABLE beta;"]);

  const noDown = [defineMigration({ id: "0001_alpha", upSql: "CREATE TABLE alpha (id text);" })];
  const blockedFake = fakePool({ trackingExists: true,
    applied: [{ id: "0001_alpha", checksum: noDown[0].checksum }] });
  await assert.rejects(() => rollbackMigrations({
    adapter: createPostgresAdapter({ pool: blockedFake.pool }), migrations: noDown }),
    (e) => e.code === "MIGRATION_BLOCKED");
  assert.deepEqual(blockedFake.state.executedDdl, []);
});

test("CLI: offline plan labels unknown; dry-run via adapter; usage/config errors exit 2/1", async () => {
  const dir = await mkdtemp(join(tmpdir(), "main-db-cli-"));
  await writeFile(join(dir, "0001_alpha.sql"), "CREATE TABLE alpha (id text);");
  const lines = [];
  const out = (s) => lines.push(s);

  assert.equal(await runCli(["--dir", dir, "--offline"], { env: {}, out }), 0);
  const offline = JSON.parse(lines.at(-1));
  assert.equal(offline.appliedState, "unknown");
  assert.equal(offline.mutated, false);
  assert.ok(!("wouldApply" in offline));

  const { pool, state } = fakePool();
  assert.equal(await runCli(["--dir", dir, "--dry-run"],
    { env: {}, out, createAdapter: () => createPostgresAdapter({ pool }) }), 0);
  const dry = JSON.parse(lines.at(-1));
  assert.deepEqual(dry.wouldApply, ["0001_alpha"]);
  assert.ok(state.statements.every(isReadOnly));

  assert.equal(await runCli([], { env: {}, out }), 2);
  assert.equal(await runCli(["--dir", dir], { env: {}, out }), 1); // no DATABASE_URL, no fake run
  assert.match(lines.at(-1), /DB_CONFIG_MISSING/);
});

test("SEC-09: remote default is verify-full; disable refused off-loopback", () => {
  // Unset: remote encrypts+verifies, loopback/socket may stay plain.
  assert.equal(resolveDbConfig(
    { connectionString: "postgres://u:p@db.example.com/app" }, {}).sslMode, "verify-full");
  assert.equal(resolveDbConfig({ host: "10.0.0.5", database: "d" }, {}).sslMode, "verify-full");
  assert.equal(resolveDbConfig({ host: "db", database: "d" }, {}).sslMode, "verify-full");
  for (const host of ["127.0.0.1", "127.1", "localhost", "app.localhost",
                      "::1", "[::1]", "/var/run/postgresql"])
    assert.equal(resolveDbConfig({ host, database: "d" }, {}).sslMode, "disable", host);
  // Explicit disable for a remote host is refused however it arrives:
  // input, env, or sslmode in the connection string.
  assert.throws(() => resolveDbConfig(
    { host: "db.example.com", database: "d", sslMode: "disable" }, {}), /refused/);
  assert.throws(() => resolveDbConfig(
    { host: "192.168.1.5", database: "d" }, { DATABASE_SSL_MODE: "disable" }), /refused/);
  assert.throws(() => resolveDbConfig(
    { connectionString: "postgres://u:p@db.example.com/app?sslmode=disable" }, {}), /refused/);
  // Look-alike hosts are remote, not loopback.
  for (const host of ["localhost.evil.com", "127.0.0.1.evil.com", "0.0.0.0"])
    assert.equal(isLoopbackHost(host), false, host);
  // require stays possible but is warned about, never called verified.
  const req = resolveDbConfig({ host: "db.example.com", database: "d", sslMode: "require" }, {});
  assert.equal(describeConfig(req).sslVerified, false);
  assert.match(describeConfig(req).sslWarning, /MITM/);
  assert.deepEqual(toPgPoolOptions(req).ssl, { rejectUnauthorized: false });
  // A hand-built config cannot smuggle plaintext past the pool options.
  assert.throws(() => toPgPoolOptions({ host: "db.example.com", sslMode: "disable" }), /refused/);
  assert.deepEqual(toPgPoolOptions({ host: "db.example.com", database: "d" }).ssl,
    { rejectUnauthorized: true });
});
