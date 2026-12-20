import { IdentityError } from "./errors.ts";
import type {
  Account,
  BackupCode,
  ContactChannel,
  ContactKind,
  EmailVerification,
  IdentityMailJob,
  IdentityMailQueue,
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
  TrustedDevice,
  VerificationRequest,
} from "./types.ts";

/**
 * In-memory IdentityRepository for tests and local development.
 * Records are cloned in and out so callers cannot mutate stored state
 * by holding a reference. Production uses a PostgreSQL adapter behind
 * the same port (architecture doc 03) honouring the atomicity contract
 * documented in types.ts.
 *
 * Atomic methods (consume*, candidate insert/promote/cancel,
 * recordFailedLogin, insertRegistration, insertContact) contain no
 * `await` between checking and mutating: an async function body runs
 * synchronously until its first await, so check-and-set completes in
 * one turn of the event loop and exactly one racer can win.
 */
export class InMemoryIdentityRepository implements IdentityRepository {
  private accounts = new Map<string, Account>();
  private profiles = new Map<string, Profile>();
  private contacts = new Map<string, ContactChannel>();
  private sessions = new Map<string, Session>();
  private trustedDevices = new Map<string, TrustedDevice>();
  private recoveryTokens = new Map<string, RecoveryToken>();
  private backupCodes = new Map<string, BackupCode>();
  private mfaCredentials = new Map<string, MfaCredential>();
  private mfaChallenges = new Map<string, MfaChallenge>();
  private verificationRequests = new Map<string, VerificationRequest>();
  private emailVerifications = new Map<string, EmailVerification>();

  /**
   * All-or-nothing registration (design 2.9, 7.2): blocked only by an
   * existing primary email or an existing verified contact — other
   * accounts' unverified claims (including a claimed phone) never
   * block. Every check and clone happens before anything is stored,
   * with no await in between, so a failure can never leave a
   * half-created account and a concurrent duplicate cannot slip past.
   * Handle is checked last: it is public, so HANDLE_TAKEN may surface
   * only when no email/phone duplicate exists.
   */
  async insertRegistration(bundle: RegistrationBundle): Promise<void> {
    const { account, profile, contacts, emailVerification } = bundle;
    for (const existing of this.accounts.values()) {
      if (existing.email === account.email) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
      }
    }
    for (const contact of contacts) {
      for (const existing of this.contacts.values()) {
        if (
          existing.verified &&
          existing.kind === contact.kind &&
          existing.value === contact.value
        ) {
          throw new IdentityError("IDENTITY_DUPLICATE", { field: contact.kind });
        }
      }
    }
    for (const existing of this.accounts.values()) {
      if (existing.handle === account.handle) {
        throw new IdentityError("HANDLE_TAKEN", { handle: account.handle });
      }
    }
    for (const existing of this.emailVerifications.values()) {
      if (existing.tokenHash === emailVerification.tokenHash) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
      }
    }
    const storedAccount = structuredClone(account);
    const storedProfile = structuredClone(profile);
    const storedContacts = contacts.map((c) => structuredClone(c));
    const storedVerification = structuredClone(emailVerification);
    this.accounts.set(storedAccount.id, storedAccount);
    this.profiles.set(storedProfile.accountId, storedProfile);
    for (const contact of storedContacts) this.contacts.set(contact.id, contact);
    this.emailVerifications.set(storedVerification.id, storedVerification);
  }

  async insertAccount(account: Account): Promise<void> {
    this.accounts.set(account.id, structuredClone(account));
  }
  async updateAccount(account: Account): Promise<void> {
    this.accounts.set(account.id, structuredClone(account));
  }
  async findAccountById(id: string): Promise<Account | undefined> {
    const found = this.accounts.get(id);
    return found ? structuredClone(found) : undefined;
  }
  async findAccountByEmail(email: string): Promise<Account | undefined> {
    return this.findAccount((a) => a.email === email);
  }
  async findAccountByHandle(handle: string): Promise<Account | undefined> {
    return this.findAccount((a) => a.handle === handle);
  }
  private findAccount(predicate: (a: Account) => boolean): Account | undefined {
    for (const account of this.accounts.values()) {
      if (predicate(account)) return structuredClone(account);
    }
    return undefined;
  }

  async markEmailVerified(accountId: string, nowIso: string): Promise<void> {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.emailVerified = true;
    if (account.status === "pending_verification") account.status = "active";
    if (account.verificationLevel === "none") account.verificationLevel = "contact";
    account.updatedAt = nowIso;
  }

  async updatePasswordHash(
    accountId: string,
    passwordHash: string,
    nowIso: string,
  ): Promise<void> {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.passwordHash = passwordHash;
    account.updatedAt = nowIso;
  }

  /**
   * Atomic failed-login count (design 7.5). No await between reading
   * and writing the stored row, so concurrent failures each count
   * exactly once and only one trips the lock. While locked, attempts
   * neither count nor extend the lock.
   */
  async recordFailedLogin(
    accountId: string,
    nowIso: string,
    policy: LoginFailurePolicy,
  ): Promise<LoginFailureOutcome> {
    const account = this.accounts.get(accountId);
    if (!account) return { locked: false };
    const now = new Date(nowIso).getTime();
    if (account.lockedUntil !== undefined && new Date(account.lockedUntil).getTime() > now) {
      return { locked: true };
    }
    const last = account.lastFailedLoginAt
      ? new Date(account.lastFailedLoginAt).getTime()
      : undefined;
    const withinWindow = last !== undefined && now - last <= policy.failedLoginWindowMs;
    account.failedLoginAttempts = withinWindow ? account.failedLoginAttempts + 1 : 1;
    account.lastFailedLoginAt = nowIso;
    account.updatedAt = nowIso;
    if (account.failedLoginAttempts >= policy.maxFailedLogins) {
      account.lockoutLevel += 1;
      const duration = Math.min(
        policy.lockoutMs * 2 ** (account.lockoutLevel - 1),
        policy.maxLockoutMs,
      );
      account.lockedUntil = new Date(now + duration).toISOString();
      account.failedLoginAttempts = 0;
      return { locked: true };
    }
    account.lockedUntil = undefined;
    return { locked: false };
  }

  async clearLoginFailures(accountId: string, nowIso: string): Promise<void> {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.failedLoginAttempts = 0;
    account.lockoutLevel = 0;
    account.lockedUntil = undefined;
    account.lastFailedLoginAt = undefined;
    account.updatedAt = nowIso;
  }

  async upsertProfile(profile: Profile): Promise<void> {
    this.profiles.set(profile.accountId, structuredClone(profile));
  }
  async findProfile(accountId: string): Promise<Profile | undefined> {
    const found = this.profiles.get(accountId);
    return found ? structuredClone(found) : undefined;
  }

  async insertContact(contact: ContactChannel): Promise<ContactChannel> {
    for (const existing of this.contacts.values()) {
      if (
        existing.accountId === contact.accountId &&
        existing.kind === contact.kind &&
        existing.value === contact.value
      ) {
        return structuredClone(existing);
      }
    }
    if (contact.verified) {
      for (const existing of this.contacts.values()) {
        if (
          existing.verified &&
          existing.kind === contact.kind &&
          existing.value === contact.value
        ) {
          throw new IdentityError("IDENTITY_DUPLICATE", { field: contact.kind });
        }
      }
    }
    this.contacts.set(contact.id, structuredClone(contact));
    return structuredClone(contact);
  }
  async updateContact(contact: ContactChannel): Promise<void> {
    this.contacts.set(contact.id, structuredClone(contact));
  }
  async findVerifiedContact(
    kind: ContactKind,
    value: string,
  ): Promise<ContactChannel | undefined> {
    for (const contact of this.contacts.values()) {
      if (contact.verified && contact.kind === kind && contact.value === value) {
        return structuredClone(contact);
      }
    }
    return undefined;
  }
  async listContactsByValue(kind: ContactKind, value: string): Promise<ContactChannel[]> {
    return [...this.contacts.values()]
      .filter((c) => c.kind === kind && c.value === value)
      .map((c) => structuredClone(c));
  }
  async listContacts(accountId: string): Promise<ContactChannel[]> {
    return [...this.contacts.values()]
      .filter((c) => c.accountId === accountId)
      .map((c) => structuredClone(c));
  }
  async invalidateOtherContactClaims(
    kind: ContactKind,
    value: string,
    keepAccountId: string,
    nowIso: string,
  ): Promise<void> {
    for (const contact of this.contacts.values()) {
      if (
        contact.accountId !== keepAccountId &&
        !contact.verified &&
        contact.kind === kind &&
        contact.value === value &&
        contact.claimInvalidatedAt === undefined
      ) {
        contact.claimInvalidatedAt = nowIso;
      }
    }
  }

  /**
   * Session insert with cap pruning and ended-row cleanup in one
   * synchronous step (session design 2.4/2.5; Wave 22: the port
   * carries these parameters and the PostgreSQL adapter honours
   * the identical contract in one account-locked transaction).
   * Omitted parameters: plain insert, no pruning/cleanup:
   * - A duplicate id or tokenHash throws IDENTITY_DUPLICATE and
   *   stores/prunes/deletes nothing; insert is never an upsert, so a
   *   stale copy can never revive a dead session.
   * - Live means not revoked and unexpired at nowIso. Beyond
   *   `maxLivePerAccount` (fail-closed normalisation, trusted-device
   *   meaning) the oldest OTHER live sessions are revoked; the new
   *   session never prunes itself and expired records never consume
   *   the cap. Pruned ids return oldest first for the audit hook.
   * - Ended rows (revoked, or expired at nowIso) whose end moment —
   *   the earlier of revocation and expiry — is before
   *   `endedBeforeIso` are deleted, oldest first, at most 100 per
   *   call; live sessions are never deleted here. Rows pruned by
   *   this same call end at nowIso and survive this cleanup.
   */
  async insertSession(
    session: Session,
    nowIso: string = session.createdAt,
    maxLivePerAccount?: number,
    endedBeforeIso?: string,
  ): Promise<InsertSessionResult> {
    for (const existing of this.sessions.values()) {
      if (existing.id === session.id || existing.tokenHash === session.tokenHash) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "session" });
      }
    }
    const stored = structuredClone(session);
    stored.tenantId = stored.tenantId ?? null;
    stored.lastRotatedAt = stored.lastRotatedAt ?? null;
    stored.lastActivityAt = stored.lastActivityAt ?? stored.createdAt;
    stored.stepUpVerifiedAt = stored.stepUpVerifiedAt ?? null;
    this.sessions.set(stored.id, stored);
    const cap = maxLivePerAccount === undefined
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(maxLivePerAccount)
        ? Math.max(1, Math.floor(maxLivePerAccount))
        : 1;
    const now = new Date(nowIso).getTime();
    const isLive = (s: Session) =>
      s.revokedAt === undefined && new Date(s.expiresAt).getTime() > now;
    const keepOthers = isLive(stored) ? cap - 1 : cap;
    const otherLive = [...this.sessions.values()]
      .filter((s) => s.accountId === stored.accountId && s.id !== stored.id && isLive(s))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const pruned = otherLive.slice(keepOthers)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    for (const oldest of pruned) {
      oldest.revokedAt = nowIso >= oldest.createdAt ? nowIso : oldest.createdAt;
    }
    const endedBefore = endedBeforeIso === undefined ? Number.NaN : new Date(endedBeforeIso).getTime();
    const endedAt = (s: Session) =>
      Math.min(
        s.revokedAt === undefined ? Number.POSITIVE_INFINITY : new Date(s.revokedAt).getTime(),
        new Date(s.expiresAt).getTime(),
      );
    const deletable = [...this.sessions.values()]
      .filter(
        (s) =>
          s.accountId === stored.accountId &&
          s.id !== stored.id &&
          (s.revokedAt !== undefined || new Date(s.expiresAt).getTime() <= now) &&
          endedAt(s) < endedBefore,
      )
      .sort((a, b) => endedAt(a) - endedAt(b) || a.id.localeCompare(b.id))
      .slice(0, 100);
    for (const row of deletable) this.sessions.delete(row.id);
    return {
      prunedSessionIds: pruned.map((s) => s.id),
      deletedEndedCount: deletable.length,
    };
  }
  /**
   * Persist a session copy the service mutated (today: revokedAt on
   * revoke/logout/recovery/closure), matching the port's
   * updateSession and the PostgreSQL adapter's upsert. Two safety
   * rules the raw upsert lacks, identical in spirit to
   * revokeSessionById/insertSession above: a session already revoked
   * keeps its original revokedAt — a stale copy can never revive it
   * or rewrite when it died — and a tokenHash already held by
   * another session is IDENTITY_DUPLICATE, storing nothing. Tenant
   * binding and rotation stamp survive a copy that predates them.
   * Check-and-store has no await, so it lands in one event-loop turn.
   */
  async updateSession(session: Session): Promise<void> {
    for (const other of this.sessions.values()) {
      if (other.id !== session.id && other.tokenHash === session.tokenHash) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "session" });
      }
    }
    const existing = this.sessions.get(session.id);
    const stored = structuredClone(session);
    if (existing) {
      if (existing.revokedAt !== undefined) stored.revokedAt = existing.revokedAt;
      stored.tenantId = stored.tenantId ?? existing.tenantId ?? null;
      stored.lastRotatedAt = stored.lastRotatedAt ?? existing.lastRotatedAt ?? null;
      // Activity/step-up stamps only move forward (SEC-30): a stale
      // copy must neither revive idle time nor clear a step-up.
      stored.lastActivityAt =
        [stored.lastActivityAt, existing.lastActivityAt, existing.createdAt]
          .filter((v): v is string => typeof v === "string")
          .sort().at(-1) ?? null;
      stored.stepUpVerifiedAt =
        [stored.stepUpVerifiedAt, existing.stepUpVerifiedAt]
          .filter((v): v is string => typeof v === "string")
          .sort().at(-1) ?? null;
    } else {
      stored.tenantId = stored.tenantId ?? null;
      stored.lastRotatedAt = stored.lastRotatedAt ?? null;
      stored.lastActivityAt = stored.lastActivityAt ?? stored.createdAt;
      stored.stepUpVerifiedAt = stored.stepUpVerifiedAt ?? null;
    }
    this.sessions.set(stored.id, stored);
  }
  /**
   * Atomic token rotation (session design 2.2): check and swap in one
   * synchronous step, so parallel refreshes of one token yield
   * exactly one true. Only a live session whose stored hash still
   * equals `oldTokenHash` rotates; id, createdAt, deviceLabel,
   * expiresAt and tenantId are untouched. A `newTokenHash` already
   * held by another session is IDENTITY_DUPLICATE, same as insert.
   */
  async rotateSessionToken(
    sessionId: string,
    oldTokenHash: string,
    newTokenHash: string,
    nowIso: string,
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (
      !session ||
      session.tokenHash !== oldTokenHash ||
      session.revokedAt !== undefined ||
      new Date(session.expiresAt).getTime() <= new Date(nowIso).getTime()
    ) {
      return false;
    }
    for (const other of this.sessions.values()) {
      if (other.id !== sessionId && other.tokenHash === newTokenHash) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "session" });
      }
    }
    session.tokenHash = newTokenHash;
    // Clamp into [createdAt, expiresAt], matching the PostgreSQL
    // adapter and the migration check under clock skew.
    session.lastRotatedAt =
      nowIso < session.createdAt ? session.createdAt
      : nowIso > session.expiresAt ? session.expiresAt
      : nowIso;
    return true;
  }
  /**
   * Atomic single-session revoke (session design 2.5): "revoked"
   * only when this call killed a not-yet-revoked own session (an
   * expired-but-unrevoked row still counts, as in revoke-all),
   * "already_revoked" for an own row already dead, "not_found" for
   * a missing or another account's id — the two are indistinguishable.
   * The original revokedAt is never rewritten.
   */
  async revokeSessionById(
    accountId: string,
    sessionId: string,
    nowIso: string,
  ): Promise<"revoked" | "already_revoked" | "not_found"> {
    const session = this.sessions.get(sessionId);
    if (!session || session.accountId !== accountId) return "not_found";
    if (session.revokedAt !== undefined) return "already_revoked";
    session.revokedAt = nowIso >= session.createdAt ? nowIso : session.createdAt;
    return "revoked";
  }
  /**
   * Revoke every not-yet-revoked session of the account in one step
   * (expired-but-unrevoked rows included, trusted-device meaning),
   * optionally sparing `exceptSessionId`; returns how many this call
   * revoked. No partial state: the loop cannot fail midway.
   */
  async revokeAllSessions(
    accountId: string,
    nowIso: string,
    exceptSessionId?: string | null,
  ): Promise<number> {
    let revoked = 0;
    for (const session of this.sessions.values()) {
      if (
        session.accountId === accountId &&
        session.revokedAt === undefined &&
        session.id !== exceptSessionId
      ) {
        session.revokedAt = nowIso >= session.createdAt ? nowIso : session.createdAt;
        revoked++;
      }
    }
    return revoked;
  }
  /**
   * Bind (or clear, with null) the tenant context on the account's
   * own live session only (session design 2.7); revoked, expired,
   * missing or another account's session returns false and changes
   * nothing. A non-null tenant id must be 1-128 chars, the migration
   * check's bound; anything else throws and stores nothing.
   */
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
    const session = this.sessions.get(sessionId);
    if (
      !session ||
      session.accountId !== accountId ||
      session.revokedAt !== undefined ||
      new Date(session.expiresAt).getTime() <= new Date(nowIso).getTime()
    ) {
      return false;
    }
    session.tenantId = tenantId;
    return true;
  }
  async findSessionByTokenHash(tokenHash: string): Promise<Session | undefined> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) return structuredClone(session);
    }
    return undefined;
  }
  async listSessions(accountId: string): Promise<Session[]> {
    return [...this.sessions.values()]
      .filter((s) => s.accountId === accountId)
      .map((s) => structuredClone(s));
  }

  /**
   * Insert + prune with no await in between (login design 7.1), so
   * concurrent logins cannot leave more live records than the cap.
   * Live means not revoked and unexpired at nowIso; expired records
   * are already dead and do not consume the cap. Oldest first by
   * createdAt — the sort is stable, so records created in the same
   * instant prune in insertion order, and the record just inserted
   * (newest) is never pruned by its own insert.
   */
  async insertTrustedDevice(
    device: TrustedDevice,
    nowIso: string,
    maxLivePerAccount: number,
  ): Promise<void> {
    this.trustedDevices.set(device.id, structuredClone(device));
    // Fail-closed cap normalisation, identical to the PostgreSQL
    // adapter (design 8.1): a non-finite cap keeps exactly one live
    // record instead of pruning nothing.
    const cap = Number.isFinite(maxLivePerAccount)
      ? Math.max(1, Math.floor(maxLivePerAccount))
      : 1;
    const now = new Date(nowIso).getTime();
    const live = [...this.trustedDevices.values()]
      .filter(
        (d) =>
          d.accountId === device.accountId &&
          d.revokedAt === undefined &&
          new Date(d.expiresAt).getTime() > now,
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const oldest of live.slice(0, Math.max(0, live.length - cap))) {
      oldest.revokedAt = nowIso;
    }
  }
  async findTrustedDeviceByTokenHash(
    tokenHash: string,
  ): Promise<TrustedDevice | undefined> {
    for (const device of this.trustedDevices.values()) {
      if (device.tokenHash === tokenHash) return structuredClone(device);
    }
    return undefined;
  }
  /**
   * Atomic claim (login design 8.2): the liveness check and the
   * revocation happen in one synchronous step with no await between,
   * so concurrent claims of the same record cannot both win — the
   * first sets revokedAt and returns true, every later claim sees
   * the record already revoked and returns false, leaving the
   * original revokedAt untouched. Unknown ids also return false.
   */
  async revokeTrustedDevice(id: string, nowIso: string): Promise<boolean> {
    const device = this.trustedDevices.get(id);
    if (!device || device.revokedAt !== undefined) return false;
    device.revokedAt = nowIso;
    return true;
  }
  async revokeAllTrustedDevices(accountId: string, nowIso: string): Promise<void> {
    for (const device of this.trustedDevices.values()) {
      if (device.accountId === accountId && device.revokedAt === undefined) {
        device.revokedAt = nowIso;
      }
    }
  }
  async listTrustedDevices(accountId: string): Promise<TrustedDevice[]> {
    return [...this.trustedDevices.values()]
      .filter((d) => d.accountId === accountId)
      .map((d) => structuredClone(d));
  }

  async insertRecoveryTokenCandidate(token: RecoveryToken, nowIso: string): Promise<void> {
    for (const existing of this.recoveryTokens.values()) {
      if (existing.tokenHash === token.tokenHash) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
      }
    }
    for (const existing of this.recoveryTokens.values()) {
      if (
        existing.accountId === token.accountId &&
        existing.state === "candidate" &&
        existing.usedAt === undefined &&
        existing.invalidatedAt === undefined
      ) {
        existing.invalidatedAt = nowIso;
      }
    }
    this.recoveryTokens.set(token.id, structuredClone(token));
  }
  async findRecoveryTokenByHash(tokenHash: string): Promise<RecoveryToken | undefined> {
    for (const token of this.recoveryTokens.values()) {
      if (token.tokenHash === tokenHash) return structuredClone(token);
    }
    return undefined;
  }
  async consumeRecoveryToken(
    tokenHash: string,
    nowIso: string,
  ): Promise<RecoveryToken | undefined> {
    // Compare-and-set with no await: exactly one racer sees it live.
    for (const token of this.recoveryTokens.values()) {
      if (token.tokenHash !== tokenHash) continue;
      if (
        token.usedAt !== undefined ||
        token.invalidatedAt !== undefined ||
        new Date(token.expiresAt).getTime() <= new Date(nowIso).getTime()
      ) {
        return undefined;
      }
      token.usedAt = nowIso;
      return structuredClone(token);
    }
    return undefined;
  }
  async promoteRecoveryToken(id: string, nowIso: string): Promise<boolean> {
    const token = this.recoveryTokens.get(id);
    if (!token || token.usedAt !== undefined || token.invalidatedAt !== undefined) {
      return false;
    }
    token.state = "delivered";
    for (const other of this.recoveryTokens.values()) {
      if (
        other.id !== id &&
        other.accountId === token.accountId &&
        other.usedAt === undefined &&
        other.invalidatedAt === undefined
      ) {
        other.invalidatedAt = nowIso;
      }
    }
    return true;
  }
  async cancelRecoveryTokenCandidate(id: string, nowIso: string): Promise<void> {
    const token = this.recoveryTokens.get(id);
    if (
      token &&
      token.state === "candidate" &&
      token.usedAt === undefined &&
      token.invalidatedAt === undefined
    ) {
      token.invalidatedAt = nowIso;
    }
  }
  async invalidateRecoveryTokens(accountId: string, nowIso: string): Promise<void> {
    for (const token of this.recoveryTokens.values()) {
      if (
        token.accountId === accountId &&
        token.usedAt === undefined &&
        token.invalidatedAt === undefined
      ) {
        token.invalidatedAt = nowIso;
      }
    }
  }

  async insertEmailVerificationCandidate(
    record: EmailVerification,
    nowIso: string,
  ): Promise<void> {
    for (const existing of this.emailVerifications.values()) {
      if (existing.tokenHash === record.tokenHash) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
      }
    }
    for (const existing of this.emailVerifications.values()) {
      if (
        existing.accountId === record.accountId &&
        existing.state === "candidate" &&
        existing.usedAt === undefined &&
        existing.supersededAt === undefined
      ) {
        existing.supersededAt = nowIso;
      }
    }
    this.emailVerifications.set(record.id, structuredClone(record));
  }
  async findEmailVerificationByHash(
    tokenHash: string,
  ): Promise<EmailVerification | undefined> {
    for (const record of this.emailVerifications.values()) {
      if (record.tokenHash === tokenHash) return structuredClone(record);
    }
    return undefined;
  }
  async consumeEmailVerification(
    tokenHash: string,
    nowIso: string,
  ): Promise<EmailVerification | undefined> {
    // Compare-and-set with no await: exactly one racer sees it live.
    for (const record of this.emailVerifications.values()) {
      if (record.tokenHash !== tokenHash) continue;
      if (
        record.usedAt !== undefined ||
        record.supersededAt !== undefined ||
        new Date(record.expiresAt).getTime() <= new Date(nowIso).getTime()
      ) {
        return undefined;
      }
      record.usedAt = nowIso;
      return structuredClone(record);
    }
    return undefined;
  }
  async promoteEmailVerification(id: string, nowIso: string): Promise<boolean> {
    const record = this.emailVerifications.get(id);
    if (!record || record.usedAt !== undefined || record.supersededAt !== undefined) {
      return false;
    }
    record.state = "delivered";
    for (const other of this.emailVerifications.values()) {
      if (
        other.id !== id &&
        other.accountId === record.accountId &&
        other.usedAt === undefined &&
        other.supersededAt === undefined
      ) {
        other.supersededAt = nowIso;
      }
    }
    return true;
  }
  async cancelEmailVerificationCandidate(id: string, nowIso: string): Promise<void> {
    const record = this.emailVerifications.get(id);
    if (
      record &&
      record.state === "candidate" &&
      record.usedAt === undefined &&
      record.supersededAt === undefined
    ) {
      record.supersededAt = nowIso;
    }
  }
  async supersedeEmailVerifications(accountId: string, nowIso: string): Promise<void> {
    for (const record of this.emailVerifications.values()) {
      if (
        record.accountId === accountId &&
        record.usedAt === undefined &&
        record.supersededAt === undefined
      ) {
        record.supersededAt = nowIso;
      }
    }
  }

  async upsertMfaCredential(credential: MfaCredential): Promise<void> {
    this.mfaCredentials.set(credential.accountId, structuredClone(credential));
  }
  async findMfaCredential(accountId: string): Promise<MfaCredential | undefined> {
    const found = this.mfaCredentials.get(accountId);
    return found ? structuredClone(found) : undefined;
  }
  async deleteMfaCredential(accountId: string): Promise<void> {
    this.mfaCredentials.delete(accountId);
  }

  // MFA login challenges (SEC-35): check-and-set with no await, so
  // consume/failure-count each have exactly one winner per turn.
  async insertMfaChallenge(challenge: MfaChallenge, nowIso: string): Promise<void> {
    for (const existing of this.mfaChallenges.values()) {
      if (existing.accountId === challenge.accountId &&
          existing.usedAt === undefined && existing.invalidatedAt === undefined) {
        existing.invalidatedAt = nowIso;
      }
    }
    this.mfaChallenges.set(challenge.id, structuredClone(challenge));
  }
  async findMfaChallengeByTokenHash(
    tokenHash: string,
  ): Promise<MfaChallenge | undefined> {
    for (const challenge of this.mfaChallenges.values()) {
      if (challenge.tokenHash === tokenHash) return structuredClone(challenge);
    }
    return undefined;
  }
  async recordMfaChallengeFailure(
    id: string, nowIso: string, maxAttempts: number,
  ): Promise<number | undefined> {
    const challenge = this.mfaChallenges.get(id);
    if (!challenge || challenge.usedAt !== undefined ||
        challenge.invalidatedAt !== undefined ||
        new Date(challenge.expiresAt) <= new Date(nowIso)) {
      return undefined;
    }
    challenge.failedAttempts += 1;
    if (challenge.failedAttempts >= maxAttempts) {
      challenge.invalidatedAt = nowIso;
    }
    return challenge.failedAttempts;
  }
  async consumeMfaChallenge(
    tokenHash: string, nowIso: string,
  ): Promise<MfaChallenge | undefined> {
    for (const challenge of this.mfaChallenges.values()) {
      if (challenge.tokenHash !== tokenHash) continue;
      if (challenge.usedAt !== undefined ||
          challenge.invalidatedAt !== undefined ||
          new Date(challenge.expiresAt) <= new Date(nowIso)) {
        return undefined;
      }
      challenge.usedAt = nowIso;
      return structuredClone(challenge);
    }
    return undefined;
  }
  async invalidateMfaChallenges(accountId: string, nowIso: string): Promise<void> {
    for (const challenge of this.mfaChallenges.values()) {
      if (challenge.accountId === accountId &&
          challenge.usedAt === undefined && challenge.invalidatedAt === undefined) {
        challenge.invalidatedAt = nowIso;
      }
    }
  }

  async replaceBackupCodes(accountId: string, codes: BackupCode[]): Promise<void> {
    for (const [id, code] of this.backupCodes) {
      if (code.accountId === accountId) this.backupCodes.delete(id);
    }
    for (const code of codes) this.backupCodes.set(code.id, structuredClone(code));
  }
  async consumeBackupCode(
    accountId: string,
    codeHash: string,
    nowIso: string,
  ): Promise<boolean> {
    // Compare-and-set with no await: exactly one racer spends the code.
    for (const code of this.backupCodes.values()) {
      if (code.accountId !== accountId || code.codeHash !== codeHash) continue;
      if (code.usedAt !== undefined) return false;
      code.usedAt = nowIso;
      return true;
    }
    return false;
  }
  async listBackupCodes(accountId: string): Promise<BackupCode[]> {
    return [...this.backupCodes.values()]
      .filter((c) => c.accountId === accountId)
      .map((c) => structuredClone(c));
  }

  async insertVerificationRequest(request: VerificationRequest): Promise<void> {
    this.verificationRequests.set(request.id, structuredClone(request));
  }
  async listVerificationRequests(accountId: string): Promise<VerificationRequest[]> {
    return [...this.verificationRequests.values()]
      .filter((r) => r.accountId === accountId)
      .map((r) => structuredClone(r));
  }
}

/**
 * In-memory mail job queue for tests and local runs (design 7.4).
 * Pending jobs merge on (kind, email); jobs hold intent only, never a
 * token. Nothing runs until drain() is called — the coordinator's
 * worker is the real driver, and pending jobs do not survive a process
 * restart (the "accepted" answer never claimed they would).
 */
export class InMemoryIdentityMailQueue implements IdentityMailQueue {
  private pending = new Map<string, IdentityMailJob>();

  async enqueue(job: IdentityMailJob): Promise<void> {
    const key = `${job.kind}:${job.email}`;
    if (!this.pending.has(key)) this.pending.set(key, { ...job });
  }

  async drain(handler: (job: IdentityMailJob) => Promise<void>): Promise<number> {
    let ran = 0;
    for (;;) {
      const next = this.pending.entries().next();
      if (next.done) return ran;
      const [key, job] = next.value;
      // Take the job before running it: concurrent drains can never
      // run the same job twice, and a job enqueued while draining is
      // picked up by this same loop.
      this.pending.delete(key);
      await handler(job);
      ran++;
    }
  }

  /** Pending count, for tests and local inspection. */
  get pendingCount(): number {
    return this.pending.size;
  }

  /** Snapshot of pending jobs (intent only — no tokens exist here). */
  pendingJobs(): IdentityMailJob[] {
    return [...this.pending.values()].map((job) => ({ ...job }));
  }
}
