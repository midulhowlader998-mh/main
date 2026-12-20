/**
 * Wave 28 Dev3: snapshot app-path routing for the five cleanest
 * Wave 27 category-A modules (admission, analytics, attendance,
 * automation, domains), proven against an RLS-emulating
 * recording fake pool through the real wired services.
 *
 * What this proves: with DATABASE_RUNTIME_ROLES=on, each module's
 * runtime tenant writes are issued under SET LOCAL ROLE main_app
 * with app.tenant_id = the record's tenant/institution/scope,
 * while platform writes stay under main_service (whole-store
 * boot hydrate, kill-switch history/tables, tenantless audit
 * rows, domains reserved names and tenantless slug tombstones).
 * The domains slug race fails closed: a slug another process
 * claimed for tenant t1 after this process hydrated is invisible
 * under main_app/t2, the ON CONFLICT (slug) DO UPDATE surfaces
 * as the unique violation (23505 -> SLUG_TAKEN), memory rolls
 * back, the t1 row is untouched, and no service-path statement
 * is issued to "fix" it. Roles off keeps every statement on the
 * login path and readiness says so.
 *
 * What it does NOT prove: live PostgreSQL semantics — the fake
 * emulates RLS/unique behaviour; the disposable-DB gate is
 * tools/pg-proof.mjs (app-path-snapshot-modules step, 5 head
 * tables + platform denial + the same slug race on a server).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPostgresWiring, POSTGRES_APP_PATH_MODULES,
  POSTGRES_SERVICE_PATH_MODULES,
} from "../postgres-wiring.js";

const GOOD_ROLES = [
  { rolname: "main_app", rolcanlogin: false, rolsuper: false,
    rolbypassrls: false },
  { rolname: "main_service", rolcanlogin: false, rolsuper: false,
    rolbypassrls: true },
];
const SNAPSHOT_5 = ["admission", "analytics", "attendance",
  "automation", "domains"];
// Tenant tables of the five modules (kill-switch/reserved tables
// deliberately excluded: platform surface, must stay service).
const TENANT_TABLES = [
  "admission_cycles", "admission_cycle_reviewers",
  "admission_required_documents", "admission_applications",
  "admission_documents", "admission_reviews",
  "attendance_routines", "attendance_slots", "attendance_members",
  "attendance_leave", "attendance_sessions", "attendance_records",
  "automation_workflows", "automation_templates",
  "automation_installs", "automation_runs", "automation_run_steps",
  "automation_quota_usage",
  "analytics_events", "analytics_opt_outs",
  "domains_slugs", "domains_custom_domains",
];
const PLATFORM_TABLES = [
  "admission_kill_switch_history", "attendance_kill_switch_history",
  "analytics_kill_switch_history", "automation_kill_switches",
  "domains_reserved_names", "domains_kill_switch",
];

/**
 * Fake pool: per-client role + tenant context, every statement
 * recorded with both. Empty tables everywhere except
 * domains_slugs, which is stateful so the ON CONFLICT race can
 * be emulated: under main_app a slug row owned by another tenant
 * (or tenantless) is invisible, so a colliding claim raises the
 * unique violation 23505 (domains_slugs_pkey) instead of
 * updating the foreign row — exactly the fail-closed shape the
 * domains RLS migration documents. A same-tenant upsert and any
 * service-path upsert update the row.
 */
function fakePool() {
  const state = {
    statements: [], // { sql, params, role, tenantId }
    slugs: new Map(), // slug -> { slug, tenant_id, status }
    ended: false,
  };
  function makeQuery(client) {
    return async function query(text, params = []) {
      const sql = text.trim();
      const role = client?.role ?? null;
      const tenantId = client?.tenantId ?? null;
      state.statements.push({ sql, params: [...params], role, tenantId });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        if (client) { client.role = null; client.tenantId = null; }
        return { rows: [], rowCount: 0 };
      }
      const setRole = /^SET LOCAL ROLE (\w+)$/.exec(sql);
      if (setRole) {
        if (client) client.role = setRole[1];
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("set_config('app.tenant_id'")) {
        if (client) client.tenantId = params[0];
        return { rows: [{ set_config: params[0] }], rowCount: 1 };
      }
      if (sql === "SELECT current_user AS role") {
        return { rows: [{ role: role ?? "main_login" }], rowCount: 1 };
      }
      if (sql === "SELECT 1 AS ok") return { rows: [{ ok: 1 }], rowCount: 1 };
      if (sql.includes("FROM pg_roles")) {
        return { rows: GOOD_ROLES, rowCount: GOOD_ROLES.length };
      }
      if (sql.includes("to_regclass")) {
        return { rows: [{ reg: String(params[0]) }], rowCount: 1 };
      }
      if (sql.includes("FROM schema_migrations")) {
        return { rows: [{ id: "platform/0001_db_roles_grants",
          checksum: "x" }], rowCount: 1 };
      }
      if (sql.includes("has_table_privilege")) {
        return { rows: [{ can_select: true, can_insert: true,
          can_update: true }], rowCount: 1 };
      }
      if (sql.includes("FROM tenant_tenants")) {
        const visible = role === "main_app"
          ? ["t1", "t2"].filter((t) => t === tenantId) : ["t1", "t2"];
        return { rows: visible.map((id) => ({ id })),
          rowCount: visible.length };
      }
      // domains_slugs upsert with emulated RLS + global unique.
      if (sql.startsWith("INSERT INTO domains_slugs")) {
        const [slug, owner, status] = params;
        if (role === "main_app" && owner !== tenantId) {
          // WITH CHECK tenant_id = app.tenant_id (NULL owner too).
          throw Object.assign(
            new Error("new row violates row-level security policy (emulated)"),
            { code: "42501" });
        }
        const existing = state.slugs.get(slug);
        if (existing && role === "main_app" &&
            existing.tenant_id !== tenantId) {
          // Foreign row invisible under RLS: ON CONFLICT DO
          // UPDATE cannot take it over; unique violation surfaces.
          throw Object.assign(
            new Error("duplicate key value violates unique constraint " +
              "\"domains_slugs_pkey\" (emulated)"),
            { code: "23505", constraint: "domains_slugs_pkey" });
        }
        const row = {
          slug, tenant_id: owner, status,
          claimed_at: params[3], released_at: params[4],
          reuse_ban_until: params[5],
          created_at: existing?.created_at ?? params[6],
          updated_at: params[7],
        };
        state.slugs.set(slug, row);
        return { rows: [row], rowCount: 1 };
      }
      if (/AS seq\b/.test(sql)) return { rows: [{ seq: 0 }], rowCount: 1 };
      if (/^INSERT INTO learning_events\b/.test(sql)) {
        return { rows: [{ seq: 1 }], rowCount: 1 };
      }
      if (/count\(\*\)/i.test(sql)) {
        return { rows: [{ n: 0, count: 0 }], rowCount: 1 };
      }
      if (/^(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
        const insertCols = /^INSERT INTO \w+ \(([^)]+)\)/.exec(sql);
        if (insertCols && sql.includes("RETURNING")) {
          const row = {};
          insertCols[1].split(",").map((c) => c.trim())
            .forEach((col, i) => { row[col] = params[i] ?? null; });
          return { rows: [row], rowCount: 1 };
        }
        if (sql.includes("RETURNING id")) {
          return { rows: [{ id: params[0] }], rowCount: 1 };
        }
        return { rows: [{}], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    };
  }
  const pool = {
    query: makeQuery(null),
    async connect() {
      const client = { role: null, tenantId: null, release: () => {} };
      client.query = makeQuery(client);
      return client;
    },
    async end() { state.ended = true; },
  };
  return { pool, state };
}

const touches = (stmt, tables) =>
  tables.some((t) => new RegExp(`\\b${t}\\b`).test(stmt.sql));
const writesTo = (state, from, tables) => state.statements.slice(from)
  .filter((s) => touches(s, tables) &&
    /^(INSERT|UPDATE|DELETE)\b/.test(s.sql));

test("counted: snapshot five routed, miniapps/search + money stay service", () => {
  for (const m of SNAPSHOT_5) {
    assert.ok(POSTGRES_APP_PATH_MODULES.includes(m), `${m} app-path`);
    assert.ok(!POSTGRES_SERVICE_PATH_MODULES.includes(m), `${m} not service`);
  }
  assert.equal(POSTGRES_APP_PATH_MODULES.length, 14);
  assert.equal(POSTGRES_SERVICE_PATH_MODULES.length, 25);
  for (const m of ["miniapps", "search", "billing", "wallet",
      "payments", "fees", "books"]) {
    assert.ok(POSTGRES_SERVICE_PATH_MODULES.includes(m),
      `${m} stays service-path this wave`);
  }
});

test("roles on: five modules tenant writes main_app/tenant, platform main_service", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    assert.equal(pg.appPathModules.length, 14);
    for (const m of SNAPSHOT_5) assert.ok(pg.appPathModules.includes(m));
    assert.equal(pg.servicePathModules.length, 25);

    // Boot hydrate of the five is whole-store cross-tenant:
    // every hydrate read on their tables ran main_service, none
    // under main_app (snapshot scale limit, stated honestly).
    const hydrateReads = state.statements.filter((s) =>
      s.sql.startsWith("SELECT") &&
      touches(s, [...TENANT_TABLES, ...PLATFORM_TABLES]));
    assert.ok(hydrateReads.length >= 20,
      `snapshot hydrate reads: ${hydrateReads.length}`);
    for (const s of hydrateReads) {
      assert.equal(s.role, "main_service", s.sql);
    }

    const before = state.statements.length;

    // admission: cycle + reviewers + required docs + tenant audit.
    const admission = pg.deps.admissionDeps.service;
    const cycle = await admission.createCycle({
      actorId: "admin1", institutionId: "t1",
      title: "Class 6 Admission", capacity: 2,
      reviewerIds: ["rev1"],
      requiredDocuments: [{ key: "transcript", label: "Transcript" }],
    });
    assert.ok(cycle.id);
    await admission.killSwitch.set("seats", false,
      { by: "ops1", reason: "seat audit" });
    await admission.killSwitch.set("seats", true, { by: "ops1" });

    // attendance: routine + slot (scope via routine) + audit.
    const attendance = pg.deps.attendanceDeps.service;
    const routine = await attendance.createRoutine({
      actorId: "admin1", scopeId: "t1", groupId: "class6a",
      title: "Term routine", startsOn: "2026-12-01",
      endsOn: "2026-12-31",
    });
    await attendance.addSlot(routine.id, {
      actorId: "admin1", weekday: 3, startMinute: 540,
      endMinute: 600, title: "Math", teacherId: "teacher1",
    });
    await attendance.killSwitch.set("leave", false,
      { by: "ops1", reason: "leave policy review" });
    await attendance.killSwitch.set("leave", true, { by: "ops1" });

    // automation: workflow + tenant audit; kill switch platform.
    const automation = pg.deps.automationDeps.service;
    const workflow = await automation.createWorkflow({
      tenantId: "t1", actorId: "user-1",
      definition: {
        name: "Welcome flow",
        trigger: { type: "manual", config: {} },
        steps: [{ id: "note", action: "log",
          config: { message: "done" } }],
      },
    });
    // Template publish: template row + audit under author tenant.
    await automation.publishTemplate({
      tenantId: "t1", actorId: "user-1", workflowId: workflow.id,
      slug: "welcome-flow",
      name: { bn: "স্বাগতম ফ্লো", en: "Welcome flow" },
      description: { bn: "বর্ণনা", en: "Description" },
      category: "communication",
    });
    await automation.setKillSwitch("executions", false,
      { by: "ops1", reason: "incident" });
    await automation.setKillSwitch("executions", true, { by: "ops1" });

    // analytics: event + opt-out; kill switch platform.
    const analytics = pg.deps.analyticsDeps.service;
    const stored = await analytics.ingest({
      tenantId: "t1", name: "course_started", subjectId: "user-1",
      occurredAt: "2026-12-19T12:00:00.000Z",
      idempotencyKey: "idem-wave28-abcdefgh",
    });
    assert.equal(stored.status, "stored");
    await analytics.optOut("t1", "user-2");
    await analytics.killSwitch.set("ingestion", false,
      { by: "ops1", reason: "incident" });
    await analytics.killSwitch.set("ingestion", true, { by: "ops1" });

    // domains: slug claim tenant write; reserved name + tenantless
    // ban tombstone are platform writes.
    const domains = pg.deps.domainsDeps.service;
    const claim = await domains.claimSlug(
      { tenantId: "t1", slug: "green-school" });
    assert.equal(claim.slug, "green-school");
    await domains.addReservedName(
      { name: "riverdale", by: "ops1", reason: "new system panel" });
    await domains.banSlug(
      { slug: "scam-school", by: "ops1", reason: "impersonation" });

    // Every tenant-table write: main_app with the owning tenant.
    const tenantWrites = writesTo(state, before, TENANT_TABLES)
      // The tenantless ban tombstone is a platform write that
      // happens to land in domains_slugs (tenant_id NULL).
      .filter((s) => !(s.sql.startsWith("INSERT INTO domains_slugs") &&
        s.params[1] === null));
    assert.ok(tenantWrites.length >= 10,
      `tenant writes: ${tenantWrites.length}`);
    for (const s of tenantWrites) {
      assert.equal(s.role, "main_app", s.sql);
      assert.equal(s.tenantId, "t1", s.sql);
    }
    for (const table of ["admission_cycles", "attendance_routines",
        "attendance_slots", "automation_workflows",
        "analytics_events", "analytics_opt_outs", "domains_slugs"]) {
      assert.ok(tenantWrites.some((s) => s.sql.includes(table)),
        `${table} written under app path`);
    }
    // Tenant audit rows ride the app path with their tenant.
    for (const table of ["admission_audit_log", "attendance_audit_log",
        "automation_audit_log", "domains_audit_log"]) {
      const rows = writesTo(state, before, [table])
        .filter((s) => s.params.includes("t1"));
      assert.ok(rows.length >= 1, `${table} tenant row issued`);
      for (const s of rows) {
        assert.equal(s.role, "main_app", s.sql);
        assert.equal(s.tenantId, "t1", s.sql);
      }
    }

    // Platform writes: main_service, counted per surface.
    const platformWrites = writesTo(state, before, PLATFORM_TABLES);
    for (const table of ["admission_kill_switch_history",
        "attendance_kill_switch_history",
        "analytics_kill_switch_history", "automation_kill_switches",
        "domains_reserved_names"]) {
      assert.ok(platformWrites.some((s) => s.sql.includes(table)),
        `${table} platform write issued`);
    }
    for (const s of platformWrites) {
      assert.equal(s.role, "main_service", s.sql);
    }
    // Tenantless rows (reserved audit, ban tombstone + its audit)
    // stay service-path even though their tables are tenant tables.
    const tenantless = state.statements.slice(before).filter((s) =>
      /^(INSERT|UPDATE|DELETE)\b/.test(s.sql) &&
      touches(s, ["domains_slugs", "domains_audit_log",
        "admission_audit_log", "attendance_audit_log",
        "automation_audit_log"]) &&
      s.params.includes(null) && !s.params.includes("t1"));
    assert.ok(tenantless.length >= 2,
      `tenantless platform rows: ${tenantless.length}`);
    for (const s of tenantless) {
      assert.equal(s.role, "main_service", s.sql);
    }

    // Readiness live list: 14 app / 25 service, named.
    const check = await pg.rolesCheck();
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.runtimeRoles.appPathModules.length, 14);
    assert.equal(check.runtimeRoles.servicePathModules.length, 25);
    for (const m of SNAPSHOT_5) {
      assert.ok(check.runtimeRoles.appPathModules.includes(m), m);
    }
    assert.match(check.runtimeRoles.appPath,
      /25 modules still on the service path/);
    const dbCheck = await pg.databaseCheck();
    assert.equal(dbCheck.appPathModules.length, 14);
    assert.equal(dbCheck.servicePathModuleCount, 25);
  } finally { await pg.close(); }
});

test("domains slug race: foreign ON CONFLICT claim fails closed, no takeover", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    const domains = pg.deps.domainsDeps.service;
    // Another process claimed the slug for t1 AFTER this process
    // hydrated (memory here still sees it available — the race).
    state.slugs.set("race-school", {
      slug: "race-school", tenant_id: "t1", status: "active",
      claimed_at: "2026-12-20T11:00:00.000Z", released_at: null,
      reuse_ban_until: null, created_at: "2026-12-20T11:00:00.000Z",
      updated_at: "2026-12-20T11:00:00.000Z",
    });
    assert.equal(domains.checkSlug("race-school").status, "available",
      "stale memory is the race precondition");

    const before = state.statements.length;
    await assert.rejects(
      domains.claimSlug({ tenantId: "t2", slug: "race-school" }),
      (err) => err.code === "PERSISTENCE_FAILED" &&
        err.cause?.code === "SLUG_TAKEN");
    // Fail closed: DB row still t1's, memory rolled back (t2 has
    // no slug), the attempt ran main_app/t2 and NOTHING was
    // retried or repaired on the service path.
    assert.equal(state.slugs.get("race-school").tenant_id, "t1");
    assert.equal(state.slugs.get("race-school").status, "active");
    assert.equal(domains.getTenantSlug("t2"), null);
    const attempts = writesTo(state, before, ["domains_slugs"]);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].role, "main_app");
    assert.equal(attempts[0].tenantId, "t2");
    assert.match(attempts[0].sql, /ON CONFLICT \(slug\) DO UPDATE/);
    assert.ok(!state.statements.slice(before)
      .some((s) => s.role === "main_service" &&
        /^(INSERT|UPDATE|DELETE)\b/.test(s.sql)),
      "no service-path write during the failed claim");

    // Same-tenant upsert still works under the app path (release
    // of own slug), and a tenantless tombstone still lands via
    // the service path — the split did not break either surface.
    await domains.claimSlug({ tenantId: "t1", slug: "own-school" });
    await domains.releaseSlug({ tenantId: "t1", slug: "own-school" });
    assert.equal(state.slugs.get("own-school").status, "released");
    assert.equal(state.slugs.get("own-school").tenant_id, "t1");
    await domains.banSlug(
      { slug: "bad-name", by: "ops1", reason: "impersonation" });
    assert.equal(state.slugs.get("bad-name").tenant_id, null);
    assert.equal(state.slugs.get("bad-name").status, "banned");
    const banWrite = writesTo(state, before, ["domains_slugs"])
      .find((s) => s.params[0] === "bad-name");
    assert.equal(banWrite.role, "main_service");
  } finally { await pg.close(); }
});

test("roles off: snapshot five on login path, readiness honest", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: {}, now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    assert.deepEqual(pg.appPathModules, []);
    assert.equal(pg.servicePathModules.length, 39);
    await pg.deps.domainsDeps.service.claimSlug(
      { tenantId: "t1", slug: "green-school" });
    await pg.deps.analyticsDeps.service.ingest({
      tenantId: "t1", name: "course_started", subjectId: "user-1",
      occurredAt: "2026-12-19T12:00:00.000Z",
      idempotencyKey: "idem-wave28-off-abcdefgh",
    });
    assert.ok(!state.statements.some(
      (s) => s.sql.includes("SET LOCAL ROLE")),
      "roles off selects no role");
    const check = await pg.rolesCheck();
    assert.equal(check.ok, false);
    assert.deepEqual(check.runtimeRoles.appPathModules, []);
    assert.equal(check.runtimeRoles.servicePathModules.length, 39);
  } finally { await pg.close(); }
});

test("caller-injected snapshot service is not claimed as app-path routed", async () => {
  const { pool } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    deps: { domainsDeps: { service: { caller: true } } },
  });
  try {
    assert.equal(pg.appPathModules.length, 13);
    assert.ok(!pg.appPathModules.includes("domains"));
    assert.ok(pg.servicePathModules.includes("domains"));
    assert.equal(pg.servicePathModules.length, 26);
  } finally { await pg.close(); }
});
