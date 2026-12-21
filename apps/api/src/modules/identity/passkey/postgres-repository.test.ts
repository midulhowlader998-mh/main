import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
// The real packages/db adapter over a recording fake pool: statement
// sequence, transaction framing and DbError wrapping are genuine;
// only the server is scripted. No live PostgreSQL is claimed
// (design section 6).
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { IdentityError } from "../errors.ts";
import { InMemoryPasskeyRepository } from "./memory-repository.ts";
import { PostgresPasskeyRepository } from "./postgres-repository.ts";
import type { PasskeyCredential, WebAuthnChallenge } from "./types.ts";

type ScriptEntry = { match: string; rows?: any[]; error?: any };

function fakeRepo(script: ScriptEntry[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const queue = [...script];
  async function query(text: string, params: unknown[] = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim())) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  const repo = new PostgresPasskeyRepository(createPostgresAdapter({ pool }) as any);
  return { repo, calls, queue };
}

const pgError = (code: string, constraint: string) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = "2030-01-01T00:00:00.000Z";
const credential: PasskeyCredential = {
  id: "pk-1", accountId: "acct-1",
  credentialId: Buffer.alloc(32, 7).toString("base64url"),
  userHandle: Buffer.alloc(32, 3).toString("base64url"),
  publicKeyCose: Buffer.from([0xa5, 0x01, 0x02]).toString("base64url"),
  coseAlg: -7, signCount: 4, transports: ["internal"],
  aaguid: "00000000-0000-0000-0000-000000000000",
  backupEligible: true, backupState: true, label: "phone",
  createdAt: NOW, lastUsedAt: undefined, revokedAt: undefined,
  cloneSuspectedAt: undefined,
};
const credentialRow = {
  id: "pk-1", account_id: "acct-1", credential_id: credential.credentialId,
  user_handle: credential.userHandle,
  public_key_cose: Buffer.from(credential.publicKeyCose, "base64url"),
  cose_alg: -7, sign_count: "4", transports: ["internal"],
  aaguid: credential.aaguid, backup_eligible: true, backup_state: true,
  label: "phone", created_at: new Date(NOW), last_used_at: null,
  revoked_at: null, clone_suspected_at: null,
};
const challenge: WebAuthnChallenge = {
  id: "ch-1", challengeHash: "a".repeat(64), purpose: "registration",
  accountId: "acct-1", userHandle: credential.userHandle,
  createdAt: NOW, expiresAt: "2030-01-01T00:05:00.000Z", usedAt: undefined,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresPasskeyRepository(null as any), TypeError);
  assert.throws(() => new PostgresPasskeyRepository({} as any), TypeError);
});

test("insertChallenge: advisory lock + bounded cleanup + cap eviction + insert, one transaction", async () => {
  const { repo, calls } = fakeRepo([
    { match: "pg_advisory_xact_lock" },
    { match: "DELETE FROM identity_webauthn_challenges" },
    { match: "DELETE FROM identity_webauthn_challenges" },
    { match: "INSERT INTO identity_webauthn_challenges" },
  ]);
  await repo.insertChallenge(challenge, NOW);
  assert.deepEqual(calls.map((c) => c.sql.trim().split(" ")[0]),
    ["BEGIN", "SELECT", "DELETE", "DELETE", "INSERT", "COMMIT"]);
  // Advisory lock is the first statement in the transaction, before
  // either delete, so the stored-challenge cap is exact under
  // concurrency (collision-fix design 3.2).
  assert.ok(calls[1]!.sql.includes(
    "pg_advisory_xact_lock(hashtext('identity_webauthn_challenges'))"));
  assert.ok(calls[2]!.sql.includes("expires_at"));
  assert.ok(calls[2]!.sql.includes("LIMIT 100"));
  assert.ok(calls[3]!.sql.includes("ORDER BY created_at DESC, id DESC"));
  assert.ok(calls[3]!.sql.includes("OFFSET $1"));
  assert.equal(calls[3]!.params[0], 9999);
  // Only the hash is stored, never a raw challenge value.
  assert.equal(calls[4]!.params[1], "a".repeat(64));
});

test("consumeChallenge: one conditional UPDATE decides the winner", async () => {
  const row = {
    id: "ch-1", challenge_hash: "a".repeat(64), purpose: "registration",
    account_id: "acct-1", user_handle: credential.userHandle,
    created_at: new Date(NOW), expires_at: new Date(challenge.expiresAt),
    used_at: new Date(NOW),
  };
  const { repo, calls } = fakeRepo([
    { match: "UPDATE identity_webauthn_challenges", rows: [row] },
    { match: "UPDATE identity_webauthn_challenges", rows: [] },
  ]);
  const consumed = await repo.consumeChallenge("a".repeat(64), NOW);
  assert.equal(consumed?.accountId, "acct-1");
  assert.equal(consumed?.usedAt, NOW);
  assert.ok(calls[0]!.sql.includes("used_at IS NULL"));
  assert.ok(calls[0]!.sql.includes("expires_at > $2"));
  assert.ok(calls[0]!.sql.includes("RETURNING"));
  // Second spend of the same challenge gets nothing.
  assert.equal(await repo.consumeChallenge("a".repeat(64), NOW), null);
});

test("insertCredential: account-lock transaction, duplicate+cap+insert atomic", async () => {
  const { repo, calls } = fakeRepo([
    { match: "FOR UPDATE", rows: [{ id: "acct-1" }] },
    { match: "WHERE credential_id = $1", rows: [] },
    { match: "COUNT(*)", rows: [{ count: "0" }] },
    { match: "INSERT INTO identity_passkey_credentials" },
  ]);
  await repo.insertCredential(credential, 10);
  assert.deepEqual(calls.map((c) => c.sql.trim().split(" ")[0]),
    ["BEGIN", "SELECT", "SELECT", "SELECT", "INSERT", "COMMIT"]);
  // Account row lock is taken before duplicate check, cap and insert.
  assert.ok(calls[1]!.sql.includes(
    "SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE"));
  assert.equal(calls[1]!.params[0], "acct-1");
  assert.ok(!calls[4]!.sql.includes("ON CONFLICT"));
  // Public key travels as BYTEA bytes.
  assert.ok(Buffer.isBuffer(calls[4]!.params[4]));

  // Duplicate seen inside the transaction: same signal as memory.
  const dup = fakeRepo([
    { match: "FOR UPDATE", rows: [{ id: "acct-1" }] },
    { match: "WHERE credential_id = $1", rows: [{ id: "pk-9" }] },
  ]);
  await assert.rejects(dup.repo.insertCredential(credential, 10), (err: unknown) => {
    assert.ok(err instanceof IdentityError);
    assert.equal((err as IdentityError).code, "IDENTITY_DUPLICATE");
    return true;
  });

  // Cap reached inside the transaction: limit_reached, no insert.
  const capped = fakeRepo([
    { match: "FOR UPDATE", rows: [{ id: "acct-1" }] },
    { match: "WHERE credential_id = $1", rows: [] },
    { match: "COUNT(*)", rows: [{ count: "10" }] },
  ]);
  await assert.rejects(capped.repo.insertCredential(credential, 10), (err: unknown) => {
    assert.ok(err instanceof IdentityError);
    assert.equal((err as IdentityError).code, "VALIDATION_ERROR");
    assert.equal((err as IdentityError).details?.reason, "limit_reached");
    return true;
  });

  // Unique-index backstop (cross-account race) maps the same way.
  const raced = fakeRepo([
    { match: "FOR UPDATE", rows: [{ id: "acct-1" }] },
    { match: "WHERE credential_id = $1", rows: [] },
    { match: "COUNT(*)", rows: [{ count: "0" }] },
    { match: "INSERT INTO identity_passkey_credentials",
      error: pgError("23505", "identity_passkey_credentials_credential_unique_idx") },
  ]);
  await assert.rejects(raced.repo.insertCredential(credential, 10), (err: unknown) => {
    assert.ok(err instanceof IdentityError);
    assert.equal((err as IdentityError).code, "IDENTITY_DUPLICATE");
    return true;
  });

  // Missing account-lock row: ACCOUNT_NOT_FOUND, never a raw FK
  // violation (23503), and no further statement is attempted.
  const missing = fakeRepo([
    { match: "FOR UPDATE", rows: [] },
  ]);
  await assert.rejects(missing.repo.insertCredential(credential, 10),
    (err: unknown) => {
      assert.ok(err instanceof IdentityError);
      assert.equal((err as IdentityError).code, "ACCOUNT_NOT_FOUND");
      return true;
    });
  assert.deepEqual(missing.calls.map((c) => c.sql.trim().split(" ")[0]),
    ["BEGIN", "SELECT", "ROLLBACK"]);
  assert.equal(missing.queue.length, 0);
});

test("insertCredential: cap argument fails closed in both adapters", async () => {
  // A missing/NaN/fractional/<1 cap must never mean "no cap"
  // (collision-fix design 3.3).
  for (const badCap of [undefined, null, Number.NaN, 0, -1, 1.5,
    Number.POSITIVE_INFINITY, "10"]) {
    const pg = fakeRepo([]);
    await assert.rejects(
      pg.repo.insertCredential(credential, badCap as any), TypeError);
    // Rejected before any statement reaches the pool.
    assert.equal(pg.calls.length, 0);
    const memory = new InMemoryPasskeyRepository();
    await assert.rejects(
      memory.insertCredential(credential, badCap as any), TypeError);
    assert.equal(await memory.countLiveCredentials("acct-1"), 0);
  }
  // Boundary: cap of exactly 1 is valid in both adapters.
  const memory = new InMemoryPasskeyRepository();
  await memory.insertCredential(credential, 1);
  assert.equal(await memory.countLiveCredentials("acct-1"), 1);
});

test("reserveUserHandle: first candidate wins, later calls return stored", async () => {
  const { repo } = fakeRepo([
    { match: "INSERT INTO identity_passkey_user_handles",
      rows: [{ user_handle: "handle-a" }] },
    { match: "INSERT INTO identity_passkey_user_handles", rows: [] },
    { match: "SELECT user_handle FROM identity_passkey_user_handles",
      rows: [{ user_handle: "handle-a" }] },
  ]);
  assert.equal(await repo.reserveUserHandle("acct-1", "handle-a"), "handle-a");
  assert.equal(await repo.reserveUserHandle("acct-1", "handle-b"), "handle-a");
});

test("find/list/count/user-handle map rows to the port shape", async () => {
  const { repo } = fakeRepo([
    { match: "WHERE credential_id = $1", rows: [credentialRow] },
    { match: "ORDER BY created_at DESC", rows: [credentialRow] },
    { match: "FROM identity_passkey_user_handles", rows: [{ user_handle: credential.userHandle }] },
    { match: "COUNT(*)", rows: [{ count: "3" }] },
    { match: "WHERE credential_id = $1", rows: [] },
  ]);
  const found = await repo.findCredentialByCredentialId(credential.credentialId);
  assert.deepEqual(found, credential);
  assert.deepEqual(await repo.listCredentialsByAccount("acct-1"), [credential]);
  assert.equal(await repo.findUserHandleByAccount("acct-1"), credential.userHandle);
  assert.equal(await repo.countLiveCredentials("acct-1"), 3);
  assert.equal(await repo.findCredentialByCredentialId("missing"), null);
});

test("revokeCredential: conditional UPDATE, then already_revoked vs not_found", async () => {
  const { repo, calls } = fakeRepo([
    { match: "UPDATE identity_passkey_credentials", rows: [{ id: "pk-1" }] },
    { match: "UPDATE identity_passkey_credentials", rows: [] },
    { match: "SELECT revoked_at", rows: [{ revoked_at: new Date(NOW) }] },
    { match: "UPDATE identity_passkey_credentials", rows: [] },
    { match: "SELECT revoked_at", rows: [] },
  ]);
  assert.equal(await repo.revokeCredential("acct-1", "pk-1", NOW), "revoked");
  assert.ok(calls[0]!.sql.includes("account_id = $2"));
  assert.ok(calls[0]!.sql.includes("revoked_at IS NULL"));
  assert.equal(await repo.revokeCredential("acct-1", "pk-1", NOW), "already_revoked");
  assert.equal(await repo.revokeCredential("acct-2", "pk-1", NOW), "not_found");
});

test("recordAuthentication: counter-conditional UPDATE, RETURNING decides", async () => {
  const { repo, calls } = fakeRepo([
    { match: "UPDATE identity_passkey_credentials", rows: [{ id: "pk-1" }] },
    { match: "UPDATE identity_passkey_credentials", rows: [] },
  ]);
  assert.equal(await repo.recordAuthentication("pk-1", 5, NOW), true);
  assert.ok(calls[0]!.sql.includes("sign_count < $2"));
  assert.ok(calls[0]!.sql.includes("revoked_at IS NULL"));
  assert.equal(await repo.recordAuthentication("pk-1", 5, NOW), false);
});

test("markCloneSuspected stamps once, conditionally", async () => {
  const { repo, calls } = fakeRepo([
    { match: "clone_suspected_at = $2" },
  ]);
  await repo.markCloneSuspected("pk-1", NOW);
  assert.ok(calls[0]!.sql.includes("clone_suspected_at IS NULL"));
});

test("migration 0007: tables, checks, unique indexes and down pair", () => {
  const up = readFileSync(
    new URL("../migrations/0007_passkey.sql", import.meta.url), "utf8");
  const down = readFileSync(
    new URL("../migrations/0007_passkey.down.sql", import.meta.url), "utf8");
  assert.ok(up.includes("CREATE TABLE identity_passkey_credentials"));
  assert.ok(up.includes("CREATE TABLE identity_webauthn_challenges"));
  assert.ok(up.includes("cose_alg IN (-7, -8)"));
  assert.ok(up.includes("challenge_hash ~ '^[0-9a-f]{64}$'"));
  assert.ok(up.includes("identity_passkey_credentials_credential_unique_idx"));
  assert.ok(up.includes("identity_webauthn_challenges_hash_unique_idx"));
  assert.ok(up.trimStart().startsWith("--"));
  assert.ok(up.includes("BEGIN;") && up.includes("COMMIT;"));
  // No column could hold a private key or biometric data.
  assert.ok(!/private|biometric|fingerprint|face/i.test(
    up.replace(/--.*$/gm, "")));
  assert.ok(down.includes("DROP TABLE identity_webauthn_challenges"));
  assert.ok(down.includes("DROP TABLE identity_passkey_credentials"));
  assert.ok(up.includes("CREATE TABLE identity_passkey_user_handles"));
  assert.ok(down.includes("DROP TABLE identity_passkey_user_handles"));
});
