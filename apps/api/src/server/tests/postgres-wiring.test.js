/**
 * Wave 17 Dev1: PostgreSQL persistence wiring, proven against a
 * recording fake pool (no live PostgreSQL in this workspace — the
 * fake is a test double, not persistence, and these tests claim
 * nothing about a real server beyond statement shapes).
 *
 * What must stay true:
 *  - no DATABASE_URL -> in-memory path unchanged, no database check;
 *  - DATABASE_URL set -> identity/tenant on PG repositories, 26
 *    modules snapshot-hydrated (SELECT-only at boot), 11
 *    tenant-scoped modules merged-hydrated + write-through
 *    (Wave 19), none left purely in-memory;
 *  - readiness stays honestly 503 "postgres-partial" with a live
 *    database check that turns red when the DB dies after boot;
 *  - unreachable/unmigrated DB aborts boot, never falls back;
 *  - caller-injected services win over hydration;
 *  - app.close() ends the pool.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  createPostgresWiring,
  POSTGRES_DURABLE_MODULES, POSTGRES_SNAPSHOT_MODULES,
  POSTGRES_TENANT_MODULES, POSTGRES_IN_MEMORY_MODULES,
  POSTGRES_WRITE_THROUGH_MODULES,
} from "../postgres-wiring.js";
import { PostgresIdentityRepository } from "../../modules/identity/postgres-repository.ts";
import { PostgresTenantRepository } from "../../modules/tenant/postgres-repository.ts";
import { CoursesService } from "../../modules/courses/index.js";

/** Every module createWiredApp mounts (mirrors wiring.test.js). */
const WIRED_MODULES = [
  "admission", "ads", "ai", "analytics", "attendance", "audit",
  "automation", "billing", "booking", "books", "chat",
  "community", "courses", "creator", "developer", "domains", "earning",
  "exam", "fees", "files", "freelance", "identity", "institution",
  "jobs", "language", "learning", "miniapps",
  "notifications", "payments", "portfolio", "rbac", "reputation",
  "search", "shop", "site-builder", "sso", "support", "tenant", "wallet",
];

/**
 * Recording pg-compatible fake. Empty tables: SELECTs return no
 * rows, except aggregates (real PostgreSQL always returns one row
 * for max()/count()) and SELECT 1. Writes report rowCount 1.
 */
function fakePool({ failOn = null, tenantRows = [], rateTable = true,
  ratePrivileges = true } = {}) {
  const state = { statements: [], ended: false, failHealth: false,
    rateHits: new Map() };
  async function query(text, params = []) {
    state.statements.push(text);
    const sql = text.trim();
    if (failOn && sql.includes(failOn)) {
      const err = new Error(`relation does not exist (simulated: ${failOn})`);
      err.code = "42P01";
      throw err;
    }
    if (sql === "SELECT 1 AS ok") {
      if (state.failHealth) {
        const err = new Error("connection terminated (simulated)");
        err.code = "57P01";
        throw err;
      }
      return { rows: [{ ok: 1 }], rowCount: 1 };
    }
    // Wave 22 rate-limit auto-wire probe + shared-store hits.
    if (sql.includes("to_regclass")) {
      return { rows: [{ reg: rateTable ? "rate_limit_buckets" : null }],
        rowCount: 1 };
    }
    if (sql.includes("has_table_privilege")) {
      return { rows: [{ can_select: ratePrivileges,
        can_insert: ratePrivileges, can_update: ratePrivileges }],
        rowCount: 1 };
    }
    if (sql.includes("INSERT INTO rate_limit_buckets")) {
      const key = `${params[0]}|${params[1]}`;
      const count = Math.min((state.rateHits.get(key) ?? 0) + (params[4] ?? 1), params[3]);
      state.rateHits.set(key, count);
      return { rows: [{ hit_count: count }], rowCount: 1 };
    }
    if (sql.includes("FROM tenant_tenants")) {
      return { rows: tenantRows, rowCount: tenantRows.length };
    }
    if (/AS seq\b/.test(sql)) return { rows: [{ seq: 0 }], rowCount: 1 };
    if (/count\(\*\)/i.test(sql)) return { rows: [{ n: 0, count: 0 }], rowCount: 1 };
    if (/^(INSERT|UPDATE|DELETE)\b/i.test(sql)) return { rows: [{}], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }
  const pool = {
    query,
    async connect() { return { query, release: () => {} }; },
    async end() { state.ended = true; },
  };
  return { pool, state };
}

async function withPgApp(options, fn) {
  const { pool, state } = fakePool(options?.fake);
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    database: { pool }, ...(options?.app ?? {}),
  });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`, state);
  } finally {
    await app.close();
  }
}

test("classification partitions every wired module exactly once", () => {
  const all = [
    ...POSTGRES_DURABLE_MODULES,
    ...POSTGRES_SNAPSHOT_MODULES,
    ...POSTGRES_TENANT_MODULES,
    ...POSTGRES_IN_MEMORY_MODULES,
  ];
  assert.equal(POSTGRES_DURABLE_MODULES.length, 2);
  assert.equal(POSTGRES_SNAPSHOT_MODULES.length, 26);
  assert.equal(POSTGRES_TENANT_MODULES.length, 11);
  assert.equal(POSTGRES_IN_MEMORY_MODULES.length, 0);
  // Write-through = Wave 18 money/content (8) + Wave 19 remaining
  // snapshot (18) + Wave 19 tenant (11) = all 37 hydrated modules.
  assert.equal(POSTGRES_WRITE_THROUGH_MODULES.length, 37);
  for (const m of POSTGRES_TENANT_MODULES) {
    assert.ok(POSTGRES_WRITE_THROUGH_MODULES.includes(m), m);
  }
  assert.deepEqual([...all].sort(), WIRED_MODULES);
  assert.equal(new Set(all).size, all.length, "no module in two classes");
});

test("no DATABASE_URL: wiring is null and the app stays in-memory", async () => {
  assert.equal(await createPostgresWiring({ env: {} }), null);
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false, database: { env: {} },
  });
  const { port } = await app.start(0);
  try {
    assert.equal(app.persistence, "in-memory");
    assert.equal(app.database, null);
    const ready = await fetch(`http://127.0.0.1:${port}/health/ready`);
    const { data } = await ready.json();
    assert.equal(data.checks.database, undefined, "no database check claimed");
    // SEC-19: public shape is ok-flags only.
    assert.deepEqual(data.checks.persistence, { ok: false });
  } finally {
    await app.close();
  }
});

test("DATABASE_URL mode: PG repos, snapshot hydrate is SELECT-only, readiness honest 503", async () => {
  await withPgApp({}, async (app, base, state) => {
    assert.equal(app.persistence, "postgres-partial");
    assert.ok(app.services.identity.repo instanceof PostgresIdentityRepository);
    assert.ok(app.services.tenant.repo instanceof PostgresTenantRepository);
    assert.deepEqual(app.database.durable, ["identity", "tenant"]);
    assert.deepEqual(app.database.snapshotHydrated,
      [...POSTGRES_SNAPSHOT_MODULES, ...POSTGRES_TENANT_MODULES].sort());
    assert.deepEqual(app.database.writeThrough,
      [...POSTGRES_WRITE_THROUGH_MODULES]);
    assert.deepEqual(app.database.inMemory, []);
    assert.deepEqual(app.database.callerInjected, []);
    // SSO claims provider survives hydration (userinfo must not
    // silently lose claims in database mode).
    assert.equal(typeof app.services.sso.userProfileProvider, "function");

    // Boot hydration reads; it must never write.
    const writes = state.statements.filter((s) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(s));
    assert.deepEqual(writes, [], "hydrate issued writes at boot");
    const selects = state.statements.filter((s) => /^\s*SELECT\b/i.test(s));
    assert.ok(selects.length > 100, `expected snapshot SELECTs, got ${selects.length}`);

    const ready = await fetch(`${base}/health/ready`);
    assert.equal(ready.status, 503, "partial persistence must not claim readiness");
    const { data } = await ready.json();
    assert.equal(data.ready, false);
    // SEC-19: public readiness is ok-flags only; the durable /
    // snapshot / in-memory split asserted above via app.database is
    // ops detail over HTTP, not public.
    assert.deepEqual(data.checks.database, { ok: true });
    assert.deepEqual(data.checks.persistence, { ok: false });
  });
});

test("register writes through SQL in database mode (identity is durable)", async () => {
  await withPgApp({}, async (app, base, state) => {
    const before = state.statements.length;
    const res = await fetch(`${base}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "pg_user@example.com", handle: "pg_user",
        displayName: "PG User", password: "correct horse battery staple",
        dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
      }),
    });
    assert.equal(res.status, 202, JSON.stringify(await res.clone().json()));
    const issued = state.statements.slice(before);
    assert.ok(
      issued.some((s) => /INSERT INTO identity_accounts\b/.test(s)),
      `register must INSERT the account, issued: ${issued.join(" | ")}`);
  });
});

test("database check is live: DB dying after boot turns readiness red", async () => {
  await withPgApp({}, async (app, base, state) => {
    const okRes = await fetch(`${base}/health/ready`);
    assert.equal((await okRes.json()).data.checks.database.ok, true);
    state.failHealth = true;
    const deadRes = await fetch(`${base}/health/ready`);
    assert.equal(deadRes.status, 503);
    const { data } = await deadRes.json();
    assert.equal(data.checks.database.ok, false, "boot-time ok must not be cached");
    // SEC-19: error code/message are ops detail, never public.
    assert.deepEqual(data.checks.database, { ok: false });
  });
});

test("unreachable DB aborts boot and ends the pool; no in-memory fallback", async () => {
  const { pool, state } = fakePool();
  state.failHealth = true;
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, rateLimit: false, database: { pool } }),
    /not reachable.*Refusing to fall back/s);
  assert.equal(state.ended, true, "pool ended on aborted boot");
});

test("unmigrated module aborts boot naming the module", async () => {
  const { pool, state } = fakePool({ failOn: "courses_" });
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, rateLimit: false, database: { pool } }),
    /hydrating "courses" failed.*migrations applied/s);
  assert.equal(state.ended, true);
});

test("invalid DATABASE_URL aborts boot without leaking the password", async () => {
  await assert.rejects(
    createWiredApp({
      loadModuleCode: false, rateLimit: false,
      database: { env: { DATABASE_URL: "postgres://main:s3cr3t-pw@db.example.com:5432/main",
        DATABASE_SSL_MODE: "disable" } },
    }),
    (err) => {
      assert.ok(!String(err.message).includes("s3cr3t-pw"), "password in error");
      return true;
    });
});

test("caller-injected service wins over hydration and is reported as such", async () => {
  const courses = new CoursesService();
  await withPgApp(
    { app: { coursesDeps: { service: courses } } },
    async (app) => {
      assert.equal(app.services.courses, courses);
      assert.deepEqual(app.database.callerInjected, ["courses"]);
      assert.ok(!app.database.snapshotHydrated.includes("courses"));
      assert.equal(app.database.snapshotHydrated.length, 36);
    });
});

test("app.close() ends the pool", async () => {
  const { pool, state } = fakePool();
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false, database: { pool },
  });
  await app.start(0);
  await app.close();
  assert.equal(state.ended, true);
});

test("tenant modules: tenants enumerated, mutation writes SQL (Wave 19)", async () => {
  const { pool, state } = fakePool({ tenantRows: [{ id: "tenant-1" }] });
  const pg = await createPostgresWiring({ pool, deps: {} });
  try {
    assert.ok(state.statements.some((sql) => sql.includes("FROM tenant_tenants")),
      "boot enumerates tenants for merged hydrate");
    for (const key of ["walletDeps", "billingDeps", "learningDeps", "chatDeps",
      "supportDeps", "notificationsDeps", "institutionDeps", "examDeps",
      "filesDeps", "auditDeps", "languageDeps"]) {
      assert.ok(pg.deps[key]?.service?.__writeThrough, `${key} not wrapped`);
    }
    const before = state.statements.length;
    const { ticket } = await pg.deps.supportDeps.service.createTicket(
      "tenant-1", { id: "user-1", role: "requester" },
      { subject: "Cannot log in", body: "Login page loops" });
    assert.ok(ticket.id);
    const writes = state.statements.slice(before)
      .filter((sql) => /^(INSERT|UPDATE|DELETE)\b/i.test(sql.trim()));
    assert.ok(writes.some((sql) => /INSERT INTO support_/i.test(sql)),
      `expected support INSERT, got: ${writes.join(" | ")}`);
  } finally {
    await pg.adapter.close().catch(() => {});
  }
});

// ---- Wave 22: rate-limit shared store auto-wire ----

test("database mode auto-wires shared rate-limit store; hits count in DB", async () => {
  const { pool, state } = fakePool();
  const app = await createWiredApp({
    loadModuleCode: false, database: { pool },
    rateLimit: { max: 2, windowMs: 60_000 },
  });
  const { port } = await app.start(0);
  try {
    assert.equal(app.limiter.shared, true);
    assert.equal(app.database.rateLimitShared, true);
    assert.ok(state.statements.some((sql) => sql.includes("to_regclass")),
      "boot probes the platform table");
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/`)).status, 200);
    // Third hit trips the shared global limit of 2.
    const third = await fetch(`${base}/`);
    assert.equal(third.status, 429);
    assert.equal((await third.json()).error.code, "RATE_LIMITED");
    const hits = state.statements
      .filter((sql) => sql.includes("INSERT INTO rate_limit_buckets"));
    // Steps 141-145: each allowed request also counts once in
    // the category layer (same shared store, steps141: namespace);
    // the denied third request trips the global bucket first.
    assert.equal(hits.length, 5, "every bucket hit is a DB upsert");
  } finally {
    await app.close();
  }
});

test("missing platform migration aborts boot; no per-process fallback", async () => {
  const { pool, state } = fakePool({ rateTable: false });
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, database: { pool } }),
    /rate_limit_buckets table is missing[\s\S]*platform/);
  assert.equal(state.ended, true, "pool closed on boot abort");
});

test("missing rate-limit privileges abort boot naming the grant", async () => {
  const { pool, state } = fakePool({ ratePrivileges: false });
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, database: { pool } }),
    /lacks SELECT\/INSERT\/UPDATE on rate_limit_buckets/);
  assert.equal(state.ended, true);
});

test("caller store wins; rateLimit:false never probes", async () => {
  const counts = new Map();
  const store = {
    async hit(key, { max, windowMs, now }) {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { allowed: count <= max, remaining: Math.max(0, max - count),
        resetAt: now + windowMs, retryAfterMs: count <= max ? 0 : windowMs };
    },
  };
  const a = fakePool();
  const appA = await createWiredApp({
    loadModuleCode: false, database: { pool: a.pool },
    rateLimit: { store },
  });
  try {
    assert.equal(appA.limiter.shared, true);
    // Wave 23 boot assessment probes schema_migrations; the RATE
    // table probe specifically must not run for a caller store.
    assert.ok(!a.state.statements.some((sql) =>
      sql.includes("has_table_privilege")),
      "caller store: no rate-limit platform probe");
  } finally { await appA.close(); }

  const b = fakePool({ rateTable: false });
  const appB = await createWiredApp({
    loadModuleCode: false, database: { pool: b.pool }, rateLimit: false,
  });
  try {
    assert.equal(appB.limiter.shared, false);
    assert.equal(appB.database.rateLimitShared, false);
    assert.ok(!b.state.statements.some((sql) =>
      sql.includes("has_table_privilege")),
      "disabled: no rate-limit probe, missing table is not an error");
  } finally { await appB.close(); }
});
