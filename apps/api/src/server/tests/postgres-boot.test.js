/**
 * Wave 23 Dev2: boot platform migration + runtime DB roles
 * (SEC-13 tail), proven against a recording fake pool. The fake
 * emulates role attributes, SET LOCAL ROLE / current_user,
 * schema_migrations tracking and empty module tables; it proves
 * boot logic and statement shapes, NOT live PostgreSQL semantics
 * (tools/pg-proof.mjs on a disposable server remains that gate).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPostgresWiring } from "../postgres-wiring.js";
import {
  parseBootFlag, postgresBootConfig, createRoleScopedAdapter,
  databaseRolesReadiness,
} from "../postgres-boot.js";
import { createPostgresAdapter } from
  "../../../../../packages/db/src/index.js";
import { createWiredApp } from "../wiring.js";

const GOOD_ROLES = [
  { rolname: "main_app", rolcanlogin: false, rolsuper: false,
    rolbypassrls: false },
  { rolname: "main_service", rolcanlogin: false, rolsuper: false,
    rolbypassrls: true },
];

/**
 * Fake pool with per-client role state. Empty tables: SELECTs
 * return no rows except aggregates, SELECT 1, role/tracking
 * probes. execSql bodies (migration files) are recorded whole;
 * applying the platform file flips roles/tracking into existence,
 * like the real server would.
 */
function fakePool({ roles = null, platformApplied = [],
  failPlatformApply = false } = {}) {
  const state = {
    statements: [], ended: false,
    roles: roles ? structuredClone(roles) : null,
    platformApplied: new Map(platformApplied.map((id) => [id, "x"])),
    trackingExists: platformApplied.length > 0,
    rateTable: platformApplied.length > 0,
  };
  function makeQuery(client) {
    return async function query(text, params = []) {
      state.statements.push(text);
      const sql = text.trim();
      if (failPlatformApply && sql.includes("CREATE ROLE main_migrator")) {
        const err = new Error("permission denied to create role (simulated)");
        err.code = "42501";
        throw err;
      }
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        if (sql !== "BEGIN" && client) client.role = null;
        return { rows: [], rowCount: 0 };
      }
      const setRole = /^SET LOCAL ROLE (\w+)$/.exec(sql);
      if (setRole) {
        if (!state.roles?.some((r) => r.rolname === setRole[1])) {
          const err = new Error(`role "${setRole[1]}" does not exist (simulated)`);
          err.code = "42704";
          throw err;
        }
        if (client) client.role = setRole[1];
        return { rows: [], rowCount: 0 };
      }
      if (sql === "SELECT current_user AS role") {
        return { rows: [{ role: client?.role ?? "main_login" }], rowCount: 1 };
      }
      if (sql === "SELECT 1 AS ok") return { rows: [{ ok: 1 }], rowCount: 1 };
      if (sql.includes("FROM pg_roles")) {
        return { rows: state.roles ?? [], rowCount: state.roles?.length ?? 0 };
      }
      if (sql.includes("pg_try_advisory_lock")) {
        return { rows: [{ locked: true }], rowCount: 1 };
      }
      if (sql.includes("pg_advisory_unlock")) {
        return { rows: [{ unlocked: true }], rowCount: 1 };
      }
      if (sql.includes("to_regclass")) {
        const table = String(params[0]);
        const exists = table.endsWith("schema_migrations")
          ? state.trackingExists : state.rateTable;
        return { rows: [{ reg: exists ? table : null }], rowCount: 1 };
      }
      if (sql.includes("FROM schema_migrations") || sql.includes('FROM "schema_migrations"')) {
        const rows = [...state.platformApplied]
          .map(([id, checksum]) => ({ id, checksum }));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("INSERT INTO \"schema_migrations\"")) {
        state.platformApplied.set(params[0], params[1]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("CREATE ROLE main_migrator")) {
        // The platform migration body: roles + rate table appear.
        state.roles = structuredClone(GOOD_ROLES);
        state.rateTable = true;
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("CREATE TABLE IF NOT EXISTS \"schema_migrations\"") ||
          sql.includes("CREATE TABLE IF NOT EXISTS schema_migrations")) {
        state.trackingExists = true;
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("has_table_privilege")) {
        return { rows: [{ can_select: true, can_insert: true,
          can_update: true }], rowCount: 1 };
      }
      if (sql.includes("FROM tenant_tenants")) return { rows: [], rowCount: 0 };
      if (/AS seq\b/.test(sql)) return { rows: [{ seq: 0 }], rowCount: 1 };
      if (/count\(\*\)/i.test(sql)) {
        return { rows: [{ n: 0, count: 0 }], rowCount: 1 };
      }
      if (/^(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
        return { rows: [{}], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    };
  }
  const pool = {
    query: makeQuery(null),
    async connect() {
      const client = { role: null, release: () => {} };
      client.query = makeQuery(client);
      return client;
    },
    async end() { state.ended = true; },
  };
  return { pool, state };
}

test("flag parsing: default off, strict spellings, typo aborts", () => {
  assert.equal(parseBootFlag({}, "X"), false);
  assert.equal(parseBootFlag({ X: "" }, "X"), false);
  for (const v of ["1", "true", "YES", " on "]) {
    assert.equal(parseBootFlag({ X: v }, "X"), true, v);
  }
  for (const v of ["0", "false", "no", "off"]) {
    assert.equal(parseBootFlag({ X: v }, "X"), false, v);
  }
  assert.throws(() => parseBootFlag({ X: "onn" }, "X"), /not a recognised boolean/);
  assert.throws(
    () => postgresBootConfig({ DATABASE_SERVICE_URL: "postgres://x" }),
    /DATABASE_RUNTIME_ROLES is off/);
});

test("flags without a database abort instead of booting in-memory", async () => {
  await assert.rejects(
    createPostgresWiring({ env: { DATABASE_RUNTIME_ROLES: "on" } }),
    /DATABASE_URL is not/);
  await assert.rejects(
    createPostgresWiring({
      env: { DATABASE_APPLY_PLATFORM_MIGRATION: "maybe" } }),
    /not a recognised boolean/);
  assert.equal(await createPostgresWiring({ env: {} }), null);
});

test("default off: no apply, no SET ROLE, rolesCheck honestly failing", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({ pool, env: {} });
  try {
    assert.equal(pg.platformMigration, null);
    assert.equal(pg.boot.runtimeRoles, false);
    assert.equal(pg.appAdapter, null);
    assert.ok(!state.statements.some((s) => s.includes("SET LOCAL ROLE")),
      "roles off must not select roles");
    assert.ok(!state.statements.some((s) => s.includes("CREATE ROLE")),
      "apply off must not run the platform migration");
    const check = await pg.rolesCheck();
    assert.equal(check.ok, false);
    assert.match(check.reason, /main_app missing/);
    assert.match(check.reason, /DATABASE_RUNTIME_ROLES is off/);
    assert.throws(() => pg.withAppTenant("ten_1", async () => {}),
      /DATABASE_RUNTIME_ROLES=on/);
  } finally { await pg.close(); }
});

test("opt-in apply: platform migration counted, second boot idempotent", async () => {
  const { pool, state } = fakePool();
  const logs = [];
  const env = { DATABASE_APPLY_PLATFORM_MIGRATION: "1" };
  const pg = await createPostgresWiring({
    pool, env, logger: { log: (l) => logs.push(l) },
  });
  try {
    assert.deepEqual(pg.platformMigration.appliedNow,
      ["0001_db_roles_grants"]);
    assert.deepEqual(pg.platformMigration.alreadyApplied, []);
    assert.equal(pg.platformMigration.migrations, 1);
    assert.ok(logs.some((l) => /1 applied now/.test(l) &&
      /0 already applied/.test(l)), logs.join("\n"));
    assert.deepEqual([...state.platformApplied.keys()],
      ["platform/0001_db_roles_grants"]);
    // Applied but roles still off: readiness must not go green.
    const check = await pg.rolesCheck();
    assert.equal(check.ok, false);
    assert.match(check.reason, /DATABASE_RUNTIME_ROLES is off/);
    assert.deepEqual(check.platformMigration.applied,
      ["platform/0001_db_roles_grants"]);
  } finally { await pg.close(); }

  const again = await createPostgresWiring({ pool, env });
  try {
    assert.deepEqual(again.platformMigration.appliedNow, []);
    assert.deepEqual(again.platformMigration.alreadyApplied,
      ["0001_db_roles_grants"]);
  } finally { await again.close(); }
});

test("apply failure aborts boot and ends the pool", async () => {
  const { pool, state } = fakePool({ failPlatformApply: true });
  await assert.rejects(
    createPostgresWiring({
      pool, env: { DATABASE_APPLY_PLATFORM_MIGRATION: "1" } }),
    /applying the platform migration at boot failed/);
  assert.equal(state.ended, true);
});

test("roles on: service path selects main_service, app path main_app + tenant", async () => {
  const { pool, state } = fakePool({
    roles: GOOD_ROLES, platformApplied: ["platform/0001_db_roles_grants"],
  });
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
  });
  try {
    assert.equal(pg.boot.rolesProbed, true);
    const serviceSelects = state.statements
      .filter((s) => s.trim() === "SET LOCAL ROLE main_service");
    assert.ok(serviceSelects.length > 10,
      `hydrate must run under main_service, got ${serviceSelects.length}`);
    const before = state.statements.length;
    const seen = await pg.withAppTenant("ten_1", async (tx) => {
      const { rows } = await tx.query("SELECT current_user AS role");
      return rows[0].role;
    });
    assert.equal(seen, "main_app");
    const issued = state.statements.slice(before);
    const roleAt = issued.findIndex((s) => s.includes("SET LOCAL ROLE main_app"));
    const tenantAt = issued.findIndex((s) => s.includes("app.tenant_id"));
    assert.ok(roleAt >= 0 && tenantAt > roleAt,
      `role then tenant context in one tx: ${issued.join(" | ")}`);
    const check = await pg.rolesCheck();
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.runtimeRoles.separateServiceLogin, false);
    // Wave 24/25/28/29/30: app-path modules routed, the rest counted.
    assert.deepEqual(check.runtimeRoles.appPathModules,
      ["admission", "analytics", "attendance", "audit", "automation",
        "books", "chat", "domains", "exam", "fees", "files",
        "institution", "language", "learning", "miniapps",
        "notifications", "search", "support"]);
    assert.equal(check.runtimeRoles.servicePathModules.length, 21);
    assert.match(check.runtimeRoles.appPath,
      /app-path modules \[admission, analytics, attendance, audit, automation, books, chat, domains, exam, fees, files, institution, language, learning, miniapps, notifications, search, support\]/);
    assert.match(check.runtimeRoles.appPath, /21 modules still on the service path/);
  } finally { await pg.close(); }
});

test("roles on but missing/wrong roles abort boot naming the mismatch", async () => {
  const missing = fakePool();
  await assert.rejects(
    createPostgresWiring({
      pool: missing.pool, env: { DATABASE_RUNTIME_ROLES: "on" } }),
    /main_app does not exist/);
  assert.equal(missing.state.ended, true);

  const wrong = fakePool({
    roles: [
      { rolname: "main_app", rolcanlogin: false, rolsuper: false,
        rolbypassrls: true }, // app must NOT bypass RLS
      GOOD_ROLES[1],
    ],
    platformApplied: ["platform/0001_db_roles_grants"],
  });
  await assert.rejects(
    createPostgresWiring({
      pool: wrong.pool, env: { DATABASE_RUNTIME_ROLES: "on" } }),
    /main_app BYPASSRLS=true, expected false/);
  assert.equal(wrong.state.ended, true);
});

test("separate service pool: service work there, app path on main, both closed", async () => {
  const main = fakePool({
    roles: GOOD_ROLES, platformApplied: ["platform/0001_db_roles_grants"],
  });
  const service = fakePool({
    roles: GOOD_ROLES, platformApplied: ["platform/0001_db_roles_grants"],
  });
  const pg = await createPostgresWiring({
    pool: main.pool, servicePool: service.pool,
    env: { DATABASE_RUNTIME_ROLES: "on" },
  });
  try {
    assert.equal(pg.boot.separateServiceLogin, true);
    assert.ok(service.state.statements
      .some((s) => s.trim() === "SET LOCAL ROLE main_service"),
      "hydrate on the service pool under main_service");
    assert.ok(!main.state.statements
      .some((s) => s.trim() === "SET LOCAL ROLE main_service"),
      "main login never selects main_service");
    await pg.withAppTenant("ten_1", async (tx) => tx.query("SELECT 1 AS ok"));
    assert.ok(main.state.statements
      .some((s) => s.trim() === "SET LOCAL ROLE main_app"));
    const check = await pg.rolesCheck();
    assert.equal(check.ok, true);
    assert.equal(check.runtimeRoles.separateServiceLogin, true);
  } finally { await pg.close(); }
  assert.equal(main.state.ended, true);
  assert.equal(service.state.ended, true);
});

test("role-scoped adapter: tx/withTenant shapes, execSql refused", async () => {
  const { pool, state } = fakePool({ roles: GOOD_ROLES });
  const base = createPostgresAdapter({ pool });
  const app = createRoleScopedAdapter(base, "main_app");
  await app.query("SELECT 1 AS ok");
  await assert.rejects(app.withTenant("", async () => {}), /unscoped/);
  await assert.rejects(
    app.transaction(async (tx) => tx.execSql("CREATE TABLE x (id int)")),
    /execSql is refused/);
  assert.throws(() => createRoleScopedAdapter(base, "main_app; DROP"),
    /invalid role name/);
  const health = await app.healthCheck();
  assert.equal(health.ok, true);
  assert.equal(health.role, "main_app");
  assert.ok(state.statements
    .filter((s) => s.trim() === "SET LOCAL ROLE main_app").length >= 3);
  await base.close();
});

test("readiness shape: green only when applied + roles on + probed", () => {
  const assessed = {
    ok: true, state: "roles_present",
    app: { name: "main_app", exists: true, ok: true },
    service: { name: "main_service", exists: true, ok: true },
    platformApplied: ["platform/0001_db_roles_grants"],
  };
  const on = { applyPlatformMigration: false, runtimeRoles: true,
    serviceUrl: null };
  assert.equal(databaseRolesReadiness(
    { config: on, assessed, probed: true }).ok, true);
  assert.equal(databaseRolesReadiness(
    { config: on, assessed, probed: false }).ok, false);
  assert.equal(databaseRolesReadiness(
    { config: { ...on, runtimeRoles: false }, assessed, probed: true }).ok,
    false);
});

test("wired app readiness exposes databaseRoles honestly (public ok-only)", async () => {
  const { pool } = fakePool();
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    database: { pool, env: {} },
  });
  const { port } = await app.start(0);
  try {
    const ready = await fetch(`http://127.0.0.1:${port}/health/ready`);
    assert.equal(ready.status, 503);
    const { data } = await ready.json();
    assert.deepEqual(data.checks.database, { ok: true });
    assert.deepEqual(data.checks.databaseRoles, { ok: false });
    assert.equal(app.database.boot.runtimeRoles, false);
    assert.equal(app.database.platformMigration, null);
  } finally { await app.close(); }
});
