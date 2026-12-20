import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { loadMigrations, runMigrations, rollbackMigrations } from "./migrations.js";

/**
 * Wave 22 Dev1 — real PostgreSQL proof harness (the P0 gate).
 *
 * Until this runs green against a live server, PostgreSQL mode is
 * UNPROVEN: every adapter test in this repo drives a scripted fake
 * pool, which proves statement shapes, never server semantics.
 * This harness is the one command that closes that gap:
 *
 *   DATABASE_URL=postgres://... PG_PROOF_DISPOSABLE=1 \
 *     node tools/pg-proof.mjs
 *
 * It refuses to run without PG_PROOF_DISPOSABLE=1 and refuses a
 * non-empty database (unless --allow-nonempty), because it applies
 * every migration, writes proof rows, rolls everything back and
 * re-applies. Point it at a DISPOSABLE database whose login can
 * create roles with BYPASSRLS (a superuser, e.g. the docker
 * postgres image's default user) — the platform migration creates
 * main_app/main_service and the cross-tenant step SETs ROLE
 * main_app, both of which need that privilege. On managed
 * PostgreSQL without BYPASSRLS the platform migration fails
 * honestly; that is a deployment blocker to surface, not hide.
 *
 * Steps, each counted in the report; first failure stops the run:
 *   1. preflight   server version, disposable-DB emptiness check
 *   2. apply       39 module scopes (alphabetical; no cross-module
 *                  FKs exist) then platform scope LAST (roles +
 *                  grants + rate_limit_buckets, per its header)
 *   3. idempotent  re-running every scope applies 0
 *   4. identity    register -> close adapter -> new adapter/service
 *                  (restart) -> wrong password refused -> login ->
 *                  authenticate; 5 logins at cap 3 leave 3 live
 *                  sessions (cap pruning proven on the server)
 *   5. cross-tenant main_app role + app.tenant_id=A sees only A,
 *                  cannot insert tenant C, sees nothing unset;
 *                  role attributes + schema_migrations/audit grants
 *   6. rate-limit  two store instances share one counter, 3rd hit
 *                  at max 2 denied (platform table proven live)
 *   7. rollback    platform first, then modules in reverse; every
 *                  migration rolled back, 0 public tables left
 *                  (schema_migrations bookkeeping excluded), 0
 *                  tracking rows
 *   8. reapply     full apply again (downs left a clean slate);
 *                  skip with --no-reapply
 *
 * The identity service and rate-limit store are injected by the
 * CLI (tools/pg-proof.mjs) so packages/db never imports apps/*.
 * The fake-pool test (packages/db/tests/pg-proof.test.js) proves
 * this orchestration logic only; it is NOT live proof and the
 * report it produces says so via `live: false` when the injected
 * adapter is a test double (the CLI always passes live: true).
 */

export async function discoverMigrationPlan(rootDir) {
  const modulesDir = join(rootDir, "apps/api/src/modules");
  const entries = await readdir(modulesDir, { withFileTypes: true });
  const plan = [];
  for (const entry of entries.filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = join(modulesDir, entry.name, "migrations");
    let migrations;
    try {
      migrations = await loadMigrations(dir);
    } catch (err) {
      if (err.code === "MIGRATION_DIR_UNREADABLE") continue;
      throw err;
    }
    if (migrations.length > 0) plan.push({ scope: entry.name, dir, migrations });
  }
  // Platform last: roles/grants must cover every module table.
  const platformDir = join(rootDir, "packages/db/migrations");
  plan.push({
    scope: "platform", dir: platformDir,
    migrations: await loadMigrations(platformDir),
  });
  return plan;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export async function runPgProof({
  rootDir,
  createAdapter,
  createIdentity,
  createRateLimitStore,
  allowNonempty = false,
  reapply = true,
  live = true,
  log = () => {},
} = {}) {
  if (typeof createAdapter !== "function" ||
      typeof createIdentity !== "function" ||
      typeof createRateLimitStore !== "function") {
    throw new TypeError(
      "runPgProof needs createAdapter/createIdentity/createRateLimitStore");
  }
  const suffix = randomBytes(4).toString("hex");
  const report = {
    live,
    ok: false,
    steps: [],
    counts: {},
    note: live
      ? "live PostgreSQL proof run"
      : "FAKE adapter: orchestration logic only, NOT live proof",
  };
  const adapter = createAdapter();
  let identityAdapter = null;

  async function step(name, fn) {
    const started = Date.now();
    try {
      const detail = await fn();
      report.steps.push({ name, ok: true, ms: Date.now() - started, detail });
      log(`ok   ${name} ${JSON.stringify(detail)}`);
      return detail;
    } catch (err) {
      report.steps.push({
        name, ok: false, ms: Date.now() - started,
        error: `${err?.code ?? err?.cause?.code ?? "ERROR"}: ${err?.message ?? err}`,
      });
      log(`FAIL ${name}: ${err?.message ?? err}`);
      throw err;
    }
  }

  try {
    const plan = await discoverMigrationPlan(rootDir);
    const totalMigrations = plan.reduce((n, s) => n + s.migrations.length, 0);
    const missingDown = plan.flatMap((s) =>
      s.migrations.filter((m) => !m.downSql).map((m) => `${s.scope}/${m.id}`));
    report.counts.scopes = plan.length;
    report.counts.migrations = totalMigrations;
    report.counts.missingDown = missingDown.length;

    await step("preflight", async () => {
      assert(missingDown.length === 0,
        `migrations without down SQL: ${missingDown.join(", ")}`);
      const { rows } = await adapter.query(
        "SELECT version() AS version, current_user AS \"user\"");
      const tracking = await adapter.query(
        "SELECT to_regclass($1) AS reg", ["public.schema_migrations"]);
      let trackingRows = 0;
      if (tracking.rows[0]?.reg) {
        const counted = await adapter.query(
          "SELECT count(*)::int AS n FROM schema_migrations");
        trackingRows = counted.rows[0].n;
      }
      const tables = await adapter.query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
      if (!allowNonempty) {
        assert(trackingRows === 0 && tables.rows[0].n === 0,
          `database is not empty (${tables.rows[0].n} public tables, ` +
          `${trackingRows} tracking rows); refusing to run proof ` +
          "migrations/rollback against it. Use a disposable database " +
          "or pass --allow-nonempty consciously.");
      }
      return {
        server: String(rows[0].version).split(",")[0],
        user: rows[0].user,
        publicTables: tables.rows[0].n, trackingRows,
      };
    });

    const applyAll = async () => {
      let applied = 0;
      const perScope = {};
      for (const { scope, migrations } of plan) {
        const result = await runMigrations({ adapter, migrations, scope });
        perScope[scope] = result.appliedNow.length;
        applied += result.appliedNow.length;
      }
      return { applied, perScope };
    };

    await step("apply", async () => {
      const { applied, perScope } = await applyAll();
      report.counts.applied = applied;
      assert(applied === totalMigrations,
        `applied ${applied}/${totalMigrations} migrations`);
      return { applied, scopes: plan.length, platformLast: plan.at(-1).scope };
    });

    await step("idempotent-rerun", async () => {
      const { applied } = await applyAll();
      assert(applied === 0, `re-run applied ${applied}, expected 0`);
      return { applied };
    });

    await step("identity-register-restart-login", async () => {
      const email = `pgproof-${suffix}@example.com`;
      const handle = `pgproof${suffix}`;
      const password = `${randomBytes(18).toString("base64url")}Aa1!`;
      const dob = new Date(Date.now() - 30 * 365.25 * 24 * 3600 * 1000)
        .toISOString().slice(0, 10);
      identityAdapter = createAdapter();
      const before = createIdentity(identityAdapter);
      const registered = await before.register({
        email, handle, displayName: "PG Proof", password,
        dateOfBirth: dob, termsAccepted: true, termsVersion: "v1",
      });
      assert(registered.accepted === true, "register not accepted");
      // Restart: close the pool, build a fresh adapter + service.
      await identityAdapter.close();
      identityAdapter = createAdapter();
      const after = createIdentity(identityAdapter);
      let wrongRefused = false;
      try {
        await after.login(email, `${password}-wrong`, "pg-proof");
      } catch (err) {
        wrongRefused = err?.code === "AUTH_INVALID";
      }
      assert(wrongRefused, "wrong password was not refused after restart");
      let accountId = null;
      let lastToken = null;
      for (let i = 0; i < 5; i++) {
        const login = await after.login(email, password, "pg-proof");
        accountId = login.accountId;
        lastToken = login.sessionToken ?? login.token;
      }
      assert(accountId, "login returned no accountId");
      assert(lastToken, "login returned no session token");
      const verified = await after.authenticate(lastToken);
      assert(verified.accountId === accountId,
        "authenticate after restart returned a different account");
      const sessions = await after.listSessions(accountId);
      const liveSessions = sessions.filter((s) => !s.revoked).length;
      report.counts.liveSessionsAfter5LoginsAtCap3 = liveSessions;
      assert(liveSessions === 3,
        `cap pruning: ${liveSessions} live sessions after 5 logins at cap 3`);
      return { accountId, logins: 5, liveSessions, wrongPasswordRefused: true };
    });

    await step("cross-tenant-main-app", async () => {
      const tenantA = `pgproof-tenant-a-${suffix}`;
      const tenantB = `pgproof-tenant-b-${suffix}`;
      // FORCE RLS binds even the owner: insert each tenant under
      // its own app.tenant_id context (WITH CHECK id = setting).
      for (const [id, slug] of [[tenantA, `pgproof-a-${suffix}`],
        [tenantB, `pgproof-b-${suffix}`]]) {
        await adapter.withClient((client) => client.transaction(async (tx) => {
          await tx.query("SELECT set_config('app.tenant_id', $1, true)", [id]);
          await tx.query(
            "INSERT INTO tenant_tenants (id, slug, kind, display_name, " +
              "created_by_account_id) VALUES ($1, $2, 'custom', $3, $4)",
            [id, slug, `PG Proof ${slug}`, `pgproof-${suffix}`]);
          await tx.query(
            "INSERT INTO tenant_memberships (id, tenant_id, account_id, role) " +
              "VALUES ($1, $2, $3, 'owner')",
            [`${id}-member`, id, `pgproof-${suffix}`]);
        }));
      }
      const asApp = (tenantId, fn) =>
        adapter.withClient((client) => client.transaction(async (tx) => {
          await tx.query("SET LOCAL ROLE main_app");
          if (tenantId) {
            await tx.query("SELECT set_config('app.tenant_id', $1, true)",
              [tenantId]);
          }
          return fn(tx);
        }));
      const seenTenants = await asApp(tenantA, async (tx) => {
        const { rows } = await tx.query(
          "SELECT id FROM tenant_tenants ORDER BY id");
        return rows.map((r) => r.id);
      });
      assert(JSON.stringify(seenTenants) === JSON.stringify([tenantA]),
        `main_app under tenant A saw ${JSON.stringify(seenTenants)}`);
      const seenMembers = await asApp(tenantA, async (tx) => {
        const { rows } = await tx.query(
          "SELECT tenant_id FROM tenant_memberships ORDER BY tenant_id");
        return rows.map((r) => r.tenant_id);
      });
      assert(JSON.stringify(seenMembers) === JSON.stringify([tenantA]),
        `main_app memberships under A: ${JSON.stringify(seenMembers)}`);
      let insertDenied = false;
      try {
        await asApp(tenantA, (tx) => tx.query(
          "INSERT INTO tenant_tenants (id, slug, kind, display_name, " +
            "created_by_account_id) VALUES ($1, $2, 'custom', $3, $4)",
          [`pgproof-tenant-c-${suffix}`, `pgproof-c-${suffix}`,
            "PG Proof C", `pgproof-${suffix}`]));
      } catch (err) {
        insertDenied = (err?.cause?.code ?? err?.code) === "42501";
      }
      assert(insertDenied, "main_app inserted a foreign tenant (RLS WITH CHECK)");
      const unsetCount = await asApp(null, async (tx) => {
        const { rows } = await tx.query(
          "SELECT count(*)::int AS n FROM tenant_tenants");
        return rows[0].n;
      });
      assert(unsetCount === 0,
        `main_app with no tenant context saw ${unsetCount} tenants`);
      const roles = await adapter.query(
        "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles " +
          "WHERE rolname IN ('main_app', 'main_service') ORDER BY rolname");
      const byName = Object.fromEntries(roles.rows.map((r) => [r.rolname, r]));
      assert(byName.main_app?.rolsuper === false &&
        byName.main_app?.rolbypassrls === false,
        "main_app must be NOSUPERUSER NOBYPASSRLS");
      assert(byName.main_service?.rolbypassrls === true,
        "main_service must hold BYPASSRLS");
      const grants = await adapter.query(
        "SELECT has_table_privilege('main_app', $1, 'SELECT') AS tracking, " +
          "has_table_privilege('main_app', $2, 'UPDATE') AS audit_update",
        ["public.schema_migrations", "public.audit_entries"]);
      assert(grants.rows[0].tracking === false,
        "main_app can read schema_migrations");
      assert(grants.rows[0].audit_update === false,
        "main_app can UPDATE audit_entries (must be append-only)");
      return {
        seenUnderA: seenTenants.length, foreignInsertDenied: true,
        unsetSees: unsetCount, mainAppBypassRls: false,
        mainServiceBypassRls: true, trackingReadableByApp: false,
        auditUpdatableByApp: false,
      };
    });

    await step("rate-limit-shared-store", async () => {
      const storeA = createRateLimitStore(adapter);
      const storeB = createRateLimitStore(adapter);
      const key = `pgproof:${suffix}`;
      const now = Date.now();
      const hits = [];
      for (const store of [storeA, storeB, storeA]) {
        hits.push(await store.hit(key, { max: 2, windowMs: 60_000, now }));
      }
      assert(hits[0].allowed && hits[1].allowed && !hits[2].allowed,
        `shared counter answers: ${hits.map((h) => h.allowed).join(",")}`);
      return { allowed: hits.map((h) => h.allowed) };
    });

    await step("rollback", async () => {
      let rolledBack = 0;
      for (const { scope, migrations } of [...plan].reverse()) {
        const result = await rollbackMigrations({
          adapter, migrations, steps: migrations.length, scope,
        });
        rolledBack += result.rolledBackNow.length;
      }
      report.counts.rolledBack = rolledBack;
      assert(rolledBack === totalMigrations,
        `rolled back ${rolledBack}/${totalMigrations}`);
      const tables = await adapter.query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' " +
          "AND tablename <> 'schema_migrations'");
      const tracking = await adapter.query(
        "SELECT count(*)::int AS n FROM schema_migrations");
      report.counts.tablesAfterRollback = tables.rows[0].n;
      assert(tables.rows[0].n === 0,
        `${tables.rows[0].n} public tables left after rollback`);
      assert(tracking.rows[0].n === 0,
        `${tracking.rows[0].n} tracking rows left after rollback`);
      return { rolledBack, tablesLeft: tables.rows[0].n };
    });

    if (reapply) {
      await step("reapply-after-rollback", async () => {
        const { applied } = await applyAll();
        report.counts.reapplied = applied;
        assert(applied === totalMigrations,
          `re-applied ${applied}/${totalMigrations}`);
        return { applied };
      });
    }

    report.ok = true;
    return report;
  } catch (err) {
    report.error = `${err?.code ?? err?.cause?.code ?? "ERROR"}: ${err?.message ?? err}`;
    return report;
  } finally {
    await identityAdapter?.close().catch(() => {});
    await adapter.close().catch(() => {});
  }
}
