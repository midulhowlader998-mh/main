/**
 * Wave 22 Dev1 — identity session parity reconciliation.
 *
 * The in-memory repository is the behavioural reference: the same
 * scenario runs against it for real. The PostgreSQL adapter runs
 * over the real packages/db adapter with a scripted fake pool, so
 * what is proven here is statement shape, parameter order and
 * transaction framing — NOT live-server semantics. Live proof is
 * tools/pg-proof.mjs against a disposable PostgreSQL (no server
 * exists in this workspace; claiming otherwise would be fake).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPostgresAdapter } from "../../../../../packages/db/src/index.js";
import { InMemoryIdentityRepository } from "./memory-repository.ts";
import { PostgresIdentityRepository } from "./postgres-repository.ts";
import { IdentityService } from "./service.ts";
import { IdentityError } from "./errors.ts";
import type { Session } from "./types.ts";

const NOW = "2026-12-20T00:00:00.000Z";
const LATER = "2027-01-19T00:00:00.000Z";

function session(id: string, createdAt: string, extra: Partial<Session> = {}): Session {
  return {
    id, accountId: "acc_1", tokenHash: id.padEnd(64, "x"),
    deviceLabel: "phone", createdAt, expiresAt: LATER,
    revokedAt: undefined, tenantId: null, lastRotatedAt: null,
    lastActivityAt: createdAt, stepUpVerifiedAt: null, ...extra,
  };
}

type ScriptEntry = { match: string; rows?: any[]; error?: any };
function fakePgRepo(script: ScriptEntry[]) {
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
  const pool = { query, async connect() { return { query, release() {} }; },
    async end() {} };
  const repo = new PostgresIdentityRepository(
    createPostgresAdapter({ pool }) as any);
  return { repo, calls, queue };
}

test("parity: both adapters expose the identical session API", () => {
  const api = ["insertSession", "updateSession", "rotateSessionToken",
    "revokeSessionById", "revokeAllSessions", "setSessionTenant",
    "findSessionByTokenHash", "listSessions"];
  const mem = new InMemoryIdentityRepository();
  const { repo: pg } = fakePgRepo([]);
  for (const name of api) {
    assert.equal(typeof (mem as any)[name], "function", `memory ${name}`);
    assert.equal(typeof (pg as any)[name], "function", `postgres ${name}`);
  }
});

test("memory reference: cap pruning + ended cleanup in one insert", async () => {
  const repo = new InMemoryIdentityRepository();
  // Two live sessions, one long-ended (revoked 40 days before NOW).
  await repo.insertSession(session("ses_old1", "2026-12-18T00:00:00.000Z"));
  await repo.insertSession(session("ses_old2", "2026-12-19T00:00:00.000Z"));
  await repo.insertSession(session("ses_dead", "2026-11-01T00:00:00.000Z",
    { revokedAt: "2026-11-10T00:00:00.000Z" }));
  // Cap 2, retention cutoff 30 days before NOW: ses_old1 pruned,
  // ses_dead deleted, the new session never prunes itself.
  const result = await repo.insertSession(
    session("ses_new", NOW), NOW, 2, "2026-11-20T00:00:00.000Z");
  assert.deepEqual(result, { prunedSessionIds: ["ses_old1"], deletedEndedCount: 1 });
  const listed = await repo.listSessions("acc_1");
  assert.deepEqual(listed.map((s) => s.id).sort(), ["ses_new", "ses_old1", "ses_old2"]);
  assert.equal(listed.find((s) => s.id === "ses_old1")?.revokedAt, NOW);
  assert.equal(listed.find((s) => s.id === "ses_new")?.revokedAt, undefined);
  // Duplicate id or tokenHash: IDENTITY_DUPLICATE, nothing stored.
  await assert.rejects(repo.insertSession(session("ses_new", NOW)),
    (e: any) => e instanceof IdentityError && e.code === "IDENTITY_DUPLICATE");
  await assert.rejects(
    repo.insertSession({ ...session("ses_other", NOW),
      tokenHash: session("ses_new", NOW).tokenHash }),
    (e: any) => e instanceof IdentityError && e.code === "IDENTITY_DUPLICATE");
  assert.equal((await repo.listSessions("acc_1")).length, 3);
  // Non-finite cap fails closed to one live session.
  const closed = await repo.insertSession(
    session("ses_last", "2026-12-20T01:00:00.000Z"),
    "2026-12-20T01:00:00.000Z", Number.NaN);
  assert.deepEqual(closed.prunedSessionIds, ["ses_old2", "ses_new"]);
});

test("memory reference: rotate / revoke states / tenant binding", async () => {
  const repo = new InMemoryIdentityRepository();
  const s = session("ses_1", NOW);
  await repo.insertSession(s);
  assert.equal(await repo.rotateSessionToken("ses_1", "wrong", "n".repeat(64), NOW), false);
  assert.equal(await repo.rotateSessionToken("ses_1", s.tokenHash, "n".repeat(64), NOW), true);
  // Exactly one winner: the old hash no longer rotates.
  assert.equal(await repo.rotateSessionToken("ses_1", s.tokenHash, "m".repeat(64), NOW), false);
  assert.equal(await repo.setSessionTenant("acc_1", "ses_1", "tenant_1", NOW), true);
  assert.equal(await repo.setSessionTenant("acc_2", "ses_1", "tenant_2", NOW), false);
  await assert.rejects(repo.setSessionTenant("acc_1", "ses_1", "", NOW), TypeError);
  assert.equal(await repo.revokeSessionById("acc_2", "ses_1", NOW), "not_found");
  assert.equal(await repo.revokeSessionById("acc_1", "ses_1", NOW), "revoked");
  assert.equal(await repo.revokeSessionById("acc_1", "ses_1", NOW), "already_revoked");
  assert.equal(await repo.setSessionTenant("acc_1", "ses_1", null, NOW), false);
  await repo.insertSession(session("ses_2", NOW));
  await repo.insertSession(session("ses_3", NOW));
  assert.equal(await repo.revokeAllSessions("acc_1", NOW, "ses_3"), 1);
  assert.equal(await repo.revokeAllSessions("acc_1", NOW), 1);
  assert.equal(await repo.revokeAllSessions("acc_1", NOW), 0);
});

test("postgres: pruning insert is one account-locked transaction", async () => {
  const { repo, calls, queue } = fakePgRepo([
    { match: "SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
      rows: [{ id: "acc_1" }] },
    { match: "INSERT INTO identity_sessions" },
    { match: "ORDER BY created_at DESC, id DESC OFFSET $4",
      rows: [{ id: "ses_old1" }] },
    { match: "id = ANY($3::text[])" },
    { match: "LIMIT 100) RETURNING id", rows: [{ id: "ses_dead" }] },
  ]);
  const result = await repo.insertSession(
    session("ses_new", NOW), NOW, 2, "2026-11-20T00:00:00.000Z");
  assert.deepEqual(result, { prunedSessionIds: ["ses_old1"], deletedEndedCount: 1 });
  assert.equal(queue.length, 0);
  assert.deepEqual(calls.map((c) => c.sql.split(" ")[0]),
    ["BEGIN", "SELECT", "INSERT", "SELECT", "UPDATE", "DELETE", "COMMIT"]);
  // Plain insert inside the transaction: no upsert anywhere.
  assert.ok(!calls[2].sql.includes("ON CONFLICT"));
  // Cap 2 with a live new session keeps 1 other: OFFSET 1.
  assert.deepEqual(calls[3].params, ["acc_1", NOW, "ses_new", 1]);
  assert.match(calls[3].sql, /revoked_at IS NULL AND expires_at > \$2::timestamptz/);
  assert.match(calls[3].sql, /ORDER BY created_at ASC, id ASC$/);
  assert.deepEqual(calls[4].params, ["acc_1", NOW, ["ses_old1"]]);
  assert.match(calls[4].sql, /SET revoked_at = GREATEST\(\$2::timestamptz, created_at\)/);
  // Ended cleanup: earlier of revocation/expiry before the cutoff.
  assert.deepEqual(calls[5].params,
    ["acc_1", NOW, "2026-11-20T00:00:00.000Z", "ses_new"]);
  assert.match(calls[5].sql,
    /LEAST\(COALESCE\(revoked_at, 'infinity'::timestamptz\), expires_at\) < \$3::timestamptz/);
});

test("postgres: no pruning parameters = one plain insert, empty result", async () => {
  const { repo, calls } = fakePgRepo([{ match: "INSERT INTO identity_sessions" }]);
  assert.deepEqual(await repo.insertSession(session("ses_1", NOW)),
    { prunedSessionIds: [], deletedEndedCount: 0 });
  assert.equal(calls.length, 1);
  // Non-finite cap fails closed: keepOthers 0, prune statement runs.
  const second = fakePgRepo([
    { match: "FOR UPDATE", rows: [{ id: "acc_1" }] },
    { match: "INSERT INTO identity_sessions" },
    { match: "OFFSET $4", rows: [] },
  ]);
  await second.repo.insertSession(session("ses_2", NOW), NOW, Number.NaN);
  assert.deepEqual(second.calls[3].params, ["acc_1", NOW, "ses_2", 0]);
});

test("postgres: rotate / revoke states / tenant binding statements", async () => {
  const { repo, calls, queue } = fakePgRepo([
    { match: "UPDATE identity_sessions SET token_hash = $3", rows: [{ id: "ses_1" }] },
    { match: "UPDATE identity_sessions SET token_hash = $3", rows: [] },
    { match: "AND revoked_at IS NULL RETURNING id", rows: [{ id: "ses_1" }] },
    { match: "AND revoked_at IS NULL RETURNING id", rows: [] },
    { match: "SELECT id FROM identity_sessions WHERE account_id", rows: [{ id: "ses_1" }] },
    { match: "AND revoked_at IS NULL RETURNING id", rows: [] },
    { match: "SELECT id FROM identity_sessions WHERE account_id", rows: [] },
    { match: "($3::text IS NULL OR id <> $3) RETURNING id",
      rows: [{ id: "ses_2" }, { id: "ses_3" }] },
    { match: "UPDATE identity_sessions SET tenant_id = $3", rows: [{ id: "ses_1" }] },
    { match: "UPDATE identity_sessions SET tenant_id = $3", rows: [] },
  ]);
  assert.equal(await repo.rotateSessionToken("ses_1", "o".repeat(64), "n".repeat(64), NOW), true);
  assert.equal(await repo.rotateSessionToken("ses_1", "o".repeat(64), "n".repeat(64), NOW), false);
  assert.match(calls[0].sql,
    /last_rotated_at = LEAST\(GREATEST\(\$4::timestamptz, created_at\), expires_at\)/);
  assert.match(calls[0].sql, /token_hash = \$2 AND revoked_at IS NULL/);
  assert.equal(await repo.revokeSessionById("acc_1", "ses_1", NOW), "revoked");
  assert.equal(await repo.revokeSessionById("acc_1", "ses_1", NOW), "already_revoked");
  assert.equal(await repo.revokeSessionById("acc_2", "ses_1", NOW), "not_found");
  assert.equal(await repo.revokeAllSessions("acc_1", NOW, "ses_9"), 2);
  assert.deepEqual(calls[7].params, ["acc_1", NOW, "ses_9"]);
  assert.equal(await repo.setSessionTenant("acc_1", "ses_1", "tenant_1", NOW), true);
  assert.equal(await repo.setSessionTenant("acc_1", "ses_1", null, NOW), false);
  await assert.rejects(repo.setSessionTenant("acc_1", "ses_1", "", NOW), TypeError);
  assert.equal(queue.length, 0);
});

test("service: login enforces the session cap in the memory adapter", async () => {
  const repo = new InMemoryIdentityRepository();
  const service = new IdentityService({
    repo, config: { maxSessionsPerAccount: 3 },
  });
  await service.register({
    email: "cap@example.com", handle: "capuser", displayName: "Cap User",
    password: "correct horse battery staple", dateOfBirth: "2000-01-02",
    termsAccepted: true, termsVersion: "v1",
  });
  let accountId = "";
  for (let i = 0; i < 5; i++) {
    const login = await service.login(
      "cap@example.com", "correct horse battery staple", "phone");
    if (login.mfaRequired) throw new Error("unexpected MFA challenge");
    accountId = login.accountId;
  }
  const sessions = await repo.listSessions(accountId);
  const live = sessions.filter((s) => s.revokedAt === undefined);
  assert.equal(sessions.length, 5);
  assert.equal(live.length, 3, "cap keeps exactly 3 live sessions");
  // Atomic revoke paths through the service surface.
  assert.equal(await service.revokeAllSessions(accountId), 3);
  assert.equal(await service.revokeAllSessions(accountId), 0);
  await assert.rejects(service.revokeSession(accountId, "ses_missing"),
    (e: any) => e instanceof IdentityError && e.code === "SESSION_REVOKED");
});

test("service: broken session cap/retention config fails at construction", () => {
  const repo = new InMemoryIdentityRepository();
  assert.throws(
    () => new IdentityService({ repo, config: { maxSessionsPerAccount: 0 } }),
    /maxSessionsPerAccount/);
  assert.throws(
    () => new IdentityService({ repo, config: { maxSessionsPerAccount: 101 } }),
    /maxSessionsPerAccount/);
  assert.throws(
    () => new IdentityService({ repo, config: { sessionEndedRetentionMs: -1 } }),
    /sessionEndedRetentionMs/);
});
