import { randomBytes, randomUUID } from "node:crypto";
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
 *   2. apply       100 module scopes (alphabetical; no cross-module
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
 *   6. app-path    Wave 24/25 app-path modules (9: audit/chat/exam/
 *                  files/institution/language/learning/
 *                  notifications/support): seeded A/B rows in one
 *                  head table per module; main_app under A sees
 *                  only A in each, foreign insert denied (42501)
 *                  in each, foreign update touches 0 rows (audit:
 *                  UPDATE itself denied — append-only grant),
 *                  unset context sees 0, and platform writes as
 *                  main_app are denied / touch 0 (kill-switch
 *                  history + tables, tenant_id-NULL platform audit
 *                  rows, audit purge DELETE — platform/pre-context/
 *                  purge ops really need main_service). Learning
 *                  seeds its own UUID tenant pair (uuid-shaped RLS).
 *   7. app-path    Wave 28 snapshot modules (5: admission/
 *      snapshot    analytics/attendance/automation/domains) +
 *                  Wave 29 miniapps/search + Wave 30 books/fees
 *                  (9 head tables):
 *                  same A/B denial shape on their head tables
 *                  (admission_cycles draft — open cycles are
 *                  public-read by policy — attendance_routines,
 *                  automation_workflows, analytics_events,
 *                  domains_slugs, miniapps_installs,
 *                  search_documents and books on their own UUID
 *                  tenant pairs, books seeded draft/tenant so
 *                  the published-public SELECT policy cannot
 *                  mask foreign invisibility, fees_plans),
 *                  tenant writes as main_app under A succeeding
 *                  (book_chapters, fees invoice/collection/
 *                  idempotency/audit), platform writes as
 *                  main_app denied / 0 rows (kill-switch
 *                  history/tables, reserved names, tenant_id-
 *                  NULL audit rows and slug tombstones, miniapps
 *                  catalogue/audit, tenantless search document,
 *                  search settings/foreign postings, books
 *                  public catalogue row, books_settings,
 *                  deny-all book_entitlements/book_progress and
 *                  foreign book_chapters, fees kill-switch
 *                  history + foreign audit), and the domains
 *                  slug race:
 *                  main_app under B claiming A's slug via
 *                  ON CONFLICT (slug) DO UPDATE is refused
 *                  (23505/42501) and A's row is unchanged — no
 *                  takeover through the global unique.
 *   8. store-split Wave 29 payments/rbac store split (split,
 *                  NOT routed): seeded A/B payments + assignments;
 *                  main_app under A sees only A, foreign insert
 *                  denied, foreign update 0 rows, unset sees 0;
 *                  tenant settlement/refund/custom-role/permission/
 *                  audit writes as main_app under A succeed (the
 *                  shapes the split store now issues), while
 *                  provider/webhook/audit/NULL-tenant payment and
 *                  platform assignment/audit writes are denied —
 *                  the routing flip still waits on this step
 *                  passing live plus money sequencing.
 *   9. rate-limit  two store instances share one counter, 3rd hit
 *                  at max 2 denied (platform table proven live)
 *  10. rollback    platform first, then modules in reverse; every
 *                  migration rolled back, 0 public tables left
 *                  (schema_migrations bookkeeping excluded), 0
 *                  tracking rows
 *  11. reapply     full apply again (downs left a clean slate);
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
  const plan = [];
  // Recursive walk (steps 141-165 nested submodules one level down,
  // steps 186-190 rollback two levels down at
  // platform/migrations/rollback): any directory carrying a
  // migrations/ child with SQL files is a scope named by its
  // relative path joined with "-". A one-level scan silently
  // skipped the rollback scope; recursion cannot. The migrations/
  // and tests/ directories themselves are never descended into, so
  // platform/migrations/migrations is the platform-migrations
  // scope's files, not a scope of its own.
  async function walk(dir, rel) {
    const migrationsDir = join(dir, "migrations");
    let migrations = [];
    try {
      migrations = await loadMigrations(migrationsDir);
    } catch (err) {
      if (err.code !== "MIGRATION_DIR_UNREADABLE") throw err;
    }
    if (migrations.length > 0) {
      plan.push({ scope: rel.join("-"), dir: migrationsDir, migrations });
    }
    const subs = await readdir(dir, { withFileTypes: true })
      .catch(() => []);
    for (const sub of subs.filter((e) => e.isDirectory() &&
        e.name !== "tests")
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (sub.name === "migrations") {
        // A pure migrations/ folder holds only .sql files (and
        // maybe a README) and is this scope's files, never a scope.
        // But platform/migrations is itself a module (steps
        // 181-190) whose migrations/ child holds its SQL and whose
        // rollback/ child is a nested scope: descend only when the
        // directory carries code or submodules, not just SQL.
        const inner = await readdir(join(dir, sub.name),
          { withFileTypes: true }).catch(() => []);
        const isModule = inner.some((e) =>
          (e.isDirectory() && e.name !== "tests") ||
          (e.isFile() && e.name.endsWith(".js")));
        if (!isModule) continue;
      }
      await walk(join(dir, sub.name), [...rel, sub.name]);
    }
  }
  const entries = await readdir(modulesDir, { withFileTypes: true });
  for (const entry of entries.filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    await walk(join(modulesDir, entry.name), [entry.name]);
  }
  plan.sort((a, b) => a.scope.localeCompare(b.scope));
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

    await step("app-path-pilot-modules", async () => {
      // Wave 24/25: the nine app-path modules routed through
      // main_app (docs/db/APP-PATH-MODULES.md). Tenants A/B were
      // seeded by the cross-tenant step; seed one head row per
      // module table per tenant as the owner under each tenant's
      // own context (FORCE RLS binds the owner too), then prove
      // main_app denial per table — not just on tenant_tenants.
      // insert(tenantId, tag) with tag a/b/foreign: the foreign
      // attempt reuses tenant B's shape under A's context with
      // every unique key varied, so the denial is RLS (42501),
      // never a unique-violation lookalike. Learning tenant ids
      // are UUIDs (uuid-shaped policy + column), so it seeds its
      // own pair; the context assertions are identical.
      const tenantA = `pgproof-tenant-a-${suffix}`;
      const tenantB = `pgproof-tenant-b-${suffix}`;
      const uuidA = randomUUID();
      const uuidB = randomUUID();
      const pilot = [
        { table: "exam_exams", updateCol: "title",
          insert: (t, tag) => [
            "INSERT INTO exam_exams (id, tenant_id, title, " +
              "total_marks, pass_mark) VALUES ($1, $2, $3, $4, $5)",
            [`pgproof-exam-${tag}-${suffix}`, t,
              "PG Proof Exam", 10, 5]] },
        { table: "notifications", updateCol: "template_id",
          insert: (t, tag) => [
            "INSERT INTO notifications (id, tenant_id, user_id, " +
              "template_id, category, locale, rendered) " +
              "VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)",
            [`pgproof-notif-${tag}-${suffix}`, t,
              `pgproof-${suffix}`, "welcome", "transactional", "en",
              JSON.stringify({ subject: "s", body: "b" })]] },
        { table: "chat_conversations", updateCol: "name",
          insert: (t, tag) => [
            "INSERT INTO chat_conversations (id, tenant_id, kind, " +
              "name, created_by) VALUES ($1, $2, 'group', $3, $4)",
            [`pgproof-chat-${tag}-${suffix}`, t,
              "PG Proof Group", `pgproof-${suffix}`]] },
        // Wave 25 head tables. Audit UPDATE is grant-revoked for
        // main_app (append-only), so its foreign update must be
        // denied outright, not merely touch 0 rows.
        { table: "audit_entries", updateCol: "action",
          foreignUpdateDenied: true,
          insert: (t, tag) => [
            "INSERT INTO audit_entries (id, tenant_id, seq, " +
              "prev_hash, hash, actor_id, actor_type, action, " +
              "resource_type, outcome, occurred_at, recorded_at) " +
              "VALUES ($1, $2, $3, $4, $5, $6, 'system', " +
              "'pg.proof', 'proof', 'success', now(), now())",
            [`pgproof-audit-${tag}-${suffix}`, t,
              tag === "foreign" ? 2 : 1,
              { a: "1", b: "2", foreign: "3" }[tag].repeat(64),
              { a: "a", b: "b", foreign: "f" }[tag].repeat(64),
              `pgproof-${suffix}`]] },
        { table: "support_tickets", updateCol: "subject",
          insert: (t, tag) => [
            "INSERT INTO support_tickets (id, tenant_id, " +
              "requester_id, subject, created_at, updated_at, " +
              "sla_policy_snapshot) VALUES ($1, $2, $3, $4, " +
              "now(), now(), '{}'::jsonb)",
            [`pgproof-ticket-${tag}-${suffix}`, t,
              `pgproof-${suffix}`, "PG Proof ticket"]] },
        { table: "files_files", updateCol: "filename",
          insert: (t, tag) => [
            "INSERT INTO files_files (id, tenant_id, owner_id, " +
              "filename, extension, content_type, category, " +
              "size_bytes, storage_key, declaration_hash, " +
              "upload_expires_at) VALUES ($1, $2, $3, 'proof.txt', " +
              "'txt', 'text/plain', 'document', 1, " +
              "'pgproof-' || $1, 'pgproof', now() + interval '1 day')",
            [`pgproof-file-${tag}-${suffix}`, t, `pgproof-${suffix}`]] },
        { table: "institution_institutions", updateCol: "name",
          insert: (t, tag) => [
            "INSERT INTO institution_institutions (id, tenant_id, " +
              "type, name, academic_year, idempotency_key, " +
              "payload_fingerprint, created_by) VALUES ($1, $2, " +
              "'school', 'PG Proof School', 2026, $1, 'pgproof', $3)",
            [`pgproof-inst-${tag}-${suffix}`, t, `pgproof-${suffix}`]] },
        { table: "language_enrollments", updateCol: "learner_id",
          insert: (t, tag) => [
            "INSERT INTO language_enrollments (id, tenant_id, " +
              "learner_id, language_code) VALUES ($1, $2, $3, 'en')",
            [`pgproof-lang-${tag}-${suffix}`, t,
              `pgproof-${tag}-${suffix}`]] },
        { table: "learning_courses", updateCol: "title_en",
          tenants: [uuidA, uuidB],
          insert: (t, tag) => [
            "INSERT INTO learning_courses (id, tenant_id, slug, " +
              "title_bn, title_en, owner_id, created_by) " +
              "VALUES ($1, $2, $3, 'প্রমাণ', 'PG Proof Course', " +
              "$4, $4)",
            [randomUUID(), t, `pgproof-${tag}-${suffix}`,
              randomUUID()]] },
      ];
      for (const entry of pilot) {
        const [a, b] = entry.tenants ?? [tenantA, tenantB];
        for (const [tenantId, tag] of [[a, "a"], [b, "b"]]) {
          const [sql, params] = entry.insert(tenantId, tag);
          await adapter.withClient((client) =>
            client.transaction(async (tx) => {
              await tx.query(
                "SELECT set_config('app.tenant_id', $1, true)",
                [tenantId]);
              await tx.query(sql, params);
            }));
        }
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
      const denied42501 = async (fn) => {
        try { await fn(); return false; }
        catch (err) {
          return (err?.cause?.code ?? err?.code) === "42501";
        }
      };
      const perTable = {};
      for (const entry of pilot) {
        const { table, updateCol } = entry;
        const [a, b] = entry.tenants ?? [tenantA, tenantB];
        const seen = await asApp(a, async (tx) => {
          const { rows } = await tx.query(
            `SELECT tenant_id FROM ${table} ORDER BY tenant_id`);
          return rows.map((r) => r.tenant_id);
        });
        assert(JSON.stringify(seen) === JSON.stringify([a]),
          `main_app under A saw ${table} tenants ${JSON.stringify(seen)}`);
        // Foreign insert: B's row shape under A's context.
        const [foreignSql, foreignParams] = entry.insert(b, "foreign");
        const insertDenied = await denied42501(() =>
          asApp(a, (tx) => tx.query(foreignSql, foreignParams)));
        assert(insertDenied,
          `main_app inserted a foreign-tenant row into ${table}`);
        // Foreign update: RLS hides B's row, so 0 rows touched —
        // except audit, where UPDATE is grant-revoked outright.
        let updated;
        if (entry.foreignUpdateDenied) {
          const updateDenied = await denied42501(() =>
            asApp(a, (tx) => tx.query(
              `UPDATE ${table} SET ${updateCol} = $1 WHERE tenant_id = $2`,
              ["pg.proof", b])));
          assert(updateDenied,
            `main_app UPDATE on ${table} was not grant-denied`);
          updated = "denied";
        } else {
          updated = await asApp(a, async (tx) => {
            const result = await tx.query(
              `UPDATE ${table} SET ${updateCol} = $1 WHERE tenant_id = $2`,
              ["pgproof-foreign-update", b]);
            return result.rowCount;
          });
          assert(updated === 0,
            `main_app updated ${updated} foreign rows in ${table}`);
        }
        const unsetCount = await asApp(null, async (tx) => {
          const { rows } = await tx.query(
            `SELECT count(*)::int AS n FROM ${table}`);
          return rows[0].n;
        });
        assert(unsetCount === 0,
          `main_app with no tenant context saw ${unsetCount} rows in ${table}`);
        perTable[table] = {
          seenUnderA: seen.length, foreignInsertDenied: true,
          foreignUpdateRows: updated, unsetSees: unsetCount,
        };
      }
      // Platform/pre-context/purge writes as main_app must be
      // denied (or, for read-only kill-switch tables with seeded
      // rows, touch 0): that is why the tenant module adapter
      // keeps those ops on main_service instead of routing them
      // through the app path.
      const platformDenied = [
        ["exam_kill_switch_history",
          "INSERT INTO exam_kill_switch_history (flag, value, actor) " +
            "VALUES ($1, $2, $3)",
          ["module", true, `pgproof-${suffix}`]],
        ["support_kill_switch_history",
          "INSERT INTO support_kill_switch_history (flag, value, actor) " +
            "VALUES ($1, $2, $3)",
          ["module", true, `pgproof-${suffix}`]],
        ["audit_kill_switch_history",
          "INSERT INTO audit_kill_switch_history (flag, value, actor) " +
            "VALUES ($1, $2, $3)",
          ["module", true, `pgproof-${suffix}`]],
        ["institution_kill_switch",
          "INSERT INTO institution_kill_switch (flag, enabled, changed_by) " +
            "VALUES ($1, $2, $3)",
          ["module", true, `pgproof-${suffix}`]],
        // Platform audit rows (tenant_id NULL) under a tenant
        // context: WITH CHECK tenant_id = context rejects NULL.
        ["support_audit_log platform row",
          "INSERT INTO support_audit_log (tenant_id, type) " +
            "VALUES (NULL, 'pgproof')", []],
        ["files_audit_log platform row",
          "INSERT INTO files_audit_log (action, tenant_id) " +
            "VALUES ('pgproof', NULL)", []],
        // Audit retention purge: DELETE grant revoked (append-only).
        ["audit_entries purge DELETE",
          "DELETE FROM audit_entries WHERE tenant_id = $1", [tenantA]],
      ];
      const platformWritesDenied = {};
      for (const [name, sql, params] of platformDenied) {
        const denied = await denied42501(() =>
          asApp(tenantA, (tx) => tx.query(sql, params)));
        assert(denied, `main_app platform write not denied: ${name}`);
        platformWritesDenied[name] = true;
      }
      // Read-only kill-switch tables (files/language, seeded
      // scopes): UPDATE as main_app sees no updatable row.
      for (const table of ["files_kill_switches",
          "language_kill_switches"]) {
        const touched = await asApp(tenantA, async (tx) => {
          const result = await tx.query(
            `UPDATE ${table} SET enabled = false WHERE scope = 'module'`);
          return result.rowCount;
        });
        assert(touched === 0,
          `main_app updated ${touched} rows in ${table}`);
        platformWritesDenied[`${table} update`] = "0 rows";
      }
      report.counts.appPathPilotTables = pilot.length;
      return { tables: perTable, killSwitchWriteDenied: true,
        platformWritesDenied };
    });


    await step("app-path-snapshot-modules", async () => {
      // Wave 28 five + Wave 29 miniapps/search + Wave 30
      // books/fees snapshot modules routed to the app path
      // (docs/db/APP-PATH-MODULES.md).
      // Same denial shape as the
      // pilot step, on each module's head table, with its own
      // tenant column name (institution_id/scope_id/tenant_id).
      // Admission cycles seed as draft: an open cycle is
      // public-read by policy (status='open' OR own institution),
      // so only draft proves foreign invisibility. Domains adds
      // the slug race: ON CONFLICT (slug) DO UPDATE against the
      // global unique must fail closed for a foreign tenant.
      const tenantA = `pgproof-tenant-a-${suffix}`;
      const tenantB = `pgproof-tenant-b-${suffix}`;
      const searchUuidA = randomUUID();
      const searchUuidB = randomUUID();
      const searchOwner = randomUUID();
      const booksUuidA = randomUUID();
      const booksUuidB = randomUUID();
      const booksOwner = randomUUID();
      // Miniapps installs FK to the catalogue: seed app+version
      // on the service path (catalogue is SELECT-only for
      // main_app and FORCE RLS binds the owner too).
      await adapter.withClient((client) =>
        client.transaction(async (tx) => {
          await tx.query("SET LOCAL ROLE main_service");
          await tx.query(
            "INSERT INTO miniapps_apps (slug, publisher_id) " +
              "VALUES ($1, $2)",
            [`pgproof-app-${suffix}`, `pgproof-${suffix}`]);
          await tx.query(
            "INSERT INTO miniapps_versions (slug, version, status, " +
              "manifest) VALUES ($1, '1.0.0', 'published', $2::jsonb)",
            [`pgproof-app-${suffix}`, JSON.stringify({
              slug: `pgproof-app-${suffix}`, version: "1.0.0",
              entryUrl: "https://apps.example.com/pgproof/",
            })]);
          // current_version FK points at the version row, so it
          // can only be set after the version exists.
          await tx.query(
            "UPDATE miniapps_apps SET current_version = '1.0.0' " +
              "WHERE slug = $1", [`pgproof-app-${suffix}`]);
        }));
      const snapshot = [
        { table: "admission_cycles", tenantCol: "institution_id",
          updateCol: "title", updateValue: "PG Proof Foreign",
          insert: (t, tag) => [
            "INSERT INTO admission_cycles (id, institution_id, " +
              "title, capacity, created_by) VALUES ($1, $2, $3, 10, $4)",
            [`pgproof-cycle-${tag}-${suffix}`, t,
              "PG Proof Cycle", `pgproof-${suffix}`]] },
        { table: "attendance_routines", tenantCol: "scope_id",
          updateCol: "title", updateValue: "PG Proof Foreign",
          insert: (t, tag) => [
            "INSERT INTO attendance_routines (id, scope_id, " +
              "group_id, title, starts_on, ends_on, created_by) " +
              "VALUES ($1, $2, 'class6a', 'PG Proof Routine', " +
              "'2026-12-01', '2026-12-31', $3)",
            [`pgproof-routine-${tag}-${suffix}`, t,
              `pgproof-${suffix}`]] },
        { table: "automation_workflows", tenantCol: "tenant_id",
          updateCol: "name", updateValue: "PG Proof Foreign",
          insert: (t, tag) => [
            "INSERT INTO automation_workflows (id, tenant_id, " +
              "owner_id, name, definition) VALUES ($1, $2, $3, " +
              "'PG Proof Flow', '{}'::jsonb)",
            [`pgproof-workflow-${tag}-${suffix}`, t,
              `pgproof-${suffix}`]] },
        { table: "analytics_events", tenantCol: "tenant_id",
          updateCol: "name", updateValue: "pgproof_foreign",
          insert: (t, tag) => [
            "INSERT INTO analytics_events (id, tenant_id, name, " +
              "subject_id, occurred_at, seq) VALUES ($1, $2, " +
              "'pgproof_event', $3, now(), $4)",
            [`pgproof-event-${tag}-${suffix}`, t,
              `pgproof-${suffix}`, { a: 1, b: 2, foreign: 3 }[tag]]] },
        { table: "domains_slugs", tenantCol: "tenant_id",
          updateCol: "status", updateValue: "released",
          insert: (t, tag) => [
            "INSERT INTO domains_slugs (slug, tenant_id, status, " +
              "claimed_at) VALUES ($1, $2, 'active', now())",
            [`pgproof-${tag}-${suffix}`, t]] },
        // Wave 29: miniapps installs (tenant-wide, user_id NULL)
        // and search published tenant-visibility documents (UUID
        // tenant pair, like learning).
        { table: "miniapps_installs", tenantCol: "tenant_id",
          updateCol: "status", updateValue: "uninstalled",
          insert: (t, tag) => [
            "INSERT INTO miniapps_installs (slug, tenant_id, " +
              "user_id, version, status, granted_scopes, " +
              "installed_by) VALUES ($1, $2, NULL, '1.0.0', " +
              "'active', '{}', $3)",
            [`pgproof-app-${suffix}`, t,
              `pgproof-${tag}-${suffix}`]] },
        { table: "search_documents", tenantCol: "tenant_id",
          updateCol: "title", updateValue: "PG Proof Foreign",
          tenants: [searchUuidA, searchUuidB],
          insert: (t, tag) => [
            "INSERT INTO search_documents (id, tenant_id, " +
              "owner_id, status, visibility, doc_type, title) " +
              "VALUES ($1, $2, $3, 'published', 'tenant', " +
              "'course', 'PG Proof Doc')",
            [`pgproof-search-${tag}-${suffix}`, t, searchOwner]] },
        // Wave 30: books (UUID tenant pair; draft + tenant
        // visibility so the published-public SELECT policy does
        // not make the foreign row visible) and fees_plans.
        { table: "books", tenantCol: "tenant_id",
          updateCol: "title", updateValue: "PG Proof Foreign",
          tenants: [booksUuidA, booksUuidB],
          insert: (t, tag) => [
            "INSERT INTO books (id, tenant_id, owner_id, title, " +
              "author, status, visibility) VALUES " +
              "($1, $2, $3, 'PG Proof Book', 'PG Proof', " +
              "'draft', 'tenant')",
            [`pgproof-book-${tag}-${suffix}`, t, booksOwner]] },
        { table: "fees_plans", tenantCol: "tenant_id",
          updateCol: "name", updateValue: "PG Proof Foreign",
          insert: (t, tag) => [
            "INSERT INTO fees_plans (id, tenant_id, name, " +
              "currency, items, total_minor, created_by) VALUES " +
              "($1, $2, 'PG Proof Plan', 'BDT', $3::jsonb, " +
              "1000, $4)",
            [`pgproof-plan-${tag}-${suffix}`, t,
              JSON.stringify([{ code: "tuition", label: "Tuition",
                amountMinor: 1000 }]),
              `pgproof-${suffix}`]] },
      ];
      for (const entry of snapshot) {
        const [seedA, seedB] = entry.tenants ?? [tenantA, tenantB];
        for (const [tenantId, tag] of [[seedA, "a"], [seedB, "b"]]) {
          const [sql, params] = entry.insert(tenantId, tag);
          await adapter.withClient((client) =>
            client.transaction(async (tx) => {
              await tx.query(
                "SELECT set_config('app.tenant_id', $1, true)",
                [tenantId]);
              await tx.query(sql, params);
            }));
        }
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
      const denied42501 = async (fn) => {
        try { await fn(); return false; }
        catch (err) {
          return (err?.cause?.code ?? err?.code) === "42501";
        }
      };
      const perTable = {};
      for (const entry of snapshot) {
        const { table, tenantCol, updateCol, updateValue } = entry;
        const [entryA, entryB] = entry.tenants ?? [tenantA, tenantB];
        const seen = await asApp(entryA, async (tx) => {
          const { rows } = await tx.query(
            `SELECT ${tenantCol} AS tenant_id FROM ${table} ` +
              `ORDER BY ${tenantCol}`);
          return rows.map((r) => r.tenant_id);
        });
        assert(JSON.stringify(seen) === JSON.stringify([entryA]),
          `main_app under A saw ${table} tenants ${JSON.stringify(seen)}`);
        const [foreignSql, foreignParams] = entry.insert(entryB, "foreign");
        const insertDenied = await denied42501(() =>
          asApp(entryA, (tx) => tx.query(foreignSql, foreignParams)));
        assert(insertDenied,
          `main_app inserted a foreign-tenant row into ${table}`);
        const updated = await asApp(entryA, async (tx) => {
          const result = await tx.query(
            `UPDATE ${table} SET ${updateCol} = $1 WHERE ${tenantCol} = $2`,
            [updateValue, entryB]);
          return result.rowCount;
        });
        assert(updated === 0,
          `main_app updated ${updated} foreign rows in ${table}`);
        const unsetCount = await asApp(null, async (tx) => {
          const { rows } = await tx.query(
            `SELECT count(*)::int AS n FROM ${table}`);
          return rows[0].n;
        });
        assert(unsetCount === 0,
          `main_app with no tenant context saw ${unsetCount} rows in ${table}`);
        perTable[table] = {
          seenUnderA: seen.length, foreignInsertDenied: true,
          foreignUpdateRows: updated, unsetSees: unsetCount,
        };
      }
      // Domains slug race: B claims A's slug with the store's
      // exact upsert shape. A's row is RLS-invisible under B, so
      // the global unique must refuse (23505) or RLS must deny
      // (42501) — either way fail closed, never a takeover.
      const slugA = `pgproof-a-${suffix}`;
      let raceCode = null;
      try {
        await asApp(tenantB, (tx) => tx.query(
          "INSERT INTO domains_slugs (slug, tenant_id, status, " +
            "claimed_at, released_at, reuse_ban_until, created_at, " +
            "updated_at) VALUES ($1, $2, 'active', now(), NULL, " +
            "NULL, now(), now()) ON CONFLICT (slug) DO UPDATE SET " +
            "tenant_id = EXCLUDED.tenant_id, " +
            "status = EXCLUDED.status, " +
            "claimed_at = EXCLUDED.claimed_at, " +
            "released_at = EXCLUDED.released_at, " +
            "reuse_ban_until = EXCLUDED.reuse_ban_until, " +
            "updated_at = EXCLUDED.updated_at",
          [slugA, tenantB]));
      } catch (err) {
        raceCode = err?.cause?.code ?? err?.code ?? null;
      }
      assert(raceCode === "23505" || raceCode === "42501",
        `domains slug race was not refused (code ${raceCode})`);
      const slugAfter = await adapter.withClient((client) =>
        client.transaction(async (tx) => {
          await tx.query("SET LOCAL ROLE main_service");
          const { rows } = await tx.query(
            "SELECT tenant_id, status FROM domains_slugs WHERE slug = $1",
            [slugA]);
          return rows[0] ?? null;
        }));
      assert(slugAfter?.tenant_id === tenantA &&
        slugAfter?.status === "active",
        `slug row changed by foreign claim: ${JSON.stringify(slugAfter)}`);
      // Wave 30 tenant writes as main_app under A succeed: the
      // exact shapes the routed stores issue beyond the head
      // tables (chapter of A's book; fees invoice + pending
      // collection + idempotency claim + tenant audit).
      const tenantWritesAllowed = [];
      await asApp(booksUuidA, (tx) => tx.query(
        "INSERT INTO book_chapters (book_id, id, title, body, " +
          "sort_order, seq) VALUES ($1, 'ch1', 'One', 'body', 0, 1)",
        [`pgproof-book-a-${suffix}`]));
      tenantWritesAllowed.push("book_chapters");
      await asApp(tenantA, async (tx) => {
        await tx.query(
          "INSERT INTO fees_invoices (id, tenant_id, " +
            "payer_account_id, fee_plan_id, period_label, " +
            "currency, items, total_minor, status, due_date, " +
            "created_by) VALUES ($1, $2, $3, $4, '2026-12', " +
            "'BDT', $5::jsonb, 1000, 'draft', '2026-12-31', $3)",
          [`pgproof-invoice-a-${suffix}`, tenantA,
            `pgproof-${suffix}`, `pgproof-plan-a-${suffix}`,
            JSON.stringify([{ code: "tuition", label: "Tuition",
              amountMinor: 1000 }])]);
        await tx.query(
          "INSERT INTO fees_collections (id, tenant_id, " +
            "invoice_id, amount_minor, currency, method, " +
            "reference, status, recorded_by) VALUES " +
            "($1, $2, $3, 1000, 'BDT', 'cash', $4, " +
            "'pending_verification', $5)",
          [`pgproof-collection-a-${suffix}`, tenantA,
            `pgproof-invoice-a-${suffix}`,
            `pgproof-ref-${suffix}`, `pgproof-${suffix}`]);
        await tx.query(
          "INSERT INTO fees_idempotency_keys (tenant_id, " +
            "principal, operation, idempotency_key, fingerprint, " +
            "entity_kind, entity_id) VALUES ($1, $2, " +
            "'createInvoice', $3, 'fp', 'invoice', $4)",
          [tenantA, `account:pgproof-${suffix}`,
            `pgproof-idem-${suffix}`,
            `pgproof-invoice-a-${suffix}`]);
        await tx.query(
          "INSERT INTO fees_audit_log (id, tenant_id, type, " +
            "actor_id, entity_id, detail, at) VALUES " +
            "($1, $2, 'pgproof', $3, $4, '{}'::jsonb, now())",
          [`pgproof-fees-audit-a-${suffix}`, tenantA,
            `pgproof-${suffix}`, `pgproof-invoice-a-${suffix}`]);
      });
      tenantWritesAllowed.push("fees_invoices", "fees_collections",
        "fees_idempotency_keys", "fees_audit_log");
      // Platform writes as main_app denied: kill-switch history
      // (deny-all), reserved names (SELECT-only policy),
      // tenant_id-NULL audit rows and slug tombstones (WITH
      // CHECK tenant_id = context rejects NULL). That is why the
      // tenant module adapter keeps them on main_service.
      const platformDenied = [
        ["admission_kill_switch_history",
          "INSERT INTO admission_kill_switch_history " +
            "(flag, value, actor_id) VALUES ('module', true, $1)",
          [`pgproof-${suffix}`]],
        ["attendance_kill_switch_history",
          "INSERT INTO attendance_kill_switch_history " +
            "(flag, value, actor_id) VALUES ('module', true, $1)",
          [`pgproof-${suffix}`]],
        ["analytics_kill_switch_history",
          "INSERT INTO analytics_kill_switch_history " +
            "(flag, value, actor) VALUES ('module', true, $1)",
          [`pgproof-${suffix}`]],
        ["domains_reserved_names",
          "INSERT INTO domains_reserved_names (name, category) " +
            "VALUES ($1, 'ops')",
          [`pgproof-reserved-${suffix}`]],
        ["admission_audit_log platform row",
          "INSERT INTO admission_audit_log (id, action, entity_id, " +
            "tenant_id) VALUES ($1, 'pgproof', 'pgproof', NULL)",
          [`pgproof-adm-audit-${suffix}`]],
        ["attendance_audit_log platform row",
          "INSERT INTO attendance_audit_log (id, action, entity_id, " +
            "tenant_id) VALUES ($1, 'pgproof', 'pgproof', NULL)",
          [`pgproof-att-audit-${suffix}`]],
        ["automation_audit_log platform row",
          "INSERT INTO automation_audit_log (actor, action, " +
            "entity_id, tenant_id) VALUES ($1, 'pgproof', " +
            "'pgproof', NULL)",
          [`pgproof-${suffix}`]],
        ["domains_audit_log platform row",
          "INSERT INTO domains_audit_log (id, tenant_id, action, " +
            "entity, entity_id) VALUES ($1, NULL, 'pgproof', " +
            "'slug', 'pgproof')",
          [`pgproof-dom-audit-${suffix}`]],
        ["domains_slugs tenantless tombstone",
          "INSERT INTO domains_slugs (slug, tenant_id, status) " +
            "VALUES ($1, NULL, 'banned')",
          [`pgproof-banned-${suffix}`]],
        // Wave 29 miniapps: catalogue + tenantless audit are
        // service work; search: tenantless documents, settings
        // and foreign postings are service work.
        ["miniapps_audit_log platform row",
          "INSERT INTO miniapps_audit_log (actor_id, action, " +
            "slug, tenant_id) VALUES ($1, 'pgproof', $2, NULL)",
          [`pgproof-${suffix}`, `pgproof-app-${suffix}`]],
        ["miniapps_apps catalogue row",
          "INSERT INTO miniapps_apps (slug, publisher_id) " +
            "VALUES ($1, $2)",
          [`pgproof-denied-${suffix}`, `pgproof-${suffix}`]],
        ["search_documents tenantless row",
          "INSERT INTO search_documents (id, tenant_id, " +
            "owner_id, status, visibility, doc_type, title) " +
            "VALUES ($1, NULL, $2, 'published', 'public', " +
            "'course', 'PG Proof Public')",
          [`pgproof-search-public-${suffix}`, searchOwner]],
        ["search_settings row",
          "INSERT INTO search_settings (tenant_id, killed) " +
            "VALUES ($1, true)", [searchUuidA]],
        ["search_postings foreign document",
          "INSERT INTO search_postings (term, document_id, " +
            "field, tf) VALUES ('pgproof', $1, 'title', 1)",
          [`pgproof-search-b-${suffix}`]],
        // Wave 30 books: public catalogue (tenant_id NULL),
        // kill-switch settings (SELECT-only policy), the
        // deny-all user tables (migration 0004 — entitlement is
        // the paid gate) and a chapter of B's book; fees:
        // kill-switch history (deny-all) + foreign tenant audit.
        ["books public catalogue row",
          "INSERT INTO books (id, tenant_id, owner_id, title, " +
            "author, status, visibility) VALUES " +
            "($1, NULL, $2, 'PG Proof Public', 'PG Proof', " +
            "'published', 'public')",
          [`pgproof-book-public-${suffix}`, booksOwner], booksUuidA],
        ["books_settings row",
          "INSERT INTO books_settings (tenant_id, killed) " +
            "VALUES ($1, true)", [booksUuidA], booksUuidA],
        ["book_entitlements row",
          "INSERT INTO book_entitlements (id, user_id, book_id, " +
            "source, granted_by) VALUES ($1, $2, $3, " +
            "'admin_grant', 'admin')",
          [`pgproof-ent-${suffix}`, booksOwner,
            `pgproof-book-a-${suffix}`], booksUuidA],
        ["book_progress row",
          "INSERT INTO book_progress (user_id, book_id, " +
            "chapter_id) VALUES ($1, $2, 'ch1')",
          [booksOwner, `pgproof-book-a-${suffix}`], booksUuidA],
        ["book_chapters foreign book",
          "INSERT INTO book_chapters (book_id, id, title, body) " +
            "VALUES ($1, 'ch-foreign', 'Foreign', 'body')",
          [`pgproof-book-b-${suffix}`], booksUuidA],
        ["fees_kill_switch_history",
          "INSERT INTO fees_kill_switch_history (flag, value, " +
            "actor_id) VALUES ('module', true, $1)",
          [`pgproof-${suffix}`]],
        ["fees_audit_log foreign row",
          "INSERT INTO fees_audit_log (id, tenant_id, type, " +
            "entity_id, detail, at) VALUES ($1, $2, 'pgproof', " +
            "'pgproof', '{}'::jsonb, now())",
          [`pgproof-fees-audit-b-${suffix}`, tenantB]],
      ];
      const platformWritesDenied = {};
      for (const [name, sql, params, context] of platformDenied) {
        const denied = await denied42501(() =>
          asApp(context ?? tenantA, (tx) => tx.query(sql, params)));
        assert(denied, `main_app platform write not denied: ${name}`);
        platformWritesDenied[name] = true;
      }
      // Read-only kill-switch tables: UPDATE as main_app
      // touches 0 rows (no UPDATE policy; domains flags may also
      // simply have no seeded row yet).
      for (const [table, where] of [
          ["automation_kill_switches", "scope = 'module'"],
          ["domains_kill_switch", "flag = 'module'"],
          ["miniapps_platform_kill_switch", "id = 1"],
          ["search_settings",
            "tenant_id = '00000000-0000-0000-0000-000000000000'"],
          ["books_settings",
            "tenant_id = '00000000-0000-0000-0000-000000000000'"]]) {
        const col = table.startsWith("miniapps_") ||
          table === "search_settings" ||
          table === "books_settings" ? "killed" : "enabled";
        const touched = await asApp(tenantA, async (tx) => {
          const result = await tx.query(
            `UPDATE ${table} SET ${col} = false WHERE ${where}`);
          return result.rowCount;
        });
        assert(touched === 0,
          `main_app updated ${touched} rows in ${table}`);
        platformWritesDenied[`${table} update`] = "0 rows";
      }
      report.counts.appPathSnapshotTables = snapshot.length;
      return { tables: perTable, platformWritesDenied,
        tenantWritesAllowed,
        slugRaceDenied: raceCode, slugOwnerUnchanged: true };
    });


    await step("store-split-tenant-tables", async () => {
      // Wave 29: payments + rbac stores split on the tenant
      // adapter surface but NOT routed in wiring. This step
      // proves the shapes the split store issues are exactly
      // what main_app may do (tenant rows) and may not do
      // (platform/webhook/audit rows), so the later routing
      // flip is a wiring change, not a store redesign. It does
      // not claim payments/rbac run under main_app today.
      const tenantA = `pgproof-tenant-a-${suffix}`;
      const tenantB = `pgproof-tenant-b-${suffix}`;
      const providerId = `pgproof-gw-${suffix}`;
      const asRole = (role, tenantId, fn) =>
        adapter.withClient((client) => client.transaction(async (tx) => {
          await tx.query(`SET LOCAL ROLE ${role}`);
          if (tenantId) {
            await tx.query("SELECT set_config('app.tenant_id', $1, true)",
              [tenantId]);
          }
          return fn(tx);
        }));
      const asApp = (tenantId, fn) => asRole("main_app", tenantId, fn);
      const denied42501 = async (fn) => {
        try { await fn(); return false; }
        catch (err) {
          return (err?.cause?.code ?? err?.code) === "42501";
        }
      };
      // Provider catalogue + platform assignment: service path.
      await asRole("main_service", null, async (tx) => {
        await tx.query(
          "INSERT INTO payments_providers (id, currencies) " +
            "VALUES ($1, ARRAY['BDT'])", [providerId]);
        await tx.query(
          "INSERT INTO rbac_role_assignments (id, user_id, " +
            "role_id, role_code, scope, tenant_id, granted_by) " +
            "VALUES ($1, $2, 'role_platform_ops', 'platform_ops', " +
            "'platform', NULL, $2)",
          [`pgproof-asg-platform-${suffix}`, `pgproof-${suffix}`]);
      });
      const paymentInsert = (tenantId, tag) => [
        "INSERT INTO payments_payments (id, tenant_id, " +
          "provider_id, amount_minor, currency, reference, " +
          "idempotency_key, idempotency_fingerprint, " +
          "idempotency_principal) VALUES ($1, $2, $3, 10500, " +
          "'BDT', $1, $1, 'pgproof', $4)",
        [`pgproof-pay-${tag}-${suffix}`, tenantId, providerId,
          `account:pgproof-${suffix}`]];
      const assignmentInsert = (tenantId, tag) => [
        "INSERT INTO rbac_role_assignments (id, user_id, " +
          "role_id, role_code, scope, tenant_id, granted_by) " +
          "VALUES ($1, $2, 'role_tenant_admin', 'tenant_admin', " +
          "'tenant', $3, $2)",
        [`pgproof-asg-${tag}-${suffix}`,
          `pgproof-${tag}-${suffix}`, tenantId]];
      // Seed A/B rows as the owner under each tenant context
      // (FORCE RLS binds the owner; WITH CHECK tenant = context).
      for (const [tenantId, tag] of [[tenantA, "a"], [tenantB, "b"]]) {
        await adapter.withClient((client) =>
          client.transaction(async (tx) => {
            await tx.query(
              "SELECT set_config('app.tenant_id', $1, true)",
              [tenantId]);
            await tx.query(...paymentInsert(tenantId, tag));
            await tx.query(...assignmentInsert(tenantId, tag));
          }));
      }
      const perTable = {};
      for (const [table, foreignInsert, updateSql] of [
        ["payments_payments", paymentInsert(tenantB, "foreign"),
          ["UPDATE payments_payments SET reference = $1 " +
            "WHERE tenant_id = $2", ["pgproof-foreign", tenantB]]],
        ["rbac_role_assignments", assignmentInsert(tenantB, "foreign"),
          ["UPDATE rbac_role_assignments SET revoked_at = now(), " +
            "revoke_reason = 'pgproof' WHERE tenant_id = $1",
            [tenantB]]],
      ]) {
        const seen = await asApp(tenantA, async (tx) => {
          const { rows } = await tx.query(
            `SELECT tenant_id FROM ${table} ORDER BY tenant_id`);
          return rows.map((r) => r.tenant_id);
        });
        assert(JSON.stringify(seen) === JSON.stringify([tenantA]),
          `main_app under A saw ${table} tenants ${JSON.stringify(seen)}`);
        const insertDenied = await denied42501(() =>
          asApp(tenantA, (tx) => tx.query(...foreignInsert)));
        assert(insertDenied,
          `main_app inserted a foreign-tenant row into ${table}`);
        const updated = await asApp(tenantA, async (tx) => {
          const result = await tx.query(...updateSql);
          return result.rowCount;
        });
        assert(updated === 0,
          `main_app updated ${updated} foreign rows in ${table}`);
        const unsetCount = await asApp(null, async (tx) => {
          const { rows } = await tx.query(
            `SELECT count(*)::int AS n FROM ${table}`);
          return rows[0].n;
        });
        assert(unsetCount === 0,
          `main_app with no tenant context saw ${unsetCount} rows in ${table}`);
        perTable[table] = {
          seenUnderA: seen.length, foreignInsertDenied: true,
          foreignUpdateRows: updated, unsetSees: unsetCount,
        };
      }
      // Tenant writes the split store issues, as main_app under
      // A: settlement + refund for A's payment (EXISTS through
      // the payment; refund-cap trigger reads both under the
      // same context), custom role + permission, tenant audit.
      const tenantWritesAllowed = [];
      await asApp(tenantA, async (tx) => {
        await tx.query(
          "INSERT INTO payments_settlements (id, payment_id, " +
            "provider_id, amount_minor, currency, source) VALUES " +
            "($1, $2, $3, 10500, 'BDT', 'webhook')",
          [`pgproof-stl-a-${suffix}`, `pgproof-pay-a-${suffix}`,
            providerId]);
        tenantWritesAllowed.push("payments_settlements");
        await tx.query(
          "INSERT INTO payments_refunds (id, tenant_id, " +
            "payment_id, provider_id, amount_minor, currency, " +
            "actor_id, idempotency_key, idempotency_fingerprint, " +
            "idempotency_principal) VALUES ($1, $2, $3, $4, 100, " +
            "'BDT', $5, $1, 'pgproof', $6)",
          [`pgproof-rfd-a-${suffix}`, tenantA,
            `pgproof-pay-a-${suffix}`, providerId,
            `pgproof-${suffix}`,
            `resource:payment:pgproof-pay-a-${suffix}`]);
        tenantWritesAllowed.push("payments_refunds");
        await tx.query(
          "INSERT INTO rbac_roles (id, code, scope, tenant_id, " +
            "name, is_system) VALUES ($1, 'pgproof_role', " +
            "'tenant', $2, 'PG Proof Role', false)",
          [`pgproof-role-a-${suffix}`, tenantA]);
        tenantWritesAllowed.push("rbac_roles");
        await tx.query(
          "INSERT INTO rbac_role_permissions (role_id, " +
            "permission_code) VALUES ($1, 'tenant.member.read')",
          [`pgproof-role-a-${suffix}`]);
        tenantWritesAllowed.push("rbac_role_permissions");
        await tx.query(
          "INSERT INTO rbac_audit_log (type, actor_id, tenant_id) " +
            "VALUES ('role_assigned', $1, $2)",
          [`pgproof-${suffix}`, tenantA]);
        tenantWritesAllowed.push("rbac_audit_log");
      });
      // Platform writes as main_app denied: provider catalogue,
      // webhook dedupe + audit (deny-all), NULL-tenant payment,
      // foreign settlement, platform assignment + audit.
      const platformDenied = [
        ["payments_providers catalogue row",
          "INSERT INTO payments_providers (id) VALUES ($1)",
          [`pgproof-gw-denied-${suffix}`]],
        ["payments_webhook_events row",
          "INSERT INTO payments_webhook_events (id, provider_id, " +
            "event_id, type, amount_minor, currency, outcome, " +
            "body_fingerprint) VALUES ($1, $2, $1, " +
            "'payment.succeeded', 10500, 'BDT', 'settled', 'fp')",
          [`pgproof-whe-${suffix}`, providerId]],
        ["payments_audit_log row",
          "INSERT INTO payments_audit_log (id, action, entity_id) " +
            "VALUES ($1, 'pgproof', $2)",
          [`pgproof-aud-${suffix}`, `pgproof-pay-a-${suffix}`]],
        ["payments_payments NULL-tenant row",
          ...paymentInsert(null, "platform")],
        ["payments_settlements foreign payment",
          "INSERT INTO payments_settlements (id, payment_id, " +
            "provider_id, amount_minor, currency, source) VALUES " +
            "($1, $2, $3, 10500, 'BDT', 'webhook')",
          [`pgproof-stl-b-${suffix}`, `pgproof-pay-b-${suffix}`,
            providerId]],
        ["rbac_role_assignments platform row",
          "INSERT INTO rbac_role_assignments (id, user_id, " +
            "role_id, role_code, scope, tenant_id, granted_by) " +
            "VALUES ($1, $2, 'role_platform_ops', " +
            "'platform_ops', 'platform', NULL, $2)",
          [`pgproof-asg-denied-${suffix}`, `pgproof-${suffix}`]],
        ["rbac_audit_log platform row",
          "INSERT INTO rbac_audit_log (type, actor_id, tenant_id) " +
            "VALUES ('kill_switch_changed', $1, NULL)",
          [`pgproof-${suffix}`]],
      ];
      const platformWritesDenied = {};
      for (const [name, sql, params] of platformDenied) {
        const denied = await denied42501(() =>
          asApp(tenantA, (tx) => tx.query(sql, params)));
        assert(denied, `main_app platform write not denied: ${name}`);
        platformWritesDenied[name] = true;
      }
      report.counts.storeSplitTables = Object.keys(perTable).length;
      return { tables: perTable, tenantWritesAllowed,
        platformWritesDenied };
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
