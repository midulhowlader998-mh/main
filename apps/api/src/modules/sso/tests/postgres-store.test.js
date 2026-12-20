import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresSsoStore } from "../postgres-store.js";
import { hashSecret } from "../crypto.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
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
  return { store: new PostgresSsoStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const LATER = "2026-12-20T11:00:00.000Z";
const clientRow = {
  client_id: "sso_client_1", owner_id: "owner-1", name: "Example App",
  client_type: "confidential", secret_hash: hashSecret("the-secret"),
  redirect_uris: ["https://app.example.com/callback"],
  allowed_scopes: ["openid", "profile"], homepage_url: null, logo_url: null,
  status: "active", created_at: new Date(AT), updated_at: new Date(AT),
};
const codeRow = {
  code_hash: hashSecret("the-code"), client_id: "sso_client_1",
  user_id: "user-1", redirect_uri: "https://app.example.com/callback",
  scopes: ["openid"], nonce: null, code_challenge: "a".repeat(43),
  family_id: "fam_1", created_at: new Date(AT), expires_at: new Date(LATER),
  used_at: null, revoked_at: null, revoke_reason: null,
};
const tokenRow = {
  token_hash: hashSecret("the-refresh"), kind: "refresh",
  client_id: "sso_client_1", user_id: "user-1", scopes: ["openid", "offline_access"],
  nonce: null, family_id: "fam_1", family_expires_at: new Date(LATER),
  created_at: new Date(AT), expires_at: new Date(LATER),
  revoked_at: null, revoke_reason: null, replaced_by_hash: null,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresSsoStore(null), TypeError);
  assert.throws(() => new PostgresSsoStore({}), TypeError);
});

test("plaintext fields are refused before any SQL; audit counts are fine", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO sso_audit_log" }]);
  await assert.rejects(
    store.upsertClient({ clientId: "x", clientSecret: "plaintext" }),
    (err) => err.code === "INVALID_REQUEST");
  await assert.rejects(
    store.insertToken({ tokenHash: "a".repeat(64), refreshToken: "plaintext" }),
    (err) => err.code === "INVALID_REQUEST");
  await assert.rejects(
    store.insertAudit({ type: "token_revoked", at: AT, tokenHash: "a".repeat(64) }),
    (err) => err.code === "INVALID_REQUEST");
  assert.equal(calls.length, 0);
  // Legitimate audit detail (counts, scopes) passes.
  await store.insertAudit({ type: "token_revoked", at: AT, userId: "user-1",
    clientId: "sso_client_1", tokensRevoked: 2 });
  assert.equal(JSON.stringify(calls[0].params).includes("the-secret"), false);
});

test("consumeCode is single-use conditional; loser gets null for replay logic", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE sso_authorization_codes SET used_at",
      rows: [{ ...codeRow, used_at: new Date(AT) }] },
    { match: "UPDATE sso_authorization_codes SET used_at", rows: [] },
  ]);
  const consumed = await store.consumeCode(codeRow.code_hash, { at: AT });
  assert.equal(consumed.usedAt, AT);
  assert.match(calls[0].sql, /used_at IS NULL AND revoked_at IS NULL/);
  assert.equal(await store.consumeCode(codeRow.code_hash, { at: AT }), null);
});

test("rotateToken only rotates a live refresh token once; revokeFamily counts", async () => {
  const { store } = fakeStore([
    { match: "UPDATE sso_tokens SET revoked_at = $3",
      rows: [{ ...tokenRow, revoked_at: new Date(AT),
        revoke_reason: "rotated", replaced_by_hash: hashSecret("next") }] },
    { match: "UPDATE sso_tokens SET revoked_at = $3", rows: [] },
    { match: "WHERE family_id = $1", rows: [{ token_hash: "a" }, { token_hash: "b" }] },
  ]);
  const rotated = await store.rotateToken(
    tokenRow.token_hash, hashSecret("next"), { at: AT });
  assert.equal(rotated.revokeReason, "rotated");
  assert.equal(await store.rotateToken(
    tokenRow.token_hash, hashSecret("next2"), { at: AT }), null);
  assert.equal(await store.revokeFamily("fam_1", "refresh_reuse", { at: AT }), 2);
});

test("hydrate restores clients/codes/tokens/consents and kill-switch flags", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM sso_clients ORDER BY", rows: [clientRow] },
    { match: "FROM sso_authorization_codes ORDER BY", rows: [codeRow] },
    { match: "FROM sso_tokens ORDER BY", rows: [tokenRow] },
    { match: "FROM sso_consents ORDER BY", rows: [{
      user_id: "user-1", client_id: "sso_client_1", scopes: ["openid"],
      granted_at: new Date(AT), updated_at: new Date(AT),
      scope_expires_at: { openid: LATER }, expires_at: new Date(LATER) }] },
    { match: "FROM sso_audit_log ORDER BY", rows: [] },
    { match: "FROM sso_kill_switch_history", rows: [{
      flag: "tokenIssuance", value: false, actor_id: "ops-1",
      reason: "incident", created_at: new Date(AT) }] },
  ]);
  const service = await store.hydrate({ serviceOptions: { now: () => Date.parse(AT) } });
  assert.equal(queue.length, 0);
  assert.deepEqual(service.store.counts(),
    { clients: 1, codes: 1, tokens: 1, consents: 1, auditEvents: 0 });
  // No plaintext anywhere in the at-rest snapshot.
  const dump = JSON.stringify(service.store.snapshot());
  for (const plaintext of ["the-secret", "the-code", "the-refresh"]) {
    assert.equal(dump.includes(plaintext), false);
  }
  assert.equal(service.killSwitch.isEnabled("tokenIssuance"), false);
  assert.equal(service.killSwitch.isEnabled("authorization"), true);
});

test("migration 0002 persists kill-switch history", () => {
  const up = readFileSync(new URL(
    "../migrations/0002_sso_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0002_sso_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE sso_kill_switch_history/);
  assert.match(down, /DROP TABLE IF EXISTS sso_kill_switch_history/);
});
