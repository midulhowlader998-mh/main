import { SsoError } from "./errors.js";
import { SsoService } from "./service.js";
import { SsoStore } from "./store.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for SSO over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresSsoStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions }); // SsoService
 * Requires migrations 0001 + 0002 applied (0002 persists the
 * kill-switch history).
 *
 * Honest scope: SsoService is synchronous over the in-memory
 * SsoStore, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate() loads a snapshot at boot and the write
 * methods persist each record in the exact shapes the service
 * produces. Wiring every service mutation through to these writes
 * (or making the service async) is host/coordinator work; nothing
 * here claims the live service is already database-backed, and no
 * live PostgreSQL has been exercised by the tests (recording fake
 * pool).
 *
 * Secrets: only SHA-256 hashes cross this layer, exactly as 0001
 * requires. Methods refuse records carrying plaintext-shaped fields
 * (clientSecret/code/token/accessToken/refreshToken) before any SQL,
 * and audit details are refused if they name a secret/code/token/
 * hash field. consumeCode and rotateToken are conditional updates,
 * so a code can be exchanged once and a refresh token rotated once
 * even under racing requests; replay/reuse detection stays in the
 * service, which reads the returned record state.
 *
 * Isolation: no tenant_id and no RLS in 0001 (clients/users are the
 * isolation unit), so this adapter must only run on the service
 * connection, never a user-facing one.
 */

const CLIENT_COLS =
  "client_id, owner_id, name, client_type, secret_hash, redirect_uris, " +
  "allowed_scopes, homepage_url, logo_url, status, created_at, updated_at";
const CODE_COLS =
  "code_hash, client_id, user_id, redirect_uri, scopes, nonce, " +
  "code_challenge, family_id, created_at, expires_at, used_at, " +
  "revoked_at, revoke_reason";
const TOKEN_COLS =
  "token_hash, kind, client_id, user_id, scopes, nonce, family_id, " +
  "family_expires_at, created_at, expires_at, revoked_at, revoke_reason, " +
  "replaced_by_hash";
const CONSENT_COLS =
  "user_id, client_id, scopes, granted_at, updated_at, scope_expires_at, expires_at";

const PLAINTEXT_FIELDS = ["clientSecret", "code", "token", "accessToken",
  "refreshToken", "password"];

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function refusePlaintext(record) {
  for (const field of PLAINTEXT_FIELDS) {
    if (field in record) {
      throw new SsoError("INVALID_REQUEST",
        `sso persistence is hash-only; refusing plaintext field: ${field}`);
    }
  }
}

function toClient(r) {
  return {
    clientId: r.client_id, ownerId: r.owner_id, name: r.name,
    clientType: r.client_type, secretHash: r.secret_hash ?? null,
    redirectUris: [...(r.redirect_uris ?? [])],
    allowedScopes: [...(r.allowed_scopes ?? [])],
    homepageUrl: r.homepage_url ?? null, logoUrl: r.logo_url ?? null,
    status: r.status, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toCode(r) {
  return {
    codeHash: r.code_hash, clientId: r.client_id, userId: r.user_id,
    redirectUri: r.redirect_uri, scopes: [...(r.scopes ?? [])],
    nonce: r.nonce ?? null, codeChallenge: r.code_challenge,
    familyId: r.family_id, createdAt: iso(r.created_at),
    expiresAt: iso(r.expires_at), usedAt: isoOpt(r.used_at),
    revokedAt: isoOpt(r.revoked_at), revokeReason: r.revoke_reason ?? null,
  };
}
function toToken(r) {
  return {
    tokenHash: r.token_hash, kind: r.kind, clientId: r.client_id,
    userId: r.user_id, scopes: [...(r.scopes ?? [])],
    nonce: r.nonce ?? null, familyId: r.family_id,
    familyExpiresAt: iso(r.family_expires_at),
    createdAt: iso(r.created_at), expiresAt: iso(r.expires_at),
    revokedAt: isoOpt(r.revoked_at), revokeReason: r.revoke_reason ?? null,
    replacedByHash: r.replaced_by_hash ?? null,
  };
}
function toConsent(r) {
  return {
    userId: r.user_id, clientId: r.client_id,
    scopes: [...(r.scopes ?? [])],
    scopeExpiresAt: structuredClone(r.scope_expires_at ?? {}),
    expiresAt: iso(r.expires_at), grantedAt: iso(r.granted_at),
    updatedAt: iso(r.updated_at),
  };
}

function mapDbError(err) {
  if (err instanceof SsoError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    return new SsoError("CONFLICT",
      `unique constraint violated (${String(cause.constraint ?? "unknown")}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresSsoStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresSsoStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---- clients ----

  async upsertClient(client) {
    refusePlaintext(client);
    return this.#guard(async () => {
      const sets = CLIENT_COLS.split(", ")
        .filter((col) => col !== "client_id" && col !== "created_at")
        .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
      const { rows } = await this.db.query(
        `INSERT INTO sso_clients (${CLIENT_COLS}) VALUES (${placeholders(12)}) ` +
          `ON CONFLICT (client_id) DO UPDATE SET ${sets} RETURNING ${CLIENT_COLS}`,
        [client.clientId, client.ownerId, client.name, client.clientType,
          client.secretHash ?? null, JSON.stringify(client.redirectUris),
          client.allowedScopes, client.homepageUrl ?? null,
          client.logoUrl ?? null, client.status, client.createdAt,
          client.updatedAt]);
      return toClient(rows[0]);
    });
  }

  // ---- authorization codes ----

  async insertCode(record) {
    refusePlaintext(record);
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `INSERT INTO sso_authorization_codes (${CODE_COLS}) ` +
          `VALUES (${placeholders(13)}) RETURNING ${CODE_COLS}`,
        [record.codeHash, record.clientId, record.userId, record.redirectUri,
          record.scopes, record.nonce ?? null, record.codeChallenge,
          record.familyId, record.createdAt, record.expiresAt,
          record.usedAt ?? null, record.revokedAt ?? null,
          record.revokeReason ?? null]);
      return toCode(rows[0]);
    });
  }

  async getCodeByHash(codeHash) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${CODE_COLS} FROM sso_authorization_codes WHERE code_hash = $1`,
        [codeHash]);
      return rows.length ? toCode(rows[0]) : null;
    });
  }

  /**
   * Single-use exchange gate: marks the code used only if it is
   * unused, unrevoked and unexpired. Returns the record, or null
   * when the race/state was lost (caller re-reads for replay logic).
   */
  async consumeCode(codeHash, { at } = {}) {
    return this.#guard(async () => {
      const now = at ?? new Date().toISOString();
      const { rows } = await this.db.query(
        "UPDATE sso_authorization_codes SET used_at = $2 " +
          "WHERE code_hash = $1 AND used_at IS NULL AND revoked_at IS NULL " +
          `AND expires_at > $2 RETURNING ${CODE_COLS}`,
        [codeHash, now]);
      return rows.length ? toCode(rows[0]) : null;
    });
  }

  /** Kill an unused code; false when used/revoked/expired/absent. */
  async revokeCode(codeHash, reason, { at } = {}) {
    return this.#guard(async () => {
      const now = at ?? new Date().toISOString();
      const { rows } = await this.db.query(
        "UPDATE sso_authorization_codes SET revoked_at = $2, revoke_reason = $3 " +
          "WHERE code_hash = $1 AND used_at IS NULL AND revoked_at IS NULL " +
          "AND expires_at > $2 RETURNING code_hash",
        [codeHash, now, reason]);
      return rows.length > 0;
    });
  }

  // ---- tokens ----

  async insertToken(record) {
    refusePlaintext(record);
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `INSERT INTO sso_tokens (${TOKEN_COLS}) VALUES (${placeholders(13)}) ` +
          `RETURNING ${TOKEN_COLS}`,
        [record.tokenHash, record.kind, record.clientId, record.userId,
          record.scopes, record.nonce ?? null, record.familyId,
          record.familyExpiresAt, record.createdAt, record.expiresAt,
          record.revokedAt ?? null, record.revokeReason ?? null,
          record.replacedByHash ?? null]);
      return toToken(rows[0]);
    });
  }

  async getTokenByHash(tokenHash) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${TOKEN_COLS} FROM sso_tokens WHERE token_hash = $1`,
        [tokenHash]);
      return rows.length ? toToken(rows[0]) : null;
    });
  }

  /** Conditional revoke; false when already revoked/absent. */
  async revokeToken(tokenHash, reason, { at } = {}) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE sso_tokens SET revoked_at = $2, revoke_reason = $3 " +
          "WHERE token_hash = $1 AND revoked_at IS NULL RETURNING token_hash",
        [tokenHash, at ?? new Date().toISOString(), reason]);
      return rows.length > 0;
    });
  }

  /**
   * Refresh rotation gate: only a live, never-rotated refresh token
   * can rotate, exactly once. Returns the old record or null.
   */
  async rotateToken(tokenHash, replacedByHash, { at } = {}) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE sso_tokens SET revoked_at = $3, revoke_reason = 'rotated', " +
          "replaced_by_hash = $2 WHERE token_hash = $1 AND kind = 'refresh' " +
          "AND revoked_at IS NULL AND replaced_by_hash IS NULL " +
          `RETURNING ${TOKEN_COLS}`,
        [tokenHash, replacedByHash, at ?? new Date().toISOString()]);
      return rows.length ? toToken(rows[0]) : null;
    });
  }

  /** Revoke every live token in a family; returns how many fell. */
  async revokeFamily(familyId, reason, { at } = {}) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE sso_tokens SET revoked_at = $3, revoke_reason = $2 " +
          "WHERE family_id = $1 AND revoked_at IS NULL RETURNING token_hash",
        [familyId, reason, at ?? new Date().toISOString()]);
      return rows.length;
    });
  }

  // ---- consents ----

  async upsertConsent(consent) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `INSERT INTO sso_consents (${CONSENT_COLS}) VALUES (${placeholders(7)}) ` +
          "ON CONFLICT (user_id, client_id) DO UPDATE SET " +
          "scopes = EXCLUDED.scopes, updated_at = EXCLUDED.updated_at, " +
          "scope_expires_at = EXCLUDED.scope_expires_at, " +
          `expires_at = EXCLUDED.expires_at RETURNING ${CONSENT_COLS}`,
        [consent.userId, consent.clientId, consent.scopes, consent.grantedAt,
          consent.updatedAt, JSON.stringify(consent.scopeExpiresAt ?? {}),
          consent.expiresAt]);
      return toConsent(rows[0]);
    });
  }

  async deleteConsent(userId, clientId) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "DELETE FROM sso_consents WHERE user_id = $1 AND client_id = $2 " +
          "RETURNING user_id",
        [userId, clientId]);
      return rows.length > 0;
    });
  }

  // ---- audit + kill switch ----

  async insertAudit(event) {
    const { type, at, userId = null, clientId = null, ...detail } = event;
    for (const key of Object.keys(detail)) {
      if (/^(secret|token|code|hash|password|clientSecret|accessToken|refreshToken|codeHash|tokenHash|secretHash)$/i.test(key)) {
        throw new SsoError("INVALID_REQUEST",
          `sso audit detail must never carry credentials; refusing field: ${key}`);
      }
    }
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO sso_audit_log (type, user_id, client_id, detail, created_at) " +
          `VALUES (${placeholders(5)})`,
        [type, userId, clientId, JSON.stringify(detail), at]);
    });
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO sso_kill_switch_history (flag, value, actor_id, reason, created_at) " +
          `VALUES (${placeholders(5)})`,
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const clients = await this.db.query(
        `SELECT ${CLIENT_COLS} FROM sso_clients ORDER BY created_at, client_id`);
      const codes = await this.db.query(
        `SELECT ${CODE_COLS} FROM sso_authorization_codes ORDER BY created_at, code_hash`);
      const tokens = await this.db.query(
        `SELECT ${TOKEN_COLS} FROM sso_tokens ORDER BY created_at, token_hash`);
      const consents = await this.db.query(
        `SELECT ${CONSENT_COLS} FROM sso_consents ORDER BY granted_at, user_id, client_id`);
      const audit = await this.db.query(
        "SELECT type, user_id, client_id, detail, created_at " +
          "FROM sso_audit_log ORDER BY id");
      const killSwitch = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM sso_kill_switch_history ORDER BY id");
      return {
        clients: clients.rows.map(toClient),
        codes: codes.rows.map(toCode),
        tokens: tokens.rows.map(toToken),
        consents: consents.rows.map(toConsent),
        audit: audit.rows.map((r) => ({
          type: r.type, at: iso(r.created_at),
          ...(r.user_id ? { userId: r.user_id } : {}),
          ...(r.client_id ? { clientId: r.client_id } : {}),
          ...structuredClone(r.detail ?? {}),
        })),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor_id,
          reason: r.reason ?? null, at: iso(r.created_at),
        })),
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const store = new SsoStore();
    for (const client of snapshot.clients) store.putClient(client);
    for (const code of snapshot.codes) store.putCode(code);
    for (const token of snapshot.tokens) store.putToken(token);
    for (const consent of snapshot.consents) store.putConsent(consent);
    store.audit = snapshot.audit;
    const killSwitch = serviceOptions.killSwitch ?? new KillSwitch();
    for (const record of snapshot.killSwitchHistory) {
      killSwitch.flags[record.flag] = record.value;
    }
    killSwitch.history = snapshot.killSwitchHistory;
    return new SsoService({ ...serviceOptions, store, killSwitch });
  }
}

export function createPostgresSsoStore(db) {
  return new PostgresSsoStore(db);
}
