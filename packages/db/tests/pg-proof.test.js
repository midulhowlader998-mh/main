/**
 * Wave 22 Dev1 — pg-proof harness logic over a scripted fake pool.
 *
 * This proves orchestration only: scope order (platform last),
 * counted apply/idempotent/rollback/reapply, step sequencing
 * (incl. the Wave 28/29/30 app-path-snapshot-modules denial step
 * and the Wave 29 store-split-tenant-tables step) and
 * the non-empty-database refusal. It does NOT prove live
 * PostgreSQL semantics — no server exists in this workspace, and
 * the report under test carries live:false for exactly that
 * reason. Live proof = tools/pg-proof.mjs with DATABASE_URL +
 * PG_PROOF_DISPOSABLE=1 against a disposable database.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createPostgresAdapter } from "../src/index.js";
import { discoverMigrationPlan, runPgProof } from "../src/pg-proof.js";

const rootDir = fileURLToPath(new URL("../../..", import.meta.url));
const execFileAsync = promisify(execFile);

/**
 * Shared fake server state across adapters (restart = new adapter,
 * same state). Implements just the statements the harness and the
 * migration runner issue, with tenant filtering honouring the
 * SET LOCAL ROLE / app.tenant_id context the harness sets.
 */
function fakeServer({ preexisting = [] } = {}) {
  const state = {
    tracking: new Map(preexisting), // id -> checksum
    tenants: new Map(), // id -> slug
    members: [], // { tenant_id }
    pilotRows: [], // { table, tenant_id } app-path pilot seeds
    slugs: new Map(), // slug -> { tenant_id, status } (Wave 28 race)
    splitRows: [], // { table, tenant_id } Wave 29 payments/rbac seeds
    execSqlCount: 0,
    statements: [],
  };
  function makePool() {
    async function query(text, params = []) {
      state.statements.push(text);
      const sql = text.trim();
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("pg_try_advisory_lock")) {
        return { rows: [{ locked: true }], rowCount: 1 };
      }
      if (sql.includes("pg_advisory_unlock")) {
        return { rows: [{ unlocked: true }], rowCount: 1 };
      }
      if (sql.startsWith("SELECT version()")) {
        return { rows: [{ version: "PostgreSQL 16.0 (fake)", user: "proof" }],
          rowCount: 1 };
      }
      if (sql.includes("to_regclass")) {
        return { rows: [{ reg: state.tracking.size || state.execSqlCount
          ? "schema_migrations" : null }], rowCount: 1 };
      }
      if (sql.includes("schema_migrations") && sql.startsWith("SELECT")) {
        if (sql.includes("count(*)")) {
          return { rows: [{ n: state.tracking.size }], rowCount: 1 };
        }
        return { rows: [...state.tracking].map(([id, checksum]) =>
          ({ id, checksum })), rowCount: state.tracking.size };
      }
      if (sql.startsWith("INSERT INTO \"schema_migrations\"") ||
          sql.startsWith("INSERT INTO schema_migrations")) {
        state.tracking.set(params[0], params[1]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("DELETE FROM \"schema_migrations\"")) {
        state.tracking.delete(params[0]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("FROM pg_tables")) {
        const n = sql.includes("<> 'schema_migrations'")
          ? (state.tracking.size > 0 ? 290 : 0)
          : (state.tracking.size > 0 || preexisting.length ? 291 : 0);
        return { rows: [{ n }], rowCount: 1 };
      }
      if (sql.includes("FROM pg_roles")) {
        return { rows: [
          { rolname: "main_app", rolsuper: false, rolbypassrls: false },
          { rolname: "main_service", rolsuper: false, rolbypassrls: true },
        ], rowCount: 2 };
      }
      if (sql.includes("has_table_privilege")) {
        return { rows: [{ tracking: false, audit_update: false }], rowCount: 1 };
      }
      // Tenant context is tracked per pool client below via closure
      // variables on the client object; pool-level query has none.
      throw new Error(`fake server: unscripted statement: ${sql.slice(0, 120)}`);
    }
    return {
      query,
      async connect() {
        let role = null;
        let tenantId = null;
        return {
          async query(text, params = []) {
            const sql = text.trim();
            if (sql === "BEGIN") { role = null; tenantId = null; }
            if (sql.startsWith("SET LOCAL ROLE")) {
              role = sql.replace("SET LOCAL ROLE ", "");
              state.statements.push(text);
              return { rows: [], rowCount: 0 };
            }
            if (sql.includes("set_config('app.tenant_id'")) {
              tenantId = params[0];
              state.statements.push(text);
              return { rows: [{ set_config: tenantId }], rowCount: 1 };
            }
            if (sql.startsWith("INSERT INTO tenant_tenants")) {
              state.statements.push(text);
              if (role === "main_app" && params[0] !== tenantId) {
                throw Object.assign(new Error("new row violates RLS policy"),
                  { code: "42501" });
              }
              state.tenants.set(params[0], params[1]);
              return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith("INSERT INTO tenant_memberships")) {
              state.statements.push(text);
              state.members.push({ tenant_id: params[1] });
              return { rows: [], rowCount: 1 };
            }
            if (sql.includes("FROM tenant_tenants")) {
              state.statements.push(text);
              const visible = role === "main_app"
                ? [...state.tenants.keys()].filter((id) => id === tenantId)
                : [...state.tenants.keys()];
              if (sql.includes("count(*)")) {
                return { rows: [{ n: visible.length }], rowCount: 1 };
              }
              return { rows: visible.sort().map((id) => ({ id })),
                rowCount: visible.length };
            }
            // Wave 24/25 app-path tables: RLS-emulating fake —
            // main_app inserts only its context tenant, selects
            // only its context tenant, updates 0 foreign rows
            // (audit_entries UPDATE grant-denied outright).
            // Wave 28 domains slug race: stateful slugs; a
            // foreign ON CONFLICT claim under main_app raises
            // 23505, a tenantless tombstone under main_app 42501.
            if (sql.startsWith("INSERT INTO domains_slugs")) {
              state.statements.push(text);
              const [slug, owner] = params;
              if (role === "main_app" && owner !== tenantId &&
                  !sql.includes("ON CONFLICT")) {
                throw Object.assign(new Error("new row violates RLS policy"),
                  { code: "42501" });
              }
              const existing = state.slugs.get(slug);
              if (existing && role === "main_app" &&
                  existing.tenant_id !== tenantId) {
                throw Object.assign(
                  new Error("duplicate key value violates unique " +
                    "constraint \"domains_slugs_pkey\""),
                  { code: "23505", constraint: "domains_slugs_pkey" });
              }
              if (role === "main_app" && owner !== tenantId) {
                throw Object.assign(new Error("new row violates RLS policy"),
                  { code: "42501" });
              }
              state.slugs.set(slug, { tenant_id: owner ?? null,
                status: params[2] ??
                  (sql.includes("'banned'") ? "banned" : "active") });
              state.pilotRows.push(
                { table: "domains_slugs", tenant_id: owner });
              return { rows: [], rowCount: 1 };
            }
            if (sql.includes("FROM domains_slugs WHERE slug")) {
              state.statements.push(text);
              const row = state.slugs.get(params[0]);
              return { rows: row ? [row] : [],
                rowCount: row ? 1 : 0 };
            }
            // Wave 29 store-split tables: payments/rbac tenant
            // rows seeded per tenant; main_app tenant writes for
            // A succeed, foreign/platform writes denied 42501.
            const splitInsert = /^INSERT INTO (payments_payments|payments_refunds|payments_settlements|payments_providers|payments_webhook_events|payments_audit_log|rbac_role_assignments|rbac_roles|rbac_role_permissions|rbac_audit_log)\b/
              .exec(sql);
            if (splitInsert) {
              state.statements.push(text);
              const flat = params.map((v) => String(v ?? ""));
              const foreignOrPlatform = flat.some((v) =>
                v.includes("-b-") || v.includes("platform") ||
                v.includes("denied")) ||
                (params.includes(null) || sql.includes("NULL")) &&
                  /payments_payments|rbac_role_assignments|rbac_audit_log/
                    .test(splitInsert[1]);
              const platformTable = /payments_providers|payments_webhook_events|payments_audit_log/
                .test(splitInsert[1]);
              if (role === "main_app" &&
                  (foreignOrPlatform || platformTable)) {
                throw Object.assign(new Error("new row violates RLS policy"),
                  { code: "42501" });
              }
              if (["payments_payments", "rbac_role_assignments"]
                  .includes(splitInsert[1]) && params[1] &&
                  !flat.some((v) => v.includes("foreign"))) {
                state.splitRows.push({ table: splitInsert[1],
                  tenant_id: splitInsert[1] === "payments_payments"
                    ? params[1] : params[2] });
              }
              return { rows: [], rowCount: 1 };
            }
            const splitTable = /\bFROM (payments_payments|rbac_role_assignments)\b/
              .exec(sql);
            if (splitTable) {
              state.statements.push(text);
              const visible = state.splitRows.filter((r) =>
                r.table === splitTable[1] && r.tenant_id &&
                (role !== "main_app" || r.tenant_id === tenantId));
              if (sql.includes("count(*)")) {
                return { rows: [{ n: visible.length }], rowCount: 1 };
              }
              return { rows: visible.map((r) => ({ tenant_id: r.tenant_id })),
                rowCount: visible.length };
            }
            if (/^UPDATE (payments_payments|rbac_role_assignments)\b/.test(sql)) {
              state.statements.push(text);
              const touched = role === "main_app" &&
                params.at(-1) !== tenantId ? 0 : 1;
              return { rows: [], rowCount: touched };
            }
            // Wave 30 tenant writes beyond the head tables:
            // chapter of A's book and fees invoice/collection/
            // idempotency/audit under A succeed as main_app; a
            // chapter of B's book (-b- id) and a foreign fees
            // audit row are denied.
            const tenantWriteInsert = /^INSERT INTO (book_chapters|fees_invoices|fees_collections|fees_idempotency_keys|fees_audit_log)\b/
              .exec(sql);
            if (tenantWriteInsert) {
              state.statements.push(text);
              const foreign = String(params[0] ?? "").includes("-b-") ||
                (tenantWriteInsert[1] === "fees_audit_log" &&
                  params[1] !== tenantId);
              if (role === "main_app" && foreign) {
                throw Object.assign(new Error("new row violates RLS policy"),
                  { code: "42501" });
              }
              return { rows: [], rowCount: 1 };
            }
            const pilotInsert = /^INSERT INTO (exam_exams|notifications|chat_conversations|audit_entries|support_tickets|files_files|institution_institutions|language_enrollments|learning_courses|admission_cycles|attendance_routines|automation_workflows|analytics_events|miniapps_installs|search_documents|books|fees_plans)\b/
              .exec(sql);
            if (pilotInsert) {
              state.statements.push(text);
              if (role === "main_app" && params[1] !== tenantId) {
                throw Object.assign(new Error("new row violates RLS policy"),
                  { code: "42501" });
              }
              state.pilotRows.push(
                { table: pilotInsert[1], tenant_id: params[1] });
              return { rows: [], rowCount: 1 };
            }
            if (/^INSERT INTO (exam|support|audit|admission|attendance|analytics|fees)_kill_switch_history\b/.test(sql) ||
                sql.startsWith("INSERT INTO books_settings") ||
                sql.startsWith("INSERT INTO book_entitlements") ||
                sql.startsWith("INSERT INTO book_progress") ||
                sql.startsWith("INSERT INTO institution_kill_switch") ||
                sql.startsWith("INSERT INTO domains_reserved_names") ||
                /^INSERT INTO (support|files|admission|attendance|automation|domains|miniapps)_audit_log\b/.test(sql) ||
                sql.startsWith("INSERT INTO miniapps_apps") ||
                sql.startsWith("INSERT INTO miniapps_versions") ||
                sql.startsWith("UPDATE miniapps_apps") ||
                sql.startsWith("INSERT INTO search_settings") ||
                sql.startsWith("INSERT INTO search_postings") ||
                sql.startsWith("DELETE FROM audit_entries")) {
              // Platform/pre-context/purge writes: deny-all,
              // platform-row WITH CHECK, or revoked grant.
            
              state.statements.push(text);
              if (role === "main_app") {
                throw Object.assign(new Error("new row violates RLS policy"),
                  { code: "42501" });
              }
              return { rows: [], rowCount: 1 };
            }
            const pilotTable = /\bFROM (exam_exams|notifications|chat_conversations|audit_entries|support_tickets|files_files|institution_institutions|language_enrollments|learning_courses|admission_cycles|attendance_routines|automation_workflows|analytics_events|domains_slugs|miniapps_installs|search_documents|books|fees_plans)\b/
              .exec(sql);
            if (pilotTable) {
              state.statements.push(text);
              const visible = state.pilotRows.filter((r) =>
                r.table === pilotTable[1] &&
                (role !== "main_app" || r.tenant_id === tenantId));
              if (sql.includes("count(*)")) {
                return { rows: [{ n: visible.length }], rowCount: 1 };
              }
              return { rows: visible.map((r) => ({ tenant_id: r.tenant_id })),
                rowCount: visible.length };
            }
            const pilotUpdate = /^UPDATE (exam_exams|notifications|chat_conversations|audit_entries|support_tickets|files_files|institution_institutions|language_enrollments|learning_courses|admission_cycles|attendance_routines|automation_workflows|analytics_events|domains_slugs|miniapps_installs|search_documents|books|fees_plans)\b/
              .exec(sql);
            if (pilotUpdate) {
              state.statements.push(text);
              if (pilotUpdate[1] === "audit_entries" &&
                  role === "main_app") {
                throw Object.assign(
                  new Error("permission denied for table audit_entries"),
                  { code: "42501" });
              }
              const touched = role === "main_app" && params[1] !== tenantId
                ? 0 : 1;
              return { rows: [], rowCount: touched };
            }
            if (/^UPDATE (files|language|automation)_kill_switches\b/.test(sql) ||
                /^UPDATE domains_kill_switch\b/.test(sql) ||
                /^UPDATE miniapps_platform_kill_switch\b/.test(sql) ||
                /^UPDATE search_settings\b/.test(sql) ||
                /^UPDATE books_settings\b/.test(sql)) {
              // Read-only for main_app: no updatable row visible.
              state.statements.push(text);
              return { rows: [], rowCount: role === "main_app" ? 0 : 1 };
            }
            if (sql.includes("FROM tenant_memberships")) {
              state.statements.push(text);
              const visible = state.members
                .filter((m) => role !== "main_app" || m.tenant_id === tenantId);
              return { rows: visible, rowCount: visible.length };
            }
            // Migration DDL via execSql arrives as one multi-statement
            // string; the fake records it without executing.
            if (!/^(SELECT|INSERT|DELETE|UPDATE)\b/.test(sql) ||
                sql.includes(";\n") || sql.length > 400) {
              state.execSqlCount++;
              state.statements.push("EXECSQL");
              return { rows: [], rowCount: 0 };
            }
            return query(text, params);
          },
          release() {},
        };
      },
      async end() {},
    };
  }
  return { state, makePool };
}

function fakeIdentityFactory() {
  const accounts = new Map(); // email -> { password, accountId, sessions[] }
  return () => ({
    async register({ email, password }) {
      accounts.set(email, { password, accountId: "acc-proof", sessions: [] });
      return { accepted: true };
    },
    async login(email, password) {
      const account = accounts.get(email);
      if (!account || account.password !== password) {
        throw Object.assign(new Error("invalid"), { code: "AUTH_INVALID" });
      }
      account.sessions.push({ revoked: false });
      // Cap 3 pruning, mirroring the real service contract.
      const live = account.sessions.filter((s) => !s.revoked);
      for (const oldest of live.slice(0, Math.max(0, live.length - 3))) {
        oldest.revoked = true;
      }
      return { accountId: account.accountId,
        sessionToken: `tok-${account.sessions.length}` };
    },
    async authenticate(token) {
      if (!token.startsWith("tok-")) throw new Error("bad token");
      return { accountId: "acc-proof" };
    },
    async listSessions() {
      return [...accounts.values()][0].sessions;
    },
  });
}

function fakeRateStoreFactory() {
  const counts = new Map();
  return () => ({
    async hit(key, { max, windowMs, now }) {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { allowed: count <= max, remaining: Math.max(0, max - count),
        resetAt: now + windowMs, retryAfterMs: count <= max ? 0 : windowMs };
    },
  });
}

test("discovery: 95 module scopes (incl. nested submodules) + platform last, every migration has a down", async () => {
  const plan = await discoverMigrationPlan(rootDir);
  assert.equal(plan.length, 96); // 341-365: +institution-institution-dashboard, learning-mobile-learning, learning-student-dashboard, learning-teacher-dashboard, platform-empty-states (95 module scopes + platform)
  assert.equal(plan.at(-1).scope, "platform");
  assert.deepEqual(plan.slice(0, -1).map((s) => s.scope),
    [...plan.slice(0, -1).map((s) => s.scope)].sort(),
    "module scopes alphabetical");
  const total = plan.reduce((n, s) => n + s.migrations.length, 0);
  // Counted from disk, never hardcoded: other waves add migrations.
  assert.ok(total >= 96, `only ${total} migrations discovered`);
  for (const { scope, migrations } of plan) {
    for (const m of migrations) {
      assert.ok(m.downSql, `${scope}/${m.id} has no down SQL`);
    }
  }
});

test("harness logic: counted apply/idempotent/identity/tenant/rate/rollback/reapply", async () => {
  const { state, makePool } = fakeServer();
  const report = await runPgProof({
    rootDir, live: false,
    createAdapter: () => createPostgresAdapter({ pool: makePool() }),
    createIdentity: fakeIdentityFactory(),
    createRateLimitStore: fakeRateStoreFactory(),
  });
  assert.equal(report.live, false);
  assert.match(report.note, /NOT live proof/);
  assert.equal(report.ok, true, JSON.stringify(report.steps, null, 2));
  assert.deepEqual(report.steps.map((s) => s.name), [
    "preflight", "apply", "idempotent-rerun",
    "identity-register-restart-login", "cross-tenant-main-app",
    "app-path-pilot-modules", "app-path-snapshot-modules",
    "store-split-tenant-tables",
    "rate-limit-shared-store", "rollback", "reapply-after-rollback",
  ]);
  const appPath = report.steps.find(
    (s) => s.name === "app-path-pilot-modules");
  assert.equal(report.counts.appPathPilotTables, 9);
  assert.deepEqual(Object.keys(appPath.detail.tables).sort(), [
    "audit_entries", "chat_conversations", "exam_exams", "files_files",
    "institution_institutions", "language_enrollments",
    "learning_courses", "notifications", "support_tickets",
  ]);
  for (const [table, detail] of Object.entries(appPath.detail.tables)) {
    assert.deepEqual(detail, { seenUnderA: 1, foreignInsertDenied: true,
      foreignUpdateRows: table === "audit_entries" ? "denied" : 0,
      unsetSees: 0 }, table);
  }
  assert.equal(appPath.detail.killSwitchWriteDenied, true);
  assert.deepEqual(
    Object.keys(appPath.detail.platformWritesDenied).sort(), [
      "audit_entries purge DELETE", "audit_kill_switch_history",
      "exam_kill_switch_history", "files_audit_log platform row",
      "files_kill_switches update", "institution_kill_switch",
      "language_kill_switches update", "support_audit_log platform row",
      "support_kill_switch_history",
    ]);
  assert.equal(state.pilotRows.length, 36,
    "2 tenants x (9 pilot + 9 snapshot) app-path tables seeded");
  const snapshot = report.steps.find(
    (s) => s.name === "app-path-snapshot-modules");
  assert.equal(report.counts.appPathSnapshotTables, 9);
  assert.deepEqual(Object.keys(snapshot.detail.tables).sort(), [
    "admission_cycles", "analytics_events", "attendance_routines",
    "automation_workflows", "books", "domains_slugs", "fees_plans",
    "miniapps_installs", "search_documents",
  ]);
  assert.deepEqual(snapshot.detail.tenantWritesAllowed, [
    "book_chapters", "fees_invoices", "fees_collections",
    "fees_idempotency_keys", "fees_audit_log",
  ]);
  for (const [table, detail] of Object.entries(snapshot.detail.tables)) {
    assert.deepEqual(detail, { seenUnderA: 1, foreignInsertDenied: true,
      foreignUpdateRows: 0, unsetSees: 0 }, table);
  }
  assert.deepEqual(
    Object.keys(snapshot.detail.platformWritesDenied).sort(), [
      "admission_audit_log platform row",
      "admission_kill_switch_history",
      "analytics_kill_switch_history",
      "attendance_audit_log platform row",
      "attendance_kill_switch_history",
      "automation_audit_log platform row",
      "automation_kill_switches update",
      "book_chapters foreign book",
      "book_entitlements row",
      "book_progress row",
      "books public catalogue row",
      "books_settings row",
      "books_settings update",
      "domains_audit_log platform row",
      "domains_kill_switch update",
      "domains_reserved_names",
      "domains_slugs tenantless tombstone",
      "fees_audit_log foreign row",
      "fees_kill_switch_history",
      "miniapps_apps catalogue row",
      "miniapps_audit_log platform row",
      "miniapps_platform_kill_switch update",
      "search_documents tenantless row",
      "search_postings foreign document",
      "search_settings row",
      "search_settings update",
]);
  assert.equal(snapshot.detail.slugRaceDenied, "23505");
  assert.equal(snapshot.detail.slugOwnerUnchanged, true);
  const split = report.steps.find(
    (s) => s.name === "store-split-tenant-tables");
  assert.equal(report.counts.storeSplitTables, 2);
  assert.deepEqual(Object.keys(split.detail.tables).sort(), [
    "payments_payments", "rbac_role_assignments",
  ]);
  for (const [table, detail] of Object.entries(split.detail.tables)) {
    assert.deepEqual(detail, { seenUnderA: 1,
      foreignInsertDenied: true, foreignUpdateRows: 0,
      unsetSees: 0 }, table);
  }
  assert.deepEqual(split.detail.tenantWritesAllowed, [
    "payments_settlements", "payments_refunds", "rbac_roles",
    "rbac_role_permissions", "rbac_audit_log",
  ]);
  assert.deepEqual(
    Object.keys(split.detail.platformWritesDenied).sort(), [
      "payments_audit_log row",
      "payments_payments NULL-tenant row",
      "payments_providers catalogue row",
      "payments_settlements foreign payment",
      "payments_webhook_events row",
      "rbac_audit_log platform row",
      "rbac_role_assignments platform row",
    ]);
  assert.ok(report.steps.every((s) => s.ok));
  assert.equal(report.counts.scopes, 96); // 341-365: five new scopes (178 migrations counted from disk)
  assert.ok(report.counts.migrations >= 96);
  assert.equal(report.counts.applied, report.counts.migrations);
  assert.equal(report.counts.rolledBack, report.counts.migrations);
  assert.equal(report.counts.reapplied, report.counts.migrations);
  assert.equal(report.counts.tablesAfterRollback, 0);
  assert.equal(report.counts.liveSessionsAfter5LoginsAtCap3, 3);
  assert.equal(state.tracking.size, report.counts.migrations,
    "reapply leaves the DB migrated");
});

test("harness refuses a non-empty database before mutating anything", async () => {
  const { state, makePool } = fakeServer({
    preexisting: [["identity/0001_identity", "deadbeef"]],
  });
  const report = await runPgProof({
    rootDir, live: false,
    createAdapter: () => createPostgresAdapter({ pool: makePool() }),
    createIdentity: fakeIdentityFactory(),
    createRateLimitStore: fakeRateStoreFactory(),
  });
  assert.equal(report.ok, false);
  assert.equal(report.steps.length, 1);
  assert.equal(report.steps[0].name, "preflight");
  assert.match(report.error, /not empty/);
  assert.equal(state.execSqlCount, 0, "no migration SQL executed");
  assert.equal(state.tracking.size, 1, "pre-existing row untouched");
});

test("CLI without DATABASE_URL exits 2 and says proof is pending", async () => {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.PG_PROOF_DISPOSABLE;
  await assert.rejects(
    execFileAsync(process.execPath, ["tools/pg-proof.mjs"],
      { cwd: rootDir, env }),
    (err) => {
      assert.equal(err.code, 2);
      assert.match(err.stderr, /still PENDING/);
      return true;
    });
  // DATABASE_URL present but disposable not acknowledged: also 2,
  // and the URL (with its password) never appears in output.
  await assert.rejects(
    execFileAsync(process.execPath, ["tools/pg-proof.mjs"], {
      cwd: rootDir,
      env: { ...env, DATABASE_URL: "postgres://u:secretpw@localhost:5432/x" },
    }),
    (err) => {
      assert.equal(err.code, 2);
      assert.match(err.stderr, /refusing to run/);
      assert.ok(!`${err.stdout}${err.stderr}`.includes("secretpw"));
      return true;
    });
});
