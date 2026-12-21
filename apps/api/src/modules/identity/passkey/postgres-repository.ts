import { IdentityError } from "../errors.ts";
import type { PostgresDbPort } from "../postgres-repository.ts";
import { MAX_STORED_CHALLENGES } from "./types.ts";
import type {
  PasskeyCredential,
  PasskeyRepository,
  RevokeCredentialResult,
  WebAuthnChallenge,
} from "./types.ts";

/**
 * PostgreSQL PasskeyRepository over the same injected db port as
 * PostgresIdentityRepository (design 2.10). Requires migration
 * 0007_passkey applied. The adapter is injected, never constructed
 * here, so this module keeps zero runtime dependencies and tests
 * drive it over a recording fake pool.
 *
 * Atomicity, honoured in SQL, never read-then-write where a race
 * could break it:
 * - consumeChallenge: one conditional UPDATE ... RETURNING; exactly
 *   one racer gets the row, however many present the same challenge.
 * - insertCredential: one transaction serialised on the account row
 *   lock — duplicate check, live-cap count and INSERT together, so
 *   parallel finishes cannot exceed the cap; the credential_id unique
 *   index is the backstop against two accounts claiming one
 *   credential, and a unique violation maps to the same
 *   IDENTITY_DUPLICATE signal the in-memory repository gives.
 * - reserveUserHandle: INSERT ... ON CONFLICT DO NOTHING RETURNING,
 *   then SELECT when another call won — exactly one handle per
 *   account however many first registrations overlap.
 * - revokeCredential: conditional UPDATE on the owner's live row; only
 *   when it matched nothing does one SELECT tell already_revoked from
 *   not_found (missing and another account's stay indistinguishable).
 * - recordAuthentication: conditional UPDATE raising sign_count only
 *   while the stored count is below the presented one (or both zero);
 *   RETURNING decides, so a replayed counter cannot win twice.
 * - insertChallenge serialises on a transaction-scoped advisory lock,
 *   then deletes a bounded batch of expired challenges and any rows
 *   beyond MAX_STORED_CHALLENGES in the same transaction, so the
 *   public options endpoint cannot grow the table without bound and
 *   the cap is exact under concurrency — the same cap the in-memory
 *   adapter enforces.
 *
 * Real-PostgreSQL application is NOT proven here (design section 6):
 * the evidence is SQL shape over a recording fake pool plus the
 * in-memory reference semantics.
 */

const CREDENTIAL_COLS =
  "id, account_id, credential_id, user_handle, public_key_cose, cose_alg, " +
  "sign_count, transports, aaguid, backup_eligible, backup_state, label, " +
  "created_at, last_used_at, revoked_at, clone_suspected_at";
const CHALLENGE_COLS =
  "id, challenge_hash, purpose, account_id, user_handle, created_at, expires_at, used_at";

/** pg returns Date for timestamptz; fakes may return ISO strings. */
function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value as string).toISOString();
}
function isoOpt(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : iso(value);
}

function toCredential(r: any): PasskeyCredential {
  return {
    id: r.id,
    accountId: r.account_id,
    credentialId: r.credential_id,
    userHandle: r.user_handle,
    // BYTEA arrives as Buffer from pg; stored form is base64url text.
    publicKeyCose: Buffer.isBuffer(r.public_key_cose)
      ? r.public_key_cose.toString("base64url")
      : String(r.public_key_cose),
    coseAlg: Number(r.cose_alg) as PasskeyCredential["coseAlg"],
    signCount: Number(r.sign_count),
    transports: Array.isArray(r.transports) ? [...r.transports] : [],
    aaguid: r.aaguid,
    backupEligible: r.backup_eligible === true,
    backupState: r.backup_state === true,
    label: r.label,
    createdAt: iso(r.created_at),
    lastUsedAt: isoOpt(r.last_used_at),
    revokedAt: isoOpt(r.revoked_at),
    cloneSuspectedAt: isoOpt(r.clone_suspected_at),
  };
}

function toChallenge(r: any): WebAuthnChallenge {
  return {
    id: r.id,
    challengeHash: r.challenge_hash,
    purpose: r.purpose,
    accountId: r.account_id ?? null,
    userHandle: r.user_handle ?? null,
    createdAt: iso(r.created_at),
    expiresAt: iso(r.expires_at),
    usedAt: isoOpt(r.used_at),
  };
}

/** pg error behind the packages/db DbError wrapper (or the error itself). */
function isUniqueViolation(err: any): boolean {
  return (err?.cause ?? err)?.code === "23505";
}

export class PostgresPasskeyRepository implements PasskeyRepository {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresPasskeyRepository needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async insertChallenge(challenge: WebAuthnChallenge, nowIso: string): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        // Serialise challenge inserts so the stored-challenge cap is
        // exact under concurrency: without this, two transactions
        // each evict to the rows they can see and both insert,
        // landing above MAX_STORED_CHALLENGES.
        await tx.query(
          "SELECT pg_advisory_xact_lock(hashtext('identity_webauthn_challenges'))",
        );
        // Bounded expired-challenge cleanup rides the insert (2.2).
        await tx.query(
          "DELETE FROM identity_webauthn_challenges WHERE id IN (" +
            "SELECT id FROM identity_webauthn_challenges " +
            "WHERE expires_at <= $1 ORDER BY expires_at LIMIT 100)",
          [nowIso],
        );
        await tx.query(
          "DELETE FROM identity_webauthn_challenges WHERE id IN (" +
            "SELECT id FROM identity_webauthn_challenges " +
            "ORDER BY created_at DESC, id DESC OFFSET $1)",
          [MAX_STORED_CHALLENGES - 1],
        );
        await tx.query(
          `INSERT INTO identity_webauthn_challenges (${CHALLENGE_COLS}) ` +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [challenge.id, challenge.challengeHash, challenge.purpose,
            challenge.accountId, challenge.userHandle, challenge.createdAt, challenge.expiresAt,
            challenge.usedAt ?? null],
        );
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "challenge" });
      }
      throw err;
    }
  }

  async consumeChallenge(
    challengeHash: string, nowIso: string,
  ): Promise<WebAuthnChallenge | null> {
    const result = await this.db.query(
      "UPDATE identity_webauthn_challenges SET used_at = $2 " +
        "WHERE challenge_hash = $1 AND used_at IS NULL AND expires_at > $2 " +
        `RETURNING ${CHALLENGE_COLS}`,
      [challengeHash, nowIso],
    );
    return result.rows.length > 0 ? toChallenge(result.rows[0]) : null;
  }

  async insertCredential(
    credential: PasskeyCredential, maxLivePerAccount: number,
  ): Promise<void> {
    // Fail closed: a missing/NaN/non-integer cap must never mean
    // "no cap" (count >= undefined is false).
    if (!Number.isInteger(maxLivePerAccount) || maxLivePerAccount < 1) {
      throw new TypeError(
        `maxLivePerAccount must be an integer >= 1, got ${maxLivePerAccount}`);
    }
    try {
      await this.db.transaction(async (tx) => {
        // Serialise per account: duplicate check, cap count and insert
        // must not interleave with a parallel finish (design 2.3).
        const account = await tx.query(
          "SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
          [credential.accountId],
        );
        if (account.rows.length === 0) {
          // Honest failure for direct callers instead of a raw FK
          // violation (23503) from the credential insert.
          throw new IdentityError("ACCOUNT_NOT_FOUND");
        }
        const duplicate = await tx.query(
          "SELECT id FROM identity_passkey_credentials WHERE credential_id = $1",
          [credential.credentialId],
        );
        if (duplicate.rows.length > 0) {
          throw new IdentityError("IDENTITY_DUPLICATE", { field: "credentialId" });
        }
        const live = await tx.query(
          "SELECT COUNT(*) AS count FROM identity_passkey_credentials " +
            "WHERE account_id = $1 AND revoked_at IS NULL",
          [credential.accountId],
        );
        if (Number(live.rows[0]?.count ?? 0) >= maxLivePerAccount) {
          throw new IdentityError("VALIDATION_ERROR",
            { field: "passkey", reason: "limit_reached" });
        }
        await tx.query(
          `INSERT INTO identity_passkey_credentials (${CREDENTIAL_COLS}) ` +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
          [credential.id, credential.accountId, credential.credentialId,
            credential.userHandle,
            Buffer.from(credential.publicKeyCose, "base64url"),
            credential.coseAlg, credential.signCount, credential.transports,
            credential.aaguid, credential.backupEligible, credential.backupState,
            credential.label, credential.createdAt,
            credential.lastUsedAt ?? null, credential.revokedAt ?? null,
            credential.cloneSuspectedAt ?? null],
        );
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "credentialId" });
      }
      throw err;
    }
  }

  async reserveUserHandle(accountId: string, candidate: string): Promise<string> {
    const inserted = await this.db.query(
      "INSERT INTO identity_passkey_user_handles (account_id, user_handle) " +
        "VALUES ($1, $2) ON CONFLICT (account_id) DO NOTHING " +
        "RETURNING user_handle",
      [accountId, candidate],
    );
    if (inserted.rows.length > 0) return String(inserted.rows[0].user_handle);
    const existing = await this.db.query(
      "SELECT user_handle FROM identity_passkey_user_handles WHERE account_id = $1",
      [accountId],
    );
    if (existing.rows.length === 0) {
      // The row vanished between insert and select (account deleted):
      // fail honestly instead of inventing a handle.
      throw new IdentityError("ACCOUNT_NOT_FOUND");
    }
    return String(existing.rows[0].user_handle);
  }

  async findCredentialByCredentialId(
    credentialId: string,
  ): Promise<PasskeyCredential | null> {
    const result = await this.db.query(
      `SELECT ${CREDENTIAL_COLS} FROM identity_passkey_credentials ` +
        "WHERE credential_id = $1",
      [credentialId],
    );
    return result.rows.length > 0 ? toCredential(result.rows[0]) : null;
  }

  async listCredentialsByAccount(accountId: string): Promise<PasskeyCredential[]> {
    const result = await this.db.query(
      `SELECT ${CREDENTIAL_COLS} FROM identity_passkey_credentials ` +
        "WHERE account_id = $1 ORDER BY created_at DESC, id DESC",
      [accountId],
    );
    return result.rows.map(toCredential);
  }

  async findUserHandleByAccount(accountId: string): Promise<string | null> {
    const result = await this.db.query(
      "SELECT user_handle FROM identity_passkey_user_handles WHERE account_id = $1",
      [accountId],
    );
    return result.rows.length > 0 ? String(result.rows[0].user_handle) : null;
  }

  async countLiveCredentials(accountId: string): Promise<number> {
    const result = await this.db.query(
      "SELECT COUNT(*) AS count FROM identity_passkey_credentials " +
        "WHERE account_id = $1 AND revoked_at IS NULL",
      [accountId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async revokeCredential(
    accountId: string, credentialRowId: string, nowIso: string,
  ): Promise<RevokeCredentialResult> {
    const updated = await this.db.query(
      "UPDATE identity_passkey_credentials SET revoked_at = $3 " +
        "WHERE id = $1 AND account_id = $2 AND revoked_at IS NULL RETURNING id",
      [credentialRowId, accountId, nowIso],
    );
    if (updated.rows.length > 0) return "revoked";
    const existing = await this.db.query(
      "SELECT revoked_at FROM identity_passkey_credentials " +
        "WHERE id = $1 AND account_id = $2",
      [credentialRowId, accountId],
    );
    return existing.rows.length > 0 ? "already_revoked" : "not_found";
  }

  async recordAuthentication(
    credentialRowId: string, presentedSignCount: number, nowIso: string,
  ): Promise<boolean> {
    const result = await this.db.query(
      "UPDATE identity_passkey_credentials " +
        "SET sign_count = $2, last_used_at = $3 " +
        "WHERE id = $1 AND revoked_at IS NULL " +
        "AND (sign_count < $2 OR (sign_count = 0 AND $2 = 0)) RETURNING id",
      [credentialRowId, presentedSignCount, nowIso],
    );
    return result.rows.length > 0;
  }

  async markCloneSuspected(credentialRowId: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_passkey_credentials SET clone_suspected_at = $2 " +
        "WHERE id = $1 AND clone_suspected_at IS NULL",
      [credentialRowId, nowIso],
    );
  }
}
