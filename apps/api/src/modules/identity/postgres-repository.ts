import { IdentityError } from "./errors.ts";
import { KillSwitch, type KillSwitchRecord } from "./kill-switch.ts";
import type {
  Account,
  BackupCode,
  ContactChannel,
  ContactKind,
  EmailVerification,
  IdentityRepository,
  InsertSessionResult,
  LoginFailureOutcome,
  LoginFailurePolicy,
  MfaChallenge,
  MfaCredential,
  Profile,
  RecoveryToken,
  RegistrationBundle,
  Session,
  TermsAcceptanceRecord,
  TrustedDevice,
  VerificationRequest,
} from "./types.ts";

/**
 * PostgreSQL IdentityRepository over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const repo = new PostgresIdentityRepository(
 *     createPostgresAdapter({ env: process.env }));
 * The adapter is injected, never constructed here, so this module keeps
 * zero runtime dependencies and tests drive the real packages/db adapter
 * over a recording fake pool. Requires migrations 0001 + 0002 + 0003
 * + 0004 + 0005 applied (0002 aligns contacts/token-state with design
 * 7.2-7.4; 0003 adds session tenant binding/last-rotation; 0004 adds
 * MFA + session activity/step-up stamps, SEC-30; 0005 adds MFA login
 * challenges SEC-35, kill-switch history and the terms registry;
 * 0006 adds the SEC-36 terms content hash / consent kind — the terms
 * queries below fall back to the 0005 shape until it lands, so boot
 * never breaks on a not-yet-migrated database).
 *
 * Atomicity contract from types.ts, honoured in SQL, never read-then-write
 * where a race could break it:
 * - consume* / consumeBackupCode: one conditional UPDATE ... RETURNING;
 *   exactly one racer gets the row.
 * - recordFailedLogin: one UPDATE computing count/lock from the stored
 *   row; a running lock neither counts nor extends.
 * - candidate insert / promote: one transaction serialised on the
 *   account row lock, so candidate+delivered can never multiply.
 * - trusted devices (login design 8.1/8.2): insert + cap pruning in
 *   one transaction serialised on the account row lock; revoking one
 *   device is a conditional UPDATE ... RETURNING whose row decides
 *   the boolean claim, so exactly one concurrent rotation wins.
 * - sessions (session design 2.2/2.4/2.5/2.7, Wave 22 parity with
 *   the in-memory reference): insert is a plain INSERT (never an
 *   upsert — a duplicate id/tokenHash is IDENTITY_DUPLICATE), with
 *   live-cap pruning + ended-row cleanup in one transaction
 *   serialised on the account row lock when the caller passes the
 *   pruning parameters; rotation, all-revoke and tenant binding
 *   are conditional single-statement UPDATEs whose RETURNING
 *   decides; single revoke is a conditional UPDATE plus, only
 *   when it matched nothing, one SELECT to tell already_revoked
 *   from not_found. There is no generic updateSession copy path:
 *   activity/step-up stamps are conditional single-statement
 *   UPDATEs on the account's own live session only, GREATEST
 *   keeping stamps from moving backwards, so a stale copy can
 *   never revive a dead session.
 * - insertRegistration: one transaction; advisory locks on each contact
 *   value serialise against verified-contact writes, and the partial
 *   unique indexes are the backstop. Handle is reported only when no
 *   email/verified-contact duplicate exists (enumeration safety).
 * Unique violations from packages/db arrive wrapped (DbError with the pg
 * error as `cause`); mapping reads code/constraint from either layer.
 */

export interface PostgresDbPort {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
  transaction<T>(fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
}

const ACCOUNT_COLS =
  "id, email, phone, handle, password_hash, status, email_verified, " +
  "verification_level, date_of_birth, terms_version, failed_login_attempts, " +
  "locked_until, lockout_level, last_failed_login_at, created_at, updated_at, closed_at";
const PROFILE_COLS = "account_id, display_name, bio, locale, avatar_url, updated_at";
const CONTACT_COLS =
  "id, account_id, kind, value, verified, created_at, claim_expires_at, claim_invalidated_at";
const SESSION_COLS =
  "id, account_id, token_hash, device_label, created_at, expires_at, revoked_at, " +
  "tenant_id, last_rotated_at, last_activity_at, step_up_verified_at";
// Trusted devices share the session column shape; the table's extra
// last_used_at is neither read nor written (no such port field).
const TRUSTED_DEVICE_COLS =
  "id, account_id, token_hash, device_label, created_at, expires_at, revoked_at";
const RECOVERY_COLS =
  "id, account_id, token_hash, state, created_at, expires_at, used_at, invalidated_at";
const VERIFICATION_COLS =
  "id, account_id, email, token_hash, state, created_at, expires_at, used_at, superseded_at";
const BACKUP_COLS = "id, account_id, code_hash, created_at, used_at";
const MFA_COLS =
  "account_id, secret_ciphertext, status, last_used_step, failed_attempts, " +
  "locked_until, created_at, confirmed_at, updated_at";
const REQUEST_COLS = "id, account_id, requested_level, evidence_ref, status, created_at";
const CHALLENGE_COLS =
  "id, account_id, token_hash, device_label, remember_me, trusted, " +
  "failed_attempts, created_at, expires_at, used_at, invalidated_at";

/** pg returns Date for timestamptz; fakes may return ISO strings. */
function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value as string).toISOString();
}
function isoOpt(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : iso(value);
}
function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function toAccount(r: any): Account {
  return {
    id: r.id, email: r.email, phone: r.phone ?? undefined, handle: r.handle,
    passwordHash: r.password_hash, status: r.status,
    emailVerified: r.email_verified, verificationLevel: r.verification_level,
    dateOfBirth: dateOnly(r.date_of_birth), termsVersion: r.terms_version,
    failedLoginAttempts: r.failed_login_attempts,
    lockedUntil: isoOpt(r.locked_until), lockoutLevel: r.lockout_level,
    lastFailedLoginAt: isoOpt(r.last_failed_login_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    closedAt: isoOpt(r.closed_at),
  };
}
function accountParams(a: Account): unknown[] {
  return [a.id, a.email, a.phone ?? null, a.handle, a.passwordHash, a.status,
    a.emailVerified, a.verificationLevel, a.dateOfBirth, a.termsVersion,
    a.failedLoginAttempts, a.lockedUntil ?? null, a.lockoutLevel,
    a.lastFailedLoginAt ?? null, a.createdAt, a.updatedAt, a.closedAt ?? null];
}
const ACCOUNT_INSERT =
  `INSERT INTO identity_accounts (${ACCOUNT_COLS}) ` +
  "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)";

function toProfile(r: any): Profile {
  return {
    accountId: r.account_id, displayName: r.display_name, bio: r.bio,
    locale: r.locale, avatarUrl: r.avatar_url ?? null, updatedAt: iso(r.updated_at),
  };
}
function toContact(r: any): ContactChannel {
  return {
    id: r.id, accountId: r.account_id, kind: r.kind, value: r.value,
    verified: r.verified, createdAt: iso(r.created_at),
    claimExpiresAt: isoOpt(r.claim_expires_at),
    claimInvalidatedAt: isoOpt(r.claim_invalidated_at),
  };
}
function contactParams(c: ContactChannel): unknown[] {
  return [c.id, c.accountId, c.kind, c.value, c.verified, c.createdAt,
    c.claimExpiresAt ?? null, c.claimInvalidatedAt ?? null];
}
function toSession(r: any): Session {
  return {
    id: r.id, accountId: r.account_id, tokenHash: r.token_hash,
    deviceLabel: r.device_label, createdAt: iso(r.created_at),
    expiresAt: iso(r.expires_at), revokedAt: isoOpt(r.revoked_at),
    tenantId: r.tenant_id ?? null,
    lastRotatedAt: isoOpt(r.last_rotated_at) ?? null,
    lastActivityAt: isoOpt(r.last_activity_at) ?? null,
    stepUpVerifiedAt: isoOpt(r.step_up_verified_at) ?? null,
  };
}
function toTrustedDevice(r: any): TrustedDevice {
  return {
    id: r.id, accountId: r.account_id, tokenHash: r.token_hash,
    deviceLabel: r.device_label, createdAt: iso(r.created_at),
    expiresAt: iso(r.expires_at), revokedAt: isoOpt(r.revoked_at),
  };
}
function toRecovery(r: any): RecoveryToken {
  return {
    id: r.id, accountId: r.account_id, tokenHash: r.token_hash, state: r.state,
    createdAt: iso(r.created_at), expiresAt: iso(r.expires_at),
    usedAt: isoOpt(r.used_at), invalidatedAt: isoOpt(r.invalidated_at),
  };
}
function toVerification(r: any): EmailVerification {
  return {
    id: r.id, accountId: r.account_id, email: r.email, tokenHash: r.token_hash,
    state: r.state, createdAt: iso(r.created_at), expiresAt: iso(r.expires_at),
    usedAt: isoOpt(r.used_at), supersededAt: isoOpt(r.superseded_at),
  };
}
function toBackup(r: any): BackupCode {
  return {
    id: r.id, accountId: r.account_id, codeHash: r.code_hash,
    createdAt: iso(r.created_at), usedAt: isoOpt(r.used_at),
  };
}
function toMfa(r: any): MfaCredential {
  return {
    accountId: r.account_id, secretCiphertext: r.secret_ciphertext,
    status: r.status,
    lastUsedStep: r.last_used_step === null || r.last_used_step === undefined
      ? null : Number(r.last_used_step),
    failedAttempts: Number(r.failed_attempts),
    lockedUntil: isoOpt(r.locked_until),
    createdAt: iso(r.created_at), confirmedAt: isoOpt(r.confirmed_at),
    updatedAt: iso(r.updated_at),
  };
}
function toChallenge(r: any): MfaChallenge {
  return {
    id: r.id, accountId: r.account_id, tokenHash: r.token_hash,
    deviceLabel: r.device_label, rememberMe: r.remember_me === true,
    trusted: r.trusted === true, failedAttempts: Number(r.failed_attempts),
    createdAt: iso(r.created_at), expiresAt: iso(r.expires_at),
    usedAt: isoOpt(r.used_at), invalidatedAt: isoOpt(r.invalidated_at),
  };
}
function toRequest(r: any): VerificationRequest {
  return {
    id: r.id, accountId: r.account_id, requestedLevel: r.requested_level,
    evidenceRef: r.evidence_ref, status: r.status, createdAt: iso(r.created_at),
  };
}

/** pg error behind the packages/db DbError wrapper (or the error itself). */
function pgCause(err: any): any {
  return err?.cause ?? err;
}
function isUniqueViolation(err: any): boolean {
  return pgCause(err)?.code === "23505";
}
function constraintOf(err: any): string {
  return String(pgCause(err)?.constraint ?? "");
}

/**
 * Map a unique violation to the port's internal signals. Returns the
 * IdentityError to throw, or null when the violation is not one the port
 * defines (the original DB error then propagates, honestly).
 */
function mapUnique(err: any, opts: { handle?: string; kind?: ContactKind } = {}): IdentityError | null {
  if (!isUniqueViolation(err)) return null;
  const c = constraintOf(err);
  if (c.includes("handle")) {
    return new IdentityError("HANDLE_TAKEN",
      opts.handle ? { handle: opts.handle } : undefined);
  }
  if (c.includes("accounts_email")) {
    return new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
  }
  if (c.includes("contacts_verified") || c.includes("contacts_own")) {
    return new IdentityError("IDENTITY_DUPLICATE", { field: opts.kind ?? "email" });
  }
  if (c.includes("identity_sessions")) {
    // Session id / token-hash clash: the same signal the in-memory
    // repository gives (session design 2.5).
    return new IdentityError("IDENTITY_DUPLICATE", { field: "session" });
  }
  if (c.includes("token_hash")) {
    // Same signal the in-memory repository gives for a token-hash clash.
    return new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
  }
  return null;
}

export class PostgresIdentityRepository implements IdentityRepository {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresIdentityRepository needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  private async lockContact(tx: PostgresDbPort, kind: ContactKind, value: string): Promise<void> {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))",
      [`identity:contact:${kind}:${value}`]);
  }

  async insertRegistration(bundle: RegistrationBundle): Promise<void> {
    const { account, profile, contacts, emailVerification } = bundle;
    try {
      await this.db.transaction(async (tx) => {
        // Serialise against verified-contact writes for every value in
        // the bundle (plus the primary email), in sorted order so two
        // registrations cannot deadlock each other.
        const lockKeys = new Map<string, [ContactKind, string]>();
        lockKeys.set(`email:${account.email}`, ["email", account.email]);
        for (const c of contacts) lockKeys.set(`${c.kind}:${c.value}`, [c.kind, c.value]);
        for (const key of [...lockKeys.keys()].sort()) {
          const [kind, value] = lockKeys.get(key)!;
          await this.lockContact(tx, kind, value);
        }
        // Duplicate checks in the in-memory order: email, verified
        // contacts, handle last (handle is public, duplicates are not).
        const byEmail = await tx.query(
          "SELECT id FROM identity_accounts WHERE email = $1", [account.email]);
        if (byEmail.rows.length) {
          throw new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
        }
        for (const contact of contacts) {
          const verified = await tx.query(
            "SELECT id FROM identity_contacts WHERE kind = $1 AND value = $2 AND verified",
            [contact.kind, contact.value]);
          if (verified.rows.length) {
            throw new IdentityError("IDENTITY_DUPLICATE", { field: contact.kind });
          }
        }
        const byHandle = await tx.query(
          "SELECT id FROM identity_accounts WHERE handle = $1", [account.handle]);
        if (byHandle.rows.length) {
          throw new IdentityError("HANDLE_TAKEN", { handle: account.handle });
        }
        await tx.query(ACCOUNT_INSERT, accountParams(account));
        await tx.query(
          `INSERT INTO identity_profiles (${PROFILE_COLS}) VALUES ($1,$2,$3,$4,$5,$6)`,
          [profile.accountId, profile.displayName, profile.bio, profile.locale,
            profile.avatarUrl, profile.updatedAt]);
        for (const contact of contacts) {
          await tx.query(
            `INSERT INTO identity_contacts (${CONTACT_COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            contactParams(contact));
        }
        await tx.query(
          `INSERT INTO identity_email_verifications (${VERIFICATION_COLS}) ` +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [emailVerification.id, emailVerification.accountId, emailVerification.email,
            emailVerification.tokenHash, emailVerification.state,
            emailVerification.createdAt, emailVerification.expiresAt,
            emailVerification.usedAt ?? null, emailVerification.supersededAt ?? null]);
      });
    } catch (err) {
      if (err instanceof IdentityError) throw err;
      const mapped = mapUnique(err, { handle: account.handle });
      if (mapped?.code === "HANDLE_TAKEN") {
        // A concurrent registration may have taken the email as well;
        // the duplicate signal must win or existence leaks via handle.
        if (await this.findAccountByEmail(account.email)) {
          throw new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
        }
      }
      throw mapped ?? err;
    }
  }

  async insertAccount(account: Account): Promise<void> {
    // Upsert by id, matching the in-memory reference semantics; email /
    // handle uniqueness still applies against OTHER accounts.
    try {
      await this.db.query(
        ACCOUNT_INSERT +
          " ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, phone = EXCLUDED.phone, " +
          "handle = EXCLUDED.handle, password_hash = EXCLUDED.password_hash, " +
          "status = EXCLUDED.status, email_verified = EXCLUDED.email_verified, " +
          "verification_level = EXCLUDED.verification_level, " +
          "date_of_birth = EXCLUDED.date_of_birth, terms_version = EXCLUDED.terms_version, " +
          "failed_login_attempts = EXCLUDED.failed_login_attempts, " +
          "locked_until = EXCLUDED.locked_until, lockout_level = EXCLUDED.lockout_level, " +
          "last_failed_login_at = EXCLUDED.last_failed_login_at, " +
          "created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, " +
          "closed_at = EXCLUDED.closed_at",
        accountParams(account));
    } catch (err) {
      throw mapUnique(err, { handle: account.handle }) ?? err;
    }
  }
  async updateAccount(account: Account): Promise<void> {
    return this.insertAccount(account);
  }
  private async findAccount(column: string, value: string): Promise<Account | undefined> {
    // `column` is an internal literal only, never caller input.
    const { rows } = await this.db.query(
      `SELECT ${ACCOUNT_COLS} FROM identity_accounts WHERE ${column} = $1`, [value]);
    return rows.length ? toAccount(rows[0]) : undefined;
  }
  async findAccountById(id: string): Promise<Account | undefined> {
    return this.findAccount("id", id);
  }
  async findAccountByEmail(email: string): Promise<Account | undefined> {
    return this.findAccount("email", email);
  }
  async findAccountByHandle(handle: string): Promise<Account | undefined> {
    return this.findAccount("handle", handle);
  }

  async markEmailVerified(accountId: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_accounts SET email_verified = true, " +
        "status = CASE WHEN status = 'pending_verification' THEN 'active' ELSE status END, " +
        "verification_level = CASE WHEN verification_level = 'none' THEN 'contact' " +
        "ELSE verification_level END, updated_at = $2 WHERE id = $1",
      [accountId, nowIso]);
  }

  async updatePasswordHash(accountId: string, passwordHash: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_accounts SET password_hash = $2, updated_at = $3 WHERE id = $1",
      [accountId, passwordHash, nowIso]);
  }

  async recordFailedLogin(
    accountId: string,
    nowIso: string,
    policy: LoginFailurePolicy,
  ): Promise<LoginFailureOutcome> {
    // One UPDATE: the new count/lock is computed from the stored row, so
    // concurrent failures cannot lose counts, and the WHERE clause makes
    // a running lock neither count nor extend (design 7.5).
    const within =
      "(last_failed_login_at IS NOT NULL AND " +
      "$2::timestamptz - last_failed_login_at <= " +
      "make_interval(secs => $3::double precision / 1000))";
    const attempts = `(CASE WHEN ${within} THEN failed_login_attempts + 1 ELSE 1 END)`;
    const { rows } = await this.db.query(
      "UPDATE identity_accounts SET " +
        `failed_login_attempts = CASE WHEN ${attempts} >= $4 THEN 0 ELSE ${attempts} END, ` +
        `lockout_level = CASE WHEN ${attempts} >= $4 THEN lockout_level + 1 ELSE lockout_level END, ` +
        `locked_until = CASE WHEN ${attempts} >= $4 THEN $2::timestamptz + ` +
        "make_interval(secs => LEAST($5::double precision * power(2, lockout_level), " +
        "$6::double precision) / 1000) ELSE NULL END, " +
        "last_failed_login_at = $2, updated_at = $2 " +
        "WHERE id = $1 AND (locked_until IS NULL OR locked_until <= $2::timestamptz) " +
        "RETURNING (locked_until IS NOT NULL) AS locked",
      [accountId, nowIso, policy.failedLoginWindowMs, policy.maxFailedLogins,
        policy.lockoutMs, policy.maxLockoutMs]);
    if (rows.length) return { locked: Boolean(rows[0].locked) };
    // No row updated: account missing (not locked) or a lock is running.
    const existing = await this.db.query(
      "SELECT locked_until FROM identity_accounts WHERE id = $1", [accountId]);
    if (!existing.rows.length) return { locked: false };
    const until = existing.rows[0].locked_until;
    return { locked: until !== null && new Date(until).getTime() > new Date(nowIso).getTime() };
  }

  async clearLoginFailures(accountId: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_accounts SET failed_login_attempts = 0, lockout_level = 0, " +
        "locked_until = NULL, last_failed_login_at = NULL, updated_at = $2 WHERE id = $1",
      [accountId, nowIso]);
  }

  async upsertProfile(profile: Profile): Promise<void> {
    await this.db.query(
      `INSERT INTO identity_profiles (${PROFILE_COLS}) VALUES ($1,$2,$3,$4,$5,$6) ` +
        "ON CONFLICT (account_id) DO UPDATE SET display_name = EXCLUDED.display_name, " +
        "bio = EXCLUDED.bio, locale = EXCLUDED.locale, avatar_url = EXCLUDED.avatar_url, " +
        "updated_at = EXCLUDED.updated_at",
      [profile.accountId, profile.displayName, profile.bio, profile.locale,
        profile.avatarUrl, profile.updatedAt]);
  }
  async findProfile(accountId: string): Promise<Profile | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${PROFILE_COLS} FROM identity_profiles WHERE account_id = $1`, [accountId]);
    return rows.length ? toProfile(rows[0]) : undefined;
  }

  async insertContact(contact: ContactChannel): Promise<ContactChannel> {
    try {
      return await this.db.transaction(async (tx) => {
        await this.lockContact(tx, contact.kind, contact.value);
        const own = await tx.query(
          `SELECT ${CONTACT_COLS} FROM identity_contacts ` +
            "WHERE account_id = $1 AND kind = $2 AND value = $3",
          [contact.accountId, contact.kind, contact.value]);
        if (own.rows.length) return toContact(own.rows[0]);
        if (contact.verified) {
          const other = await tx.query(
            "SELECT id FROM identity_contacts WHERE kind = $1 AND value = $2 AND verified",
            [contact.kind, contact.value]);
          if (other.rows.length) {
            throw new IdentityError("IDENTITY_DUPLICATE", { field: contact.kind });
          }
        }
        const inserted = await tx.query(
          `INSERT INTO identity_contacts (${CONTACT_COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ` +
            `ON CONFLICT (account_id, kind, value) DO NOTHING RETURNING ${CONTACT_COLS}`,
          contactParams(contact));
        if (inserted.rows.length) return toContact(inserted.rows[0]);
        const raced = await tx.query(
          `SELECT ${CONTACT_COLS} FROM identity_contacts ` +
            "WHERE account_id = $1 AND kind = $2 AND value = $3",
          [contact.accountId, contact.kind, contact.value]);
        return toContact(raced.rows[0]);
      });
    } catch (err) {
      if (err instanceof IdentityError) throw err;
      throw mapUnique(err, { kind: contact.kind }) ?? err;
    }
  }

  async updateContact(contact: ContactChannel): Promise<void> {
    const upsert = async (q: PostgresDbPort) => {
      await q.query(
        `INSERT INTO identity_contacts (${CONTACT_COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ` +
          "ON CONFLICT (id) DO UPDATE SET account_id = EXCLUDED.account_id, " +
          "kind = EXCLUDED.kind, value = EXCLUDED.value, verified = EXCLUDED.verified, " +
          "created_at = EXCLUDED.created_at, claim_expires_at = EXCLUDED.claim_expires_at, " +
          "claim_invalidated_at = EXCLUDED.claim_invalidated_at",
        contactParams(contact));
    };
    try {
      if (contact.verified) {
        // Becoming the verified owner serialises with registrations and
        // other verified writes for the same value (design 7.2).
        await this.db.transaction(async (tx) => {
          await this.lockContact(tx, contact.kind, contact.value);
          await upsert(tx);
        });
      } else {
        await upsert(this.db);
      }
    } catch (err) {
      throw mapUnique(err, { kind: contact.kind }) ?? err;
    }
  }

  async findVerifiedContact(
    kind: ContactKind,
    value: string,
  ): Promise<ContactChannel | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${CONTACT_COLS} FROM identity_contacts ` +
        "WHERE kind = $1 AND value = $2 AND verified",
      [kind, value]);
    return rows.length ? toContact(rows[0]) : undefined;
  }
  async listContactsByValue(kind: ContactKind, value: string): Promise<ContactChannel[]> {
    const { rows } = await this.db.query(
      `SELECT ${CONTACT_COLS} FROM identity_contacts WHERE kind = $1 AND value = $2 ` +
        "ORDER BY created_at, id",
      [kind, value]);
    return rows.map(toContact);
  }
  async listContacts(accountId: string): Promise<ContactChannel[]> {
    const { rows } = await this.db.query(
      `SELECT ${CONTACT_COLS} FROM identity_contacts WHERE account_id = $1 ` +
        "ORDER BY created_at, id",
      [accountId]);
    return rows.map(toContact);
  }
  async invalidateOtherContactClaims(
    kind: ContactKind,
    value: string,
    keepAccountId: string,
    nowIso: string,
  ): Promise<void> {
    await this.db.query(
      "UPDATE identity_contacts SET claim_invalidated_at = $4 WHERE kind = $1 " +
        "AND value = $2 AND account_id <> $3 AND NOT verified " +
        "AND claim_invalidated_at IS NULL",
      [kind, value, keepAccountId, nowIso]);
  }

  private sessionParams(session: Session): unknown[] {
    // SESSION_COLS has eleven columns; params carry all eleven,
    // tenant binding/rotation (0003) and activity/step-up stamps
    // (0004) included, or PostgreSQL rejects the insert outright.
    return [session.id, session.accountId, session.tokenHash, session.deviceLabel,
      session.createdAt, session.expiresAt, session.revokedAt ?? null,
      session.tenantId ?? null, session.lastRotatedAt ?? null,
      session.lastActivityAt ?? session.createdAt,
      session.stepUpVerifiedAt ?? null];
  }

  /**
   * Session insert with cap pruning + ended-row cleanup (session
   * design 2.4), identical contract to the in-memory reference:
   * plain INSERT (a duplicate id/tokenHash is IDENTITY_DUPLICATE
   * and nothing is stored/pruned/deleted — the transaction rolls
   * back), oldest OTHER live sessions beyond the cap revoked,
   * ended rows older than endedBeforeIso deleted (max 100).
   * Without pruning parameters this is one plain INSERT.
   */
  async insertSession(
    session: Session,
    nowIso: string = session.createdAt,
    maxLivePerAccount?: number,
    endedBeforeIso?: string,
  ): Promise<InsertSessionResult> {
    const insertSql =
      `INSERT INTO identity_sessions (${SESSION_COLS}) ` +
      "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)";
    if (maxLivePerAccount === undefined && endedBeforeIso === undefined) {
      try {
        await this.db.query(insertSql, this.sessionParams(session));
      } catch (err) {
        throw mapUnique(err) ?? err;
      }
      return { prunedSessionIds: [], deletedEndedCount: 0 };
    }
    // Fail-closed cap normalisation, identical to the in-memory
    // reference: omitted = no cap, non-finite = exactly one live.
    const cap = maxLivePerAccount === undefined
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(maxLivePerAccount)
        ? Math.max(1, Math.floor(maxLivePerAccount))
        : 1;
    const now = new Date(nowIso).getTime();
    const newIsLive = session.revokedAt === undefined &&
      new Date(session.expiresAt).getTime() > now;
    const keepOthers = newIsLive ? cap - 1 : cap;
    try {
      return await this.db.transaction(async (tx) => {
        // Serialise concurrent logins of this account (and only
        // this account), trusted-device pattern, so the live cap
        // holds across instances. A missing account row fails
        // honestly on the insert's FK.
        await tx.query("SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
          [session.accountId]);
        await tx.query(insertSql, this.sessionParams(session));
        let prunedSessionIds: string[] = [];
        if (Number.isFinite(keepOthers)) {
          // Select-then-update inside the account lock: the ids
          // return oldest first (in-memory order) and the update
          // touches exactly those rows. Expired records never
          // consume the cap; the new session is excluded by id.
          const { rows } = await tx.query(
            "SELECT id FROM identity_sessions " +
              "WHERE account_id = $1 AND id <> $3 AND revoked_at IS NULL " +
              "AND expires_at > $2::timestamptz " +
              "AND id IN (SELECT id FROM identity_sessions " +
              "WHERE account_id = $1 AND id <> $3 AND revoked_at IS NULL " +
              "AND expires_at > $2::timestamptz " +
              "ORDER BY created_at DESC, id DESC OFFSET $4) " +
              "ORDER BY created_at ASC, id ASC",
            [session.accountId, nowIso, session.id, keepOthers]);
          prunedSessionIds = rows.map((r: any) => r.id);
          if (prunedSessionIds.length > 0) {
            await tx.query(
              "UPDATE identity_sessions " +
                "SET revoked_at = GREATEST($2::timestamptz, created_at) " +
                "WHERE account_id = $1 AND revoked_at IS NULL " +
                "AND id = ANY($3::text[])",
              [session.accountId, nowIso, prunedSessionIds]);
          }
        }
        let deletedEndedCount = 0;
        if (endedBeforeIso !== undefined) {
          // Ended = revoked, or expired at nowIso; end moment is
          // the earlier of revocation and expiry. Live rows and
          // rows pruned by this same call (revoked_at = nowIso,
          // after any sane cutoff) survive. Bounded at 100.
          const { rows } = await tx.query(
            "DELETE FROM identity_sessions WHERE id IN (" +
              "SELECT id FROM identity_sessions " +
              "WHERE account_id = $1 AND id <> $4 " +
              "AND (revoked_at IS NOT NULL OR expires_at <= $2::timestamptz) " +
              "AND LEAST(COALESCE(revoked_at, 'infinity'::timestamptz), expires_at) " +
              "< $3::timestamptz " +
              "ORDER BY LEAST(COALESCE(revoked_at, 'infinity'::timestamptz), " +
              "expires_at) ASC, id ASC LIMIT 100) RETURNING id",
            [session.accountId, nowIso, endedBeforeIso, session.id]);
          deletedEndedCount = rows.length;
        }
        return { prunedSessionIds, deletedEndedCount };
      });
    } catch (err) {
      throw mapUnique(err) ?? err;
    }
  }

  /**
   * Activity / step-up stamps (session design 2.5): the generic
   * updateSession upsert is gone, so a stale copy can never revive
   * a dead session. Each stamp is one conditional UPDATE whose
   * RETURNING decides the boolean: only the account's own live
   * session (revoked_at IS NULL, expires_at > now) matches;
   * missing, another account's, revoked and expired sessions
   * return false and change nothing. Activity moves only
   * last_activity_at; step-up moves step_up_verified_at and
   * last_activity_at together. GREATEST keeps every stamp from
   * moving backwards (and ignores a NULL stored stamp, so a
   * first step-up still lands). Columns: migration 0004.
   */
  async stampSessionActivity(
    accountId: string,
    sessionId: string,
    nowIso: string,
  ): Promise<boolean> {
    if (!Number.isFinite(new Date(nowIso).getTime())) return false;
    const { rows } = await this.db.query(
      "UPDATE identity_sessions SET " +
        "last_activity_at = GREATEST(last_activity_at, $3::timestamptz) " +
        "WHERE account_id = $1 AND id = $2 AND revoked_at IS NULL " +
        "AND expires_at > $3::timestamptz RETURNING id",
      [accountId, sessionId, nowIso]);
    return rows.length > 0;
  }

  async stampSessionStepUp(
    accountId: string,
    sessionId: string,
    nowIso: string,
  ): Promise<boolean> {
    if (!Number.isFinite(new Date(nowIso).getTime())) return false;
    const { rows } = await this.db.query(
      "UPDATE identity_sessions SET " +
        "step_up_verified_at = GREATEST(step_up_verified_at, $3::timestamptz), " +
        "last_activity_at = GREATEST(last_activity_at, $3::timestamptz) " +
        "WHERE account_id = $1 AND id = $2 AND revoked_at IS NULL " +
        "AND expires_at > $3::timestamptz RETURNING id",
      [accountId, sessionId, nowIso]);
    return rows.length > 0;
  }

  async rotateSessionToken(
    sessionId: string,
    oldTokenHash: string,
    newTokenHash: string,
    nowIso: string,
  ): Promise<boolean> {
    // One conditional UPDATE (session design 2.2): exactly one
    // parallel refresh wins. last_rotated_at clamps into
    // [created_at, expires_at] under clock skew, matching the
    // in-memory reference and the migration check.
    try {
      const { rows } = await this.db.query(
        "UPDATE identity_sessions SET token_hash = $3, " +
          "last_rotated_at = LEAST(GREATEST($4::timestamptz, created_at), expires_at) " +
          "WHERE id = $1 AND token_hash = $2 AND revoked_at IS NULL " +
          "AND expires_at > $4::timestamptz RETURNING id",
        [sessionId, oldTokenHash, newTokenHash, nowIso]);
      return rows.length > 0;
    } catch (err) {
      throw mapUnique(err) ?? err;
    }
  }

  async revokeSessionById(
    accountId: string,
    sessionId: string,
    nowIso: string,
  ): Promise<"revoked" | "already_revoked" | "not_found"> {
    // Conditional UPDATE decides "revoked"; only when it matched
    // nothing does one SELECT tell already_revoked from not_found
    // (missing and another account's id stay indistinguishable).
    // The original revoked_at is never rewritten.
    const { rows } = await this.db.query(
      "UPDATE identity_sessions " +
        "SET revoked_at = GREATEST($3::timestamptz, created_at) " +
        "WHERE account_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING id",
      [accountId, sessionId, nowIso]);
    if (rows.length > 0) return "revoked";
    const found = await this.db.query(
      "SELECT id FROM identity_sessions WHERE account_id = $1 AND id = $2",
      [accountId, sessionId]);
    return found.rows.length > 0 ? "already_revoked" : "not_found";
  }

  async revokeAllSessions(
    accountId: string,
    nowIso: string,
    exceptSessionId?: string | null,
  ): Promise<number> {
    // One statement, expired-but-unrevoked rows included
    // (in-memory semantics); RETURNING counts this call's kills.
    const { rows } = await this.db.query(
      "UPDATE identity_sessions " +
        "SET revoked_at = GREATEST($2::timestamptz, created_at) " +
        "WHERE account_id = $1 AND revoked_at IS NULL " +
        "AND ($3::text IS NULL OR id <> $3) RETURNING id",
      [accountId, nowIso, exceptSessionId ?? null]);
    return rows.length;
  }

  async setSessionTenant(
    accountId: string,
    sessionId: string,
    tenantId: string | null,
    nowIso: string,
  ): Promise<boolean> {
    if (tenantId !== null && (typeof tenantId !== "string" ||
        tenantId.length < 1 || tenantId.length > 128)) {
      throw new TypeError("tenantId must be null or a string of 1-128 characters");
    }
    const { rows } = await this.db.query(
      "UPDATE identity_sessions SET tenant_id = $3 " +
        "WHERE account_id = $1 AND id = $2 AND revoked_at IS NULL " +
        "AND expires_at > $4::timestamptz RETURNING id",
      [accountId, sessionId, tenantId, nowIso]);
    return rows.length > 0;
  }

  async findSessionByTokenHash(tokenHash: string): Promise<Session | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${SESSION_COLS} FROM identity_sessions WHERE token_hash = $1`, [tokenHash]);
    return rows.length ? toSession(rows[0]) : undefined;
  }
  async listSessions(accountId: string): Promise<Session[]> {
    const { rows } = await this.db.query(
      `SELECT ${SESSION_COLS} FROM identity_sessions WHERE account_id = $1 ` +
        "ORDER BY created_at, id",
      [accountId]);
    return rows.map(toSession);
  }

  // ---- trusted devices (login design 7.1, adapter shape 8.1) ----
  // Only the token hash ever reaches this adapter; the label and the
  // expiry come from the service unchanged (no re-truncation, no
  // locally invented expiry), and table checks fail honestly.

  async insertTrustedDevice(
    device: TrustedDevice,
    nowIso: string,
    maxLivePerAccount: number,
  ): Promise<void> {
    // Fail-closed cap normalisation, matching the in-memory reference:
    // a non-finite cap keeps exactly one live record.
    const cap = Number.isFinite(maxLivePerAccount)
      ? Math.max(1, Math.floor(maxLivePerAccount))
      : 1;
    try {
      await this.db.transaction(async (tx) => {
        // Serialise concurrent logins of this account (and only this
        // account), so the live cap holds across instances too. A
        // missing account row fails honestly on the insert's FK.
        await tx.query("SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
          [device.accountId]);
        await tx.query(
          `INSERT INTO identity_trusted_devices (${TRUSTED_DEVICE_COLS}) ` +
            "VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [device.id, device.accountId, device.tokenHash, device.deviceLabel,
            device.createdAt, device.expiresAt, device.revokedAt ?? null]);
        // Prune in the same transaction: keep the newest cap-1 OTHER
        // live records (not revoked, unexpired at nowIso); the new
        // record is excluded by id and can never prune itself, and
        // expired records neither consume the cap nor get revoked.
        // GREATEST keeps revoked_at >= created_at under clock skew.
        await tx.query(
          "UPDATE identity_trusted_devices " +
            "SET revoked_at = GREATEST($2::timestamptz, created_at) " +
            "WHERE account_id = $1 AND id <> $3 AND revoked_at IS NULL " +
            "AND expires_at > $2::timestamptz " +
            "AND id IN (SELECT id FROM identity_trusted_devices " +
            "WHERE account_id = $1 AND id <> $3 AND revoked_at IS NULL " +
            "AND expires_at > $2::timestamptz " +
            "ORDER BY created_at DESC, id DESC OFFSET $4)",
          [device.accountId, nowIso, device.id, cap - 1]);
      });
    } catch (err) {
      throw mapUnique(err) ?? err;
    }
  }

  async findTrustedDeviceByTokenHash(
    tokenHash: string,
  ): Promise<TrustedDevice | undefined> {
    // No expiry/revoked filter here: whether the record is live and
    // belongs to the account is the service's decision (design 8.1).
    const { rows } = await this.db.query(
      `SELECT ${TRUSTED_DEVICE_COLS} FROM identity_trusted_devices ` +
        "WHERE token_hash = $1",
      [tokenHash]);
    return rows.length ? toTrustedDevice(rows[0]) : undefined;
  }

  async revokeTrustedDevice(id: string, nowIso: string): Promise<boolean> {
    // Atomic claim (design 8.2): the conditional UPDATE's RETURNING
    // decides, so exactly one concurrent rotation gets true. Already
    // revoked (original moment kept) or unknown id: false, no error.
    const { rows } = await this.db.query(
      "UPDATE identity_trusted_devices " +
        "SET revoked_at = GREATEST($2::timestamptz, created_at) " +
        "WHERE id = $1 AND revoked_at IS NULL RETURNING id",
      [id, nowIso]);
    return rows.length > 0;
  }

  async revokeAllTrustedDevices(accountId: string, nowIso: string): Promise<void> {
    // Expired-but-unrevoked records are revoked too (in-memory
    // semantics): after recovery/closure nothing may claim to be live.
    await this.db.query(
      "UPDATE identity_trusted_devices " +
        "SET revoked_at = GREATEST($2::timestamptz, created_at) " +
        "WHERE account_id = $1 AND revoked_at IS NULL",
      [accountId, nowIso]);
  }

  async listTrustedDevices(accountId: string): Promise<TrustedDevice[]> {
    const { rows } = await this.db.query(
      `SELECT ${TRUSTED_DEVICE_COLS} FROM identity_trusted_devices ` +
        "WHERE account_id = $1 ORDER BY created_at, id",
      [accountId]);
    return rows.map(toTrustedDevice);
  }

  // ---- single-use tokens (recovery + email verification share the shape;
  // table/column names below are internal literals, never caller input) ----

  private async insertTokenCandidate(
    table: string,
    deadCol: string,
    insertSql: string,
    insertParams: unknown[],
    accountId: string,
    nowIso: string,
  ): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        await tx.query("SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
          [accountId]);
        await tx.query(
          `UPDATE ${table} SET ${deadCol} = $2 WHERE account_id = $1 ` +
            `AND state = 'candidate' AND used_at IS NULL AND ${deadCol} IS NULL`,
          [accountId, nowIso]);
        await tx.query(insertSql, insertParams);
      });
    } catch (err) {
      throw mapUnique(err) ?? err;
    }
  }

  private async promoteToken(
    table: string,
    deadCol: string,
    id: string,
    nowIso: string,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const found = await tx.query(
        `SELECT account_id FROM ${table} WHERE id = $1`, [id]);
      if (!found.rows.length) return false;
      const accountId = found.rows[0].account_id;
      // Serialise with candidate inserts/promotions for this account.
      await tx.query("SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
        [accountId]);
      const current = await tx.query(
        `SELECT used_at, ${deadCol} AS dead_at FROM ${table} WHERE id = $1 FOR UPDATE`,
        [id]);
      if (!current.rows.length || current.rows[0].used_at !== null ||
          current.rows[0].dead_at !== null) {
        return false; // spent or cancelled: revive nothing, kill nothing
      }
      // Kill every other live token first, so the one-delivered partial
      // unique index never sees two delivered rows mid-promotion.
      await tx.query(
        `UPDATE ${table} SET ${deadCol} = $3 WHERE account_id = $1 AND id <> $2 ` +
          `AND used_at IS NULL AND ${deadCol} IS NULL`,
        [accountId, id, nowIso]);
      await tx.query(`UPDATE ${table} SET state = 'delivered' WHERE id = $1`, [id]);
      return true;
    });
  }

  async insertRecoveryTokenCandidate(token: RecoveryToken, nowIso: string): Promise<void> {
    return this.insertTokenCandidate(
      "identity_recovery_tokens", "invalidated_at",
      `INSERT INTO identity_recovery_tokens (${RECOVERY_COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [token.id, token.accountId, token.tokenHash, token.state, token.createdAt,
        token.expiresAt, token.usedAt ?? null, token.invalidatedAt ?? null],
      token.accountId, nowIso);
  }
  async findRecoveryTokenByHash(tokenHash: string): Promise<RecoveryToken | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${RECOVERY_COLS} FROM identity_recovery_tokens WHERE token_hash = $1`,
      [tokenHash]);
    return rows.length ? toRecovery(rows[0]) : undefined;
  }
  async consumeRecoveryToken(
    tokenHash: string,
    nowIso: string,
  ): Promise<RecoveryToken | undefined> {
    const { rows } = await this.db.query(
      "UPDATE identity_recovery_tokens SET used_at = $2 WHERE token_hash = $1 " +
        "AND used_at IS NULL AND invalidated_at IS NULL AND expires_at > $2::timestamptz " +
        `RETURNING ${RECOVERY_COLS}`,
      [tokenHash, nowIso]);
    return rows.length ? toRecovery(rows[0]) : undefined;
  }
  async promoteRecoveryToken(id: string, nowIso: string): Promise<boolean> {
    return this.promoteToken("identity_recovery_tokens", "invalidated_at", id, nowIso);
  }
  async cancelRecoveryTokenCandidate(id: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_recovery_tokens SET invalidated_at = $2 WHERE id = $1 " +
        "AND state = 'candidate' AND used_at IS NULL AND invalidated_at IS NULL",
      [id, nowIso]);
  }
  async invalidateRecoveryTokens(accountId: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_recovery_tokens SET invalidated_at = $2 WHERE account_id = $1 " +
        "AND used_at IS NULL AND invalidated_at IS NULL",
      [accountId, nowIso]);
  }

  async insertEmailVerificationCandidate(
    record: EmailVerification,
    nowIso: string,
  ): Promise<void> {
    return this.insertTokenCandidate(
      "identity_email_verifications", "superseded_at",
      `INSERT INTO identity_email_verifications (${VERIFICATION_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [record.id, record.accountId, record.email, record.tokenHash, record.state,
        record.createdAt, record.expiresAt, record.usedAt ?? null,
        record.supersededAt ?? null],
      record.accountId, nowIso);
  }
  async findEmailVerificationByHash(
    tokenHash: string,
  ): Promise<EmailVerification | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${VERIFICATION_COLS} FROM identity_email_verifications WHERE token_hash = $1`,
      [tokenHash]);
    return rows.length ? toVerification(rows[0]) : undefined;
  }
  async consumeEmailVerification(
    tokenHash: string,
    nowIso: string,
  ): Promise<EmailVerification | undefined> {
    const { rows } = await this.db.query(
      "UPDATE identity_email_verifications SET used_at = $2 WHERE token_hash = $1 " +
        "AND used_at IS NULL AND superseded_at IS NULL AND expires_at > $2::timestamptz " +
        `RETURNING ${VERIFICATION_COLS}`,
      [tokenHash, nowIso]);
    return rows.length ? toVerification(rows[0]) : undefined;
  }
  async promoteEmailVerification(id: string, nowIso: string): Promise<boolean> {
    return this.promoteToken("identity_email_verifications", "superseded_at", id, nowIso);
  }
  async cancelEmailVerificationCandidate(id: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_email_verifications SET superseded_at = $2 WHERE id = $1 " +
        "AND state = 'candidate' AND used_at IS NULL AND superseded_at IS NULL",
      [id, nowIso]);
  }
  async supersedeEmailVerifications(accountId: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_email_verifications SET superseded_at = $2 WHERE account_id = $1 " +
        "AND used_at IS NULL AND superseded_at IS NULL",
      [accountId, nowIso]);
  }

  async upsertMfaCredential(credential: MfaCredential): Promise<void> {
    await this.db.query(
      `INSERT INTO identity_mfa_credentials (${MFA_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) " +
        "ON CONFLICT (account_id) DO UPDATE SET " +
        "secret_ciphertext = EXCLUDED.secret_ciphertext, " +
        "status = EXCLUDED.status, last_used_step = EXCLUDED.last_used_step, " +
        "failed_attempts = EXCLUDED.failed_attempts, " +
        "locked_until = EXCLUDED.locked_until, " +
        "created_at = EXCLUDED.created_at, confirmed_at = EXCLUDED.confirmed_at, " +
        "updated_at = EXCLUDED.updated_at",
      [credential.accountId, credential.secretCiphertext, credential.status,
        credential.lastUsedStep, credential.failedAttempts,
        credential.lockedUntil ?? null, credential.createdAt,
        credential.confirmedAt ?? null, credential.updatedAt]);
  }
  async findMfaCredential(accountId: string): Promise<MfaCredential | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${MFA_COLS} FROM identity_mfa_credentials WHERE account_id = $1`,
      [accountId]);
    return rows.length ? toMfa(rows[0]) : undefined;
  }
  async deleteMfaCredential(accountId: string): Promise<void> {
    await this.db.query(
      "DELETE FROM identity_mfa_credentials WHERE account_id = $1", [accountId]);
  }

  async replaceBackupCodes(accountId: string, codes: BackupCode[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query("DELETE FROM identity_backup_codes WHERE account_id = $1", [accountId]);
      for (const code of codes) {
        await tx.query(
          `INSERT INTO identity_backup_codes (${BACKUP_COLS}) VALUES ($1,$2,$3,$4,$5)`,
          [code.id, code.accountId, code.codeHash, code.createdAt, code.usedAt ?? null]);
      }
    });
  }
  async consumeBackupCode(
    accountId: string,
    codeHash: string,
    nowIso: string,
  ): Promise<boolean> {
    const { rows } = await this.db.query(
      "UPDATE identity_backup_codes SET used_at = $3 WHERE account_id = $1 " +
        "AND code_hash = $2 AND used_at IS NULL RETURNING id",
      [accountId, codeHash, nowIso]);
    return rows.length > 0;
  }
  async listBackupCodes(accountId: string): Promise<BackupCode[]> {
    const { rows } = await this.db.query(
      `SELECT ${BACKUP_COLS} FROM identity_backup_codes WHERE account_id = $1 ` +
        "ORDER BY created_at, id",
      [accountId]);
    return rows.map(toBackup);
  }

  async insertVerificationRequest(request: VerificationRequest): Promise<void> {
    await this.db.query(
      `INSERT INTO identity_verification_requests (${REQUEST_COLS}) VALUES ($1,$2,$3,$4,$5,$6) ` +
        "ON CONFLICT (id) DO UPDATE SET account_id = EXCLUDED.account_id, " +
        "requested_level = EXCLUDED.requested_level, evidence_ref = EXCLUDED.evidence_ref, " +
        "status = EXCLUDED.status, created_at = EXCLUDED.created_at",
      [request.id, request.accountId, request.requestedLevel, request.evidenceRef,
        request.status, request.createdAt]);
  }
  async listVerificationRequests(accountId: string): Promise<VerificationRequest[]> {
    const { rows } = await this.db.query(
      `SELECT ${REQUEST_COLS} FROM identity_verification_requests WHERE account_id = $1 ` +
        "ORDER BY created_at, id",
      [accountId]);
    return rows.map(toRequest);
  }

  // ---- MFA login challenges (SEC-35, migration 0005) -----------------
  // One live challenge per account: insert invalidates the previous
  // live rows in the same transaction (account row lock serialises
  // concurrent password steps). Consume/failure-count are single
  // conditional UPDATEs whose RETURNING decides the winner.

  async insertMfaChallenge(challenge: MfaChallenge, nowIso: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query(
        "SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE",
        [challenge.accountId]);
      await tx.query(
        "UPDATE identity_mfa_challenges SET invalidated_at = $2 " +
          "WHERE account_id = $1 AND used_at IS NULL AND invalidated_at IS NULL",
        [challenge.accountId, nowIso]);
      await tx.query(
        `INSERT INTO identity_mfa_challenges (${CHALLENGE_COLS}) ` +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [challenge.id, challenge.accountId, challenge.tokenHash,
          challenge.deviceLabel, challenge.rememberMe, challenge.trusted,
          challenge.failedAttempts, challenge.createdAt, challenge.expiresAt,
          challenge.usedAt ?? null, challenge.invalidatedAt ?? null]);
    });
  }
  async findMfaChallengeByTokenHash(
    tokenHash: string,
  ): Promise<MfaChallenge | undefined> {
    const { rows } = await this.db.query(
      `SELECT ${CHALLENGE_COLS} FROM identity_mfa_challenges WHERE token_hash = $1`,
      [tokenHash]);
    return rows.length ? toChallenge(rows[0]) : undefined;
  }
  async recordMfaChallengeFailure(
    id: string, nowIso: string, maxAttempts: number,
  ): Promise<number | undefined> {
    const { rows } = await this.db.query(
      "UPDATE identity_mfa_challenges SET failed_attempts = failed_attempts + 1, " +
        "invalidated_at = CASE WHEN failed_attempts + 1 >= $3 THEN $2::timestamptz " +
        "ELSE invalidated_at END " +
        "WHERE id = $1 AND used_at IS NULL AND invalidated_at IS NULL " +
        "AND expires_at > $2 RETURNING failed_attempts",
      [id, nowIso, maxAttempts]);
    return rows.length ? Number(rows[0].failed_attempts) : undefined;
  }
  async consumeMfaChallenge(
    tokenHash: string, nowIso: string,
  ): Promise<MfaChallenge | undefined> {
    const { rows } = await this.db.query(
      `UPDATE identity_mfa_challenges SET used_at = $2 WHERE token_hash = $1 ` +
        `AND used_at IS NULL AND invalidated_at IS NULL AND expires_at > $2 ` +
        `RETURNING ${CHALLENGE_COLS}`,
      [tokenHash, nowIso]);
    return rows.length ? toChallenge(rows[0]) : undefined;
  }
  async invalidateMfaChallenges(accountId: string, nowIso: string): Promise<void> {
    await this.db.query(
      "UPDATE identity_mfa_challenges SET invalidated_at = $2 " +
        "WHERE account_id = $1 AND used_at IS NULL AND invalidated_at IS NULL",
      [accountId, nowIso]);
  }

  // ---- kill switch (0005; deny-all RLS, service connection only) ----
  // Platform-global: no tenant/account context for a platform toggle.

  async setKillSwitchFlag(record: KillSwitchRecord): Promise<KillSwitchRecord> {
    await this.db.query(
      "INSERT INTO identity_kill_switch_history " +
        "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
      [record.flag, Boolean(record.value), record.by,
        record.reason ?? null, record.at]);
    return { ...record };
  }

  async loadKillSwitchHistory(): Promise<KillSwitchRecord[]> {
    const { rows } = await this.db.query(
      "SELECT flag, value, actor_id, reason, created_at " +
        "FROM identity_kill_switch_history ORDER BY id");
    return rows.map((r: any) => ({
      flag: r.flag, value: r.value, by: r.actor_id,
      reason: r.reason ?? null, at: iso(r.created_at),
    }));
  }

  /** KillSwitch with persisted flags replayed (latest per flag wins). */
  async hydrateKillSwitch(): Promise<KillSwitch> {
    const killSwitch = new KillSwitch();
    killSwitch.restoreHistory(await this.loadKillSwitchHistory());
    return killSwitch;
  }

  // ---- terms registry (0005+0006; deny-all RLS, service conn.) ----
  // Versions + append-only acceptances. The registry object itself
  // lives in the server layer; this adapter only persists its
  // snapshot shape and each acceptance (write-through). SEC-36:
  // content_hash/content_verified/consent_kind ride along; until
  // migration 0006 lands the queries fall back to the 0005 shape
  // (undefined_column 42703) and consent kind is derived from the
  // stored placeholder flag — never upgraded.

  private async termsQuery<T>(
    withHash: () => Promise<T>, legacy: () => Promise<T>,
  ): Promise<T> {
    try {
      return await withHash();
    } catch (err) {
      if ((err as { code?: unknown })?.code === "42703") return legacy();
      throw err;
    }
  }

  async loadTermsSnapshot(): Promise<{
    versions: Record<string, unknown>[];
    acceptances: TermsAcceptanceRecord[];
  }> {
    const versions = await this.termsQuery(
      () => this.db.query(
        "SELECT version, status, content_ref, content_hash, " +
          "content_verified, placeholder, effective_from, " +
          "accepted_until, registered_at, retired_at " +
          "FROM platform_terms_versions ORDER BY registered_at, version"),
      () => this.db.query(
        "SELECT version, status, content_ref, placeholder, effective_from, " +
          "accepted_until, registered_at, retired_at " +
          "FROM platform_terms_versions ORDER BY registered_at, version"));
    const acceptances = await this.termsQuery(
      () => this.db.query(
        "SELECT account_id, version, accepted_at, source, placeholder, " +
          "consent_kind, content_hash " +
          "FROM platform_terms_acceptances ORDER BY id"),
      () => this.db.query(
        "SELECT account_id, version, accepted_at, source, placeholder " +
          "FROM platform_terms_acceptances ORDER BY id"));
    return {
      versions: versions.rows.map((r: any) => ({
        version: r.version, status: r.status,
        contentRef: r.content_ref ?? null,
        contentHash: r.content_hash ?? null,
        contentVerified: r.content_verified === true,
        placeholder: r.placeholder === true,
        effectiveFrom: r.effective_from ? iso(r.effective_from) : null,
        acceptedUntil: r.accepted_until ? iso(r.accepted_until) : null,
        registeredAt: iso(r.registered_at),
        retiredAt: r.retired_at ? iso(r.retired_at) : null,
      })),
      acceptances: acceptances.rows.map((r: any) => ({
        accountId: r.account_id, version: r.version,
        acceptedAt: iso(r.accepted_at), source: r.source,
        placeholder: r.placeholder === true,
        consentKind: r.consent_kind ??
          (r.placeholder === true ? "placeholder-consent" : "terms-consent"),
        contentHash: r.content_hash ?? null,
      })),
    };
  }

  private async upsertTermsVersionOn(
    db: PostgresDbPort,
    record: {
      version: string; status: string; contentRef: string | null;
      contentHash?: string | null; contentVerified?: boolean;
      placeholder: boolean; effectiveFrom: string | null;
      acceptedUntil?: string | null; registeredAt?: string;
      retiredAt?: string | null;
    },
    withHash: boolean,
  ): Promise<void> {
    const registeredAt = record.registeredAt ?? new Date().toISOString();
    if (withHash) {
      await db.query(
        "INSERT INTO platform_terms_versions (version, status, content_ref, " +
          "content_hash, content_verified, placeholder, effective_from, " +
          "accepted_until, registered_at, retired_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) " +
          "ON CONFLICT (version) DO UPDATE SET " +
          "status = EXCLUDED.status, content_ref = EXCLUDED.content_ref, " +
          "content_hash = EXCLUDED.content_hash, " +
          "content_verified = EXCLUDED.content_verified, " +
          "placeholder = EXCLUDED.placeholder, " +
          "effective_from = EXCLUDED.effective_from, " +
          "accepted_until = EXCLUDED.accepted_until, " +
          "retired_at = EXCLUDED.retired_at",
        [record.version, record.status, record.contentRef,
          record.contentHash ?? null, record.contentVerified === true,
          record.placeholder, record.effectiveFrom,
          record.acceptedUntil ?? null, registeredAt,
          record.retiredAt ?? null]);
    } else {
      await db.query(
        "INSERT INTO platform_terms_versions (version, status, content_ref, " +
          "placeholder, effective_from, accepted_until, registered_at, retired_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (version) DO UPDATE SET " +
          "status = EXCLUDED.status, content_ref = EXCLUDED.content_ref, " +
          "placeholder = EXCLUDED.placeholder, " +
          "effective_from = EXCLUDED.effective_from, " +
          "accepted_until = EXCLUDED.accepted_until, " +
          "retired_at = EXCLUDED.retired_at",
        [record.version, record.status, record.contentRef, record.placeholder,
          record.effectiveFrom, record.acceptedUntil ?? null,
          registeredAt, record.retiredAt ?? null]);
    }
  }

  /** Upsert one version row (seed/hydrate write-back). */
  async upsertTermsVersion(record: {
    version: string; status: string; contentRef: string | null;
    contentHash?: string | null; contentVerified?: boolean;
    placeholder: boolean; effectiveFrom: string | null;
    acceptedUntil?: string | null; registeredAt: string;
    retiredAt: string | null;
  }): Promise<void> {
    await this.termsQuery(
      () => this.upsertTermsVersionOn(this.db, record, true),
      () => this.upsertTermsVersionOn(this.db, record, false));
  }

  /**
   * Write the full version list back in ONE transaction (Wave 26
   * admin register/effective). Non-effective rows land first and
   * the effective row last, so the one-effective partial unique
   * index never sees two effective rows mid-sync. All-or-nothing:
   * a failure leaves the stored registry exactly as it was, and
   * the caller rolls its in-memory registry back to match. Until
   * migration 0006 lands the whole transaction retries in the
   * 0005 shape (a 42703 inside a transaction aborts it, so the
   * fallback must be a fresh transaction, never a retry inside).
   */
  async syncTermsVersions(records: {
    version: string; status: string; contentRef: string | null;
    contentHash?: string | null; contentVerified?: boolean;
    placeholder: boolean; effectiveFrom: string | null;
    acceptedUntil?: string | null; registeredAt?: string;
    retiredAt?: string | null;
  }[]): Promise<void> {
    if (!Array.isArray(records) || records.length === 0) {
      throw new TypeError("syncTermsVersions needs at least one version row");
    }
    const effective = records.filter((r) => r.status === "effective");
    if (effective.length > 1) {
      throw new TypeError(
        "syncTermsVersions refuses more than one effective version");
    }
    const ordered = [
      ...records.filter((r) => r.status !== "effective"),
      ...effective,
    ];
    const run = (withHash: boolean) => this.db.transaction(async (tx) => {
      for (const record of ordered) {
        await this.upsertTermsVersionOn(tx, record, withHash);
      }
    });
    try {
      await run(true);
    } catch (err) {
      if ((err as { code?: unknown })?.code === "42703") {
        await run(false);
        return;
      }
      throw err;
    }
  }

  async insertTermsAcceptance(record: TermsAcceptanceRecord): Promise<void> {
    await this.termsQuery(
      () => this.db.query(
        "INSERT INTO platform_terms_acceptances " +
          "(account_id, version, accepted_at, source, placeholder, " +
          "consent_kind, content_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [record.accountId, record.version, record.acceptedAt,
          record.source, record.placeholder, record.consentKind,
          record.contentHash]),
      () => this.db.query(
        "INSERT INTO platform_terms_acceptances " +
          "(account_id, version, accepted_at, source, placeholder) " +
          "VALUES ($1,$2,$3,$4,$5)",
        [record.accountId, record.version, record.acceptedAt,
          record.source, record.placeholder]));
  }
}

export function createPostgresIdentityRepository(db: PostgresDbPort): PostgresIdentityRepository {
  return new PostgresIdentityRepository(db);
}
