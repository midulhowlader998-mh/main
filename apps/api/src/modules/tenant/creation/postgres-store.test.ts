import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCreationSeed } from "./service.ts";
import { PostgresTenantCreationStore } from "./postgres-store.ts";
import type { CreationUnit } from "./types.ts";

// Recording fake pool: proves SQL shape and the single-transaction
// boundary. No live PostgreSQL exists here; server application of
// migration 0006 stays honestly unproven.
class FakeDb {
  queries: Array<{ text: string; params?: unknown[] }> = [];
  transactions = 0;
  failOn: string | undefined;
  failError: unknown;
  rowsFor: (text: string) => any[] = () => [];

  async query(text: string, params?: unknown[]) {
    this.queries.push({ text, params });
    if (this.failOn && text.includes(this.failOn)) throw this.failError;
    return { rows: this.rowsFor(text), rowCount: 1 };
  }
  async transaction<T>(fn: (tx: FakeDb) => Promise<T>): Promise<T> {
    this.transactions++;
    return fn(this);
  }
}

function unit(): CreationUnit {
  const settings = {
    displayName: "আলো স্কুল", brandColor: "#14532d",
    locale: "bn" as const, timezone: "Asia/Dhaka",
  };
  return {
    tenant: {
      id: "t1", slug: "alo-school", kind: "school", status: "draft",
      suspendedFrom: undefined, settings, maxMembers: 100,
      createdByAccountId: "owner-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    ownerMembership: {
      id: "m1", tenantId: "t1", accountId: "owner-1", role: "owner",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    seed: buildCreationSeed(settings),
    record: {
      accountId: "owner-1", idempotencyKey: "key-123456789012",
      fingerprint: "a".repeat(64), status: "completed", tenantId: "t1",
      slug: "alo-school", failure: undefined,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    audit: {
      id: "a1", tenantId: "t1", accountId: "owner-1", slug: "alo-school",
      kind: "school", event: "tenant.created",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    quota: { maxOpenOwned: 5, maxLifetimeOwned: 20 },
  };
}

test("commitCreation: one transaction, advisory lock, quota, five writes", async () => {
  const db = new FakeDb();
  db.rowsFor = (text) =>
    text.includes("count(*)") ? [{ lifetime: 0, open: 0 }] : [];
  const store = new PostgresTenantCreationStore(db as never);
  await store.commitCreation(unit());
  assert.equal(db.transactions, 1);
  const texts = db.queries.map((q) => q.text);
  assert.match(texts[0]!, /pg_advisory_xact_lock/);
  assert.match(texts[1]!, /FROM tenant_creation_requests/);
  assert.match(texts[2]!, /created_by_account_id/);
  const inserts = texts.filter((t) => t.startsWith("INSERT INTO"));
  assert.deepEqual(inserts.map((t) => t.split(" ")[2]), [
    "tenant_tenants", "tenant_memberships", "tenant_settings",
    "tenant_creation_requests", "tenant_creation_audit_outbox",
  ]);
  // Every value is a bound parameter, never interpolated.
  for (const q of db.queries) assert.ok(Array.isArray(q.params));
});

test("quota exceeded inside transaction aborts before any insert", async () => {
  const db = new FakeDb();
  db.rowsFor = (text) => text.includes("count(*)")
    ? [{ lifetime: 5, open: 5 }] : [];
  const store = new PostgresTenantCreationStore(db as never);
  await assert.rejects(store.commitCreation(unit()),
    (err: any) => err.code === "QUOTA_EXCEEDED");
  assert.equal(
    db.queries.filter((q) => q.text.startsWith("INSERT")).length, 0);
});

test("unique violations map: slug taken, idempotency conflict", async () => {
  const slugDb = new FakeDb();
  slugDb.rowsFor = (text) => text.includes("count(*)")
    ? [{ lifetime: 0, open: 0 }] : [];
  slugDb.failOn = "INSERT INTO tenant_tenants";
  slugDb.failError = {
    code: "23505", constraint: "tenant_tenants_slug_key",
  };
  await assert.rejects(
    new PostgresTenantCreationStore(slugDb as never).commitCreation(unit()),
    (err: any) => err.code === "SUBDOMAIN_TAKEN");

  const keyDb = new FakeDb();
  keyDb.rowsFor = (text) => text.includes("count(*)")
    ? [{ lifetime: 0, open: 0 }] : [];
  keyDb.failOn = "INSERT INTO tenant_creation_requests";
  keyDb.failError = {
    cause: { code: "23505", constraint: "tenant_creation_requests_pkey" },
  };
  await assert.rejects(
    new PostgresTenantCreationStore(keyDb as never).commitCreation(unit()),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("findRecord / attempts / audit reads are account-scoped SQL", async () => {
  const db = new FakeDb();
  db.rowsFor = (text) => {
    if (text.includes("tenant_creation_requests")) {
      return [{
        account_id: "owner-1", idempotency_key: "key-123456789012",
        fingerprint: "a".repeat(64), status: "completed",
        tenant_id: "t1", slug: "alo-school", failure: null,
        created_at: new Date("2026-01-01T00:00:00.000Z"),
      }];
    }
    if (text.includes("count(*)")) return [{ n: 3 }];
    return [];
  };
  const store = new PostgresTenantCreationStore(db as never);
  const record = await store.findRecord("owner-1", "key-123456789012");
  assert.equal(record?.tenantId, "t1");
  assert.match(db.queries[0]!.text, /account_id = \$1 AND idempotency_key = \$2/);
  assert.equal(await store.countAttempts("owner-1", "create", 0), 3);
  const reserved = await store.reserveAttempt(
    "owner-1", "create", 10, 0, 1000);
  assert.equal(reserved, true);
  assert.match(db.queries.at(-3)!.text, /pg_advisory_xact_lock/);
  assert.match(db.queries.at(-1)!.text, /INSERT INTO tenant_creation_attempts/);
  assert.equal(await store.countCreationsByAccount("owner-1"), 3);
});

test("concurrent double-submit in PG commit replays via conflict signal", async () => {
  const db = new FakeDb();
  db.rowsFor = (text) => {
    if (text.includes("FROM tenant_creation_requests")) {
      return [{ account_id: "owner-1" }];
    }
    return [{ lifetime: 0, open: 0 }];
  };
  const store = new PostgresTenantCreationStore(db as never);
  await assert.rejects(store.commitCreation(unit()),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
  assert.equal(
    db.queries.filter((q) => q.text.startsWith("INSERT")).length, 0);
});
