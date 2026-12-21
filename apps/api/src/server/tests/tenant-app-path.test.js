/**
 * Wave 24 Dev3 pilot + Wave 25 Dev1 expansion: app-path routing
 * for every non-money tenant module (audit/chat/exam/files/
 * institution/language/learning/notifications/support) proven
 * against an RLS-emulating recording fake pool. Wave 28 adds
 * the five snapshot modules (admission/analytics/attendance/
 * automation/domains), Wave 29 miniapps/search and Wave 30
 * books/fees — counted lists here are 18 + 21 = 39; their
 * statement-level proof is snapshot-app-path-wave28.test.js /
 * -wave29.test.js / -wave30.test.js.
 *
 * What this proves: with DATABASE_RUNTIME_ROLES=on, the app-path
 * modules' per-tenant hydrate reads and write-through mutations
 * are issued under SET LOCAL ROLE main_app with app.tenant_id set
 * to the acting tenant (statement/role/context captured per
 * statement), their platform ops stay under main_service
 * (kill switches, tenant_id-NULL platform audit rows, audit
 * purge/legal-hold dispatched whole-method to the service store),
 * a cross-tenant insert under main_app is denied (42501, emulated
 * RLS WITH CHECK), tenant context missing is refused before any
 * statement, and roles off keeps the old behaviour with honest
 * readiness. What it does NOT prove: live PostgreSQL semantics —
 * the fake emulates RLS; the disposable-DB gate is
 * tools/pg-proof.mjs (app-path-pilot-modules step, 9 tables).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPostgresWiring, POSTGRES_APP_PATH_MODULES,
  POSTGRES_SERVICE_PATH_MODULES, POSTGRES_SERVICE_PATH_REASONS,
  POSTGRES_DURABLE_MODULES, POSTGRES_SNAPSHOT_MODULES,
  POSTGRES_TENANT_MODULES,
} from "../postgres-wiring.js";
import { createTenantModuleAdapter, routeServiceMethods }
  from "../postgres-boot.js";
import { MembershipDirectory } from "../../modules/chat/index.js";

const GOOD_ROLES = [
  { rolname: "main_app", rolcanlogin: false, rolsuper: false,
    rolbypassrls: false },
  { rolname: "main_service", rolcanlogin: false, rolsuper: false,
    rolbypassrls: true },
];
const TENANTS = ["t1", "t2"];
// Pilot tenant tables (kill-switch tables deliberately excluded:
// those are the platform surface and must stay main_service).
const PILOT_TENANT_TABLES = [
  "chat_conversations", "chat_participants", "chat_messages",
  "chat_reactions", "chat_read_receipts", "chat_blocks",
  "chat_reports", "chat_sender_holds", "chat_audit_events",
  "exam_exams", "exam_questions", "exam_attempts", "exam_answers",
  "exam_cq_marks", "exam_marking_audit",
  "notifications", "notification_deliveries",
  "notification_attempts", "notification_preferences",
];
const KILL_SWITCH_TABLES = [
  "chat_kill_switches", "exam_kill_switch_history",
  "notification_kill_switches",
];

/**
 * Fake pool: per-client role + tenant context, every statement
 * recorded with both. Emulates the RLS contract for pilot tables:
 * under main_app, an INSERT whose tenant_id param differs from
 * app.tenant_id is denied 42501 and SELECTs on exam_exams return
 * only the context tenant's rows (none when unset). Everything
 * else is the empty-tables behaviour of postgres-boot.test.js.
 */
function fakePool() {
  const state = {
    statements: [], // { sql, params, role, tenantId }
    examRows: [], // { id, tenant_id }
    ended: false,
  };
  function makeQuery(client) {
    return async function query(text, params = []) {
      const sql = text.trim();
      const role = client?.role ?? null;
      const tenantId = client?.tenantId ?? null;
      state.statements.push({ sql, params: [...params], role, tenantId });
      if (sql === "BEGIN") {
        if (client) { client.role = null; client.tenantId = null; }
        return { rows: [], rowCount: 0 };
      }
      if (sql === "COMMIT" || sql === "ROLLBACK") {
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
        // FORCE RLS: main_app sees only its context tenant.
        const visible = role === "main_app"
          ? TENANTS.filter((t) => t === tenantId) : TENANTS;
        return { rows: visible.map((id) => ({ id })),
          rowCount: visible.length };
      }
      // Emulated RLS WITH CHECK on pilot inserts: tenant_id is
      // params[1] for the three pilot head tables (id, tenant_id).
      const headInsert = /^INSERT INTO (exam_exams|notifications|chat_conversations)\b/
        .exec(sql);
      if (headInsert && role === "main_app" && params[1] !== tenantId) {
        const err = new Error(
          `new row violates row-level security policy (emulated)`);
        err.code = "42501";
        throw err;
      }
      if (sql.startsWith("INSERT INTO exam_exams")) {
        state.examRows.push({ id: params[0], tenant_id: params[1] });
      }
      if (/^SELECT .* FROM exam_exams\b/.test(sql)) {
        const visible = role === "main_app"
          ? state.examRows.filter((r) => r.tenant_id === tenantId)
          : state.examRows;
        return { rows: visible, rowCount: visible.length };
      }
      if (/AS seq\b/.test(sql)) return { rows: [{ seq: 0 }], rowCount: 1 };
      // Audit purge (service path): one retained entry to purge,
      // anchor insert echoes via the generic RETURNING path below.
      if (sql.includes("FROM audit_entries") && sql.includes("seq <=")) {
        return { rows: [{ seq: 1, hash: "a".repeat(64) }], rowCount: 1 };
      }
      if (sql.startsWith("DELETE FROM audit_entries")) {
        return { rows: [{ seq: 1 }], rowCount: 1 };
      }
      // Learning outbox append: DB assigns the event seq.
      if (/^INSERT INTO learning_events\b/.test(sql)) {
        return { rows: [{ seq: 1 }], rowCount: 1 };
      }
      if (/count\(\*\)/i.test(sql)) {
        return { rows: [{ n: 0, count: 0 }], rowCount: 1 };
      }
      if (/^(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
        // RETURNING rows echo the inserted params by column name,
        // like the real server would hand the row back.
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
const pilotTenantStmts = (state, from = 0) => state.statements
  .slice(from).filter((s) => touches(s, PILOT_TENANT_TABLES) &&
    !/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL)/.test(s.sql));

function chatDeps() {
  const directory = new MembershipDirectory();
  directory.addTenantMember("t1", "u1").addTenantMember("t1", "u2");
  directory.addTenantMember("t2", "u3").addTenantMember("t2", "u4");
  directory.setGroupMembers("t1", "g1", ["u1", "u2"]);
  directory.setGroupMembers("t2", "g2", ["u3", "u4"]);
  return { chatDeps: { directory } };
}

const APP_PATH_18 = ["admission", "analytics", "attendance", "audit",
  "automation", "books", "chat", "domains", "exam", "fees", "files",
  "institution", "language", "learning", "miniapps", "notifications",
  "search", "support"];

test("counted lists: 18 app-path + 21 service = 39 wired, disjoint, reasons present", () => {
  assert.deepEqual([...POSTGRES_APP_PATH_MODULES], APP_PATH_18);
  assert.equal(POSTGRES_SERVICE_PATH_MODULES.length, 21);
  // The money pair is the only tenant-module remainder.
  for (const m of ["billing", "wallet"]) {
    assert.match(POSTGRES_SERVICE_PATH_REASONS[m], /^money-deferred/);
  }
  const wired = [...POSTGRES_DURABLE_MODULES, ...POSTGRES_SNAPSHOT_MODULES,
    ...POSTGRES_TENANT_MODULES].sort();
  assert.equal(wired.length, 39);
  assert.deepEqual(
    [...POSTGRES_APP_PATH_MODULES, ...POSTGRES_SERVICE_PATH_MODULES].sort(),
    wired);
  for (const m of POSTGRES_SERVICE_PATH_MODULES) {
    assert.ok(POSTGRES_SERVICE_PATH_REASONS[m]?.length > 20,
      `${m} needs a counted reason`);
  }
});

test("roles on: pilot hydrate reads + writes under main_app/tenant, kill-switch under main_service", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" }, deps: chatDeps(),
  });
  try {
    assert.deepEqual(pg.appPathModules, APP_PATH_18);
    assert.equal(pg.servicePathModules.length, 21);

    // Hydrate reads: each pilot module read each tenant under
    // main_app with that tenant as context (2 tenants enumerated
    // on the service path).
    const hydrateReads = pilotTenantStmts(state)
      .filter((s) => s.sql.startsWith("SELECT"));
    assert.ok(hydrateReads.length >= 6,
      `pilot hydrate reads: ${hydrateReads.length}`);
    for (const s of hydrateReads) {
      assert.equal(s.role, "main_app", s.sql);
      assert.ok(TENANTS.includes(s.tenantId), `${s.sql} ctx=${s.tenantId}`);
    }
    for (const t of TENANTS) {
      assert.ok(hydrateReads.some((s) => s.tenantId === t),
        `hydrate read under tenant ${t}`);
    }
    // Tenant enumeration itself stayed service-path.
    const enumeration = state.statements
      .filter((s) => s.sql.includes("FROM tenant_tenants"));
    assert.ok(enumeration.length >= 1);
    assert.ok(enumeration.every((s) => s.role === "main_service"));

    // Runtime writes through the real wired services.
    const before = state.statements.length;
    const exam = pg.deps.examDeps.service;
    await exam.createExam({ tenantId: "t1", id: "exam-1",
      title: "Physics", passMark: 5, questions: [
        { id: "m1", type: "mcq", prompt: "Q", marks: 10,
          options: [{ id: "a", text: "ক" }, { id: "b", text: "খ" }],
          correctOptionIds: ["a"], explanation: "because" }] });
    await exam.publishExam("t1", "exam-1", { by: "teacher-1" });

    const chat = pg.deps.chatDeps.service;
    const direct = await chat.openDirect(
      { tenantId: "t2", userId: "u3" }, "u4");
    await chat.sendMessage({ tenantId: "t2", userId: "u3" },
      direct.conversation.id, { body: "hi" });

    const notifications = pg.deps.notificationsDeps.service;
    await notifications.enqueue({ tenantId: "t1", userId: "u1",
      templateId: "welcome", vars: { name: "Midul" },
      channels: ["in_app"] });
    // Kill-switch flip: platform op, must stay main_service.
    await notifications.setKillSwitch({ channel: null, enabled: true });
    await notifications.setKillSwitch({ channel: null, enabled: false });

    const writes = pilotTenantStmts(state, before)
      .filter((s) => /^(INSERT|UPDATE|DELETE)\b/.test(s.sql));
    assert.ok(writes.length >= 5, `pilot writes: ${writes.length}`);
    for (const s of writes) {
      assert.equal(s.role, "main_app", s.sql);
      assert.ok(TENANTS.includes(s.tenantId), `${s.sql} ctx=${s.tenantId}`);
      // Context matches the tenant the row belongs to.
      const rowTenant = s.params.find((p) => TENANTS.includes(p));
      if (rowTenant) assert.equal(s.tenantId, rowTenant, s.sql);
    }
    // Each pilot module actually wrote.
    for (const table of ["exam_exams", "chat_conversations", "notifications"]) {
      assert.ok(writes.some((s) => s.sql.includes(table)),
        `${table} write under app path`);
    }
    const killSwitch = state.statements.slice(before)
      .filter((s) => touches(s, KILL_SWITCH_TABLES));
    assert.ok(killSwitch.length >= 1, "kill-switch statement issued");
    for (const s of killSwitch) {
      assert.equal(s.role, "main_service", s.sql);
    }

    const check = await pg.rolesCheck();
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.deepEqual(check.runtimeRoles.appPathModules, APP_PATH_18);
    assert.equal(check.runtimeRoles.servicePathModules.length, 21);
    assert.match(check.runtimeRoles.appPath,
      /app-path modules \[admission, analytics, attendance, audit, automation, books, chat, domains, exam, fees, files, institution, language, learning, miniapps, notifications, search, support\]/);
    assert.match(check.runtimeRoles.appPath, /21 modules still on the service path/);
  } finally { await pg.close(); }
});

test("roles on: cross-tenant insert denied, unset context sees nothing, missing context refused", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" }, deps: chatDeps(),
  });
  try {
    await pg.deps.examDeps.service.createExam({ tenantId: "t1",
      id: "exam-1", title: "Physics", passMark: 5, questions: [
        { id: "m1", type: "mcq", prompt: "Q", marks: 10,
          options: [{ id: "a", text: "ক" }, { id: "b", text: "খ" }],
          correctOptionIds: ["a"], explanation: "because" }] });

    // Cross-tenant write attempt under tenant t1 context: denied.
    await assert.rejects(
      pg.withAppTenant("t1", (tx) => tx.query(
        "INSERT INTO exam_exams (id, tenant_id, title, total_marks, pass_mark) " +
          "VALUES ($1, $2, $3, $4, $5)",
        ["exam-x", "t2", "Foreign", 10, 5])),
      (err) => (err?.cause?.code ?? err?.code) === "42501");
    assert.equal(state.examRows.length, 1, "foreign row not stored");

    // Read under t2 sees none of t1's rows; under t1 sees its own.
    const seenT2 = await pg.withAppTenant("t2", async (tx) => {
      const { rows } = await tx.query("SELECT id, tenant_id FROM exam_exams");
      return rows;
    });
    assert.deepEqual(seenT2, []);
    const seenT1 = await pg.withAppTenant("t1", async (tx) => {
      const { rows } = await tx.query("SELECT id, tenant_id FROM exam_exams");
      return rows;
    });
    assert.deepEqual(seenT1, [{ id: "exam-1", tenant_id: "t1" }]);

    // App role with NO tenant context sees nothing (never all).
    const unset = await pg.appAdapter.query(
      "SELECT id, tenant_id FROM exam_exams");
    assert.deepEqual(unset.rows, []);

    // Missing tenant context is refused before any statement.
    const before = state.statements.length;
    await assert.rejects(pg.withAppTenant("", async () => {}), /unscoped/);
    await assert.rejects(pg.withAppTenant(null, async () => {}), /unscoped/);
    assert.equal(state.statements.length, before,
      "refused context issued no statement");
  } finally { await pg.close(); }
});

test("tenant module adapter: routing split, refusals, no fake app path", async () => {
  const calls = [];
  const serviceAdapter = {
    query: async (sql) => { calls.push(["service-query", sql]); return { rows: [] }; },
    transaction: async (fn) => { calls.push(["service-tx"]); return fn({}); },
    healthCheck: async () => ({ ok: true }),
    describe: () => null,
  };
  const appAdapter = {
    withTenant: async (tenantId, fn) => {
      calls.push(["app-withTenant", tenantId]);
      return fn({});
    },
  };
  const adapter = createTenantModuleAdapter(
    { module: "exam", serviceAdapter, appAdapter });
  await adapter.withTenant("t1", async () => {});
  await adapter.query("SELECT scope, enabled FROM exam_kill_switch_history");
  assert.deepEqual(calls.map((c) => c[0]),
    ["app-withTenant", "service-query"]);
  await assert.rejects(adapter.withTenant("  ", async () => {}),
    /without tenant context/);
  await assert.rejects(adapter.withClient(async () => {}), /refused/);
  await assert.rejects(adapter.connect(), /refused/);
  assert.equal(calls.length, 2, "refusals issued nothing");
  assert.throws(
    () => createTenantModuleAdapter({ module: "exam", serviceAdapter }),
    /refusing to fake the app path/);

  // Wave 25 method dispatch (audit purge/legal-hold): named
  // methods run whole on the service store, the rest on the app
  // store, `this` bound to the owning store either way.
  const appStore = { name: "app",
    appendEntry() { return this.name; },
    purgePrefix() { return this.name; } };
  const serviceStore = { name: "service",
    appendEntry() { return this.name; },
    purgePrefix() { return this.name; } };
  const routed = routeServiceMethods(
    appStore, serviceStore, ["purgePrefix"]);
  assert.equal(routed.appendEntry(), "app");
  assert.equal(routed.purgePrefix(), "service");
  assert.throws(() => routeServiceMethods(appStore, serviceStore, []),
    /non-empty/);
  assert.throws(
    () => routeServiceMethods(appStore, serviceStore, ["nope"]),
    /must exist on both stores/);
});

test("roles off: old behaviour, honest readiness, pilot on service path", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({ pool, env: {}, deps: chatDeps() });
  try {
    assert.deepEqual(pg.appPathModules, []);
    assert.equal(pg.servicePathModules.length, 39);
    assert.ok(pg.servicePathModules.includes("exam"));
    assert.ok(!state.statements.some((s) => s.sql.includes("SET LOCAL ROLE")),
      "roles off selects no role");
    const check = await pg.rolesCheck();
    assert.equal(check.ok, false);
    assert.deepEqual(check.runtimeRoles.appPathModules, []);
    assert.equal(check.runtimeRoles.servicePathModules.length, 39);
    assert.match(check.runtimeRoles.appPath, /not available \(roles off\)/);
    assert.throws(() => pg.withAppTenant("t1", async () => {}),
      /DATABASE_RUNTIME_ROLES=on/);
  } finally { await pg.close(); }
});

test("caller-injected app-path module is not claimed as app-path routed", async () => {
  const { pool } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    deps: { ...chatDeps(), examDeps: { service: { caller: true } } },
  });
  try {
    assert.deepEqual(pg.appPathModules,
      APP_PATH_18.filter((m) => m !== "exam"));
    assert.equal(pg.servicePathModules.length, 22);
    assert.ok(pg.servicePathModules.includes("exam"));
    const check = await pg.rolesCheck();
    assert.deepEqual(check.runtimeRoles.appPathModules,
      APP_PATH_18.filter((m) => m !== "exam"));
  } finally { await pg.close(); }
});

test("roles on: Wave 25 modules tenant ops under main_app, platform/purge under main_service", async () => {
  const { pool, state } = fakePool();
  let clockMs = Date.UTC(2026, 0, 1, 12);
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" }, deps: chatDeps(),
    now: () => new Date(clockMs),
  });
  try {
    const stmts = (from, re) => state.statements.slice(from)
      .filter((s) => re.test(s.sql));
    const assertRole = (list, role, label) => {
      assert.ok(list.length >= 1, `${label}: no statement issued`);
      for (const s of list) assert.equal(s.role, role, `${label}: ${s.sql}`);
    };

    // Hydrate: each Wave 25 head table read per tenant under
    // main_app with that tenant as context.
    for (const table of ["audit_entries", "support_tickets",
        "files_files", "institution_institutions",
        "language_enrollments", "learning_courses"]) {
      const reads = stmts(0, new RegExp(`^SELECT .* FROM ${table}\\b`));
      assertRole(reads, "main_app", `${table} hydrate`);
      for (const t of TENANTS) {
        assert.ok(reads.some((s) => s.tenantId === t),
          `${table} hydrate under tenant ${t}`);
      }
    }
    // Platform hydrate stays service: kill-switch loads and the
    // tenantless support audit list. (Language's snapshot read of
    // language_kill_switches inside the tenant tx is the one
    // read-only-policy exception and is not asserted here.)
    for (const table of ["support_kill_switch_history",
        "files_kill_switches", "institution_kill_switch",
        "audit_kill_switch_history"]) {
      assertRole(stmts(0, new RegExp(`\\b${table}\\b`)),
        "main_service", `${table} platform`);
    }
    assertRole(stmts(0, /FROM support_audit_log WHERE tenant_id IS NOT DISTINCT/)
      .filter((s) => s.params[0] === null),
      "main_service", "support platform audit list");

    const before = state.statements.length;

    // Support: ticket + tenant audit under app; kill-switch flip
    // (history + platform audit row) under service.
    const support = pg.deps.supportDeps.service;
    await support.createTicket("t1", { id: "user-1", role: "requester" },
      { subject: "Cannot log in", body: "Login page loops" });
    await support.setKillSwitch("macros", false,
      { by: "ops-1", reason: "proof" });
    await support.setKillSwitch("macros", true, { by: "ops-1" });

    // Files: upload initiation (file + quota + tenant audit) app.
    await pg.deps.filesDeps.service.initiateUpload({
      tenantId: "t2", ownerId: "u3", filename: "photo.png",
      contentType: "image/png", sizeBytes: 1000,
    });

    // Institution: onboarding bundle under app, one tenant context.
    await pg.deps.institutionDeps.service.onboard({
      tenantId: "t1",
      actor: { accountId: "owner1", tenantId: "t1", role: "owner" },
      idempotencyKey: "onboard-key-1", type: "school",
      name: "Demo School", academicYear: 2026,
    });

    // Language: enroll under app; kill-switch flip is platform.
    const language = pg.deps.languageDeps.service;
    await language.enroll({ tenantId: "t2", userId: "u3" },
      { languageCode: "en", sourceLanguageCode: "bn" });
    await language.setKillSwitch(
      { tenantId: "t2", userId: "ops-1", role: "ops" },
      "drills", false, "proof");
    await language.setKillSwitch(
      { tenantId: "t2", userId: "ops-1", role: "ops" },
      "drills", true);

    // Learning: course + outbox event under app. (Tenant ids must
    // be UUIDs against live PG — uuid-shaped policy/column; the
    // fake pool proves statement routing only.)
    await pg.deps.learningDeps.service.createCourse(
      { accountId: "teacher-1", tenantId: "t1", roles: ["teacher"] },
      { slug: "some-course", titleBn: "কোর্স", titleEn: "Course" });

    // Audit: append under app; legal hold set/release and the
    // retention purge dispatch whole to the service store.
    const audit = pg.deps.auditDeps.service;
    await audit.append({ tenantId: "t1", actorId: "user-1",
      action: "user.role_changed", resourceType: "user",
      resourceId: "user-2" });
    await audit.setLegalHold("t1", { by: "ops-1", reason: "case 1" });
    await audit.releaseLegalHold("t1",
      { by: "ops-1", reason: "case closed" });
    clockMs += 45 * 24 * 3600 * 1000;
    const retention = await audit.applyRetention("t1",
      { by: "ops-1", reason: "policy", retentionDays: 30 });
    assert.equal(retention.purged, 1);

    // Tenant writes: app role, context = owning tenant.
    const tenantWrites = [
      [/^INSERT INTO support_tickets\b/, "t1"],
      [/^INSERT INTO files_files\b/, "t2"],
      [/^INSERT INTO files_quota_usage\b/, "t2"],
      [/^INSERT INTO institution_institutions\b/, "t1"],
      [/^INSERT INTO institution_classes\b/, "t1"],
      [/^INSERT INTO language_enrollments\b/, "t2"],
      [/^INSERT INTO learning_courses\b/, "t1"],
      [/^INSERT INTO learning_events\b/, "t1"],
      [/^INSERT INTO audit_entries\b/, "t1"],
    ];
    for (const [re, tenant] of tenantWrites) {
      const list = stmts(before, re);
      assertRole(list, "main_app", String(re));
      for (const s of list) assert.equal(s.tenantId, tenant, s.sql);
    }
    // Tenant audit-log rows (support/files) under app; the
    // platform (tenant_id NULL) support row under service.
    const supportAuditInserts = stmts(before,
      /^INSERT INTO support_audit_log\b/);
    assert.ok(supportAuditInserts.some(
      (s) => s.role === "main_app" && s.tenantId === "t1"),
      "support tenant audit row under main_app/t1");
    assert.ok(supportAuditInserts.some(
      (s) => s.role === "main_service" && s.params[0] === null),
      "support platform audit row under main_service");
    assertRole(stmts(before, /^INSERT INTO files_audit_log\b/),
      "main_app", "files tenant audit row");

    // Platform writes: service role, counted per surface.
    assertRole(stmts(before, /^INSERT INTO support_kill_switch_history\b/),
      "main_service", "support kill-switch history");
    assertRole(stmts(before, /^INSERT INTO language_kill_switches\b/),
      "main_service", "language kill-switch flip");
    // Audit legal hold + purge: service role WITH tenant context
    // (whole transaction on main_service, never split).
    for (const re of [/^INSERT INTO audit_legal_holds\b/,
        /^DELETE FROM audit_legal_holds\b/,
        /^DELETE FROM audit_entries\b/,
        /^INSERT INTO audit_anchors\b/]) {
      const list = stmts(before, re);
      assertRole(list, "main_service", String(re));
      for (const s of list) assert.equal(s.tenantId, "t1", s.sql);
    }
  } finally { await pg.close(); }
});
