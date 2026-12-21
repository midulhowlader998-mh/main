/**
 * Wave 30 Dev3: books + fees app-path routing, proven against a
 * recording fake pool through the real wired services.
 *
 * What this proves: with DATABASE_RUNTIME_ROLES=on, tenant-owned
 * book/chapter writes and fees tenant records (plans, invoices,
 * collections, idempotency claims, tenant audit) run under
 * main_app + the record's tenant, while the books public
 * catalogue (tenant_id NULL), entitlements (the paid gate),
 * progress/bookmarks/saves, both kill switches and whole-store
 * hydrate stay on main_service. Payments/rbac remain unrouted
 * behind the live pg-proof gate. Readiness lists 18 app /
 * 21 service; caller-injected books/fees are not claimed.
 *
 * What it does NOT prove: live PostgreSQL semantics — the fake
 * records role/context per statement; the disposable-DB gate is
 * tools/pg-proof.mjs (app-path-snapshot-modules now 9 head
 * tables incl. books/fees_plans, tenant-write success shapes
 * and platform denial incl. deny-all book_entitlements).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPostgresWiring, POSTGRES_APP_PATH_MODULES,
  POSTGRES_SERVICE_PATH_MODULES, POSTGRES_SERVICE_PATH_REASONS,
} from "../postgres-wiring.js";

const GOOD_ROLES = [
  { rolname: "main_app", rolcanlogin: false, rolsuper: false,
    rolbypassrls: false },
  { rolname: "main_service", rolcanlogin: false, rolsuper: false,
    rolbypassrls: true },
];
const BOOKS_TENANT = "11111111-1111-4111-8111-111111111111";
const BOOKS_OWNER = "22222222-2222-4222-8222-222222222222";
const BOOKS_READER = "33333333-3333-4333-8333-333333333333";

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

test("counted: 18 app / 21 service; books/fees routed, payments/rbac not", () => {
  assert.equal(POSTGRES_APP_PATH_MODULES.length, 18);
  assert.equal(POSTGRES_SERVICE_PATH_MODULES.length, 21);
  for (const m of ["books", "fees"]) {
    assert.ok(POSTGRES_APP_PATH_MODULES.includes(m), `${m} app-path`);
    assert.ok(!POSTGRES_SERVICE_PATH_MODULES.includes(m), m);
  }
  for (const m of ["payments", "rbac"]) {
    assert.ok(POSTGRES_SERVICE_PATH_MODULES.includes(m),
      `${m} stays service-path behind the live pg-proof gate`);
    assert.match(POSTGRES_SERVICE_PATH_REASONS[m], /not routed/);
  }
});

test("roles on: tenant book/chapters main_app, catalogue/user/kill-switch main_service", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    assert.equal(pg.appPathModules.length, 18);
    assert.equal(pg.servicePathModules.length, 21);
    // Whole-store hydrate stayed on the service path.
    const hydrateBooks = state.statements.filter(
      (s) => /^SELECT .* FROM books\b/.test(s.sql));
    assert.ok(hydrateBooks.length >= 1, "books hydrate issued");
    for (const s of hydrateBooks) {
      assert.equal(s.role, "main_service", s.sql);
    }
    const before = state.statements.length;
    const books = pg.deps.booksDeps.service;
    const owner = { userId: BOOKS_OWNER, tenantId: BOOKS_TENANT };
    const reader = { userId: BOOKS_READER, tenantId: BOOKS_TENANT };
    await books.createBook({
      id: "tenant-book", tenantId: BOOKS_TENANT,
      title: "Tenant Book", author: "Author", status: "published",
      visibility: "tenant", priceMinor: 19900, currency: "BDT",
      chapters: [{ id: "ch1", title: "One", body: "preview body" }],
    }, owner);
    await books.addChapter("tenant-book",
      { id: "ch2", title: "Two", body: "paid body" }, owner);
    await books.updateBook("tenant-book", { title: "Tenant Book 2" },
      owner);
    // Public catalogue: tenantless, service path by design.
    await books.createBook({
      id: "public-book", tenantId: null, title: "Public Book",
      author: "Author", status: "published", visibility: "public",
      chapters: [{ id: "ch1", title: "One", body: "public body" }],
    }, { userId: BOOKS_OWNER }); // no actor tenant: truly tenantless
    // Paid gate + user-scoped rows: service path (deny-all for
    // main_app since books migration 0004).
    const ent = await books.grantEntitlement({
      userId: BOOKS_READER, bookId: "tenant-book",
      source: "purchase", sourceRef: "order-w30",
    }, { role: "system" });
    await books.revokeEntitlement(ent.id, { role: "admin" },
      { reason: "refund" });
    await books.updateProgress(
      { bookId: "tenant-book", chapterId: "ch1", positionChars: 4 },
      reader);
    await books.addBookmark(
      { bookId: "tenant-book", chapterId: "ch1", positionChars: 4 },
      reader);
    await books.saveToLibrary("tenant-book", reader);
    await books.setKillSwitch(true, { tenantId: BOOKS_TENANT });
    await books.setKillSwitch(false, { tenantId: BOOKS_TENANT });

    // Tenant book writes: every books/book_chapters write for the
    // tenant book ran under main_app + its tenant; the public
    // book's writes ran under main_service with no tenant context.
    const bookWrites = writes(state, before, "books");
    const tenantBookWrites = bookWrites.filter(
      (s) => s.params[0] === "tenant-book");
    const publicBookWrites = bookWrites.filter(
      (s) => s.params[0] === "public-book");
    assert.ok(tenantBookWrites.length >= 3,
      `tenant book writes: ${tenantBookWrites.length}`);
    for (const s of tenantBookWrites) {
      assert.equal(s.role, "main_app", s.sql);
      assert.equal(s.tenantId, BOOKS_TENANT, s.sql);
      assert.equal(s.params[1], BOOKS_TENANT, "tenant_id param");
    }
    assert.equal(publicBookWrites.length, 1);
    assert.equal(publicBookWrites[0].role, "main_service");
    assert.equal(publicBookWrites[0].params[1], null,
      "public catalogue tenant_id NULL");
    const chapterWrites = writes(state, before, "book_chapters");
    const tenantChapters = chapterWrites.filter(
      (s) => s.params[0] === "tenant-book");
    const publicChapters = chapterWrites.filter(
      (s) => s.params[0] === "public-book");
    assert.ok(tenantChapters.length >= 2, "tenant chapters written");
    for (const s of tenantChapters) {
      assert.equal(s.role, "main_app", s.sql);
      assert.equal(s.tenantId, BOOKS_TENANT, s.sql);
    }
    for (const s of publicChapters) {
      assert.equal(s.role, "main_service", s.sql);
    }
    // Entitlement/progress/bookmark/save/kill-switch: service.
    for (const table of ["book_entitlements", "book_progress",
        "book_bookmarks", "book_library_saves", "books_settings"]) {
      const rows = writes(state, before, table);
      assert.ok(rows.length >= 1, `${table} written`);
      for (const s of rows) {
        assert.equal(s.role, "main_service", `${table}: ${s.sql}`);
      }
    }
    assert.ok(!state.statements.slice(before).some(
      (s) => s.role === "main_app" &&
        /book_entitlements|book_progress|book_bookmarks|book_library_saves|books_settings/.test(s.sql)),
      "no user-table/kill-switch statement claimed the app path");
  } finally { await pg.close(); }
});

test("roles on: fees tenant records main_app, kill-switch history main_service", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    const hydrateFees = state.statements.filter(
      (s) => /^SELECT .* FROM fees_plans\b/.test(s.sql));
    assert.ok(hydrateFees.length >= 1, "fees hydrate issued");
    for (const s of hydrateFees) {
      assert.equal(s.role, "main_service", s.sql);
    }
    const before = state.statements.length;
    const fees = pg.deps.feesDeps.service;
    const T = "tenant-w30";
    const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
    const accountant = { accountId: "acc-1", tenantId: T,
      role: "accountant" };
    const plan = await fees.createFeePlan({
      tenantId: T, actor: admin, name: "Monthly", currency: "BDT",
      idempotencyKey: "plan-w30",
      items: [{ code: "tuition", label: "Tuition",
        amountMinor: 100000 }],
    });
    const inv = await fees.createInvoice({
      tenantId: T, actor: accountant, payerAccountId: "stu-1",
      feePlanId: plan.id, periodLabel: "2026-12",
      dueDate: "2026-12-31", idempotencyKey: "inv-w30",
    });
    await fees.issueInvoice(
      { tenantId: T, actor: accountant, invoiceId: inv.id });
    const col = await fees.recordCollection({
      tenantId: T, actor: accountant, invoiceId: inv.id,
      method: "cash", amountMinor: 100000, reference: "cash-w30",
      idempotencyKey: "col-w30",
    });
    await fees.verifyCollection(
      { tenantId: T, actor: admin, collectionId: col.id });
    await fees.setKillSwitch("collection", false,
      { by: "admin-1", reason: "incident" });
    await fees.setKillSwitch("collection", true, { by: "admin-1" });

    for (const table of ["fees_plans", "fees_invoices",
        "fees_collections", "fees_idempotency_keys",
        "fees_audit_log"]) {
      const rows = writes(state, before, table);
      assert.ok(rows.length >= 1, `${table} written`);
      for (const s of rows) {
        assert.equal(s.role, "main_app", `${table}: ${s.sql}`);
        assert.equal(s.tenantId, T, `${table}: ${s.sql}`);
      }
    }
    const kill = writes(state, before, "fees_kill_switch_history");
    assert.equal(kill.length, 2);
    for (const s of kill) {
      assert.equal(s.role, "main_service",
        "kill-switch history is deny-all for main_app");
    }
    const check = await pg.rolesCheck();
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.runtimeRoles.appPathModules.length, 18);
    assert.equal(check.runtimeRoles.servicePathModules.length, 21);
    assert.match(check.runtimeRoles.appPath,
      /21 modules still on the service path/);
  } finally { await pg.close(); }
});

test("roles off: books/fees on login path, readiness honest", async () => {
  const { pool, state } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: {}, now: () => new Date("2026-12-20T12:00:00Z"),
  });
  try {
    assert.deepEqual(pg.appPathModules, []);
    assert.equal(pg.servicePathModules.length, 39);
    await pg.deps.booksDeps.service.createBook({
      id: "tenant-book", tenantId: BOOKS_TENANT, title: "T",
      author: "A", visibility: "tenant",
      chapters: [{ id: "ch1", title: "One", body: "body" }],
    }, { userId: BOOKS_OWNER, tenantId: BOOKS_TENANT });
    assert.ok(!state.statements.some(
      (s) => s.sql.includes("SET LOCAL ROLE")),
      "roles off selects no role");
    const check = await pg.rolesCheck();
    assert.equal(check.ok, false);
    assert.deepEqual(check.runtimeRoles.appPathModules, []);
    assert.equal(check.runtimeRoles.servicePathModules.length, 39);
  } finally { await pg.close(); }
});

test("caller-injected books/fees not claimed as app-path routed", async () => {
  const { pool } = fakePool();
  const pg = await createPostgresWiring({
    pool, env: { DATABASE_RUNTIME_ROLES: "on" },
    deps: {
      booksDeps: { service: { caller: true } },
      feesDeps: { service: { caller: true } },
    },
  });
  try {
    assert.equal(pg.appPathModules.length, 16);
    assert.ok(!pg.appPathModules.includes("books"));
    assert.ok(!pg.appPathModules.includes("fees"));
    assert.equal(pg.servicePathModules.length, 23);
  } finally { await pg.close(); }
});
