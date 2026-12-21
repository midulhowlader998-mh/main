/**
 * Wave 29 Dev3: miniapps + search app-path routing, and the
 * payments/rbac store split (not routed), proven against a
 * recording fake pool through the real wired services.
 *
 * What this proves: with DATABASE_RUNTIME_ROLES=on, miniapps
 * install/consent writes run under main_app + tenant while the
 * registry catalogue, platform kill switch and tenant_id-NULL
 * registry audit rows stay on main_service; search writes run
 * under main_app only for a steady-state published
 * tenant-visibility document, while tenantless, private and
 * draft documents, the draft->published boundary transition and
 * the kill switch stay on main_service. Payments/rbac tenant
 * writes now carry tenant context through withTenant but still
 * run under main_service (split proven, routing NOT claimed);
 * their platform rows carry no tenant context. Readiness lists
 * 18 app / 21 service (books/fees joined in Wave 30).
 *
 * What it does NOT prove: live PostgreSQL semantics — the fake
 * records role/context per statement; the disposable-DB gate is
 * tools/pg-proof.mjs (app-path-snapshot-modules now 7 head
 * tables incl. miniapps_installs/search_documents, plus the
 * store-split-tenant-tables step for payments/rbac).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPostgresWiring, POSTGRES_APP_PATH_MODULES,
  POSTGRES_SERVICE_PATH_MODULES, POSTGRES_SERVICE_PATH_REASONS,
} from "../postgres-wiring.js";
import { PostgresPaymentsStore }
  from "../../modules/payments/postgres-store.js";
import {
  createRoleScopedAdapter, createTenantModuleAdapter,
} from "../postgres-boot.js";
import { createPostgresAdapter }
  from "../../../../../packages/db/src/index.js";

const GOOD_ROLES = [
  { rolname: "main_app", rolcanlogin: false, rolsuper: false,
    rolbypassrls: false },
  { rolname: "main_service", rolcanlogin: false, rolsuper: false,
    rolbypassrls: true },
];
const SEARCH_TENANT = "11111111-1111-4111-8111-111111111111";
const SEARCH_OWNER = "22222222-2222-4222-8222-222222222222";

function fakePool() {
  const state = { statements: [], ended: false };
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
      if (sql.includes("FROM rbac_roles WHERE code")) {
        const platform = String(params[0]).startsWith("platform");
        return { rows: [{
          id: `role_${params[0]}`,
          scope: platform ? "platform" : "tenant",
          tenant_id: null, is_system: true,
        }], rowCount: 1 };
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
            .forEach((col, i) => {
              row[col] = params[i] ??
                (col.endsWith("_at") ? "2026-12-20T12:00:00.000Z" : null);
            });
          return { rows: [row], rowCount: 1 };
        }
        const updateReturning = /RETURNING ([a-z_, ]+)$/.exec(sql);
        if (updateReturning && sql.startsWith("UPDATE")) {
          const row = {};
          for (const col of updateReturning[1].split(",")
              .map((c) => c.trim())) {
            row[col] = col.endsWith("_at")
              ? "2026-12-20T12:00:00.000Z"
              : col === "manifest" ? {} : null;
          }
          row.slug = params[0];
          row.version = params[1];
          row.status = "submitted";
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

const writes = (state, from, table) => state.statements.slice(from)
  .filter((s) => new RegExp(`\\b${table}\\b`).test(s.sql) &&
    /^(INSERT|UPDATE|DELETE)\b/.test(s.sql));

test("counted: 18 app / 21 service; payments/rbac split but not routed", () => {
  assert.equal(POSTGRES_APP_PATH_MODULES.length, 18);
  assert.equal(POSTGRES_SERVICE_PATH_MODULES.length, 21);
  for (const m of ["miniapps", "search"]) {
    assert.ok(POSTGRES_APP_PATH_MODULES.includes(m), `${m} app-path`);
    assert.ok(!POSTGRES_SERVICE_PATH_MODULES.includes(m), m);
  }
  for (const m of ["payments", "rbac"]) {
    assert.ok(POSTGRES_SERVICE_PATH_MODULES.includes(m),
      `${m} stays service-path this wave`);
    assert.match(POSTGRES_SERVICE_PATH_REASONS[m], /store split Wave 29/);
    assert.match(POSTGRES_SERVICE_PATH_REASONS[m], /not routed/);
  }
});

test("roles on: miniapps install main_app, registry/audit/kill-switch main_service", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    assert.equal(pg.appPathModules.length, 18);
    assert.equal(pg.servicePathModules.length, 21);
    const before = state.statements.length;
    const { registry, installs } = pg.deps.miniappsDeps;
    const manifest = {
      slug: "study-timer-w29", name: "Study Timer",
      description: "Pomodoro timer for study sessions",
      version: "1.0.0", entryUrl: "https://apps.example.com/study-timer/",
      category: "education",
      scopes: ["user.profile.read", "storage.read", "storage.write"],
      optionalScopes: ["notifications.send"],
    };
    await registry.createApp("pub1", manifest);
    await registry.submitForReview("pub1", manifest.slug, "1.0.0");
    await registry.startReview(manifest.slug, "1.0.0",
      { reviewerId: "ops1" });
    await registry.review(manifest.slug, "1.0.0",
      { reviewerId: "ops1", decision: "approved" });
    await registry.publish("pub1", manifest.slug, "1.0.0");
    await installs.installForTenant({
      tenantId: "t1", slug: manifest.slug,
      grantedOptionalScopes: ["notifications.send"],
      installedBy: "admin1",
    });
    await installs.uninstallForTenant(
      { tenantId: "t1", slug: manifest.slug });
    await registry.setPlatformKillSwitch(
      { actorId: "ops1", reason: "incident", killed: true });
    await registry.setPlatformKillSwitch(
      { actorId: "ops1", reason: "over", killed: false });

    // Install + consent (the install audit trail): app path.
    for (const table of ["miniapps_installs",
        "miniapps_consent_history"]) {
      const rows = writes(state, before, table);
      assert.ok(rows.length >= 1, `${table} written`);
      for (const s of rows) {
        assert.equal(s.role, "main_app", s.sql);
        assert.equal(s.tenantId, "t1", s.sql);
      }
    }
    assert.equal(writes(state, before, "miniapps_installs").length, 2,
      "install + uninstall both app-path");
    // Catalogue, kill switch, registry audit: service path, and
    // every audit row carries tenant_id NULL (publisher/platform).
    for (const table of ["miniapps_apps", "miniapps_versions",
        "miniapps_platform_kill_switch", "miniapps_audit_log"]) {
      const rows = writes(state, before, table);
      assert.ok(rows.length >= 1, `${table} written`);
      for (const s of rows) {
        assert.equal(s.role, "main_service", s.sql);
      }
    }
    for (const s of writes(state, before, "miniapps_audit_log")) {
      assert.equal(s.params[3], null, "registry audit tenant_id NULL");
    }
  } finally { await pg.close(); }
});

test("roles on: search published-tenant main_app, other shapes main_service", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    const search = pg.deps.searchDeps.service;
    const doc = (id, extra = {}) => ({
      id, type: "course", title: `Alpha ${id}`, body: "grammar",
      tags: [], ownerId: SEARCH_OWNER, tenantId: SEARCH_TENANT,
      visibility: "tenant", status: "published",
      publishedAt: "2026-12-01T00:00:00.000Z", ...extra,
    });
    const mark = () => state.statements.length;
    const docWrites = (from) => [
      ...writes(state, from, "search_documents"),
      ...writes(state, from, "search_postings"),
    ];
    const expectRole = (from, role, label) => {
      const rows = docWrites(from);
      assert.ok(rows.length >= 1, `${label}: document write issued`);
      for (const s of rows) {
        assert.equal(s.role, role, `${label}: ${s.sql}`);
        if (role === "main_app") {
          assert.equal(s.tenantId, SEARCH_TENANT, label);
        }
      }
    };

    let from = mark();
    await search.indexDocument(doc("tenant-doc"));
    expectRole(from, "main_app", "new published-tenant doc");

    from = mark();
    await search.indexDocument(doc("tenant-doc", { title: "Beta" }));
    expectRole(from, "main_app", "steady-state tenant edit");

    from = mark();
    await search.indexDocument(doc("public-doc",
      { tenantId: null, visibility: "public" }));
    expectRole(from, "main_service", "tenantless public doc");

    from = mark();
    await search.indexDocument(doc("private-doc",
      { visibility: "private" }));
    expectRole(from, "main_service", "private doc with tenantId");

    from = mark();
    await search.indexDocument(doc("draft-doc", { status: "draft" }));
    expectRole(from, "main_service", "draft tenant doc");

    from = mark();
    await search.indexDocument(doc("draft-doc"));
    expectRole(from, "main_service",
      "draft->published boundary transition");

    from = mark();
    await search.indexDocument(doc("draft-doc", { title: "Gamma" }));
    expectRole(from, "main_app", "post-publish steady edit");

    from = mark();
    await search.removeDocument("tenant-doc");
    expectRole(from, "main_app", "published-tenant delete");

    from = mark();
    await search.removeDocument("public-doc");
    expectRole(from, "main_service", "tenantless delete");

    from = mark();
    await search.setKillSwitch(true, { tenantId: SEARCH_TENANT });
    await search.setKillSwitch(false, { tenantId: SEARCH_TENANT });
    const settings = writes(state, from, "search_settings");
    assert.equal(settings.length, 2);
    for (const s of settings) {
      assert.equal(s.role, "main_service",
        "kill switch has no app write policy");
    }

    const check = await pg.rolesCheck();
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.runtimeRoles.appPathModules.length, 18);
    assert.equal(check.runtimeRoles.servicePathModules.length, 21);
    assert.match(check.runtimeRoles.appPath,
      /21 modules still on the service path/);
  } finally { await pg.close(); }
});

test("rbac split in wiring: tenant writes main_service+context, platform no context", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    assert.ok(pg.servicePathModules.includes("rbac"));
    assert.ok(pg.servicePathModules.includes("payments"));
    const before = state.statements.length;
    const rbac = pg.deps.rbacDeps.service;
    await rbac.bootstrapPlatformSuperAdmin("root",
      { reason: "initial setup" });
    await rbac.bootstrapTenantOwner("t1", "owner1",
      { reason: "tenant created" });
    const assignment = await rbac.assignRole("owner1", {
      userId: "user2", roleCode: "tenant_member", tenantId: "t1",
      reason: "joined",
    });
    await rbac.revokeRole("owner1", assignment.id, { reason: "left" });
    await rbac.createCustomRole("owner1", {
      tenantId: "t1", code: "tenant_reporter", name: "Reporter",
      permissions: ["tenant.resource.read"],
    });

    const tenantWrites = writes(state, before, "rbac_role_assignments")
      .filter((s) => s.params.includes("t1"));
    assert.ok(tenantWrites.length >= 2,
      `tenant assignment writes: ${tenantWrites.length}`);
    for (const s of tenantWrites) {
      // Split, not routed: context is set, role is still service.
      assert.equal(s.role, "main_service", s.sql);
      assert.equal(s.tenantId, "t1", s.sql);
    }
    const roleWrites = writes(state, before, "rbac_roles");
    assert.ok(roleWrites.length >= 1);
    for (const s of roleWrites) {
      assert.equal(s.role, "main_service", s.sql);
      assert.equal(s.tenantId, "t1", s.sql);
    }
    const audit = writes(state, before, "rbac_audit_log");
    const tenantAudit = audit.filter((s) => s.params.includes("t1"));
    const platformAudit = audit.filter((s) => !s.params.includes("t1"));
    assert.ok(tenantAudit.length >= 1, "tenant audit rows issued");
    assert.ok(platformAudit.length >= 1, "platform audit rows issued");
    for (const s of tenantAudit) assert.equal(s.tenantId, "t1", s.sql);
    for (const s of platformAudit) {
      assert.equal(s.tenantId, null,
        `platform audit carries no tenant context: ${s.sql}`);
    }
    assert.ok(!state.statements.slice(before)
      .some((s) => s.role === "main_app" &&
        /rbac_|payments_/.test(s.sql)),
      "no rbac/payments statement claimed the app path");
  } finally { await pg.close(); }
});

test("payments split shape: tenant adapter would route tenant money main_app", async () => {
  // Simulated future routing: the store over the tenant module
  // adapter. Wiring does not do this yet (money sequencing);
  // this proves the split is exactly the adapter's surface.
  const { pool, state } = fakePool();
  const base = createPostgresAdapter({ pool });
  const adapter = createTenantModuleAdapter({
    module: "payments",
    serviceAdapter: createRoleScopedAdapter(base, "main_service"),
    appAdapter: createRoleScopedAdapter(base, "main_app"),
  });
  const store = new PostgresPaymentsStore(adapter);
  const now = "2026-12-20T12:00:00.000Z";
  const payment = {
    id: "pay_1", tenantId: "t1", providerId: "gw_1",
    providerChargeId: "chg_1", amountMinor: 10500, currency: "BDT",
    reference: "order_1", payerId: "acc_1", metadata: {},
    status: "succeeded", redirectUrl: null, mismatch: null,
    lastError: null, createdAt: now, updatedAt: now, settledAt: now,
  };
  await store.insertPayment(payment,
    { idempotencyKey: "k1", fingerprint: "f1" });
  await store.insertSettlement({
    id: "stl_1", paymentId: "pay_1", providerId: "gw_1",
    amountMinor: 10500, currency: "BDT", source: "webhook",
    eventId: "evt_1", settledAt: now,
  }, { tenantId: "t1" });
  await store.insertPayment({ ...payment, id: "pay_platform",
    tenantId: null }, { idempotencyKey: "k2", fingerprint: "f2" });
  await store.insertWebhookEvent({
    id: "whe_1", providerId: "gw_1", eventId: "evt_1",
    type: "payment.succeeded", paymentId: "pay_1", refundId: null,
    amountMinor: 10500, currency: "BDT", outcome: "settled",
    bodyFingerprint: "fp", receivedAt: now,
  });
  const payWrites = writes(state, 0, "payments_payments");
  assert.equal(payWrites.length, 2);
  assert.equal(payWrites[0].role, "main_app");
  assert.equal(payWrites[0].tenantId, "t1");
  assert.equal(payWrites[1].role, "main_service",
    "NULL-tenant platform charge stays service");
  const settlements = writes(state, 0, "payments_settlements");
  assert.equal(settlements[0].role, "main_app");
  assert.equal(settlements[0].tenantId, "t1");
  const webhooks = writes(state, 0, "payments_webhook_events");
  assert.equal(webhooks[0].role, "main_service",
    "webhook dedupe rows are deny-all for main_app");
  await base.close();
});

test("roles off: miniapps/search on login path, readiness honest", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: {}, now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    assert.deepEqual(pg.appPathModules, []);
    assert.equal(pg.servicePathModules.length, 39);
    await pg.deps.searchDeps.service.indexDocument({
      id: "tenant-doc", type: "course", title: "Alpha",
      body: "grammar", tags: [], ownerId: SEARCH_OWNER,
      tenantId: SEARCH_TENANT, visibility: "tenant",
      status: "published", publishedAt: "2026-12-01T00:00:00.000Z",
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

test("caller-injected miniapps/search not claimed as app-path routed", async () => {
  const { pool } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    deps: {
      miniappsDeps: { registry: { caller: true } },
      searchDeps: { service: { caller: true } },
    },
  });
  try {
    assert.equal(pg.appPathModules.length, 16);
    assert.ok(!pg.appPathModules.includes("miniapps"));
    assert.ok(!pg.appPathModules.includes("search"));
    assert.equal(pg.servicePathModules.length, 23);
  } finally { await pg.close(); }
});
