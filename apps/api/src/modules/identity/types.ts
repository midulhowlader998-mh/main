/**
 * Identity domain types and ports.
 *
 * Architecture rules encoded here (docs/architecture + developer-docs vol 1):
 * - One person, one lifetime account; roles attach to the account elsewhere.
 * - Public and private profile fields are separated in the schema itself.
 * - Secrets are only ever stored hashed (password, session token,
 *   recovery token, backup code). Plaintext never reaches the repository.
 * - Email verification is claimed only when a real mail provider delivered;
 *   otherwise the honest state is "not_configured" / "failed". The one
 *   exception is "accepted" (see DeliveryState): on enumeration-sensitive
 *   endpoints the send outcome is withheld, never faked as "queued".
 * - An unverified contact is a claim, not ownership (design 7.2): several
 *   accounts may claim the same email/phone, a claim blocks nobody's
 *   registration and proves nothing. Uniqueness applies only to the
 *   primary email (the login identity), the handle, and verified contacts.
 * - Single-use tokens are spent through atomic consume port methods only
 *   (design 7.3); there is deliberately no update path that spends a token.
 */

export type AccountStatus = "pending_verification" | "active" | "closed";
export type VerificationLevel = "none" | "contact" | "document" | "enhanced";
export type ContactKind = "email" | "phone";
/**
 * Mail delivery outcome as reported to the requester.
 * - "queued": a real mailer accepted the mail (register path only, where
 *   a genuine send is attempted for fresh and duplicate contacts alike).
 * - "failed": a real mailer was attempted and threw (register path only).
 * - "not_configured": no mail provider is configured; nothing was sent.
 *   Honest and existence-neutral, so it is safe on every endpoint.
 * - "accepted": the request was accepted, but the send outcome is not
 *   disclosed. Used by resend-verification and recovery, where reporting
 *   "queued" for an unknown email but "failed" for a known one (when the
 *   mailer throws) would leak whether the account exists. "accepted"
 *   claims neither that mail was sent nor that it was queued. Since the
 *   security return cycle (design 7.4) the mail itself is also sent
 *   outside the request, from a job queue, so the answer's timing cannot
 *   reveal whether the account exists either.
 */
export type DeliveryState = "queued" | "not_configured" | "failed" | "accepted";

export interface Account {
  id: string;
  email: string; // normalized, unique: the login identity
  /**
   * Normalized E.164 when given at registration. NOT unique while
   * unverified: it is a claim like any unverified contact (design 7.2),
   * so several accounts may carry the same value until one verifies it.
   */
  phone: string | undefined;
  handle: string; // normalized, unique
  passwordHash: string;
  status: AccountStatus;
  emailVerified: boolean;
  verificationLevel: VerificationLevel;
  dateOfBirth: string; // ISO date, private field
  /** Version of the terms accepted at registration (design 2.4). */
  termsVersion: string;
  failedLoginAttempts: number;
  lockedUntil: string | undefined; // ISO timestamp, never sent to clients
  /** Consecutive lockouts since the last success; drives escalation. */
  lockoutLevel: number;
  /** Last counted failed login; failures older than the window expire. */
  lastFailedLoginAt: string | undefined;
  createdAt: string;
  updatedAt: string;
  closedAt: string | undefined;
}

export interface Profile {
  accountId: string;
  displayName: string;
  bio: string;
  locale: "bn" | "en";
  /** Null means no photo; the UI shows name initials, never a fake photo. */
  avatarUrl: string | null;
  updatedAt: string;
}

/** What anyone may see. Private fields are structurally absent. */
export interface PublicProfile {
  accountId: string;
  handle: string;
  displayName: string;
  bio: string;
  locale: "bn" | "en";
  avatarUrl: string | null;
  verificationLevel: VerificationLevel;
}

/** What only the account owner sees. */
export interface PrivateProfile extends PublicProfile {
  email: string;
  emailVerified: boolean;
  phone: string | undefined;
  dateOfBirth: string;
  status: AccountStatus;
  createdAt: string;
}

export interface ContactChannel {
  id: string;
  accountId: string;
  kind: ContactKind;
  /**
   * Normalized value. Unique across accounts ONLY when `verified` is true.
   * An unverified row is a claim: many accounts may claim the same
   * (kind, value), the claim blocks no registration and is never used
   * for recovery, security alerts or login (design 7.2).
   */
  value: string;
  verified: boolean;
  createdAt: string;
  /** Unverified claims expire; undefined once verified. */
  claimExpiresAt: string | undefined;
  /**
   * Internal only: set when someone else verified this value, so this
   * claim can never become ownership. Never shown to the claimant and
   * the row is not deleted early — otherwise the claimant could watch
   * their claim to learn when the real owner verified (design 7.2).
   */
  claimInvalidatedAt: string | undefined;
}

/** The only contact shape that leaves the service: exactly four fields. */
export interface ContactView {
  id: string;
  kind: ContactKind;
  value: string;
  verified: boolean;
}

export interface Session {
  id: string;
  accountId: string;
  tokenHash: string; // sha256 of the opaque token; token itself never stored
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | undefined;
  /**
   * Tenant context bound to this session (session design 2.7), or null
   * when unbound. Optional only so pre-binding records/copies stay
   * readable; repositories normalise a missing value to null and a
   * stale copy never clears a stored binding.
   */
  tenantId?: string | null;
  /**
   * When the token last rotated (session design 2.2), clamped into
   * [createdAt, expiresAt]; null until the first rotation.
   */
  lastRotatedAt?: string | null;
  /**
   * Last authenticated activity (SEC-30 idle timeout). Optional only
   * so pre-idle records stay readable; repositories normalise missing
   * to null and a stale copy never moves it backwards.
   */
  lastActivityAt?: string | null;
  /**
   * When this session last re-proved identity (password/TOTP/backup
   * code step-up, SEC-03/30), or null. Money operations require it
   * fresh; a stale copy never clears a stored stamp.
   */
  stepUpVerifiedAt?: string | null;
}

/**
 * Trusted-device record (login design 7.1): issued on every successful
 * login, presented on later logins so a lock tripped by someone else
 * does not keep the owner out of their own device. The token alone is
 * never a login — the password is still required; a live record only
 * stops the lock from refusing a correct password. Only the SHA-256
 * hash is stored. Claimed — atomically revoked — on the login that
 * presents it after the password is proven (login design 8.2), so a
 * presented token works exactly once even under concurrent
 * presentation; capped per account (oldest live record revoked
 * first), and all revoked on password recovery and account closure.
 */
export interface TrustedDevice {
  id: string;
  accountId: string;
  tokenHash: string; // sha256 of the opaque token; token itself never stored
  deviceLabel: string; // sanitized, same rule as Session.deviceLabel
  createdAt: string;
  expiresAt: string;
  revokedAt: string | undefined;
}

/**
 * Token delivery state (design 7.4). A token is born a "candidate": its
 * hash is stored, the mail is attempted, and only when the mailer accepts
 * is it promoted to "delivered", which atomically kills the previously
 * delivered token. If sending fails or no provider exists the candidate
 * is cancelled and the previously delivered token stays alive, so a
 * broken provider can never destroy a working link. A candidate is still
 * consumable (the owner may click before promotion lands); promotion
 * never revives a spent token.
 */
export type TokenDeliveryState = "candidate" | "delivered";

export interface RecoveryToken {
  id: string;
  accountId: string;
  tokenHash: string;
  state: TokenDeliveryState;
  createdAt: string;
  expiresAt: string;
  usedAt: string | undefined;
  /** Set when a newer delivered token replaces it, a candidate send
   *  fails, or a reset completes: one delivered token per account. */
  invalidatedAt: string | undefined;
}

/**
 * Email verification token record (design 2.3). Only the SHA-256 hash of
 * the token is stored; the plaintext token exists solely in the mail sent
 * to the account owner. Single-use (`usedAt`), expiring (`expiresAt`),
 * candidate until the mailer accepts, then delivered and superseding the
 * previous token (`supersededAt`) — one delivered token per account.
 */
export interface EmailVerification {
  id: string;
  accountId: string;
  email: string; // normalized
  tokenHash: string; // sha256 hex; token itself never stored
  state: TokenDeliveryState;
  createdAt: string;
  expiresAt: string;
  usedAt: string | undefined;
  supersededAt: string | undefined;
}

/** Everything registration writes, stored all-or-nothing (design 2.9). */
export interface RegistrationBundle {
  account: Account;
  profile: Profile;
  contacts: ContactChannel[];
  emailVerification: EmailVerification;
}

/**
 * TOTP MFA enrollment (SEC-30). The secret is stored ONLY as AES-256-GCM
 * ciphertext (secrets.ts encryptMfaSecret, AAD = accountId); plaintext
 * is shown once at enrollment. pending -> active on first correct code;
 * lastUsedStep makes every code single-use even inside the skew window.
 */
export interface MfaCredential {
  accountId: string;
  secretCiphertext: string;
  status: "pending" | "active";
  lastUsedStep: number | null;
  failedAttempts: number;
  lockedUntil: string | undefined;
  createdAt: string;
  confirmedAt: string | undefined;
  updatedAt: string;
}

/**
 * MFA login challenge (SEC-35): minted only after the password has
 * matched an account with active MFA. It is NOT a session — it
 * authenticates nothing by itself; it only binds the second-factor
 * step to the password proof that preceded it (account, device
 * label, remember-me choice, whether a trusted device was claimed).
 * Only the SHA-256 hash is stored, it expires in minutes, failed
 * factor attempts are counted on it and kill it at the cap, and it
 * is spent atomically exactly once when a factor verifies.
 */
export interface MfaChallenge {
  id: string;
  accountId: string;
  tokenHash: string; // sha256 of the opaque challenge token
  deviceLabel: string;
  rememberMe: boolean;
  /** A trusted device was claimed for this attempt (lock exemption). */
  trusted: boolean;
  failedAttempts: number;
  createdAt: string;
  expiresAt: string;
  usedAt: string | undefined;
  invalidatedAt: string | undefined;
}

export interface BackupCode {
  id: string;
  accountId: string;
  codeHash: string;
  createdAt: string;
  usedAt: string | undefined;
}

export interface VerificationRequest {
  id: string;
  accountId: string;
  requestedLevel: Exclude<VerificationLevel, "none">;
  evidenceRef: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

/** Lockout policy the repository needs for the atomic failure count. */
export interface LoginFailurePolicy {
  maxFailedLogins: number;
  lockoutMs: number;
  maxLockoutMs: number;
  failedLoginWindowMs: number;
}

export interface LoginFailureOutcome {
  /** True when the account is locked after this attempt (or already was). */
  locked: boolean;
}

/**
 * Repository port. The production adapter is PostgreSQL (architecture doc 03);
 * the in-memory adapter in this module is for tests and local development.
 *
 * Atomicity contract (design 7.2-7.5) — a PostgreSQL adapter MUST honour
 * it with conditional single-statement updates / partial unique indexes,
 * never read-then-write:
 * - Uniqueness: primary email and handle unique; contacts unique on
 *   (kind, value) WHERE verified only; unverified claims unconstrained
 *   (an own-claim unique on (account_id, kind, value) is fine).
 * - consume*: one UPDATE ... SET used_at = $now WHERE token_hash = $hash
 *   AND used_at IS NULL AND superseded_at/invalidated_at IS NULL AND
 *   expires_at > $now RETURNING *; the returned row count decides the
 *   single winner. Backup codes likewise on (account_id, code_hash).
 * - Candidate insert + cancelling the previous candidate, and promotion
 *   + killing the previous delivered token, each in one transaction
 *   (row lock on the account's token set or equivalent), so concurrent
 *   resend/recovery can never leave two delivered tokens.
 * - recordFailedLogin: one UPDATE computing the new count/lock from the
 *   stored row (CASE on locked_until and the failure window), so
 *   concurrent failures cannot lose counts or extend a running lock.
 * - insertTrustedDevice: insert + revoking the oldest live records
 *   beyond the per-account cap in one transaction (row lock on the
 *   account's trusted-device set or equivalent), so concurrent logins
 *   can never leave more live records than the cap. Revokes are
 *   conditional updates (only where revoked_at IS NULL).
 * - revokeTrustedDevice is the trusted-device claim (login design
 *   8.2): one conditional UPDATE ... SET revoked_at = $now WHERE
 *   id = $id AND revoked_at IS NULL RETURNING id; the boolean says
 *   whether this call revoked a live record. However many concurrent
 *   logins present the same token, exactly one claim returns true,
 *   and only that attempt is trusted. Already-revoked and unknown
 *   ids return false, never an error, and an existing revoked_at is
 *   never rewritten.
 */
export interface InsertSessionResult {
  prunedSessionIds: string[];
  deletedEndedCount: number;
}

export interface IdentityRepository {
  /**
   * Atomic registration write: account, profile, contacts and the email
   * verification record land together or not at all. Registration is
   * blocked only by an existing primary email or an existing VERIFIED
   * contact with the same (kind, value) — unverified claims of other
   * accounts never block it (design 7.2). A block throws IdentityError
   * IDENTITY_DUPLICATE and a taken handle HANDLE_TAKEN; both are
   * internal signals the service converts (duplicate) or passes through
   * (public handle) — IDENTITY_DUPLICATE never reaches the requester.
   */
  insertRegistration(bundle: RegistrationBundle): Promise<void>;
  insertAccount(account: Account): Promise<void>;
  updateAccount(account: Account): Promise<void>;
  findAccountById(id: string): Promise<Account | undefined>;
  findAccountByEmail(email: string): Promise<Account | undefined>;
  findAccountByHandle(handle: string): Promise<Account | undefined>;
  /**
   * Atomically set emailVerified, move pending_verification -> active
   * and raise verificationLevel none -> contact (never lowering it).
   */
  markEmailVerified(accountId: string, nowIso: string): Promise<void>;
  /** Atomically replace the password hash (recovery reset). */
  updatePasswordHash(accountId: string, passwordHash: string, nowIso: string): Promise<void>;
  /**
   * Atomically count one failed login (design 7.5): no count and no
   * lock extension while a lock is running; failures older than the
   * window stop counting; reaching the limit locks for lockoutMs
   * doubled per consecutive lockout, capped at maxLockoutMs, and resets
   * the count. Exactly one concurrent attempt can trip the lock.
   */
  recordFailedLogin(
    accountId: string,
    nowIso: string,
    policy: LoginFailurePolicy,
  ): Promise<LoginFailureOutcome>;
  /** Clear failure count, lockout level and lock (success / recovery). */
  clearLoginFailures(accountId: string, nowIso: string): Promise<void>;

  upsertProfile(profile: Profile): Promise<void>;
  findProfile(accountId: string): Promise<Profile | undefined>;

  /**
   * Store a contact claim. If the same account already has a row for
   * (kind, value) that row is returned unchanged instead of duplicating
   * it. Throws IDENTITY_DUPLICATE only when storing a VERIFIED contact
   * whose (kind, value) another account has already verified.
   */
  insertContact(contact: ContactChannel): Promise<ContactChannel>;
  updateContact(contact: ContactChannel): Promise<void>;
  /** The verified owner of a value, if any. Claims are invisible here. */
  findVerifiedContact(kind: ContactKind, value: string): Promise<ContactChannel | undefined>;
  /** Every row for a value: verified owner plus all unverified claims. */
  listContactsByValue(kind: ContactKind, value: string): Promise<ContactChannel[]>;
  listContacts(accountId: string): Promise<ContactChannel[]>;
  /**
   * Mark every other account's unverified claim on (kind, value) as
   * internally invalidated after `keepAccountId` verified it. Rows stay
   * until claim expiry; claimants see no change (design 7.2).
   */
  invalidateOtherContactClaims(
    kind: ContactKind,
    value: string,
    keepAccountId: string,
    nowIso: string,
  ): Promise<void>;

  /**
   * Insert a session, atomically pruning + cleaning up (session
   * design 2.4; Wave 22 parity — both adapters, same contract).
   * Insert is never an upsert: a duplicate id or tokenHash throws
   * IDENTITY_DUPLICATE (field "session") and stores/prunes/deletes
   * nothing, so a stale copy can never revive a dead session.
   * Live means not revoked and unexpired at `nowIso`. When
   * `maxLivePerAccount` is given, the oldest OTHER live sessions
   * beyond the cap are revoked in the same step (the new session
   * never prunes itself; expired records never consume the cap;
   * a non-finite cap fails closed to 1, trusted-device meaning) and
   * their ids return oldest first for the audit hook. When
   * `endedBeforeIso` is given, ended rows (revoked, or expired at
   * nowIso) whose end moment — the earlier of revocation and
   * expiry — is before it are deleted, oldest first, at most 100
   * per call; live sessions are never deleted here and rows pruned
   * by this same call survive this cleanup. Omitted parameters mean
   * plain insert, no pruning/cleanup. PostgreSQL honours this in
   * one transaction serialised on the account row lock.
   */
  insertSession(
    session: Session,
    nowIso?: string,
    maxLivePerAccount?: number,
    endedBeforeIso?: string,
  ): Promise<InsertSessionResult>;
  /**
   * Stamp last activity on the account's own LIVE session only
   * (session design 2.5). There is deliberately no generic
   * updateSession copy path: a stale copy must never revive a
   * dead session or rewrite its fields. Only lastActivityAt
   * moves, and only forward — an earlier nowIso leaves a later
   * stored stamp standing. Revoked, expired (at nowIso), missing
   * or another account's session returns false and changes
   * nothing. PostgreSQL: one conditional UPDATE ... RETURNING;
   * in-memory: check-and-stamp in one synchronous step.
   */
  stampSessionActivity(accountId: string, sessionId: string, nowIso: string): Promise<boolean>;
  /**
   * Stamp a step-up proof on the account's own LIVE session only
   * (session design 2.5): stepUpVerifiedAt and lastActivityAt
   * move together, each only forward. Revoked, expired (at
   * nowIso), missing or another account's session returns false
   * and changes nothing — a dead session is never stamped back
   * to life. Same atomicity contract as stampSessionActivity.
   */
  stampSessionStepUp(accountId: string, sessionId: string, nowIso: string): Promise<boolean>;
  /**
   * Atomic token rotation (session design 2.2): only a live
   * session whose stored hash still equals `oldTokenHash`
   * rotates; parallel refreshes yield exactly one true. id,
   * createdAt, deviceLabel, expiresAt and tenantId are untouched;
   * lastRotatedAt clamps into [createdAt, expiresAt]. A
   * `newTokenHash` held by another session is IDENTITY_DUPLICATE.
   */
  rotateSessionToken(
    sessionId: string,
    oldTokenHash: string,
    newTokenHash: string,
    nowIso: string,
  ): Promise<boolean>;
  /**
   * Atomic single-session revoke (session design 2.5): "revoked"
   * only when this call killed a not-yet-revoked own session (an
   * expired-but-unrevoked row still counts), "already_revoked"
   * for an own row already dead, "not_found" for a missing or
   * another account's id — the two are indistinguishable. The
   * original revokedAt is never rewritten.
   */
  revokeSessionById(
    accountId: string,
    sessionId: string,
    nowIso: string,
  ): Promise<"revoked" | "already_revoked" | "not_found">;
  /**
   * Revoke every not-yet-revoked session of the account in one
   * step (expired-but-unrevoked rows included), optionally
   * sparing `exceptSessionId`; returns how many this call
   * revoked. No partial state.
   */
  revokeAllSessions(
    accountId: string,
    nowIso: string,
    exceptSessionId?: string | null,
  ): Promise<number>;
  /**
   * Bind (or clear, with null) the tenant context on the
   * account's own live session only (session design 2.7);
   * revoked, expired, missing or another account's session
   * returns false and changes nothing. A non-null tenant id must
   * be 1-128 chars; anything else throws TypeError, storing
   * nothing.
   */
  setSessionTenant(
    accountId: string,
    sessionId: string,
    tenantId: string | null,
    nowIso: string,
  ): Promise<boolean>;
  findSessionByTokenHash(tokenHash: string): Promise<Session | undefined>;
  listSessions(accountId: string): Promise<Session[]>;

  /**
   * Store a trusted device (login design 7.1), atomically revoking the
   * account's oldest live records (not revoked, unexpired at nowIso)
   * beyond `maxLivePerAccount`, so the live count never exceeds the
   * cap however many logins race. The newly inserted record is the
   * newest and is never the one pruned.
   */
  insertTrustedDevice(
    device: TrustedDevice,
    nowIso: string,
    maxLivePerAccount: number,
  ): Promise<void>;
  findTrustedDeviceByTokenHash(tokenHash: string): Promise<TrustedDevice | undefined>;
  /**
   * Atomically claim one trusted device (login design 8.2): revoke it
   * in the same step that checks it is still live, and return true
   * only if this call did the revoking. Concurrent claims of the same
   * record yield exactly one true; already-revoked or unknown ids
   * return false and change nothing.
   */
  revokeTrustedDevice(id: string, nowIso: string): Promise<boolean>;
  /** Revoke every live trusted device of the account (recovery / closure). */
  revokeAllTrustedDevices(accountId: string, nowIso: string): Promise<void>;
  listTrustedDevices(accountId: string): Promise<TrustedDevice[]>;

  /**
   * Store a candidate recovery token, atomically cancelling the
   * account's previous unconsumed candidate. The delivered token, if
   * any, stays alive until promotion (design 7.4).
   */
  insertRecoveryTokenCandidate(token: RecoveryToken, nowIso: string): Promise<void>;
  findRecoveryTokenByHash(tokenHash: string): Promise<RecoveryToken | undefined>;
  /**
   * Atomic single-use spend (design 7.3): if the token is live
   * (candidate or delivered, unused, not invalidated, unexpired) mark
   * it used in the same step and return it; otherwise return undefined.
   * However many requests race, exactly one gets the record.
   */
  consumeRecoveryToken(tokenHash: string, nowIso: string): Promise<RecoveryToken | undefined>;
  /**
   * Promote a candidate to delivered after the mailer accepted it,
   * atomically invalidating every other unused token of the account.
   * Returns false (and revives nothing) if the candidate was already
   * spent or cancelled.
   */
  promoteRecoveryToken(id: string, nowIso: string): Promise<boolean>;
  /** Cancel a candidate whose mail could not be sent; delivered stays. */
  cancelRecoveryTokenCandidate(id: string, nowIso: string): Promise<void>;
  /** Invalidate every unused recovery token of the account. */
  invalidateRecoveryTokens(accountId: string, nowIso: string): Promise<void>;

  /** Candidate counterpart of insertRecoveryTokenCandidate. */
  insertEmailVerificationCandidate(record: EmailVerification, nowIso: string): Promise<void>;
  findEmailVerificationByHash(tokenHash: string): Promise<EmailVerification | undefined>;
  /** Atomic single-use spend; see consumeRecoveryToken. */
  consumeEmailVerification(
    tokenHash: string,
    nowIso: string,
  ): Promise<EmailVerification | undefined>;
  /** Promote after mailer acceptance; see promoteRecoveryToken. */
  promoteEmailVerification(id: string, nowIso: string): Promise<boolean>;
  /** Cancel a candidate whose mail could not be sent; delivered stays. */
  cancelEmailVerificationCandidate(id: string, nowIso: string): Promise<void>;
  /** Supersede every unused verification token of the account. */
  supersedeEmailVerifications(accountId: string, nowIso: string): Promise<void>;

  /** Upsert the account's MFA enrollment (one per account). */
  upsertMfaCredential(credential: MfaCredential): Promise<void>;
  findMfaCredential(accountId: string): Promise<MfaCredential | undefined>;
  deleteMfaCredential(accountId: string): Promise<void>;

  /**
   * Store an MFA login challenge (SEC-35), invalidating the
   * account's previous live challenges in the same step: one live
   * challenge per account, so re-entering the password supersedes
   * any earlier half-finished login.
   */
  insertMfaChallenge(challenge: MfaChallenge, nowIso: string): Promise<void>;
  findMfaChallengeByTokenHash(tokenHash: string): Promise<MfaChallenge | undefined>;
  /**
   * Atomically count one failed factor attempt on a live challenge;
   * reaching `maxAttempts` invalidates it in the same step. Returns
   * the new count, or undefined when the challenge is not live
   * (spent/invalidated/expired) — the caller answers generically
   * either way.
   */
  recordMfaChallengeFailure(
    id: string, nowIso: string, maxAttempts: number,
  ): Promise<number | undefined>;
  /**
   * Atomic single-use spend of a live challenge (SEC-35): exactly
   * one caller gets the record, everyone else undefined. This is
   * the gate that turns a verified factor into a session.
   */
  consumeMfaChallenge(tokenHash: string, nowIso: string): Promise<MfaChallenge | undefined>;
  /** Invalidate every live challenge of the account (closure/recovery). */
  invalidateMfaChallenges(accountId: string, nowIso: string): Promise<void>;

  replaceBackupCodes(accountId: string, codes: BackupCode[]): Promise<void>;
  /**
   * Atomic single-use spend of a backup code: true for exactly one
   * caller, false for everyone else (design 7.3).
   */
  consumeBackupCode(accountId: string, codeHash: string, nowIso: string): Promise<boolean>;
  listBackupCodes(accountId: string): Promise<BackupCode[]>;

  insertVerificationRequest(request: VerificationRequest): Promise<void>;
  listVerificationRequests(accountId: string): Promise<VerificationRequest[]>;
}

/** Mail port. Absent provider must surface as an honest state, never fake success. */
export interface IdentityMailer {
  sendVerificationEmail(email: string, token: string): Promise<void>;
  sendRecoveryEmail(email: string, token: string): Promise<void>;
  /**
   * "An account already exists for this email; sign in instead." Sent to
   * the existing account owner's mailbox when a duplicate registration is
   * attempted, so the fact reaches the owner, never the requester
   * (design 2.5). Required, so duplicate and fresh registrations can
   * report the same honest delivery state.
   */
  sendExistingAccountEmail(email: string): Promise<void>;
}

/**
 * A unit of deferred mail work (design 7.4): only the intent (kind +
 * normalized email) is queued, never a token — the token is created
 * inside the job, so the queue holds no secret and the request that
 * enqueued it does the same work for known and unknown emails alike.
 */
export type IdentityMailJobKind = "resend_verification" | "recovery";
export interface IdentityMailJob {
  kind: IdentityMailJobKind;
  email: string; // normalized
}

/**
 * Mail job queue port. The durable queue and its worker are the
 * coordinator's wiring; this module ships an in-memory queue for tests
 * and local runs (pending jobs are lost if the process stops, which the
 * "accepted" answer never claims otherwise about).
 */
export interface IdentityMailQueue {
  /**
   * Queue a job. A pending job with the same kind and email merges into
   * one, so repeated requests cannot flood a mailbox.
   */
  enqueue(job: IdentityMailJob): Promise<void>;
  /**
   * Run pending jobs through `handler`, each at most once, and return
   * how many ran. The coordinator's worker drives this (or calls the
   * service's job processor directly); tests drain explicitly.
   */
  drain(handler: (job: IdentityMailJob) => Promise<void>): Promise<number>;
}

/**
 * Closure blockers are owned by other modules (billing dues, disputes,
 * legal hold). Identity asks through this port; it never guesses.
 */
export interface ClosureBlockerPort {
  listBlockers(accountId: string): Promise<string[]>;
}

export interface IdentityConfig {
  /** Session lifetime when the user asked to be remembered (login design 2.3). */
  sessionTtlMs: number;
  /**
   * Session lifetime when the user did not ask to be remembered
   * (login design 2.3): deliberately short, so a shared device does
   * not stay signed in for the full remembered lifetime.
   */
  shortSessionTtlMs: number;
  recoveryTtlMs: number;
  /** Email verification token lifetime (design 2.3). */
  verificationTtlMs: number;
  /** Unverified contact claim lifetime (design 7.2). */
  contactClaimTtlMs: number;
  maxFailedLogins: number;
  lockoutMs: number;
  /**
   * Escalating lockouts never exceed this (design 7.5). Kept short
   * (login design 7.1): a trusted device bypasses the lock entirely,
   * so this cap is the worst wait left for the owner on a brand-new
   * device while someone else keeps tripping the lock — small enough
   * to bound that harm, large enough that online guessing at the cap
   * stays throttled to maxFailedLogins tries per cap window.
   */
  maxLockoutMs: number;
  /** Failed logins older than this stop counting toward a lock. */
  failedLoginWindowMs: number;
  /**
   * Trusted-device token lifetime (login design 7.1). Rotated on every
   * successful login that presents it, so an actively used device
   * stays trusted while an abandoned one stops bypassing the lock.
   */
  trustedDeviceTtlMs: number;
  /**
   * Idle timeout (SEC-30): a session with no authenticated activity
   * for this long is revoked on next use, however far its absolute
   * expiry is. Activity is stamped at most once a minute.
   */
  sessionIdleTimeoutMs: number;
  /** Consecutive MFA failures before the MFA lock engages. */
  mfaMaxFailedAttempts: number;
  /** MFA lock duration after mfaMaxFailedAttempts failures. */
  mfaLockoutMs: number;
  /** MFA login challenge lifetime (SEC-35); minutes, not hours. */
  mfaChallengeTtlMs: number;
  /** Failed factor attempts that kill one MFA login challenge. */
  mfaChallengeMaxAttempts: number;
  /**
   * Live trusted-device records kept per account (login design 7.1);
   * issuing beyond this revokes the oldest live record first.
   */
  maxTrustedDevicesPerAccount: number;
  /**
   * Live sessions kept per account (session design 2.4); a login
   * beyond this revokes the oldest live session first — the cap
   * never blocks the owner from signing in. Integer 1-100.
   */
  maxSessionsPerAccount: number;
  /**
   * Ended (revoked/expired) session rows are deleted on login
   * once their end moment is older than this (session design
   * 2.4), at most 100 per login. 0 to 365 days.
   */
  sessionEndedRetentionMs: number;
  /**
   * Server-side terms versions (design 7.6 P2-2): the version clients
   * are currently shown, and every version the server accepts consent
   * for (current plus still-acceptable previous ones). A registration
   * naming any other version is refused — consent records must name
   * terms the server actually issued.
   */
  currentTermsVersion: string;
  acceptedTermsVersions: readonly string[];
  minAge: number;
  maxAge: number;
}

export const DEFAULT_IDENTITY_CONFIG: IdentityConfig = {
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
  shortSessionTtlMs: 12 * 60 * 60 * 1000,
  recoveryTtlMs: 60 * 60 * 1000,
  verificationTtlMs: 24 * 60 * 60 * 1000,
  contactClaimTtlMs: 30 * 24 * 60 * 60 * 1000,
  maxFailedLogins: 5,
  lockoutMs: 15 * 60 * 1000,
  // 15 -> 30 -> 60 -> 120 minutes, then capped (login design 7.1).
  maxLockoutMs: 2 * 60 * 60 * 1000,
  failedLoginWindowMs: 60 * 60 * 1000,
  trustedDeviceTtlMs: 30 * 24 * 60 * 60 * 1000,
  sessionIdleTimeoutMs: 30 * 60 * 1000,
  mfaMaxFailedAttempts: 5,
  mfaLockoutMs: 15 * 60 * 1000,
  mfaChallengeTtlMs: 5 * 60 * 1000,
  mfaChallengeMaxAttempts: 5,
  maxTrustedDevicesPerAccount: 10,
  maxSessionsPerAccount: 10,
  sessionEndedRetentionMs: 30 * 24 * 60 * 60 * 1000,
  // Matches the version the web registration screen sends ("v1" in
  // apps/web/src/register.js); bump both together when terms change.
  currentTermsVersion: "v1",
  acceptedTermsVersions: ["v1"],
  minAge: 18,
  maxAge: 60,
};

/** Outcome of one login attempt, as reported to the audit hook (login design 2.5). */
export type LoginEventOutcome =
  | "success"
  | "invalid_credentials"
  | "locked"
  | "closed"
  // Password matched, MFA active: a challenge was issued, no
  // session yet (SEC-35). "success" fires only when the factor
  // completes and the session is actually issued.
  | "mfa_challenge";

/**
 * One login attempt for the audit hook (login design 2.5). Carries no
 * password, no session token and no email: only the outcome, the
 * account id when the attempt could be attributed to an account, and
 * the sanitized device label. `accountId` is absent (not undefined)
 * when no account is known, e.g. an unknown or malformed email.
 */
export interface LoginEvent {
  outcome: LoginEventOutcome;
  accountId?: string;
  deviceLabel: string;
}

/** Why a session (or every session) was revoked (session design 2.8). */
export type SessionRevokeReason =
  | "logout"
  | "device_list"
  | "revoke_all"
  | "cap_pruned"
  | "fixation"
  | "recovery"
  | "closure";

/**
 * One session event for the audit hook (session design 2.8).
 * Carries only the outcome, the account id, the session id and
 * the sanitized device label — plus the revoked count for a
 * bulk revoke. Never a token, token hash, email or IP. A bulk
 * revoke has no single session, so sessionId/deviceLabel are
 * absent there (not fabricated) and revokedCount states how
 * many sessions that one call actually killed. Events fire
 * only for work that actually happened: an already_revoked
 * repeat, a failed refresh and a failed revoke emit nothing.
 */
export type SessionEvent =
  | {
      outcome: "session_refreshed";
      accountId: string;
      sessionId: string;
      deviceLabel: string;
    }
  | {
      outcome: "session_revoked";
      reason: SessionRevokeReason;
      accountId: string;
      sessionId: string;
      deviceLabel: string;
    }
  | {
      outcome: "sessions_revoked_all";
      reason: Extract<SessionRevokeReason, "revoke_all" | "recovery" | "closure">;
      accountId: string;
      revokedCount: number;
    };

/**
 * Terms registry port (Wave 23 wiring of the Wave 22 registry in
 * apps/api/src/server/terms-registry.js). Structural, so the module
 * never imports the server layer: the host injects the registry and
 * identity reads current/accepted versions from it and records each
 * acceptance in it. `placeholder: true` means no approved legal
 * text is attached to that version yet — consent records carry the
 * flag so they can never later be read as agreement to approved
 * text. Without an injected registry the service falls back to the
 * config versions and keeps acceptance records in process memory
 * (placeholder honestly true); the wired server always injects one.
 */
/** SEC-36: placeholder consent is named, never dressed as the real thing. */
export type TermsConsentKind = "placeholder-consent" | "terms-consent";

export interface TermsVersionRecord {
  version: string;
  status: "draft" | "effective" | "retired";
  contentRef: string | null;
  /** SHA-256 pin of the approved text; null while placeholder. */
  contentHash: string | null;
  /** True once actual content verified against contentHash. */
  contentVerified: boolean;
  placeholder: boolean;
  effectiveFrom: string | null;
  /** Grace window end for a retired version; null/absent = none. */
  acceptedUntil?: string | null;
  registeredAt?: string;
  retiredAt?: string | null;
}

export interface TermsAcceptanceRecord {
  accountId: string;
  version: string;
  acceptedAt: string;
  source: string;
  placeholder: boolean;
  consentKind: TermsConsentKind;
  /** Exact text hash consented to; null for placeholder-consent. */
  contentHash: string | null;
}

export interface TermsRegistryPort {
  currentVersion(): TermsVersionRecord | null;
  getVersion?(version: string): TermsVersionRecord | null;
  readiness?(): {
    ok: boolean; state: string; version: string | null;
    placeholder: boolean; consentKind: TermsConsentKind;
    contentRef: string | null; contentHash: string | null;
    reason: string | null;
  };
  acceptedVersions(at?: string): string[];
  identityTermsConfig(at?: string): {
    currentTermsVersion: string;
    acceptedTermsVersions: string[];
  };
  recordAcceptance(input: {
    accountId: string;
    version: string;
    at?: string | null;
    source?: string;
  }): TermsAcceptanceRecord;
  latestAcceptance(accountId: string): TermsAcceptanceRecord | null;
  hasAcceptedCurrent(accountId: string): boolean;
  /**
   * Admin surface (Wave 26). Optional in the port so read-only
   * fakes stay valid; the wired registry implements all of it and
   * the service refuses admin calls honestly when any is missing.
   * registerVersion/makeEffective enforce SEC-36 in the registry:
   * real versions need contentRef + hash, supplied content must
   * verify, placeholders are immutable and never become real.
   */
  listVersions?(): TermsVersionRecord[];
  registerVersion?(input: {
    version: string;
    contentRef?: string | null;
    contentHash?: string | null;
    content?: string | null;
    effectiveFrom?: string | null;
  }): TermsVersionRecord;
  makeEffective?(version: string, options?: {
    effectiveFrom?: string | null;
    acceptPreviousUntil?: string | null;
    content?: string | null;
  }): TermsVersionRecord;
  /** Snapshot/restore: admin rollback when durable write-back fails. */
  snapshot?(): {
    versions: TermsVersionRecord[];
    acceptances: TermsAcceptanceRecord[];
  };
  restore?(snapshot: {
    versions: TermsVersionRecord[];
    acceptances: TermsAcceptanceRecord[];
  }): unknown;
}

export interface IdentityDeps {
  repo: IdentityRepository;
  config?: Partial<IdentityConfig>;
  mailer?: IdentityMailer;
  /**
   * Optional audit hook (login design 2.5): called once per login
   * attempt with its outcome. May be async; it is awaited, but a
   * failure never changes the login answer — it surfaces through
   * onLoginEventError instead. Absent hook: behaviour unchanged.
   * The hook existing is not itself an audit record; durable audit
   * storage is the coordinator's wiring.
   */
  onLoginEvent?: (event: LoginEvent) => void | Promise<void>;
  /**
   * Internal observation path for onLoginEvent failures, mirroring
   * onMailJobError: the login answer is already decided, so the
   * failure surfaces here (logs / monitoring), never in the response.
   */
  onLoginEventError?: (error: unknown, event: LoginEvent) => void;
  /**
   * Optional audit hook (session design 2.8): called once per
   * session event that actually happened (refresh, single
   * revoke with its reason, bulk revoke with its count). May be
   * async; it is awaited, but a failure never changes the
   * answer — it surfaces through onSessionEventError instead,
   * never as an unhandled rejection. Absent hook: behaviour
   * unchanged. The hook existing is not itself an audit record;
   * durable audit storage is the coordinator's wiring.
   */
  onSessionEvent?: (event: SessionEvent) => void | Promise<void>;
  /**
   * Internal observation path for onSessionEvent failures,
   * mirroring onLoginEventError: the session answer is already
   * decided, so the failure surfaces here (logs / monitoring),
   * never in the response.
   */
  onSessionEventError?: (error: unknown, event: SessionEvent) => void;
  /** Deferred resend/recovery mail queue; in-memory when not injected. */
  mailQueue?: IdentityMailQueue;
  /**
   * Internal observation path for queue/mail-job failures. The requester
   * always gets the same acceptance, so failures surface here (logs /
   * monitoring wired by the coordinator), never in the response.
   */
  onMailJobError?: (error: unknown, job: IdentityMailJob) => void;
  closureBlockers?: ClosureBlockerPort;
  /**
   * Kill switch (Wave 23): host-injected so a persisted history can
   * be replayed at boot (postgres-wiring hydrates it); absent, the
   * service builds an all-enabled one. Login/authenticate/logout
   * are never gated by it — see kill-switch.ts.
   */
  killSwitch?: import("./kill-switch.ts").KillSwitch;
  /**
   * Durable append for every kill-switch flip (write-through). The
   * toggle route rolls the flag back when this throws, so a flip a
   * restart would undo is never reported as done.
   */
  onKillSwitchChange?: (
    record: import("./kill-switch.ts").KillSwitchRecord,
  ) => void | Promise<void>;
  /** Terms registry (Wave 23); see TermsRegistryPort. */
  termsRegistry?: TermsRegistryPort;
  /**
   * Durable append for each terms acceptance record (write-through
   * to platform_terms_acceptances in database mode). A failure
   * surfaces through onTermsAcceptanceError; the registry record
   * and the account's stored termsVersion still stand, and the
   * registration answer never claims a durability it did not get.
   */
  onTermsAcceptance?: (record: TermsAcceptanceRecord) => void | Promise<void>;
  onTermsAcceptanceError?: (error: unknown, record: TermsAcceptanceRecord) => void;
  /**
   * Durable write-back for terms VERSION rows (Wave 26): called
   * with the full version list after an admin register/effective,
   * before success is reported. Unlike acceptance appends this is
   * fatal on failure — the registry rolls back in memory and the
   * admin call fails, so a restart can never silently undo a
   * publish that was reported done (kill-switch discipline).
   * Database mode wires this to platform_terms_versions.
   */
  onTermsVersionsChange?: (
    versions: TermsVersionRecord[],
  ) => void | Promise<void>;
  /**
   * Key material (>=32 chars) encrypting MFA secrets at rest. Hosts
   * with durable storage MUST inject a stable value (outside the DB);
   * absent, the service generates an ephemeral per-process key, so
   * enrollments stop verifying after a restart rather than ever being
   * stored in plaintext.
   */
  mfaEncryptionKey?: string;
  now?: () => Date;
  newId?: () => string;
}
