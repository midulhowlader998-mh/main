import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PostgresSubdomainStore } from "../postgres-store.js";

/** Recording fake pool: proves SQL shape + transaction boundaries. */
function fakeDb(handler) {
  const calls = [];
  const query = async (sql, params) => {
    calls.push({ sql: sql.replace(/\s+/g, " ").trim(), params });
    return handler(sql, params, calls);
  };
  return {
    calls,
    query,
    transaction: async (fn) => {
      calls.push({ sql: "BEGIN", params: [] });
      try {
        const out = await fn({ query });
        calls.push({ sql: "COMMIT", params: [] });
        return out;
      } catch (err) {
        calls.push({ sql: "ROLLBACK", params: [] });
        throw err;
      }
    },
  };
}

const slugRow = (over = {}) => ({
  slug: "alpha-school", tenant_id: "tenant-a", status: "active",
  claimed_at: "2026-12-21T00:00:00Z", released_at: null,
  reuse_ban_until: null, ...over,
});
const AT = "2026-12-21T00:00:00.000Z";

test("rename: one transaction, ordered locks, tombstone+activate+audit", async () => {
  const db = fakeDb((sql, params) => {
    if (sql.includes("FOR UPDATE")) {
      return { rows: [slugRow()] };
    }
    if (sql.includes("INSERT INTO domains_slugs")) {
      return { rows: [slugRow({ slug: params[0] })] };
    }
    return { rows: [] };
  });
  const store = new PostgresSubdomainStore(db);
  const out = await store.rename({
    tenantId: "tenant-a", oldSlug: "alpha-school",
    newSlug: "alpha-college", actorAccountId: "owner-a", at: AT,
    reuseBanUntil: "2027-12-21T00:00:00.000Z",
  });
  assert.equal(out.record.slug, "alpha-college");
  assert.equal(out.previousSlug, "alpha-school");
  const sqls = db.calls.map((c) => c.sql);
  assert.equal(sqls[0], "BEGIN");
  assert.equal(sqls[sqls.length - 1], "COMMIT");
  const lock = db.calls.find((c) => c.sql.includes("FOR UPDATE"));
  assert.deepEqual(lock.params[0], ["alpha-college", "alpha-school"]);
  assert.ok(sqls.some((s) => s.includes("SET status = 'released'")));
  assert.ok(sqls.some((s) => s.includes("INSERT INTO domains_audit_log")));
});

test("rename to a taken name rolls back, old address untouched", async () => {
  const db = fakeDb((sql) => {
    if (sql.includes("FOR UPDATE")) {
      return { rows: [slugRow(),
        slugRow({ slug: "beta-school", tenant_id: "tenant-b" })] };
    }
    return { rows: [] };
  });
  const store = new PostgresSubdomainStore(db);
  await assert.rejects(store.rename({
    tenantId: "tenant-a", oldSlug: "alpha-school", newSlug: "beta-school",
    actorAccountId: "owner-a", at: AT,
    reuseBanUntil: "2027-12-21T00:00:00.000Z",
  }), (err) => err.code === "SLUG_TAKEN");
  const sqls = db.calls.map((c) => c.sql);
  assert.equal(sqls[sqls.length - 1], "ROLLBACK");
  assert.ok(!sqls.some((s) => s.includes("UPDATE domains_slugs")));
});

test("claim maps unique violations to honest codes", async () => {
  const db = fakeDb((sql) => {
    if (sql.includes("INSERT INTO domains_slugs")) {
      const err = new Error("duplicate");
      err.code = "23505";
      err.constraint = "domains_slugs_pkey";
      throw err;
    }
    return { rows: [] };
  });
  const store = new PostgresSubdomainStore(db);
  await assert.rejects(store.claim({
    slug: "race-school", tenantId: "tenant-a",
    actorAccountId: "owner-a", at: AT,
  }), (err) => err.code === "SLUG_TAKEN");
});

test("reserveAttempt: advisory lock, count before insert, limit holds", async () => {
  let count = 2;
  const db = fakeDb((sql) => {
    if (sql.includes("count(*)")) {
      return { rows: [{ n: count, oldest: AT }] };
    }
    if (sql.includes("INSERT INTO domains_subdomain_attempts")) count += 1;
    return { rows: [] };
  });
  const store = new PostgresSubdomainStore(db);
  const args = { actorAccountId: "owner-a", tenantId: "tenant-a",
    kind: "check", at: AT, windowMs: 3_600_000, limit: 3 };
  const first = await store.reserveAttempt(args);
  assert.equal(first.allowed, true);
  const second = await store.reserveAttempt(args);
  assert.equal(second.allowed, false);
  assert.ok(second.retryAfterMs > 0);
  assert.ok(db.calls.some((c) =>
    c.sql.includes("pg_advisory_xact_lock")));
});

test("idempotency request round-trip and conflict mapping", async () => {
  const record = {
    actorAccountId: "owner-a", tenantId: "tenant-a",
    idempotencyKey: "key-abcdefghijklmnop", kind: "claim",
    fingerprint: "a".repeat(64), status: "succeeded",
    result: { slug: "alpha-school" }, createdAt: AT,
  };
  const db = fakeDb((sql) => {
    if (sql.includes("SELECT actor_account_id")) {
      return { rows: [{
        actor_account_id: "owner-a", tenant_id: "tenant-a",
        idempotency_key: record.idempotencyKey, kind: "claim",
        fingerprint: record.fingerprint, status: "succeeded",
        result: record.result, created_at: AT,
      }] };
    }
    if (sql.includes("INSERT INTO domains_subdomain_requests")) {
      const err = new Error("duplicate");
      err.code = "23505";
      err.constraint =
        "domains_subdomain_requests_actor_tenant_key_unique";
      throw err;
    }
    return { rows: [] };
  });
  const store = new PostgresSubdomainStore(db);
  const got = await store.getRequest(record);
  assert.equal(got.result.slug, "alpha-school");
  await assert.rejects(store.putRequest(record),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("migration 0003: tables, unique key, RLS, down reverses", () => {
  const dir = new URL("../../migrations/", import.meta.url);
  const up = readFileSync(
    new URL("0003_subdomain_requests_attempts.sql", dir), "utf8");
  const down = readFileSync(
    new URL("0003_subdomain_requests_attempts.down.sql", dir), "utf8");
  for (const needle of [
    "CREATE TABLE domains_subdomain_requests",
    "CREATE TABLE domains_subdomain_attempts",
    "UNIQUE (actor_account_id, tenant_id, idempotency_key)",
    "idempotency_key ~ '^[A-Za-z0-9_-]{16,128}$'",
    "fingerprint ~ '^[0-9a-f]{64}$'",
    "ENABLE ROW LEVEL SECURITY",
    "FORCE ROW LEVEL SECURITY",
    "NULLIF(current_setting('app.tenant_id', true), '')",
  ]) {
    assert.ok(up.includes(needle), needle);
  }
  assert.equal((up.match(/CREATE POLICY/g) ?? []).length, 2);
  assert.ok(down.indexOf("DROP TABLE domains_subdomain_attempts") <
    down.indexOf("DROP TABLE domains_subdomain_requests"));
  assert.ok(!/DROP TABLE domains_slugs|ALTER TABLE domains_slugs/.test(down));
  // Up is transactional and touches no earlier table definition.
  assert.ok(up.trimStart().startsWith("--"));
  assert.ok(up.includes("BEGIN;") && up.includes("COMMIT;"));
  assert.ok(!up.includes("ALTER TABLE domains_slugs"));
});
