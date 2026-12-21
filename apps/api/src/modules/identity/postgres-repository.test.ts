import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// The real packages/db adapter over a recording fake pool: statement
// sequence, transaction framing and DbError wrapping are the genuine
// article; only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../packages/db/src/index.js";
import { PostgresIdentityRepository } from "./postgres-repository.ts";
import { IdentityError } from "./errors.ts";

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
  const repo = new PostgresIdentityRepository(createPostgresAdapter({ pool }) as any);
  return { repo, calls, queue };
}

const pgError = (code: string, constraint: string) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = "2026-12-20T00:00:00.000Z";
const accountRow = {
  id: "acc_1", email: "midul@example.com", phone: null, handle: "midul",
  password_hash: "scrypt$16384$8$1$c2FsdA==$aGFzaA==",
  status: "pending_verification", email_verified: false,
  verification_level: "none", date_of_birth: "2000-01-02",
  terms_version: "v1", failed_login_attempts: 0, locked_until: null,
  lockout_level: 0, last_failed_login_at: null,
  created_at: new Date(NOW), updated_at: new Date(NOW), closed_at: null,
};
const account = {
  id: "acc_1", email: "midul@example.com", phone: undefined, handle: "midul",
  passwordHash: accountRow.password_hash, status: "pending_verification" as const,
  emailVerified: false, verificationLevel: "none" as const,
  dateOfBirth: "2000-01-02", termsVersion: "v1", failedLoginAttempts: 0,
  lockedUntil: undefined, lockoutLevel: 0, lastFailedLoginAt: undefined,
  createdAt: NOW, updatedAt: NOW, closedAt: undefined,
};
const bundle = {
  account,
  profile: {
    accountId: "acc_1", displayName: "Midul", bio: "", locale: "bn" as const,
    avatarUrl: null, updatedAt: NOW,
  },
  contacts: [
    { id: "con_1", accountId: "acc_1", kind: "email" as const,
      value: "midul@example.com", verified: false, createdAt: NOW,
      claimExpiresAt: "2027-01-19T00:00:00.000Z", claimInvalidatedAt: undefined },
    { id: "con_2", accountId: "acc_1", kind: "phone" as const,
      value: "+8801700000000", verified: false, createdAt: NOW,
      claimExpiresAt: "2027-01-19T00:00:00.000Z", claimInvalidatedAt: undefined },
  ],
  emailVerification: {
    id: "ver_1", accountId: "acc_1", email: "midul@example.com",
    tokenHash: "a".repeat(64), state: "candidate" as const, createdAt: NOW,
    expiresAt: "2026-12-21T00:00:00.000Z", usedAt: undefined, supersededAt: undefined,
  },
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresIdentityRepository(null as any), TypeError);
  assert.throws(() => new PostgresIdentityRepository({} as any), TypeError);
});

test("insertRegistration: one transaction, locks, checks in order, all rows", async () => {
  const { repo, calls, queue } = fakeRepo([
    { match: "pg_advisory_xact_lock" }, // email lock
    { match: "pg_advisory_xact_lock" }, // phone lock
    { match: "FROM identity_accounts WHERE email" },
    { match: "FROM identity_contacts WHERE kind" },
    { match: "FROM identity_contacts WHERE kind" },
    { match: "FROM identity_accounts WHERE handle" },
    { match: "INSERT INTO identity_accounts" },
    { match: "INSERT INTO identity_profiles" },
    { match: "INSERT INTO identity_contacts" },
    { match: "INSERT INTO identity_contacts" },
    { match: "INSERT INTO identity_email_verifications" },
  ]);
  await repo.insertRegistration(bundle as any);
  assert.equal(queue.length, 0);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1)!.sql, "COMMIT");
  const verificationInsert = calls.find((c) =>
    c.sql.includes("INSERT INTO identity_email_verifications"))!;
  assert.ok(verificationInsert.params.includes("a".repeat(64)));
  assert.ok(!JSON.stringify(calls).includes("plaintext"));
});

test("insertRegistration: duplicate email rolls back, nothing inserted", async () => {
  const { repo, calls } = fakeRepo([
    { match: "pg_advisory_xact_lock" },
    { match: "pg_advisory_xact_lock" },
    { match: "FROM identity_accounts WHERE email", rows: [{ id: "acc_old" }] },
  ]);
  await assert.rejects(repo.insertRegistration(bundle as any),
    (err: any) => err instanceof IdentityError && err.code === "IDENTITY_DUPLICATE");
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO")));
});

test("insertRegistration: verified-contact duplicate beats handle check", async () => {
  const { repo, calls } = fakeRepo([
    { match: "pg_advisory_xact_lock" },
    { match: "pg_advisory_xact_lock" },
    { match: "FROM identity_accounts WHERE email" },
    { match: "FROM identity_contacts WHERE kind", rows: [{ id: "con_old" }] },
  ]);
  await assert.rejects(repo.insertRegistration(bundle as any),
    (err: any) => err.code === "IDENTITY_DUPLICATE" && err.details.field === "email");
  assert.ok(!calls.some((c) => c.sql.includes("WHERE handle")));
});

test("handle unique race: duplicate email still wins over HANDLE_TAKEN", async () => {
  const { repo } = fakeRepo([
    { match: "pg_advisory_xact_lock" },
    { match: "pg_advisory_xact_lock" },
    { match: "FROM identity_accounts WHERE email" },
    { match: "FROM identity_contacts WHERE kind" },
    { match: "FROM identity_contacts WHERE kind" },
    { match: "FROM identity_accounts WHERE handle" },
    { match: "INSERT INTO identity_accounts",
      error: pgError("23505", "identity_accounts_handle_unique_idx") },
    // Post-rollback re-check finds the concurrent account by email.
    { match: "FROM identity_accounts WHERE email", rows: [accountRow] },
  ]);
  await assert.rejects(repo.insertRegistration(bundle as any),
    (err: any) => err.code === "IDENTITY_DUPLICATE");
});

test("findAccountByEmail maps pg row (Date, nulls) to the port shape", async () => {
  const { repo } = fakeRepo([
    { match: "WHERE email = $1", rows: [accountRow] },
    { match: "WHERE handle = $1", rows: [] },
  ]);
  assert.deepEqual(await repo.findAccountByEmail("midul@example.com"), account);
  assert.equal(await repo.findAccountByHandle("nobody"), undefined);
});

test("recordFailedLogin is one conditional UPDATE; locked/missing decided honestly", async () => {
  const policy = { maxFailedLogins: 5, lockoutMs: 900000,
    maxLockoutMs: 43200000, failedLoginWindowMs: 3600000 };
  const { repo, calls } = fakeRepo([
    { match: "UPDATE identity_accounts", rows: [{ locked: true }] },
    { match: "UPDATE identity_accounts", rows: [] },
    { match: "SELECT locked_until", rows: [{ locked_until: "2026-12-20T01:00:00.000Z" }] },
    { match: "UPDATE identity_accounts", rows: [] },
    { match: "SELECT locked_until", rows: [] },
  ]);
  assert.deepEqual(await repo.recordFailedLogin("acc_1", NOW, policy), { locked: true });
  assert.match(calls[0].sql, /power\(2, lockout_level\)/);
  assert.match(calls[0].sql, /locked_until IS NULL OR locked_until <=/);
  assert.deepEqual(await repo.recordFailedLogin("acc_1", NOW, policy), { locked: true });
  assert.deepEqual(await repo.recordFailedLogin("ghost", NOW, policy), { locked: false });
});

test("markEmailVerified / clearLoginFailures / updatePasswordHash are single UPDATEs", async () => {
  const { repo, calls } = fakeRepo([
    { match: "email_verified = true" },
    { match: "failed_login_attempts = 0" },
    { match: "password_hash = $2" },
  ]);
  await repo.markEmailVerified("acc_1", NOW);
  assert.match(calls[0].sql, /pending_verification' THEN 'active'/);
  assert.match(calls[0].sql, /verification_level = 'none' THEN 'contact'/);
  await repo.clearLoginFailures("acc_1", NOW);
  await repo.updatePasswordHash("acc_1", "scrypt$new", NOW);
});

test("insertContact returns own row unchanged; verified duplicate is refused", async () => {
  const ownRow = {
    id: "con_1", account_id: "acc_1", kind: "email", value: "midul@example.com",
    verified: false, created_at: NOW, claim_expires_at: null, claim_invalidated_at: null,
  };
  const { repo, calls } = fakeRepo([
    { match: "pg_advisory_xact_lock" },
    { match: "WHERE account_id = $1 AND kind", rows: [ownRow] },
    { match: "pg_advisory_xact_lock" },
    { match: "WHERE account_id = $1 AND kind", rows: [] },
    { match: "AND verified", rows: [{ id: "con_other" }] },
  ]);
  const own = await repo.insertContact(bundle.contacts[0] as any);
  assert.equal(own.id, "con_1");
  assert.equal(own.claimExpiresAt, undefined);
  await assert.rejects(
    repo.insertContact({ ...bundle.contacts[0], id: "con_9", verified: true,
      claimExpiresAt: undefined } as any),
    (err: any) => err.code === "IDENTITY_DUPLICATE");
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO identity_contacts")));
});

test("consume tokens: conditional UPDATE decides the single winner", async () => {
  const row = {
    id: "rec_1", account_id: "acc_1", token_hash: "b".repeat(64),
    state: "delivered", created_at: NOW, expires_at: "2026-12-20T01:00:00.000Z",
    used_at: NOW, invalidated_at: null,
  };
  const { repo, calls } = fakeRepo([
    { match: "UPDATE identity_recovery_tokens SET used_at", rows: [row] },
    { match: "UPDATE identity_recovery_tokens SET used_at", rows: [] },
    { match: "UPDATE identity_backup_codes SET used_at", rows: [{ id: "bak_1" }] },
    { match: "UPDATE identity_backup_codes SET used_at", rows: [] },
  ]);
  const consumed = await repo.consumeRecoveryToken("b".repeat(64), NOW);
  assert.equal(consumed?.usedAt, NOW);
  assert.match(calls[0].sql, /used_at IS NULL AND invalidated_at IS NULL AND expires_at >/);
  assert.equal(await repo.consumeRecoveryToken("b".repeat(64), NOW), undefined);
  assert.equal(await repo.consumeBackupCode("acc_1", "c".repeat(64), NOW), true);
  assert.equal(await repo.consumeBackupCode("acc_1", "c".repeat(64), NOW), false);
});

test("promote kills other live tokens before delivering; spent candidate kills nothing", async () => {
  const { repo, calls } = fakeRepo([
    { match: "SELECT account_id FROM identity_recovery_tokens", rows: [{ account_id: "acc_1" }] },
    { match: "FOR UPDATE", rows: [{ id: "acc_1" }] },
    { match: "AS dead_at", rows: [{ used_at: null, dead_at: null }] },
    { match: "UPDATE identity_recovery_tokens SET invalidated_at = $3" },
    { match: "SET state = 'delivered'" },
    { match: "SELECT account_id FROM identity_email_verifications", rows: [{ account_id: "acc_1" }] },
    { match: "FOR UPDATE", rows: [{ id: "acc_1" }] },
    { match: "AS dead_at", rows: [{ used_at: NOW, dead_at: null }] },
  ]);
  assert.equal(await repo.promoteRecoveryToken("rec_2", NOW), true);
  const killAt = calls.findIndex((c) => c.sql.includes("invalidated_at = $3"));
  const deliverAt = calls.findIndex((c) => c.sql.includes("state = 'delivered'"));
  assert.ok(killAt < deliverAt);
  const before = calls.length;
  assert.equal(await repo.promoteEmailVerification("ver_1", NOW), false);
  assert.ok(!calls.slice(before).some((c) => c.sql.startsWith("UPDATE")));
});

test("candidate insert cancels the previous candidate in the same transaction", async () => {
  const { repo, calls } = fakeRepo([
    { match: "FOR UPDATE", rows: [{ id: "acc_1" }] },
    { match: "state = 'candidate'" },
    { match: "INSERT INTO identity_recovery_tokens" },
  ]);
  await repo.insertRecoveryTokenCandidate({
    id: "rec_2", accountId: "acc_1", tokenHash: "d".repeat(64),
    state: "candidate", createdAt: NOW, expiresAt: "2026-12-20T01:00:00.000Z",
    usedAt: undefined, invalidatedAt: undefined,
  }, NOW);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1)!.sql, "COMMIT");
});

test("remaining port surface: profile/session/contact/backup/request statements", async () => {
  const { repo, queue } = fakeRepo([
    { match: "INSERT INTO identity_accounts" },              // insertAccount
    { match: "INSERT INTO identity_accounts" },              // updateAccount
    { match: "WHERE id = $1", rows: [accountRow] },          // findAccountById
    { match: "INSERT INTO identity_profiles" },              // upsertProfile
    { match: "FROM identity_profiles", rows: [] },           // findProfile
    { match: "pg_advisory_xact_lock" },                      // updateContact verified
    { match: "INSERT INTO identity_contacts" },
    { match: "AND verified", rows: [] },                     // findVerifiedContact
    { match: "FROM identity_contacts WHERE kind", rows: [] },// listContactsByValue
    { match: "FROM identity_contacts WHERE account_id", rows: [] },
    { match: "claim_invalidated_at = $4" },                  // invalidateOther
    { match: "INSERT INTO identity_sessions" },              // insertSession
    { match: "last_activity_at = GREATEST(last_activity_at",
      rows: [{ id: "ses_1" }] },                             // stampSessionActivity
    { match: "step_up_verified_at = GREATEST", rows: [] },   // stampSessionStepUp
    { match: "FROM identity_sessions WHERE token_hash", rows: [] },
    { match: "FROM identity_sessions WHERE account_id", rows: [] },
    { match: "FROM identity_recovery_tokens WHERE token_hash", rows: [] },
    { match: "state = 'candidate' AND used_at IS NULL" },    // cancel recovery
    { match: "UPDATE identity_recovery_tokens SET invalidated_at = $2 WHERE account_id" },
    { match: "FOR UPDATE", rows: [{ id: "acc_1" }] },        // verification candidate
    { match: "state = 'candidate'" },
    { match: "INSERT INTO identity_email_verifications" },
    { match: "FROM identity_email_verifications WHERE token_hash", rows: [] },
    { match: "UPDATE identity_email_verifications SET used_at", rows: [] },
    { match: "state = 'candidate' AND used_at IS NULL" },    // cancel verification
    { match: "UPDATE identity_email_verifications SET superseded_at = $2 WHERE account_id" },
    { match: "DELETE FROM identity_backup_codes" },          // replaceBackupCodes
    { match: "INSERT INTO identity_backup_codes" },
    { match: "FROM identity_backup_codes", rows: [] },
    { match: "INSERT INTO identity_verification_requests" },
    { match: "FROM identity_verification_requests", rows: [] },
  ]);
  await repo.insertAccount(account as any);
  await repo.updateAccount(account as any);
  assert.equal((await repo.findAccountById("acc_1"))?.handle, "midul");
  await repo.upsertProfile(bundle.profile as any);
  assert.equal(await repo.findProfile("acc_1"), undefined);
  await repo.updateContact({ ...bundle.contacts[0], verified: true,
    claimExpiresAt: undefined } as any);
  assert.equal(await repo.findVerifiedContact("email", "midul@example.com"), undefined);
  assert.deepEqual(await repo.listContactsByValue("email", "midul@example.com"), []);
  assert.deepEqual(await repo.listContacts("acc_1"), []);
  await repo.invalidateOtherContactClaims("email", "midul@example.com", "acc_1", NOW);
  const session = { id: "ses_1", accountId: "acc_1", tokenHash: "e".repeat(64),
    deviceLabel: "phone", createdAt: NOW, expiresAt: "2027-01-19T00:00:00.000Z",
    revokedAt: undefined };
  await repo.insertSession(session);
  assert.equal(await repo.stampSessionActivity("acc_1", "ses_1", NOW), true);
  // No row matched (dead / another account's / missing): false.
  assert.equal(await repo.stampSessionStepUp("acc_1", "ses_1", NOW), false);
  assert.equal(await repo.findSessionByTokenHash("e".repeat(64)), undefined);
  assert.deepEqual(await repo.listSessions("acc_1"), []);
  assert.equal(await repo.findRecoveryTokenByHash("b".repeat(64)), undefined);
  await repo.cancelRecoveryTokenCandidate("rec_2", NOW);
  await repo.invalidateRecoveryTokens("acc_1", NOW);
  await repo.insertEmailVerificationCandidate(bundle.emailVerification as any, NOW);
  assert.equal(await repo.findEmailVerificationByHash("a".repeat(64)), undefined);
  assert.equal(await repo.consumeEmailVerification("a".repeat(64), NOW), undefined);
  await repo.cancelEmailVerificationCandidate("ver_1", NOW);
  await repo.supersedeEmailVerifications("acc_1", NOW);
  await repo.replaceBackupCodes("acc_1", [{ id: "bak_1", accountId: "acc_1",
    codeHash: "c".repeat(64), createdAt: NOW, usedAt: undefined }]);
  assert.deepEqual(await repo.listBackupCodes("acc_1"), []);
  await repo.insertVerificationRequest({ id: "req_1", accountId: "acc_1",
    requestedLevel: "document", evidenceRef: "doc://1", status: "pending",
    createdAt: NOW });
  assert.deepEqual(await repo.listVerificationRequests("acc_1"), []);
  assert.equal(queue.length, 0);
});

test("migration 0002 aligns schema with claims + token state; down reverses it", () => {
  const up = readFileSync(new URL(
    "./migrations/0002_identity_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "./migrations/0002_identity_pg_adapter.down.sql", import.meta.url), "utf8");
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
  }
  assert.match(up, /DROP INDEX identity_accounts_phone_unique_idx/);
  assert.match(up, /identity_contacts_verified_unique_idx[\s\S]*WHERE verified/);
  assert.match(up, /claim_expires_at/);
  assert.match(up, /ADD COLUMN state TEXT NOT NULL DEFAULT 'delivered'/);
  assert.match(up, /one_candidate_idx/);
  assert.match(up, /one_delivered_idx/);
  assert.match(down, /DROP COLUMN state/);
  assert.match(down, /identity_contacts_kind_value_unique_idx/);
});


// ---- trusted devices (login design 8.1) ----
// The fake pool proves SQL shape and statement order only; applying
// this against a live PostgreSQL server remains blocked (design 6).

const trustedDevice = {
  id: "tdv_1", accountId: "acc_1", tokenHash: "f".repeat(64),
  deviceLabel: "phone", createdAt: NOW,
  expiresAt: "2027-01-19T00:00:00.000Z", revokedAt: undefined,
};
const trustedRow = {
  id: "tdv_1", account_id: "acc_1", token_hash: "f".repeat(64),
  device_label: "phone", created_at: new Date(NOW),
  expires_at: new Date("2027-01-19T00:00:00.000Z"), revoked_at: null,
};

test("full port contract: every IdentityRepository method exists (guard)", () => {
  // Hand-maintained mirror of types.ts IdentityRepository: when a
  // method is added to the port, add its name here too. The repo has
  // no typecheck step, so this guard is what stops a missing adapter
  // method from silently returning (login design 8.1).
  const methods = [
    "insertRegistration", "insertAccount", "updateAccount",
    "findAccountById", "findAccountByEmail", "findAccountByHandle",
    "markEmailVerified", "updatePasswordHash", "recordFailedLogin",
    "clearLoginFailures", "upsertProfile", "findProfile",
    "insertContact", "updateContact", "findVerifiedContact",
    "listContactsByValue", "listContacts", "invalidateOtherContactClaims",
    "insertSession", "stampSessionActivity", "stampSessionStepUp",
    "rotateSessionToken",
    "revokeSessionById", "revokeAllSessions", "setSessionTenant",
    "findSessionByTokenHash", "listSessions", "insertTrustedDevice", "findTrustedDeviceByTokenHash",
    "revokeTrustedDevice", "revokeAllTrustedDevices", "listTrustedDevices",
    "insertRecoveryTokenCandidate", "findRecoveryTokenByHash",
    "consumeRecoveryToken", "promoteRecoveryToken",
    "cancelRecoveryTokenCandidate", "invalidateRecoveryTokens",
    "insertEmailVerificationCandidate", "findEmailVerificationByHash",
    "consumeEmailVerification", "promoteEmailVerification",
    "cancelEmailVerificationCandidate", "supersedeEmailVerifications",
    "replaceBackupCodes", "consumeBackupCode", "listBackupCodes",
    "upsertMfaCredential", "findMfaCredential", "deleteMfaCredential",
    "insertVerificationRequest", "listVerificationRequests",
  ];
  assert.equal(methods.length, 52);
  const { repo } = fakeRepo([]);
  for (const name of methods) {
    assert.equal(typeof (repo as any)[name], "function", `missing method: ${name}`);
  }
  // Session design 2.5: the generic copy path is evicted for good.
  assert.equal(typeof (repo as any).updateSession, "undefined");
});

test("insertTrustedDevice: lock, insert, prune in one transaction; hash only", async () => {
  const { repo, calls, queue } = fakeRepo([
    { match: "SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
      rows: [{ id: "acc_1" }] },
    { match: "INSERT INTO identity_trusted_devices" },
    { match: "UPDATE identity_trusted_devices" },
  ]);
  await repo.insertTrustedDevice(trustedDevice, NOW, 10);
  assert.equal(queue.length, 0);
  assert.deepEqual(calls.map((c) => c.sql.split(" ")[0]),
    ["BEGIN", "SELECT", "INSERT", "UPDATE", "COMMIT"]);
  const insert = calls[2];
  assert.deepEqual(insert.params,
    ["tdv_1", "acc_1", "f".repeat(64), "phone", NOW,
     "2027-01-19T00:00:00.000Z", null]);
  assert.ok(!insert.sql.includes("last_used_at"));
  const prune = calls[3];
  assert.match(prune.sql, /SET revoked_at = GREATEST\(\$2::timestamptz, created_at\)/);
  assert.match(prune.sql, /account_id = \$1 AND id <> \$3 AND revoked_at IS NULL/);
  assert.match(prune.sql, /expires_at > \$2::timestamptz/);
  assert.match(prune.sql, /ORDER BY created_at DESC, id DESC OFFSET \$4\)$/);
  assert.deepEqual(prune.params, ["acc_1", NOW, "tdv_1", 9]); // cap - 1
  // The plaintext token never reaches the adapter, in SQL or params.
  assert.ok(!JSON.stringify(calls).includes("plaintext"));
});

test("insertTrustedDevice: cap normalisation is fail-closed (OFFSET = cap - 1)", async () => {
  const cases: [number, number][] = [
    [10, 9], [2.9, 1], [1, 0], [0, 0], [-5, 0],
    [Number.NaN, 0], [Number.POSITIVE_INFINITY, 0],
  ];
  for (const [cap, offset] of cases) {
    const { repo, calls } = fakeRepo([
      { match: "FOR UPDATE", rows: [{ id: "acc_1" }] },
      { match: "INSERT INTO identity_trusted_devices" },
      { match: "UPDATE identity_trusted_devices" },
    ]);
    await repo.insertTrustedDevice(trustedDevice, NOW, cap);
    assert.equal(calls.at(-2)!.params[3], offset, `cap ${cap}`);
  }
});

test("findTrustedDeviceByTokenHash maps the row, unfiltered; missing is undefined", async () => {
  const revokedRow = { ...trustedRow, revoked_at: new Date(NOW) };
  const { repo, calls } = fakeRepo([
    { match: "FROM identity_trusted_devices WHERE token_hash = $1",
      rows: [revokedRow] },
    { match: "FROM identity_trusted_devices WHERE token_hash = $1", rows: [] },
  ]);
  // A revoked record still comes back: liveness is the service's call.
  assert.deepEqual(await repo.findTrustedDeviceByTokenHash("f".repeat(64)),
    { ...trustedDevice, revokedAt: NOW });
  assert.equal(await repo.findTrustedDeviceByTokenHash("0".repeat(64)), undefined);
  assert.ok(!calls[0].sql.includes("revoked_at IS NULL"));
  assert.ok(!calls[0].sql.includes("expires_at >"));
  assert.deepEqual(calls[0].params, ["f".repeat(64)]);
});

test("revokeTrustedDevice is an atomic boolean claim; revokeAll/list shapes", async () => {
  const expiredRow = {
    ...trustedRow, id: "tdv_0",
    expires_at: new Date("2026-12-19T00:00:00.000Z"),
    revoked_at: new Date(NOW),
  };
  const { repo, calls, queue } = fakeRepo([
    { match: "UPDATE identity_trusted_devices", rows: [{ id: "tdv_1" }] },
    { match: "UPDATE identity_trusted_devices", rows: [] },
    { match: "UPDATE identity_trusted_devices" },
    { match: "FROM identity_trusted_devices WHERE account_id = $1",
      rows: [expiredRow, trustedRow] },
  ]);
  assert.equal(await repo.revokeTrustedDevice("tdv_1", NOW), true);
  assert.match(calls[0].sql,
    /SET revoked_at = GREATEST\(\$2::timestamptz, created_at\) WHERE id = \$1 AND revoked_at IS NULL RETURNING id$/);
  assert.deepEqual(calls[0].params, ["tdv_1", NOW]);
  // Already revoked or unknown id: false, not an error.
  assert.equal(await repo.revokeTrustedDevice("tdv_1", NOW), false);
  await repo.revokeAllTrustedDevices("acc_1", NOW);
  assert.match(calls[2].sql,
    /WHERE account_id = \$1 AND revoked_at IS NULL$/);
  assert.ok(!calls[2].sql.includes("expires_at")); // expired rows revoked too
  assert.deepEqual(calls[2].params, ["acc_1", NOW]);
  // List returns everything (revoked/expired included), oldest first.
  const listed = await repo.listTrustedDevices("acc_1");
  assert.deepEqual(listed.map((d) => d.id), ["tdv_0", "tdv_1"]);
  assert.equal(listed[0].revokedAt, NOW);
  assert.match(calls[3].sql, /ORDER BY created_at, id$/);
  assert.equal(queue.length, 0);
});

test("insertTrustedDevice: token_hash unique violation maps to IDENTITY_DUPLICATE", async () => {
  const { repo, calls } = fakeRepo([
    { match: "FOR UPDATE", rows: [{ id: "acc_1" }] },
    { match: "INSERT INTO identity_trusted_devices",
      error: pgError("23505", "identity_trusted_devices_token_hash_unique_idx") },
  ]);
  await assert.rejects(repo.insertTrustedDevice(trustedDevice, NOW, 10),
    (err: any) => err instanceof IdentityError && err.code === "IDENTITY_DUPLICATE");
  assert.equal(calls.at(-1)!.sql, "ROLLBACK");
  assert.ok(!calls.some((c) => c.sql.includes("OFFSET")));
});

// ---- sessions: placeholder / column reconciliation (Wave21 Dev4) ----
// SESSION_COLS grew tenant_id + last_rotated_at (session design
// 2.2/2.7, migration 0003) while the INSERT kept seven placeholders:
// packages/db only counts $n against params, so the fake pool stayed
// green and a real server would have rejected every session insert
// (9 columns, 7 expressions). These tests pin columns == placeholders
// == params, in order, for insert and update alike.

const boundSession = {
  id: "ses_1", accountId: "acc_1", tokenHash: "e".repeat(64),
  deviceLabel: "phone", createdAt: NOW,
  expiresAt: "2027-01-19T00:00:00.000Z", revokedAt: undefined,
  tenantId: "tenant_1", lastRotatedAt: "2026-12-20T01:00:00.000Z",
  lastActivityAt: "2026-12-20T02:00:00.000Z",
  stepUpVerifiedAt: "2026-12-20T02:00:00.000Z",
};

function assertInsertReconciled(call: { sql: string; params: unknown[] }) {
  const cols = call.sql.match(/INSERT INTO identity_sessions \(([^)]*)\)/)![1]
    .split(",").map((c) => c.trim());
  const values = call.sql.match(/VALUES \(([^)]*)\)/)![1]
    .split(",").map((v) => v.trim());
  assert.deepEqual(cols, ["id", "account_id", "token_hash", "device_label",
    "created_at", "expires_at", "revoked_at", "tenant_id", "last_rotated_at",
    "last_activity_at", "step_up_verified_at"]);
  assert.deepEqual(values,
    ["$1", "$2", "$3", "$4", "$5", "$6", "$7", "$8", "$9", "$10", "$11"]);
  assert.equal(call.params.length, cols.length);
}

test("insertSession: 11 columns, 11 placeholders, 11 params in order", async () => {
  const { repo, calls, queue } = fakeRepo([
    { match: "INSERT INTO identity_sessions" },
  ]);
  await repo.insertSession(boundSession as any);
  assert.equal(queue.length, 0);
  assert.equal(calls.length, 1);
  assertInsertReconciled(calls[0]);
  assert.deepEqual(calls[0].params,
    ["ses_1", "acc_1", "e".repeat(64), "phone", NOW,
     "2027-01-19T00:00:00.000Z", null, "tenant_1",
     "2026-12-20T01:00:00.000Z", "2026-12-20T02:00:00.000Z",
     "2026-12-20T02:00:00.000Z"]);
  // Session design 2.5: insertSession is a plain INSERT, never an
  // upsert (duplicate id/tokenHash = IDENTITY_DUPLICATE, matching
  // the in-memory reference), and no session upsert exists at all:
  // the generic updateSession copy path is evicted, stamps are
  // conditional UPDATEs (next test).
  assert.ok(!calls[0].sql.includes("ON CONFLICT"), calls[0].sql);
});

test("stampSessionActivity/StepUp: one conditional UPDATE each, own live only", async () => {
  const { repo, calls, queue } = fakeRepo([
    { match: "UPDATE identity_sessions SET last_activity_at",
      rows: [{ id: "ses_1" }] },
    { match: "UPDATE identity_sessions SET step_up_verified_at",
      rows: [{ id: "ses_1" }] },
    // Dead / expired / another account's / missing: no row, false.
    { match: "UPDATE identity_sessions SET last_activity_at", rows: [] },
    { match: "UPDATE identity_sessions SET step_up_verified_at", rows: [] },
  ]);
  assert.equal(await repo.stampSessionActivity("acc_1", "ses_1", NOW), true);
  assert.equal(await repo.stampSessionStepUp("acc_1", "ses_1", NOW), true);
  assert.equal(await repo.stampSessionActivity("acc_2", "ses_1", NOW), false);
  assert.equal(await repo.stampSessionStepUp("acc_1", "ses_dead", NOW), false);
  assert.equal(queue.length, 0);
  // Exactly one statement per stamp, params in order.
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.deepEqual(call.params.slice(0, 2),
      call === calls[2] ? ["acc_2", "ses_1"] : ["acc_1", call === calls[3] ? "ses_dead" : "ses_1"]);
    assert.equal(call.params[2], NOW);
    // Own live session only: a dead session can never be stamped
    // back, another account's session never matches.
    assert.match(call.sql,
      /WHERE account_id = \$1 AND id = \$2 AND revoked_at IS NULL AND expires_at > \$3::timestamptz RETURNING id$/);
    // Stamps only move forward.
    assert.match(call.sql,
      /last_activity_at = GREATEST\(last_activity_at, \$3::timestamptz\)/);
  }
  // Activity touches last_activity_at only; step-up both stamps.
  assert.ok(!calls[0].sql.includes("step_up_verified_at"));
  assert.match(calls[1].sql,
    /step_up_verified_at = GREATEST\(step_up_verified_at, \$3::timestamptz\), last_activity_at = GREATEST\(/);
  // An unparseable stamp moment fails closed without a statement,
  // matching the in-memory reference.
  assert.equal(await repo.stampSessionActivity("acc_1", "ses_1", "not-a-date"), false);
  assert.equal(await repo.stampSessionStepUp("acc_1", "ses_1", "not-a-date"), false);
  assert.equal(calls.length, 4);
});

test("insertSession: pre-binding session shape stores NULL tenant/rotation", async () => {
  const { repo, calls } = fakeRepo([
    { match: "INSERT INTO identity_sessions" },
  ]);
  const { tenantId, lastRotatedAt, lastActivityAt, stepUpVerifiedAt,
    ...legacy } = boundSession;
  await repo.insertSession(legacy as any);
  assertInsertReconciled(calls[0]);
  // Legacy shape: tenant/rotation/step-up NULL, activity = createdAt.
  assert.deepEqual(calls[0].params.slice(6), [null, null, null, NOW, null]);
});

test("find/list sessions: tenant_id and last_rotated_at round-trip", async () => {
  const row = {
    id: "ses_1", account_id: "acc_1", token_hash: "e".repeat(64),
    device_label: "phone", created_at: new Date(NOW),
    expires_at: new Date("2027-01-19T00:00:00.000Z"), revoked_at: null,
    tenant_id: "tenant_1",
    last_rotated_at: new Date("2026-12-20T01:00:00.000Z"),
    last_activity_at: new Date("2026-12-20T02:00:00.000Z"),
    step_up_verified_at: new Date("2026-12-20T02:00:00.000Z"),
  };
  const { repo, calls, queue } = fakeRepo([
    { match: "FROM identity_sessions WHERE token_hash", rows: [row] },
    { match: "FROM identity_sessions WHERE account_id",
      rows: [{ ...row, tenant_id: null, last_rotated_at: null }] },
  ]);
  const found = await repo.findSessionByTokenHash("e".repeat(64));
  assert.equal(found?.tenantId, "tenant_1");
  assert.equal(found?.lastRotatedAt, "2026-12-20T01:00:00.000Z");
  assert.equal(found?.lastActivityAt, "2026-12-20T02:00:00.000Z");
  assert.equal(found?.stepUpVerifiedAt, "2026-12-20T02:00:00.000Z");
  const listed = await repo.listSessions("acc_1");
  assert.equal(listed[0].tenantId, null);
  assert.equal(listed[0].lastRotatedAt, null);
  for (const call of calls) {
    assert.match(call.sql, /last_activity_at, step_up_verified_at FROM identity_sessions/);
  }
  assert.equal(queue.length, 0);
});

test("insertSession: id and token_hash clashes map to IDENTITY_DUPLICATE session", async () => {
  for (const constraint of ["identity_sessions_pkey",
      "identity_sessions_token_hash_unique_idx"]) {
    const { repo, calls } = fakeRepo([
      { match: "INSERT INTO identity_sessions",
        error: pgError("23505", constraint) },
    ]);
    await assert.rejects(repo.insertSession(boundSession as any),
      (err: any) => err instanceof IdentityError &&
        err.code === "IDENTITY_DUPLICATE" && err.details?.field === "session",
      constraint);
    // Plain insert, no upsert fallback that could overwrite.
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].sql.includes("ON CONFLICT"));
  }
});

test("migration 0003 adds session tenant binding + rotation stamp; down reverses", () => {
  const up = readFileSync(new URL(
    "./migrations/0003_identity_session_binding.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "./migrations/0003_identity_session_binding.down.sql", import.meta.url), "utf8");
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
  }
  assert.match(up, /ALTER TABLE identity_sessions/);
  assert.match(up, /ADD COLUMN tenant_id TEXT/);
  assert.match(up, /char_length\(tenant_id\) BETWEEN 1 AND 128/);
  assert.match(up, /ADD COLUMN last_rotated_at TIMESTAMPTZ/);
  assert.match(up, /last_rotated_at >= created_at/);
  assert.match(up, /last_rotated_at <= expires_at/);
  assert.match(down, /DROP COLUMN last_rotated_at/);
  assert.match(down, /DROP COLUMN tenant_id/);
});

test("migration 0004 adds activity/step-up stamp columns; down reverses", () => {
  const up = readFileSync(new URL(
    "./migrations/0004_sec30_mfa_session_idle.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "./migrations/0004_sec30_mfa_session_idle.down.sql", import.meta.url), "utf8");
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
  }
  assert.match(up, /ALTER TABLE identity_sessions/);
  assert.match(up, /ADD COLUMN last_activity_at TIMESTAMPTZ/);
  assert.match(up, /ADD COLUMN step_up_verified_at TIMESTAMPTZ/);
  assert.match(down, /DROP COLUMN IF EXISTS last_activity_at/);
  assert.match(down, /DROP COLUMN IF EXISTS step_up_verified_at/);
});
