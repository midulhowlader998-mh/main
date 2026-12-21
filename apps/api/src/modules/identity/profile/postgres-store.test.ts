import assert from "node:assert/strict";
import test from "node:test";
import { ProfileError } from "./errors.ts";
import { PostgresProfileStore } from "./postgres-store.ts";
import type { ProfileUpdateUnit } from "./types.ts";

/** Recording fake pool: SQL shape and transaction boundary only. */
function fakeDb(handlers: Array<{
  match: string;
  rows?: unknown[];
  error?: unknown;
}> = []) {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  let transactions = 0;
  const db: any = {
    calls,
    get transactions() { return transactions; },
    async query(text: string, params: unknown[] = []) {
      calls.push({ text, params });
      const handler = handlers.find((h) => text.includes(h.match));
      if (handler?.error) throw handler.error;
      return { rows: handler?.rows ?? [], rowCount: handler?.rows?.length ?? 0 };
    },
    async transaction(fn: (tx: any) => Promise<unknown>) {
      transactions++;
      return fn(db);
    },
  };
  return db;
}

const accountRow = {
  account_id: "acc_1", handle: "midul_h", status: "active",
  verification_level: "contact", display_name: "Midul", bio: "bio",
  locale: "bn", bio_visibility: "public", locale_visibility: "private",
  avatar_visibility: "public", version: 1,
  updated_at: new Date("2026-12-21T00:00:00.000Z"), avatar_url: null,
};

function unit(): ProfileUpdateUnit {
  return {
    accountId: "acc_1",
    expectedVersion: 1,
    next: {
      accountId: "acc_1", displayName: "Midul H", bio: "bio", locale: "bn",
      bioVisibility: "public", localeVisibility: "private",
      avatarVisibility: "public", version: 2,
      updatedAt: "2026-12-21T01:00:00.000Z", legacyAvatarUrl: null,
    },
    changedFields: ["displayName"],
    nameChange: { id: "nc_1", at: "2026-12-21T01:00:00.000Z" },
    nameLimit: { max: 5, sinceMs: 0 },
    audit: {
      id: "au_1", accountId: "acc_1", actorAccountId: "acc_1",
      event: "profile.updated", changedFields: ["displayName"],
      versionBefore: 1, versionAfter: 2,
      createdAt: "2026-12-21T01:00:00.000Z",
    },
  };
}

test("findByHandle maps the snapshot and name history", async () => {
  const db = fakeDb([
    { match: "WHERE a.handle", rows: [accountRow] },
    { match: "identity_profile_name_changes", rows: [{ changed_at: new Date("2026-12-01T00:00:00.000Z") }] },
  ]);
  const store = new PostgresProfileStore(db);
  const snapshot = await store.findByHandle("midul_h");
  assert.equal(snapshot?.profile?.version, 1);
  assert.equal(snapshot?.profile?.localeVisibility, "private");
  assert.deepEqual(snapshot?.nameChangeAts, ["2026-12-01T00:00:00.000Z"]);
});

test("commitUpdate: one transaction, locks, version, limit, audit", async () => {
  const db = fakeDb([
    { match: "FROM identity_accounts WHERE id", rows: [{ id: "acc_1", handle: "midul_h", status: "active", verification_level: "contact" }] },
    { match: "SELECT version FROM identity_profiles", rows: [{ version: 1 }] },
    { match: "count(*)::int AS n FROM identity_profile_name_changes", rows: [{ n: 0 }] },
    { match: "WHERE a.id = $1", rows: [{ ...accountRow, display_name: "Midul H", version: 2 }] },
  ]);
  const store = new PostgresProfileStore(db);
  const snapshot = await store.commitUpdate(unit());
  assert.equal(snapshot.profile?.displayName, "Midul H");
  assert.equal(db.transactions, 1);
  const sql = db.calls.map((c: any) => c.text).join("\n");
  assert.ok(sql.includes("pg_advisory_xact_lock"));
  assert.ok(sql.includes("FOR UPDATE"));
  assert.ok(sql.includes("INSERT INTO identity_profiles"));
  assert.ok(sql.includes("INSERT INTO identity_profile_name_changes"));
  assert.ok(sql.includes("INSERT INTO identity_profile_audit_outbox"));
  // The upsert never rewrites the legacy avatar column.
  const upsert = db.calls.find((c: any) => c.text.includes("ON CONFLICT"));
  assert.ok(!upsert.text.includes("avatar_url = EXCLUDED"));
});

test("commitUpdate: stale version and closed account refuse in-transaction", async () => {
  const stale = fakeDb([
    { match: "FROM identity_accounts WHERE id", rows: [{ id: "acc_1", status: "active" }] },
    { match: "SELECT version FROM identity_profiles", rows: [{ version: 7 }] },
  ]);
  await assert.rejects(
    new PostgresProfileStore(stale).commitUpdate(unit()),
    (error: unknown) => (error as ProfileError).code === "PROFILE_VERSION_CONFLICT");
  assert.ok(!stale.calls.some((c: any) => c.text.includes("INSERT INTO identity_profiles")));

  const closed = fakeDb([
    { match: "FROM identity_accounts WHERE id", rows: [{ id: "acc_1", status: "closed" }] },
  ]);
  await assert.rejects(
    new PostgresProfileStore(closed).commitUpdate(unit()),
    (error: unknown) => (error as ProfileError).code === "ACCOUNT_CLOSED");
});

test("reserveAttempt counts and records under the advisory lock", async () => {
  const full = fakeDb([
    { match: "identity_profile_update_attempts", rows: [{ n: 3 }] },
  ]);
  assert.equal(
    await new PostgresProfileStore(full).reserveAttempt("acc_1", 3, 0, 1),
    false);
  assert.ok(!full.calls.some((c: any) => c.text.startsWith("INSERT")));
  const open = fakeDb([
    { match: "count(*)::int AS n FROM identity_profile_update_attempts", rows: [{ n: 1 }] },
  ]);
  assert.equal(
    await new PostgresProfileStore(open).reserveAttempt("acc_1", 3, 0, 1),
    true);
  assert.ok(open.calls.some((c: any) =>
    c.text.includes("INSERT INTO identity_profile_update_attempts")));
});

test("constraint violations map to PROFILE_FAILED, never raw DB errors", async () => {
  const db = fakeDb([
    { match: "FROM identity_accounts WHERE id", rows: [{ id: "acc_1", status: "active" }] },
    { match: "SELECT version FROM identity_profiles", rows: [{ version: 1 }] },
    { match: "count(*)::int AS n FROM identity_profile_name_changes", rows: [{ n: 0 }] },
    {
      match: "INSERT INTO identity_profiles",
      error: Object.assign(new Error("duplicate key secret detail"), { code: "23505" }),
    },
  ]);
  await assert.rejects(
    new PostgresProfileStore(db).commitUpdate(unit()),
    (error: unknown) => {
      assert.equal((error as ProfileError).code, "PROFILE_FAILED");
      assert.ok(!(error as Error).message.includes("secret detail"));
      return true;
    });
});
