import { randomUUID } from "node:crypto";
import { IdentityError } from "./errors.ts";
import { KillSwitch } from "./kill-switch.ts";
import { InMemoryIdentityMailQueue } from "./memory-repository.ts";
import {
  decryptMfaSecret,
  DUMMY_PASSWORD_HASH,
  encryptMfaSecret,
  hashPassword,
  hashToken,
  newBackupCode,
  newOpaqueToken,
  newTotpSecret,
  normalizeBackupCode,
  tokenHashEquals,
  verifyPassword,
  verifyTotp,
} from "./secrets.ts";
import {
  DEFAULT_IDENTITY_CONFIG,
  type Account,
  type ContactChannel,
  type ContactKind,
  type ContactView,
  type DeliveryState,
  type EmailVerification,
  type IdentityConfig,
  type IdentityDeps,
  type IdentityMailJob,
  type LoginEvent,
  type MfaChallenge,
  type MfaCredential,
  type IdentityMailQueue,
  type PrivateProfile,
  type PublicProfile,
  type RecoveryToken,
  type Session,
  type SessionEvent,
  type SessionRevokeReason,
  type TermsAcceptanceRecord,
  type TermsConsentKind,
  type TermsRegistryPort,
  type TermsVersionRecord,
  type TrustedDevice,
  type VerificationLevel,
} from "./types.ts";
import {
  PASSWORD_MAX_LENGTH,
  assertAgeEligible,
  normalizeEmail,
  normalizeHandle,
  normalizePhone,
  requireString,
  requireTermsAccepted,
  validateAvatarUrl,
  validatePassword,
} from "./validation.ts";

export interface RegisterInput {
  email: unknown;
  phone?: unknown;
  handle: unknown;
  displayName: unknown;
  password: unknown;
  dateOfBirth: unknown;
  locale?: unknown;
  /** Explicit terms consent; registration is refused without it. */
  termsAccepted?: unknown;
  /** Version of the terms accepted; must be one the server accepts. */
  termsVersion?: unknown;
}

/**
 * Acceptance shape returned for BOTH a fresh registration and a duplicate
 * email/phone (design 2.5): identical fields either way, no accountId and
 * no handle, so the response cannot reveal whether the contact already
 * has an account. The delivery state stays honest in both cases.
 */
/**
 * The terms consent presented with a registration, named for what
 * it is (SEC-36): while the effective version is a placeholder
 * this is "placeholder-consent" with contentHash null — never
 * presented as consent to published legal text. Identical for a
 * fresh and a duplicate contact (it describes the version the
 * requester consented to, which is public), so it leaks nothing
 * about whether the contact already has an account; the duplicate
 * path still records no acceptance for the existing account.
 */
export interface TermsConsentSummary {
  version: string;
  placeholder: boolean;
  consentKind: TermsConsentKind;
  contentHash: string | null;
}

export interface RegisterResult {
  accepted: true;
  emailVerified: false;
  /** Honest delivery state; "queued" only when a real mailer accepted it. */
  verificationDelivery: DeliveryState;
  terms: TermsConsentSummary;
}

/**
 * Resend answers with the same acceptance shape, account or not. Unlike
 * register, its verificationDelivery is only ever "accepted" (mailer
 * configured; the send happens later, from the job queue, and its
 * outcome is withheld) or "not_configured" — reporting the real outcome
 * or making the request wait for the mailer would leak whether the
 * account exists (design 7.4).
 */
export type ResendVerificationResult = Omit<RegisterResult, "terms">;

export interface VerifyEmailResult {
  verified: true;
}

export interface LoginOptions {
  /**
   * Remember-me choice (login design 2.3): only the boolean `true`
   * earns the long sessionTtlMs; every other value (absent, string,
   * number) means the short shortSessionTtlMs. Never an error.
   */
  rememberMe?: unknown;
  /**
   * Trusted-device token presented with the attempt (login design
   * 7.1), e.g. from the device cookie. Only a live record belonging
   * to this same account has any effect — the lock then does not
   * refuse a correct password. The record is claimed atomically
   * after the password is proven (design 8.2), so the same token
   * presented concurrently is trusted exactly once; a wrong
   * password claims nothing. Another account's, expired, revoked
   * or garbage values earn nothing, are never touched, and reveal
   * nothing: the answer keeps exactly the same shape either way.
   * Never an error, and never a login by itself — the password is
   * still required.
   */
  trustedDeviceToken?: unknown;
  /**
   * Optional inline second factor (SEC-35): a client that collects
   * password + code on one screen may present exactly one of these
   * with the password. For an MFA-enabled account a correct factor
   * completes the login in this one call; a wrong one is the same
   * bare AUTH_INVALID as a wrong password. Absent both, the login
   * answers an MFA challenge instead of a session (see login()).
   * For an account without MFA both are ignored — the password
   * alone decides, exactly as before.
   */
  totpCode?: unknown;
  backupCode?: unknown;
}

export interface LoginResult {
  /** Discriminant: a session was issued (SEC-35 two-step login). */
  mfaRequired: false;
  accountId: string;
  /** Explicit so pending-verification accounts are never shown as verified. */
  emailVerified: boolean;
  sessionId: string;
  /** Opaque session token, returned once. Only its hash is stored. */
  sessionToken: string;
  expiresAt: string;
  /**
   * Cookie Max-Age matching expiresAt (login design 2.3): the route
   * passes this through as sessionCookieMaxAgeSeconds so the stored
   * session and the cookie always state the same lifetime.
   */
  sessionCookieMaxAgeSeconds: number;
  /**
   * Fresh trusted-device token (login design 7.1), issued on every
   * successful login and returned once; only its hash is stored. The
   * server layer sets it as the device cookie. Presenting it on a
   * later login claims it (design 8.2): the presented record is
   * atomically revoked exactly once and this new one replaces it.
   */
  trustedDeviceToken: string;
  /**
   * Cookie Max-Age matching the trusted-device record's expiry
   * (trustedDeviceTtlMs), so the stored record and the cookie always
   * state the same lifetime.
   */
  trustedDeviceMaxAgeSeconds: number;
}

/**
 * Password matched, MFA is active, NO session issued (SEC-35).
 * The client collects a TOTP or backup code and posts it with
 * `challengeToken` to POST /api/v1/auth/login/mfa; only then is a
 * session issued. The challenge token authenticates nothing else,
 * expires in minutes, dies after a few wrong factors, and is spent
 * exactly once. No accountId/session fields ride along — a client
 * that ignores `mfaRequired` holds nothing usable.
 */
export interface MfaChallengeResult {
  mfaRequired: true;
  challengeToken: string;
  challengeExpiresAt: string;
  methods: readonly ["totp", "backup_code"];
}

export type LoginOutcome = LoginResult | MfaChallengeResult;

export interface SessionView {
  id: string;
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
  lastRotatedAt: string;
  current: boolean;
  revoked: boolean;
}

const PROFILE_FORBIDDEN_FIELDS = new Set([
  "id", "accountId", "email", "phone", "handle", "password", "passwordHash",
  "status", "emailVerified", "verificationLevel", "dateOfBirth", "role",
]);

export class IdentityService {
  private readonly repo: IdentityDeps["repo"];
  private readonly config: IdentityConfig;
  private readonly mailer: IdentityDeps["mailer"];
  private readonly mailQueue: IdentityMailQueue;
  private readonly onMailJobError: IdentityDeps["onMailJobError"];
  private readonly onLoginEvent: IdentityDeps["onLoginEvent"];
  private readonly onLoginEventError: IdentityDeps["onLoginEventError"];
  private readonly onSessionEvent: IdentityDeps["onSessionEvent"];
  private readonly onSessionEventError: IdentityDeps["onSessionEventError"];
  private readonly closureBlockers: IdentityDeps["closureBlockers"];
  readonly killSwitch: KillSwitch;
  readonly onKillSwitchChange: IdentityDeps["onKillSwitchChange"];
  private readonly termsRegistry: TermsRegistryPort | undefined;
  private readonly onTermsAcceptance: IdentityDeps["onTermsAcceptance"];
  private readonly onTermsAcceptanceError: IdentityDeps["onTermsAcceptanceError"];
  private readonly onTermsVersionsChange: IdentityDeps["onTermsVersionsChange"];
  /** Serialises admin terms mutations across the write-back await. */
  private termsAdminQueue: Promise<unknown> = Promise.resolve();
  /** Acceptance records when no registry is injected (see types.ts). */
  private readonly fallbackAcceptances: TermsAcceptanceRecord[] = [];
  private readonly mfaEncryptionKey: string;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(deps: IdentityDeps) {
    this.repo = deps.repo;
    this.config = { ...DEFAULT_IDENTITY_CONFIG, ...deps.config };
    // Session cap/retention validated at construction (session
    // design 2.4): a broken value must fail here, never mid-login.
    if (!Number.isInteger(this.config.maxSessionsPerAccount) ||
        this.config.maxSessionsPerAccount < 1 ||
        this.config.maxSessionsPerAccount > 100) {
      throw new TypeError(
        `maxSessionsPerAccount must be an integer 1-100, got ${this.config.maxSessionsPerAccount}`);
    }
    if (!Number.isFinite(this.config.sessionEndedRetentionMs) ||
        this.config.sessionEndedRetentionMs < 0 ||
        this.config.sessionEndedRetentionMs > 365 * 24 * 60 * 60 * 1000) {
      throw new TypeError(
        `sessionEndedRetentionMs must be 0 to 365 days, got ${this.config.sessionEndedRetentionMs}`);
    }
    this.mailer = deps.mailer;
    // In-process queue unless the coordinator injects the durable one.
    // Either way nothing sends until a worker drains it (design 7.4).
    this.mailQueue = deps.mailQueue ?? new InMemoryIdentityMailQueue();
    this.onMailJobError = deps.onMailJobError;
    this.onLoginEvent = deps.onLoginEvent;
    this.onLoginEventError = deps.onLoginEventError;
    this.onSessionEvent = deps.onSessionEvent;
    this.onSessionEventError = deps.onSessionEventError;
    this.closureBlockers = deps.closureBlockers;
    this.killSwitch = deps.killSwitch ?? new KillSwitch({
      now: () => this.iso(this.now()),
    });
    this.onKillSwitchChange = deps.onKillSwitchChange;
    this.termsRegistry = deps.termsRegistry;
    this.onTermsAcceptance = deps.onTermsAcceptance;
    this.onTermsAcceptanceError = deps.onTermsAcceptanceError;
    this.onTermsVersionsChange = deps.onTermsVersionsChange;
    if (deps.mfaEncryptionKey !== undefined &&
        (typeof deps.mfaEncryptionKey !== "string" || deps.mfaEncryptionKey.length < 32)) {
      throw new TypeError("mfaEncryptionKey must be at least 32 characters");
    }
    // Ephemeral fallback: enrollments die with the process rather than
    // ever resting in plaintext (see IdentityDeps.mfaEncryptionKey).
    this.mfaEncryptionKey = deps.mfaEncryptionKey ?? newOpaqueToken();
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  private iso(date: Date): string {
    return date.toISOString();
  }

  private async requireAccount(accountId: string): Promise<Account> {
    const account = await this.repo.findAccountById(accountId);
    if (!account) throw new IdentityError("ACCOUNT_NOT_FOUND");
    return account;
  }

  /** Existence check for host wiring (e.g. before adding a tenant member). */
  async hasAccount(accountId: string): Promise<boolean> {
    if (typeof accountId !== "string" || accountId === "") return false;
    const account = await this.repo.findAccountById(accountId);
    return account !== undefined && account.status !== "closed";
  }

  /**
   * Host-only invite target resolution (Wave 26): exact email/handle
   * -> account id, for the tenant invite-by-identifier endpoint. This
   * is NOT a route and its answer must never reach a client — the
   * tenant endpoint replies one uniform shape either way, so this
   * cannot become an existence oracle. Invitable means: handle ->
   * active account (same visibility as the public profile); email ->
   * not closed AND email verified, so an unverified registration
   * squatting someone else's address cannot receive their invites.
   * Malformed/reserved identifiers resolve to undefined, identical
   * to "no such account".
   */
  async resolveAccountIdForInvite(
    kind: "email" | "handle",
    value: string,
  ): Promise<string | undefined> {
    try {
      if (kind === "email") {
        const account = await this.repo.findAccountByEmail(normalizeEmail(value));
        return account && account.status !== "closed" && account.emailVerified
          ? account.id : undefined;
      }
      const account = await this.repo.findAccountByHandle(normalizeHandle(value));
      return account && account.status === "active" ? account.id : undefined;
    } catch {
      return undefined;
    }
  }

  async checkHandleAvailable(rawHandle: unknown): Promise<{ handle: string; available: boolean }> {
    const handle = normalizeHandle(rawHandle); // throws HANDLE_RESERVED
    const existing = await this.repo.findAccountByHandle(handle);
    return { handle, available: existing === undefined };
  }

  /**
   * Candidate verification token record (design 2.3, 7.4). Only the
   * SHA-256 hash is stored; the plaintext token is returned once, for
   * the mailer. It becomes the delivered token only when the mailer
   * accepts the mail; until then the previous delivered token lives.
   */
  private newEmailVerification(
    accountId: string,
    email: string,
    now: Date,
  ): { record: EmailVerification; token: string } {
    const token = newOpaqueToken();
    return {
      token,
      record: {
        id: this.newId(),
        accountId,
        email,
        tokenHash: hashToken(token),
        state: "candidate",
        createdAt: this.iso(now),
        expiresAt: this.iso(new Date(now.getTime() + this.config.verificationTtlMs)),
        usedAt: undefined,
        supersededAt: undefined,
      },
    };
  }

  private newRecoveryToken(
    accountId: string,
    now: Date,
  ): { record: RecoveryToken; token: string } {
    const token = newOpaqueToken();
    return {
      token,
      record: {
        id: this.newId(),
        accountId,
        tokenHash: hashToken(token),
        state: "candidate",
        createdAt: this.iso(now),
        expiresAt: this.iso(new Date(now.getTime() + this.config.recoveryTtlMs)),
        usedAt: undefined,
        invalidatedAt: undefined,
      },
    };
  }

  private newContactClaim(
    accountId: string,
    kind: ContactKind,
    value: string,
    now: Date,
  ): ContactChannel {
    return {
      id: this.newId(),
      accountId,
      kind,
      value,
      // A claim, not ownership: never used for recovery or alerts, and
      // it blocks nobody else's registration (design 7.2).
      verified: false,
      createdAt: this.iso(now),
      claimExpiresAt: this.iso(new Date(now.getTime() + this.config.contactClaimTtlMs)),
      claimInvalidatedAt: undefined,
    };
  }

  /**
   * Honest delivery for the register path: queued only when a real mailer
   * accepted the mail, failed when it threw. Safe there because a genuine
   * send is attempted for fresh and duplicate contacts alike.
   */
  private async deliver(send: (() => Promise<void>) | undefined): Promise<DeliveryState> {
    if (!send) return "not_configured";
    try {
      await send();
      return "queued";
    } catch {
      return "failed";
    }
  }

  /**
   * Duplicate answer (design 2.5, 7.2): exactly the same acceptance shape
   * as a fresh registration, no account created or changed, and no
   * IDENTITY_DUPLICATE or field name ever reaches the requester. The
   * "already registered" notice goes to the existing owner's mailbox,
   * never to an address the requester supplied.
   */
  private async duplicateAcceptance(
    ownerEmail: string, termsVersion: string,
  ): Promise<RegisterResult> {
    const verificationDelivery = await this.deliver(
      this.mailer ? () => this.mailer!.sendExistingAccountEmail(ownerEmail) : undefined,
    );
    return {
      accepted: true, emailVerified: false, verificationDelivery,
      terms: this.termsConsentSummary(termsVersion),
    };
  }

  /** The account a registration would collide with, if any (design 7.2). */
  private async registrationBlocker(
    email: string,
    phone: string | undefined,
  ): Promise<Account | undefined> {
    const byEmail = await this.repo.findAccountByEmail(email);
    if (byEmail) return byEmail;
    const verifiedEmail = await this.repo.findVerifiedContact("email", email);
    if (verifiedEmail) return this.repo.findAccountById(verifiedEmail.accountId);
    if (phone !== undefined) {
      const verifiedPhone = await this.repo.findVerifiedContact("phone", phone);
      if (verifiedPhone) return this.repo.findAccountById(verifiedPhone.accountId);
    }
    return undefined;
  }

  // ---- terms registry (Wave 23) ------------------------------------
  // Current/accepted versions come from the injected registry when
  // the host wired one (the server always does); config is only the
  // no-registry fallback for unit-level use. A registry with no
  // effective version refuses registration honestly (503) rather
  // than accepting consent to nothing.

  private termsConfig(): {
    currentTermsVersion: string; acceptedTermsVersions: string[];
  } {
    if (!this.termsRegistry) {
      return {
        currentTermsVersion: this.config.currentTermsVersion,
        acceptedTermsVersions: [...this.config.acceptedTermsVersions],
      };
    }
    try {
      return this.termsRegistry.identityTermsConfig(this.iso(this.now()));
    } catch (err) {
      if ((err as { code?: unknown })?.code === "TERMS_NONE_EFFECTIVE") {
        throw new IdentityError("MODULE_DISABLED", { flag: "terms" });
      }
      throw err;
    }
  }

  /**
   * Consent summary for one version (SEC-36). Unknown to the
   * registry (or no registry) = no approved text known, so it is
   * honestly placeholder-consent, never terms-consent.
   */
  termsConsentSummary(version: string): TermsConsentSummary {
    const record = this.termsRegistry?.getVersion?.(version) ??
      (this.termsRegistry?.currentVersion()?.version === version
        ? this.termsRegistry.currentVersion() : null);
    const placeholder = record ? record.placeholder : true;
    return {
      version,
      placeholder,
      consentKind: placeholder ? "placeholder-consent" : "terms-consent",
      contentHash: placeholder ? null : record?.contentHash ?? null,
    };
  }

  /** Current terms as clients must see them, placeholder explicit. */
  getCurrentTerms(): {
    version: string; placeholder: boolean; consentKind: TermsConsentKind;
    contentRef: string | null; contentHash: string | null;
    acceptedVersions: string[];
  } {
    const config = this.termsConfig();
    const current = this.termsRegistry?.currentVersion() ?? null;
    const placeholder = current ? current.placeholder : true;
    return {
      version: config.currentTermsVersion,
      // No registry record = no approved text known: placeholder.
      placeholder,
      consentKind: placeholder ? "placeholder-consent" : "terms-consent",
      contentRef: current?.contentRef ?? null,
      contentHash: placeholder ? null : current?.contentHash ?? null,
      acceptedVersions: config.acceptedTermsVersions,
    };
  }

  private async recordTermsAcceptance(
    accountId: string, version: string, source: string,
  ): Promise<TermsAcceptanceRecord> {
    let record: TermsAcceptanceRecord;
    try {
      record = this.termsRegistry
        ? this.termsRegistry.recordAcceptance({
            accountId, version, at: this.iso(this.now()), source,
          })
        : {
            ...this.termsConsentSummary(version),
            accountId, acceptedAt: this.iso(this.now()), source,
          };
    } catch (err) {
      // Registry refused after the account row already landed (e.g.
      // the version retired mid-registration): keep a fallback
      // record, surface the failure, never fail a completed
      // registration or claim a registry record that does not exist.
      record = {
        ...this.termsConsentSummary(version),
        accountId, acceptedAt: this.iso(this.now()), source,
      };
      this.fallbackAcceptances.push({ ...record });
      this.onTermsAcceptanceError?.(err, record);
      return record;
    }
    if (!this.termsRegistry) this.fallbackAcceptances.push({ ...record });
    if (this.onTermsAcceptance) {
      try {
        await this.onTermsAcceptance(record);
      } catch (err) {
        // The registry record and account.termsVersion stand; the
        // durable append failure surfaces here, never as fake proof.
        this.onTermsAcceptanceError?.(err, record);
      }
    }
    return record;
  }

  async getTermsStatus(accountId: string): Promise<{
    currentVersion: string; placeholder: boolean;
    consentKind: TermsConsentKind;
    contentRef: string | null; contentHash: string | null;
    acceptedVersions: string[];
    acceptedVersion: string | null;
    acceptedPlaceholder: boolean | null;
    acceptedConsentKind: TermsConsentKind | null;
    hasAcceptedCurrent: boolean; requiresReconsent: boolean;
  }> {
    const account = await this.requireAccount(accountId);
    const current = this.getCurrentTerms();
    const latest = this.termsRegistry
      ? this.termsRegistry.latestAcceptance(accountId)
      : [...this.fallbackAcceptances].reverse()
          .find((r) => r.accountId === accountId) ?? null;
    // Accounts registered before acceptance records existed carry
    // only account.termsVersion; report that honestly as the
    // accepted version instead of pretending no consent happened.
    const acceptedVersion = latest?.version ?? account.termsVersion ?? null;
    const acceptedSummary = acceptedVersion
      ? this.termsConsentSummary(acceptedVersion) : null;
    // SEC-36: when an acceptance record exists it decides — a
    // placeholder acceptance never counts toward a real current
    // version, whatever account.termsVersion says. The bare
    // termsVersion fallback only applies with no record at all
    // (pre-record accounts; version records are immutable, so a
    // stored real version string was real when consented to).
    const hasAcceptedCurrent = latest
      ? (this.termsRegistry
          ? this.termsRegistry.hasAcceptedCurrent(accountId)
          : latest.version === current.version &&
            latest.placeholder === current.placeholder &&
            (current.placeholder ||
              latest.contentHash === current.contentHash))
      : acceptedVersion === current.version;
    return {
      currentVersion: current.version,
      placeholder: current.placeholder,
      consentKind: current.consentKind,
      contentRef: current.contentRef,
      contentHash: current.contentHash,
      acceptedVersions: current.acceptedVersions,
      acceptedVersion,
      acceptedPlaceholder: latest
        ? latest.placeholder : acceptedSummary?.placeholder ?? null,
      acceptedConsentKind: latest
        ? latest.consentKind : acceptedSummary?.consentKind ?? null,
      hasAcceptedCurrent,
      requiresReconsent: !hasAcceptedCurrent,
    };
  }

  /** Accept a (newer) terms version; appends a real acceptance record. */
  async acceptTerms(accountId: string, versionRaw: unknown): Promise<{
    accepted: true; version: string; placeholder: boolean;
    consentKind: TermsConsentKind; contentHash: string | null;
    hasAcceptedCurrent: boolean;
  }> {
    this.killSwitch.assertEnabled("module");
    const account = await this.requireAccount(accountId);
    const version = requireTermsAccepted(true, versionRaw);
    if (!this.termsConfig().acceptedTermsVersions.includes(version)) {
      throw new IdentityError("VALIDATION_ERROR", { field: "termsVersion" });
    }
    const record = await this.recordTermsAcceptance(accountId, version, "acceptance");
    account.termsVersion = version;
    account.updatedAt = this.iso(this.now());
    await this.repo.updateAccount(account);
    return {
      accepted: true, version, placeholder: record.placeholder,
      consentKind: record.consentKind, contentHash: record.contentHash,
      hasAcceptedCurrent: version === this.getCurrentTerms().version &&
        record.placeholder === this.getCurrentTerms().placeholder,
    };
  }

  // ---- terms admin (Wave 26) -------------------------------------
  // Platform-operator surface behind platform.terms.manage /
  // platform.audit.read routes. The registry enforces SEC-36; this
  // layer adds strict body shape, error-status mapping, serialised
  // mutation and durable write-back with rollback. No legal text is
  // authored or stored here: content, when supplied, is only hashed
  // by the registry to verify the operator's pinned contentHash.

  private termsAdminRegistry(): Required<Pick<TermsRegistryPort,
    "listVersions" | "registerVersion" | "makeEffective" |
    "snapshot" | "restore">> & TermsRegistryPort {
    const registry = this.termsRegistry;
    if (!registry || typeof registry.listVersions !== "function" ||
        typeof registry.registerVersion !== "function" ||
        typeof registry.makeEffective !== "function" ||
        typeof registry.snapshot !== "function" ||
        typeof registry.restore !== "function") {
      // No registry (or a read-only fake): admin terms work cannot
      // be done honestly, so it is refused, never simulated.
      throw new IdentityError("MODULE_DISABLED", { flag: "terms" });
    }
    return registry as Required<Pick<TermsRegistryPort,
      "listVersions" | "registerVersion" | "makeEffective" |
      "snapshot" | "restore">> & TermsRegistryPort;
  }

  /** Registry refusal -> identity error, exact TERMS_* reason kept. */
  private termsAdminError(err: unknown): never {
    const code = (err as { code?: unknown } | null)?.code;
    if (typeof code === "string" && code.startsWith("TERMS_")) {
      const details = { reason: code };
      if (code === "TERMS_VERSION_UNKNOWN") {
        throw new IdentityError("TERMS_NOT_FOUND", details);
      }
      if (code === "TERMS_VERSION_EXISTS" ||
          code === "TERMS_VERSION_RETIRED" ||
          code === "TERMS_PLACEHOLDER_GRACE_REFUSED" ||
          code === "TERMS_NONE_EFFECTIVE") {
        throw new IdentityError("TERMS_CONFLICT", details);
      }
      if (code === "TERMS_CONTENT_HASH_MISMATCH" ||
          code === "TERMS_CONTENT_UNVERIFIED") {
        throw new IdentityError("TERMS_CONTENT_REJECTED", details);
      }
      throw new IdentityError("VALIDATION_ERROR", details);
    }
    throw err;
  }

  private termsVersionView(record: TermsVersionRecord): TermsVersionRecord & {
    consentKind: TermsConsentKind;
  } {
    return {
      ...record,
      // Stable shape: registry drafts may lack these keys entirely.
      effectiveFrom: record.effectiveFrom ?? null,
      acceptedUntil: record.acceptedUntil ?? null,
      registeredAt: record.registeredAt ?? undefined,
      retiredAt: record.retiredAt ?? null,
      consentKind: record.placeholder
        ? "placeholder-consent" : "terms-consent",
    };
  }

  /** Admin list/status: every version, current, readiness, accepted. */
  listTermsVersions(): {
    versions: (TermsVersionRecord & { consentKind: TermsConsentKind })[];
    current: (TermsVersionRecord & { consentKind: TermsConsentKind }) | null;
    acceptedVersions: string[];
    readiness: ReturnType<NonNullable<TermsRegistryPort["readiness"]>> | null;
  } {
    const registry = this.termsAdminRegistry();
    const current = registry.currentVersion();
    return {
      versions: registry.listVersions().map((r) => this.termsVersionView(r)),
      current: current ? this.termsVersionView(current) : null,
      acceptedVersions: registry.acceptedVersions(this.iso(this.now())),
      readiness: typeof registry.readiness === "function"
        ? registry.readiness() : null,
    };
  }

  /**
   * One serialised admin mutation: snapshot, mutate, write the full
   * version list through durably, roll the registry back on any
   * write-back failure and rethrow — a publish a restart would undo
   * is never reported as done.
   */
  private async termsAdminMutate<T>(mutate: () => T): Promise<T> {
    const run = async (): Promise<T> => {
      const registry = this.termsAdminRegistry();
      const before = registry.snapshot();
      let result: T;
      try {
        result = mutate();
      } catch (err) {
        this.termsAdminError(err);
      }
      if (this.onTermsVersionsChange) {
        try {
          await this.onTermsVersionsChange(registry.listVersions());
        } catch (err) {
          registry.restore(before);
          throw err;
        }
      }
      return result!;
    };
    const queued = this.termsAdminQueue.then(run, run);
    // Keep the chain alive after a failure without swallowing it
    // for the caller who caused it.
    this.termsAdminQueue = queued.catch(() => undefined);
    return queued;
  }

  private static termsAdminString(
    value: unknown, field: string, maxLength: number,
  ): string {
    if (typeof value !== "string" || !value.trim() ||
        value.length > maxLength) {
      throw new IdentityError("VALIDATION_ERROR", { field });
    }
    return value;
  }

  /**
   * Register a REAL terms version (draft). Admin registration
   * requires contentRef + contentHash: a placeholder cannot be
   * created here, and an existing placeholder (v1) can never be
   * edited into a real version — versions are immutable, real text
   * lands as a new version. Supplied content is verified against
   * the hash by the registry; mismatch refuses, nothing registers.
   */
  async registerTermsVersion(input: {
    version?: unknown; contentRef?: unknown; contentHash?: unknown;
    content?: unknown; effectiveFrom?: unknown; placeholder?: unknown;
  }): Promise<TermsVersionRecord & { consentKind: TermsConsentKind }> {
    const version = IdentityService.termsAdminString(
      input?.version, "version", 64);
    if (input?.placeholder !== undefined && input.placeholder !== false) {
      throw new IdentityError("VALIDATION_ERROR", { field: "placeholder" });
    }
    const contentRef = IdentityService.termsAdminString(
      input?.contentRef, "contentRef", 500);
    const contentHash = IdentityService.termsAdminString(
      input?.contentHash, "contentHash", 100);
    let content: string | null = null;
    if (input?.content !== undefined && input.content !== null) {
      if (typeof input.content !== "string" || input.content.length === 0) {
        throw new IdentityError("VALIDATION_ERROR", { field: "content" });
      }
      content = input.content;
    }
    let effectiveFrom: string | null = null;
    if (input?.effectiveFrom !== undefined && input.effectiveFrom !== null) {
      effectiveFrom = IdentityService.termsAdminString(
        input.effectiveFrom, "effectiveFrom", 64);
    }
    const record = await this.termsAdminMutate(() =>
      this.termsAdminRegistry().registerVersion({
        version, contentRef, contentHash, content, effectiveFrom,
      }));
    return this.termsVersionView(record);
  }

  /**
   * Make a registered version effective. A real version needs its
   * content verified (here, or at registration); hash mismatch or
   * unverified content refuses and the previous version stays
   * effective. Placeholder grace is refused by the registry, so
   * placeholder consent stops the moment real terms land and
   * existing accounts must re-consent.
   */
  async makeTermsVersionEffective(versionRaw: unknown, input: {
    content?: unknown; acceptPreviousUntil?: unknown;
    effectiveFrom?: unknown;
  } = {}): Promise<{
    version: TermsVersionRecord & { consentKind: TermsConsentKind };
    current: (TermsVersionRecord & { consentKind: TermsConsentKind }) | null;
    acceptedVersions: string[];
    readiness: ReturnType<NonNullable<TermsRegistryPort["readiness"]>> | null;
  }> {
    const version = IdentityService.termsAdminString(
      versionRaw, "version", 64);
    let content: string | null = null;
    if (input?.content !== undefined && input.content !== null) {
      if (typeof input.content !== "string" || input.content.length === 0) {
        throw new IdentityError("VALIDATION_ERROR", { field: "content" });
      }
      content = input.content;
    }
    const optionalStamp = (value: unknown, field: string): string | null =>
      value === undefined || value === null
        ? null
        : IdentityService.termsAdminString(value, field, 64);
    const acceptPreviousUntil = optionalStamp(
      input?.acceptPreviousUntil, "acceptPreviousUntil");
    const effectiveFrom = optionalStamp(input?.effectiveFrom, "effectiveFrom");
    const record = await this.termsAdminMutate(() =>
      this.termsAdminRegistry().makeEffective(version, {
        content, acceptPreviousUntil, effectiveFrom,
      }));
    const status = this.listTermsVersions();
    return {
      version: this.termsVersionView(record),
      current: status.current,
      acceptedVersions: status.acceptedVersions,
      readiness: status.readiness,
    };
  }

  async register(input: RegisterInput): Promise<RegisterResult> {
    this.killSwitch.assertEnabled("registration");
    const email = normalizeEmail(input.email);
    const phone = input.phone === undefined ? undefined : normalizePhone(input.phone);
    const handle = normalizeHandle(input.handle);
    const displayName = requireString(input.displayName, "displayName", 80);
    const password = validatePassword(input.password, {
      emailLocal: email.slice(0, email.indexOf("@")),
      handle,
    });
    const termsVersion = requireTermsAccepted(input.termsAccepted, input.termsVersion);
    // Consent must name terms the server actually issued (design 7.6):
    // an unknown or retired version is refused before anything is stored.
    if (!this.termsConfig().acceptedTermsVersions.includes(termsVersion)) {
      throw new IdentityError("VALIDATION_ERROR", { field: "termsVersion" });
    }
    const dateOfBirth = assertAgeEligible(
      input.dateOfBirth,
      this.now(),
      this.config.minAge,
      this.config.maxAge,
    );
    const locale = input.locale === "en" ? "en" : "bn";

    // Hash before the duplicate checks so response timing does not reveal
    // whether the contact already has an account (design 2.5).
    const passwordHash = await hashPassword(password);

    // One person, one account — but only a primary email or a VERIFIED
    // contact blocks registration. Another account's unverified claim on
    // this email or phone is not ownership and blocks nothing (7.2).
    // A blocked registration gets the same acceptance as a fresh one;
    // the handle is public identity, so HANDLE_TAKEN stays explicit,
    // but only when no email/phone block exists.
    const blocker = await this.registrationBlocker(email, phone);
    if (blocker) return this.duplicateAcceptance(blocker.email, termsVersion);
    if (await this.repo.findAccountByHandle(handle)) {
      throw new IdentityError("HANDLE_TAKEN", { handle });
    }

    const now = this.now();
    const account: Account = {
      id: this.newId(),
      email,
      phone,
      handle,
      passwordHash,
      // Born unverified; only a consumed verification token activates it.
      status: "pending_verification",
      emailVerified: false,
      verificationLevel: "none",
      dateOfBirth,
      termsVersion,
      failedLoginAttempts: 0,
      lockedUntil: undefined,
      lockoutLevel: 0,
      lastFailedLoginAt: undefined,
      createdAt: this.iso(now),
      updatedAt: this.iso(now),
      closedAt: undefined,
    };
    const contacts: ContactChannel[] = [
      this.newContactClaim(account.id, "email", email, now),
    ];
    if (phone !== undefined) {
      contacts.push(this.newContactClaim(account.id, "phone", phone, now));
    }
    const verification = this.newEmailVerification(account.id, email, now);

    try {
      // Atomic: account, profile, contact claims and the candidate
      // token-hash record land together or not at all (design 2.9).
      await this.repo.insertRegistration({
        account,
        profile: {
          accountId: account.id,
          displayName,
          bio: "",
          locale,
          avatarUrl: null,
          updatedAt: this.iso(now),
        },
        contacts,
        emailVerification: verification.record,
      });
    } catch (err) {
      // A concurrent registration won the race between the checks above
      // and the insert. Whatever the internal duplicate was, the answer
      // is the same acceptance; the internal error never reaches the
      // requester (design 7.2).
      if (err instanceof IdentityError && err.code === "IDENTITY_DUPLICATE") {
        const existing = await this.registrationBlocker(email, phone);
        return this.duplicateAcceptance(existing?.email ?? email, termsVersion);
      }
      throw err;
    }

    // Real acceptance record (Wave 23): only a fresh registration
    // records consent — the duplicate path above records nothing for
    // the existing account. Placeholder flag rides the record.
    await this.recordTermsAcceptance(account.id, termsVersion, "registration");

    // Register mail still goes inside the request (design 7.4): a real
    // send is attempted for fresh and duplicate contacts alike, so the
    // honest queued/failed/not_configured state leaks nothing. The
    // token is a candidate until the mailer accepts; on failure or no
    // provider it is cancelled and the account stays pending, with the
    // resend path open — never fake success.
    const verificationDelivery = await this.deliver(
      this.mailer
        ? () => this.mailer!.sendVerificationEmail(email, verification.token)
        : undefined,
    );
    if (verificationDelivery === "queued") {
      await this.repo.promoteEmailVerification(verification.record.id, this.iso(this.now()));
    } else {
      await this.repo.cancelEmailVerificationCandidate(
        verification.record.id,
        this.iso(this.now()),
      );
    }
    return {
      accepted: true, emailVerified: false, verificationDelivery,
      terms: this.termsConsentSummary(termsVersion),
    };
  }

  /**
   * Consume an email verification token (design 2.3-2.4, 7.3). The
   * atomic consume is the gate: however many requests race with the
   * same token, exactly one wins and activates the account. Every
   * failure — unknown, expired, already used, superseded, closed
   * account — is the same VERIFICATION_INVALID, so token state cannot
   * be probed.
   */
  async verifyEmail(tokenRaw: unknown): Promise<VerifyEmailResult> {
    this.killSwitch.assertEnabled("module");
    if (typeof tokenRaw !== "string" || tokenRaw.length === 0) {
      throw new IdentityError("VERIFICATION_INVALID");
    }
    const tokenHash = hashToken(tokenRaw);
    const record = await this.repo.findEmailVerificationByHash(tokenHash);
    if (!record || !tokenHashEquals(record.tokenHash, tokenHash)) {
      throw new IdentityError("VERIFICATION_INVALID");
    }
    const before = await this.repo.findAccountById(record.accountId);
    if (!before || before.email !== record.email) {
      throw new IdentityError("VERIFICATION_INVALID");
    }
    const now = this.now();
    const consumed = await this.repo.consumeEmailVerification(tokenHash, this.iso(now));
    if (!consumed) throw new IdentityError("VERIFICATION_INVALID");
    // The token is spent now, whatever follows. A closed account is not
    // reactivated and still gets the same generic failure.
    const account = await this.repo.findAccountById(record.accountId);
    if (!account || account.status === "closed" || account.email !== record.email) {
      throw new IdentityError("VERIFICATION_INVALID");
    }
    await this.repo.markEmailVerified(account.id, this.iso(now));
    const contacts = await this.repo.listContacts(account.id);
    const emailContact = contacts.find(
      (c) => c.kind === "email" && c.value === record.email,
    );
    if (emailContact && !emailContact.verified) {
      emailContact.verified = true;
      emailContact.claimExpiresAt = undefined;
      emailContact.claimInvalidatedAt = undefined;
      await this.repo.updateContact(emailContact);
    }
    // Other accounts' claims on this email can never become ownership
    // now; mark them internally, show the claimants nothing (7.2).
    await this.repo.invalidateOtherContactClaims(
      "email",
      record.email,
      account.id,
      this.iso(now),
    );
    // No other verification token of this account stays live.
    await this.repo.supersedeEmailVerifications(account.id, this.iso(now));
    return { verified: true };
  }

  /**
   * Queue a resend/recovery mail job and answer immediately (design
   * 7.4). Known, unknown, verified and closed emails all take the same
   * path — no account lookup, no token, no mailer call inside the
   * request — so neither the answer's shape nor its timing reveals
   * whether the account exists. Without a mailer nothing is queued and
   * the honest "not_configured" is reported; any live token is left
   * untouched. A queue failure still answers "accepted" (the failure
   * itself would be an oracle) and surfaces via onMailJobError.
   */
  private async enqueueMailJob(
    job: IdentityMailJob,
  ): Promise<DeliveryState> {
    if (!this.mailer) return "not_configured";
    try {
      await this.mailQueue.enqueue(job);
    } catch (err) {
      this.onMailJobError?.(err, job);
    }
    return "accepted";
  }

  async resendVerification(emailRaw: unknown): Promise<ResendVerificationResult> {
    this.killSwitch.assertEnabled("recovery");
    const email = normalizeEmail(emailRaw);
    const verificationDelivery = await this.enqueueMailJob({
      kind: "resend_verification",
      email,
    });
    return { accepted: true, emailVerified: false, verificationDelivery };
  }

  /**
   * Always reports acceptance so the endpoint cannot enumerate accounts,
   * in shape or in timing: the mail is queued, never sent inline.
   */
  async requestRecovery(emailRaw: unknown): Promise<{ accepted: true; delivery: DeliveryState }> {
    this.killSwitch.assertEnabled("recovery");
    const email = normalizeEmail(emailRaw);
    const delivery = await this.enqueueMailJob({ kind: "recovery", email });
    return { accepted: true, delivery };
  }

  /**
   * Run one queued mail job (design 7.4). Exported for the coordinator's
   * worker; tests drive it through drainMailQueue(). The token is
   * created here, never queued. Candidate first, mail second: only when
   * the mailer accepts is the candidate promoted (killing the previous
   * delivered token); on failure the candidate is cancelled and the
   * old link keeps working. Unknown or ineligible emails do nothing,
   * silently — the requester already got the same acceptance either way.
   */
  async processMailJob(job: IdentityMailJob): Promise<void> {
    if (!this.mailer) return; // provider gone: old tokens stay untouched
    // Recovery freeze also stops already-queued mail: a freeze that
    // still sends recovery links is not a freeze.
    if (!this.killSwitch.isEnabled("recovery")) return;
    const account = await this.repo.findAccountByEmail(job.email);
    if (!account || account.status === "closed") return;
    const now = this.now();
    if (job.kind === "resend_verification") {
      if (account.emailVerified) return;
      const verification = this.newEmailVerification(account.id, job.email, now);
      await this.repo.insertEmailVerificationCandidate(
        verification.record,
        this.iso(now),
      );
      try {
        await this.mailer.sendVerificationEmail(job.email, verification.token);
      } catch (err) {
        await this.repo.cancelEmailVerificationCandidate(
          verification.record.id,
          this.iso(this.now()),
        );
        this.onMailJobError?.(err, job);
        return;
      }
      await this.repo.promoteEmailVerification(
        verification.record.id,
        this.iso(this.now()),
      );
      return;
    }
    const recovery = this.newRecoveryToken(account.id, now);
    await this.repo.insertRecoveryTokenCandidate(recovery.record, this.iso(now));
    try {
      await this.mailer.sendRecoveryEmail(job.email, recovery.token);
    } catch (err) {
      await this.repo.cancelRecoveryTokenCandidate(
        recovery.record.id,
        this.iso(this.now()),
      );
      this.onMailJobError?.(err, job);
      return;
    }
    await this.repo.promoteRecoveryToken(recovery.record.id, this.iso(this.now()));
  }

  /** Drain pending mail jobs through processMailJob; returns how many ran. */
  async drainMailQueue(): Promise<number> {
    return this.mailQueue.drain((job) => this.processMailJob(job));
  }

  /**
   * Sanitized device label (login design, Developer 1): a non-string
   * becomes "unknown", control characters, bidi controls
   * (embeddings, overrides, isolates, directional marks, BOM, Arabic
   * letter mark — login design 7.2) and the other invisible format
   * characters (zero-width space U+200B, word joiner U+2060, the
   * deprecated format range U+206A-U+206F, interlinear annotation
   * marks U+FFF9-U+FFFB and tag characters U+E0000-U+E007F — login
   * design 8.3) are stripped so a label cannot spoof its rendering
   * on a future session/audit screen, the rest is trimmed and cut
   * to 120 chars; nothing left also means "unknown". The joiners
   * U+200C (ZWNJ) and U+200D (ZWJ) are deliberately kept: Bangla
   * conjuncts and letterforms need them. The `u` flag is what makes
   * the astral tag range expressible; the BMP ranges are unchanged
   * by it.
   */
  private sanitizeDeviceLabel(raw: unknown): string {
    if (typeof raw !== "string") return "unknown";
    const cleaned = raw
      .replace(
        /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\u206a-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu,
        "",
      )
      .trim()
      .slice(0, 120)
      .trim();
    return cleaned === "" ? "unknown" : cleaned;
  }

  /**
   * Audit hook (login design 2.5): once per login attempt, outcome
   * only — never password, token or email. A hook failure never
   * changes the login answer; it goes to the internal observation
   * path (onLoginEventError, mirroring onMailJobError). If even that
   * throws there is nowhere left to report to, so it is contained
   * here rather than allowed to rewrite a decided login answer.
   */
  private async emitLoginEvent(event: LoginEvent): Promise<void> {
    if (!this.onLoginEvent) return;
    try {
      await this.onLoginEvent(event);
    } catch (err) {
      try {
        this.onLoginEventError?.(err, event);
      } catch {
        // Contained: observation must not change the login answer.
      }
    }
  }

  /**
   * Audit hook (session design 2.8): once per session event that
   * actually happened, outcome/reason/ids/sanitized label only —
   * never token, hash, email or IP. A hook failure (sync or
   * async) never changes the answer and never escapes as an
   * unhandled rejection; it goes to the internal observation
   * path (onSessionEventError, mirroring onLoginEventError). If
   * even that throws it is contained here.
   */
  private async emitSessionEvent(event: SessionEvent): Promise<void> {
    if (!this.onSessionEvent) return;
    try {
      await this.onSessionEvent(event);
    } catch (err) {
      try {
        this.onSessionEventError?.(err, event);
      } catch {
        // Contained: observation must not change the answer.
      }
    }
  }

  /**
   * Sanitized device label of a stored session for an audit
   * event. Stored labels are already sanitized at login; this
   * re-sanitizes so a legacy/foreign row can never smuggle
   * control characters or an overlong label into the audit
   * payload. Lookup failure never blocks or rewrites the work
   * that already happened — the label falls back to "unknown".
   */
  private async sessionDeviceLabel(
    accountId: string, sessionId: string,
  ): Promise<string> {
    try {
      const sessions = await this.repo.listSessions(accountId);
      return this.sanitizeDeviceLabel(
        sessions.find((s) => s.id === sessionId)?.deviceLabel);
    } catch {
      return "unknown";
    }
  }

  /**
   * Password first, status only after it matches (design 7.5, login
   * design 2.1): unknown email, malformed email, wrong, empty or
   * overlong password, closed-with-wrong-password and
   * locked-with-wrong-password are all the same detail-free
   * AUTH_INVALID. Paths that cannot check a real hash (unknown or
   * malformed email, overlong password) still verify against the
   * dummy hash so timing matches too, and an overlong password —
   * which can never match, registration caps at the same length —
   * is truncated before that dummy check so a huge input never
   * reaches scrypt at full size, against the real hash or the dummy.
   * ACCOUNT_CLOSED / LOGIN_LOCKED are revealed only to someone who
   * proved the password, and lockedUntil never leaves.
   *
   * Trusted device (login design 7.1): a presented token matching a
   * live record of this same account stops the lock from refusing a
   * correct password, so someone tripping the lock cannot keep the
   * owner out of their own device. It changes nothing else — a wrong
   * password counts exactly as before, a closed account never enters,
   * and another account's / expired / revoked / garbage token earns
   * no bypass and reveals nothing. Every success issues a fresh
   * trusted-device token.
   *
   * The presented record is claimed, not merely read (login design
   * 8.2): after the password is proven and the closed check passes,
   * before the lock decision, the record is atomically revoked and
   * only a successful claim makes this attempt trusted. The same
   * token presented concurrently is therefore trusted exactly once —
   * a stolen copy racing the owner's login cannot also survive —
   * while a wrong password never reaches the claim, so a stolen
   * token cannot be used to burn the owner's trusted device either.
   * If a later step fails after a successful claim, the record stays
   * revoked (fail-closed): the owner simply logs in again once the
   * lock no longer applies and receives a fresh token; no path
   * reports a success that did not happen.
   */
  async login(
    emailRaw: unknown,
    passwordRaw: unknown,
    deviceLabelRaw: unknown = "unknown",
    options: LoginOptions = {},
  ): Promise<LoginOutcome> {
    const deviceLabel = this.sanitizeDeviceLabel(deviceLabelRaw);
    const password = typeof passwordRaw === "string" ? passwordRaw : "";
    const overlong = password.length > PASSWORD_MAX_LENGTH;
    // A malformed email is not a validation answer here: it takes
    // the same dummy-verify path as an unknown email (design 2.1).
    let email: string | undefined;
    try {
      email = normalizeEmail(emailRaw);
    } catch (err) {
      if (!(err instanceof IdentityError) || err.code !== "VALIDATION_ERROR") {
        throw err;
      }
      email = undefined;
    }
    const account =
      email === undefined ? undefined : await this.repo.findAccountByEmail(email);
    const candidate = overlong ? password.slice(0, PASSWORD_MAX_LENGTH) : password;
    const hash =
      account !== undefined && !overlong ? account.passwordHash : DUMMY_PASSWORD_HASH;
    const verified = await verifyPassword(candidate, hash);
    const ok = verified && account !== undefined && !overlong;
    const now = this.now();

    if (!account || !ok) {
      if (account) {
        // Atomic count; attempts inside a running lock neither count
        // nor extend it, so nobody can keep a victim locked forever.
        // Empty and overlong passwords count like any wrong password:
        // the attempt is attributable to this account either way.
        await this.repo.recordFailedLogin(account.id, this.iso(now), {
          maxFailedLogins: this.config.maxFailedLogins,
          lockoutMs: this.config.lockoutMs,
          maxLockoutMs: this.config.maxLockoutMs,
          failedLoginWindowMs: this.config.failedLoginWindowMs,
        });
      }
      await this.emitLoginEvent({
        outcome: "invalid_credentials",
        ...(account ? { accountId: account.id } : {}),
        deviceLabel,
      });
      throw new IdentityError("AUTH_INVALID");
    }

    // Re-read: status/lock may have changed during password verification.
    const fresh = (await this.repo.findAccountById(account.id)) ?? account;
    if (fresh.status === "closed") {
      // Closed never enters, trusted device or not (login design 7.1).
      await this.emitLoginEvent({
        outcome: "closed",
        accountId: fresh.id,
        deviceLabel,
      });
      throw new IdentityError("ACCOUNT_CLOSED");
    }

    // Trusted-device claim (login design 7.1 + 8.2), only after the
    // password is proven and the closed check has passed, so it can
    // never act as an oracle and a wrong password can never burn the
    // owner's device: the presented token must match a live record
    // of this same account, and that record is then atomically
    // claimed (revoked) before the lock decision. Only a claim this
    // attempt actually won makes it trusted, so concurrent
    // presentation of the same token is trusted exactly once.
    // Anything else — another account's token (never claimed or
    // touched), expired, already revoked, garbage, oversized — is
    // simply not trusted and the answer keeps the same shape.
    const presentedRaw =
      options !== null && typeof options === "object"
        ? options.trustedDeviceToken
        : undefined;
    let presented: TrustedDevice | undefined;
    if (
      typeof presentedRaw === "string" &&
      presentedRaw.length > 0 &&
      presentedRaw.length <= 256
    ) {
      const presentedHash = hashToken(presentedRaw);
      const record = await this.repo.findTrustedDeviceByTokenHash(presentedHash);
      if (
        record &&
        record.accountId === fresh.id &&
        tokenHashEquals(record.tokenHash, presentedHash)
      ) {
        presented = record;
      }
    }
    const trusted =
      presented !== undefined &&
      presented.revokedAt === undefined &&
      new Date(presented.expiresAt) > now &&
      (await this.repo.revokeTrustedDevice(presented.id, this.iso(now)));

    if (!trusted && fresh.lockedUntil && new Date(fresh.lockedUntil) > now) {
      await this.emitLoginEvent({
        outcome: "locked",
        accountId: fresh.id,
        deviceLabel,
      });
      throw new IdentityError("LOGIN_LOCKED");
    }

    // Only boolean true remembers (design 2.3); anything else is the
    // short lifetime, never an error.
    const rememberMe =
      options !== null && typeof options === "object"
        ? options.rememberMe === true
        : false;

    // SEC-35: MFA is a second factor, not an alternative proof.
    // An account with active MFA gets NO session from the password
    // alone — either an inline factor presented with the password
    // verifies now, or a short-lived challenge is issued and the
    // session waits for completeMfaLogin(). The challenge is only
    // ever revealed after the correct password, so it adds no
    // enumeration oracle: wrong password / unknown email above are
    // still the same bare AUTH_INVALID, MFA or not. Failure counts
    // are cleared only when a session is actually issued.
    const credential = await this.repo.findMfaCredential(fresh.id);
    if (credential?.status === "active") {
      const inline = this.factorProof(options);
      if (inline) {
        if (!(await this.verifySecondFactor(fresh.id, credential, inline))) {
          await this.emitLoginEvent({
            outcome: "invalid_credentials",
            accountId: fresh.id,
            deviceLabel,
          });
          throw new IdentityError("AUTH_INVALID");
        }
        return this.issueSession(fresh, deviceLabel, rememberMe);
      }
      const challengeToken = newOpaqueToken();
      const challenge: MfaChallenge = {
        id: this.newId(),
        accountId: fresh.id,
        tokenHash: hashToken(challengeToken),
        deviceLabel,
        rememberMe,
        trusted,
        failedAttempts: 0,
        createdAt: this.iso(now),
        expiresAt: this.iso(new Date(now.getTime() + this.config.mfaChallengeTtlMs)),
        usedAt: undefined,
        invalidatedAt: undefined,
      };
      await this.repo.insertMfaChallenge(challenge, this.iso(now));
      await this.emitLoginEvent({
        outcome: "mfa_challenge",
        accountId: fresh.id,
        deviceLabel,
      });
      return {
        mfaRequired: true,
        challengeToken,
        challengeExpiresAt: challenge.expiresAt,
        methods: ["totp", "backup_code"],
      };
    }

    return this.issueSession(fresh, deviceLabel, rememberMe);
  }

  /** Exactly one inline factor from login options, or undefined. */
  private factorProof(
    options: LoginOptions | { totpCode?: unknown; backupCode?: unknown },
  ): { totpCode: unknown } | { backupCode: unknown } | undefined {
    if (options === null || typeof options !== "object") return undefined;
    const hasTotp = options.totpCode !== undefined;
    const hasBackup = options.backupCode !== undefined;
    if (hasTotp && hasBackup) {
      throw new IdentityError("VALIDATION_ERROR", { field: "proof" });
    }
    if (hasTotp) return { totpCode: options.totpCode };
    if (hasBackup) return { backupCode: options.backupCode };
    return undefined;
  }

  /**
   * Verify one second factor against an ACTIVE credential. TOTP
   * keeps its replay step + lockout (checkTotp; LOGIN_LOCKED
   * propagates — the caller already proved the password/session).
   * A backup code is spent atomically exactly once. Wrong factor
   * is a plain false; the caller decides the generic error.
   */
  private async verifySecondFactor(
    accountId: string,
    credential: MfaCredential,
    proof: { totpCode: unknown } | { backupCode: unknown },
  ): Promise<boolean> {
    if ("totpCode" in proof) return this.checkTotp(credential, proof.totpCode);
    try {
      await this.consumeBackupCode(accountId, proof.backupCode);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Second login step (SEC-35): spend a live MFA challenge with a
   * TOTP or backup code and only then issue the session. Every
   * failure — unknown/expired/spent/exhausted challenge, wrong
   * factor, MFA disabled since the password step — is the same
   * bare AUTH_INVALID, except LOGIN_LOCKED when the MFA lock or a
   * fresh login lock (without a trusted device) applies, which the
   * password holder may be told. Wrong factors count on the
   * challenge and kill it at the cap, so backup-code guessing is
   * bounded per challenge on top of the TOTP lockout. The atomic
   * challenge spend is the gate: concurrent completions yield one
   * session (a TOTP replay or a spent backup code stops the rest
   * even earlier).
   */
  async completeMfaLogin(
    challengeTokenRaw: unknown,
    proof: { totpCode?: unknown; backupCode?: unknown },
  ): Promise<LoginResult> {
    const factor = this.factorProof(proof ?? {});
    if (!factor) throw new IdentityError("VALIDATION_ERROR", { field: "proof" });
    if (typeof challengeTokenRaw !== "string" ||
        challengeTokenRaw.length === 0 || challengeTokenRaw.length > 256) {
      throw new IdentityError("AUTH_INVALID");
    }
    const tokenHash = hashToken(challengeTokenRaw);
    const challenge = await this.repo.findMfaChallengeByTokenHash(tokenHash);
    const now = this.now();
    if (!challenge || !tokenHashEquals(challenge.tokenHash, tokenHash) ||
        challenge.usedAt !== undefined || challenge.invalidatedAt !== undefined ||
        new Date(challenge.expiresAt) <= now) {
      throw new IdentityError("AUTH_INVALID");
    }
    const account = await this.repo.findAccountById(challenge.accountId);
    if (!account || account.status === "closed") {
      await this.repo.invalidateMfaChallenges(challenge.accountId, this.iso(now));
      throw new IdentityError("AUTH_INVALID");
    }
    const credential = await this.repo.findMfaCredential(account.id);
    if (credential?.status !== "active") {
      // MFA was disabled after the password step: this challenge
      // must not become a session; sign in again from the top.
      await this.repo.invalidateMfaChallenges(account.id, this.iso(now));
      throw new IdentityError("AUTH_INVALID");
    }
    if (!(await this.verifySecondFactor(account.id, credential, factor))) {
      await this.repo.recordMfaChallengeFailure(
        challenge.id, this.iso(now), this.config.mfaChallengeMaxAttempts);
      await this.emitLoginEvent({
        outcome: "invalid_credentials",
        accountId: account.id,
        deviceLabel: challenge.deviceLabel,
      });
      throw new IdentityError("AUTH_INVALID");
    }
    const spent = await this.repo.consumeMfaChallenge(tokenHash, this.iso(now));
    if (!spent) throw new IdentityError("AUTH_INVALID");
    const fresh = (await this.repo.findAccountById(account.id)) ?? account;
    if (fresh.status === "closed") throw new IdentityError("ACCOUNT_CLOSED");
    if (!spent.trusted && fresh.lockedUntil &&
        new Date(fresh.lockedUntil) > now) {
      await this.emitLoginEvent({
        outcome: "locked",
        accountId: fresh.id,
        deviceLabel: spent.deviceLabel,
      });
      throw new IdentityError("LOGIN_LOCKED");
    }
    return this.issueSession(fresh, spent.deviceLabel, spent.rememberMe);
  }

  /**
   * Host-only session issuance for an account whose proof the host
   * has already verified outside the password path — today the
   * passkey core (steps 16-20, design 7.4): a usernameless WebAuthn
   * assertion with mandatory user verification is possession +
   * device verification, so no separate TOTP is demanded even on
   * MFA accounts, and a password lock (a password-guessing brake)
   * does not block it. This is NOT a route and must never be
   * reachable from request data: the caller names the account only
   * after its own proof succeeded. Everything else is exactly the
   * password-login issuance — issueSession clears failure counts,
   * prunes to the session cap, issues a fresh trusted-device token
   * and emits the login audit event — and a closed account fails.
   * rememberMe is strict: only literal boolean true remembers.
   */
  async issueSessionForVerifiedAccount(
    accountId: string,
    deviceLabelRaw: unknown = "unknown",
    rememberMeRaw: unknown = false,
  ): Promise<LoginResult> {
    const account = await this.requireAccount(accountId);
    if (account.status === "closed") {
      throw new IdentityError("ACCOUNT_CLOSED");
    }
    return this.issueSession(
      account,
      this.sanitizeDeviceLabel(deviceLabelRaw),
      rememberMeRaw === true,
    );
  }

  /**
   * Issue the session + fresh trusted-device token for a fully
   * proven login (password, plus the factor when MFA is active).
   * This is the ONLY path that mints a login session.
   */
  private async issueSession(
    fresh: Account, deviceLabel: string, rememberMe: boolean,
  ): Promise<LoginResult> {
    const now = this.now();
    await this.repo.clearLoginFailures(fresh.id, this.iso(now));
    const ttlMs = rememberMe ? this.config.sessionTtlMs : this.config.shortSessionTtlMs;
    const token = newOpaqueToken();
    const session: Session = {
      id: this.newId(),
      accountId: fresh.id,
      tokenHash: hashToken(token),
      deviceLabel,
      createdAt: this.iso(now),
      expiresAt: this.iso(new Date(now.getTime() + ttlMs)),
      revokedAt: undefined,
      lastActivityAt: this.iso(now),
      stepUpVerifiedAt: this.iso(now),
    };
    // Cap pruning + ended-row cleanup ride the same atomic insert
    // (session design 2.4) in BOTH adapters: beyond
    // maxSessionsPerAccount the oldest live sessions are revoked
    // (login itself is never blocked by the cap), and ended rows
    // older than the retention window are deleted, bounded.
    const inserted = await this.repo.insertSession(
      session,
      this.iso(now),
      this.config.maxSessionsPerAccount,
      this.iso(new Date(now.getTime() - this.config.sessionEndedRetentionMs)),
    );
    // Cap pruning is a revocation like any other (session design
    // 2.8): one event per session this insert actually pruned,
    // oldest first as the repository reports them.
    for (const prunedSessionId of inserted.prunedSessionIds) {
      await this.emitSessionEvent({
        outcome: "session_revoked",
        reason: "cap_pruned",
        accountId: fresh.id,
        sessionId: prunedSessionId,
        deviceLabel: await this.sessionDeviceLabel(fresh.id, prunedSessionId),
      });
    }

    // A fresh trusted-device token is issued on every success (login
    // design 7.1); the presented record was already claimed during
    // the password step (design 8.2), so there is no second
    // revocation here. The insert prunes the oldest live records
    // beyond the cap. Another account's presented token is never
    // touched, and no token is issued for an MFA challenge that has
    // not completed — a half-finished login earns no trust.
    const trustedDeviceToken = newOpaqueToken();
    await this.repo.insertTrustedDevice(
      {
        id: this.newId(),
        accountId: fresh.id,
        tokenHash: hashToken(trustedDeviceToken),
        deviceLabel,
        createdAt: this.iso(now),
        expiresAt: this.iso(
          new Date(now.getTime() + this.config.trustedDeviceTtlMs),
        ),
        revokedAt: undefined,
      },
      this.iso(now),
      this.config.maxTrustedDevicesPerAccount,
    );

    await this.emitLoginEvent({
      outcome: "success",
      accountId: fresh.id,
      deviceLabel,
    });
    return {
      mfaRequired: false,
      accountId: fresh.id,
      emailVerified: fresh.emailVerified,
      sessionId: session.id,
      sessionToken: token,
      expiresAt: session.expiresAt,
      sessionCookieMaxAgeSeconds: Math.floor(ttlMs / 1000),
      trustedDeviceToken,
      trustedDeviceMaxAgeSeconds: Math.floor(this.config.trustedDeviceTtlMs / 1000),
    };
  }

  /**
   * Resolve a session token to its account; revoked/expired fails
   * immediately. expiresAt is the stored session expiry, so the server
   * layer can cap re-issued cookies (CSRF recovery) at the session's
   * remaining lifetime instead of a blanket default that would outlive
   * a short (not-remembered) session.
   */
  async authenticate(
    sessionToken: string,
  ): Promise<{
    accountId: string; sessionId: string; expiresAt: string;
    stepUpVerifiedAt: string | null; tenantId: string | null;
  }> {
    // Presented-token shape bound before any hashing/store read
    // (session design 2.1): oversized input costs nothing.
    if (typeof sessionToken !== "string" || sessionToken.length === 0 ||
        sessionToken.length > 512) {
      throw new IdentityError("SESSION_REVOKED");
    }
    const presentedHash = hashToken(sessionToken);
    const session = await this.repo.findSessionByTokenHash(presentedHash);
    if (!session || !tokenHashEquals(session.tokenHash, presentedHash) ||
        session.revokedAt !== undefined || new Date(session.expiresAt) <= this.now()) {
      throw new IdentityError("SESSION_REVOKED");
    }
    const account = await this.requireAccount(session.accountId);
    if (account.status === "closed") throw new IdentityError("ACCOUNT_CLOSED");
    // Idle timeout (SEC-30): absolute expiry is not enough — a session
    // untouched for sessionIdleTimeoutMs is revoked on next use.
    const now = this.now();
    const lastActivity = Date.parse(session.lastActivityAt ?? session.createdAt);
    if (Number.isFinite(lastActivity) &&
        now.getTime() - lastActivity > this.config.sessionIdleTimeoutMs) {
      await this.repo.revokeSessionById(session.accountId, session.id, this.iso(now));
      throw new IdentityError("SESSION_REVOKED");
    }
    // Stamp activity at most once a minute (one write per minute per
    // active session, not one per request).
    if (!Number.isFinite(lastActivity) || now.getTime() - lastActivity >= 60_000) {
      // Atomic stamp (session design 2.5): no session copy is
      // written back, so this can never revive a session that
      // died after the lookup above. False means it is dead
      // (revoked/expired in between) — the answer is the same
      // SESSION_REVOKED as any other dead session.
      const stamped = await this.repo.stampSessionActivity(
        session.accountId, session.id, this.iso(now));
      if (!stamped) throw new IdentityError("SESSION_REVOKED");
    }
    return {
      accountId: account.id, sessionId: session.id, expiresAt: session.expiresAt,
      stepUpVerifiedAt: session.stepUpVerifiedAt ?? null,
      tenantId: session.tenantId ?? null,
    };
  }

  /**
   * Token rotation (session design 2.2): the same session, a new
   * token. id, createdAt (the proof moment), deviceLabel and the
   * absolute expiresAt never move — refresh is not a lifetime
   * extension; only the token hash rotates and lastRotatedAt
   * stamps, through the repository's atomic rotateSessionToken,
   * so parallel refreshes of one token yield exactly one winner
   * and the old token dies in that same step. The presented
   * token is the raw cookie value the server layer passes in —
   * a body token never reaches here. Every failure (malformed,
   * unknown, another account's, revoked, expired, under one
   * second of lifetime left, lost rotation race) is the same
   * bare SESSION_REVOKED and emits no audit event; only a
   * rotation that actually happened emits session_refreshed.
   * The new token is returned once, for the cookie only.
   */
  async refreshSession(
    accountId: string,
    sessionId: string,
    presentedToken: string,
  ): Promise<{
    sessionId: string;
    sessionToken: string;
    expiresAt: string;
    lastRotatedAt: string;
    sessionCookieMaxAgeSeconds: number;
  }> {
    if (typeof presentedToken !== "string" || presentedToken.length === 0 ||
        presentedToken.length > 512) {
      throw new IdentityError("SESSION_REVOKED");
    }
    const presentedHash = hashToken(presentedToken);
    const session = await this.repo.findSessionByTokenHash(presentedHash);
    const now = this.now();
    if (!session || session.id !== sessionId ||
        session.accountId !== accountId ||
        !tokenHashEquals(session.tokenHash, presentedHash) ||
        session.revokedAt !== undefined ||
        new Date(session.expiresAt) <= now) {
      throw new IdentityError("SESSION_REVOKED");
    }
    const account = await this.requireAccount(session.accountId);
    if (account.status === "closed") throw new IdentityError("ACCOUNT_CLOSED");
    // Under one second left there is no cookie to issue (2.2):
    // fail rather than mint a zero-Max-Age cookie.
    const remainingMs = new Date(session.expiresAt).getTime() - now.getTime();
    if (remainingMs < 1000) throw new IdentityError("SESSION_REVOKED");
    const token = newOpaqueToken();
    const nowIso = this.iso(now);
    const rotated = await this.repo.rotateSessionToken(
      session.id, presentedHash, hashToken(token), nowIso);
    if (!rotated) throw new IdentityError("SESSION_REVOKED");
    // lastRotatedAt as stored: clamped into [createdAt, expiresAt]
    // under clock skew, matching both repository adapters.
    const lastRotatedAt =
      nowIso < session.createdAt ? session.createdAt
      : nowIso > session.expiresAt ? session.expiresAt
      : nowIso;
    await this.emitSessionEvent({
      outcome: "session_refreshed",
      accountId: session.accountId,
      sessionId: session.id,
      deviceLabel: this.sanitizeDeviceLabel(session.deviceLabel),
    });
    return {
      sessionId: session.id,
      sessionToken: token,
      expiresAt: session.expiresAt,
      lastRotatedAt,
      // Floored: the cookie must never outlive the session (2.2).
      sessionCookieMaxAgeSeconds: Math.floor(remainingMs / 1000),
    };
  }

  async listSessions(
    accountId: string,
    options?: { currentSessionId?: string | null; includeEnded?: boolean },
  ): Promise<SessionView[]> {
    await this.requireAccount(accountId);
    const nowMs = this.now().getTime();
    const includeEnded = options?.includeEnded ?? true;
    const sessions = await this.repo.listSessions(accountId);
    return sessions
      .filter((s) => includeEnded ||
        (s.revokedAt === undefined && Date.parse(s.expiresAt) > nowMs))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) ||
        b.id.localeCompare(a.id))
      .map((s) => ({
        id: s.id,
        deviceLabel: s.deviceLabel,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        lastRotatedAt: s.lastRotatedAt ?? s.createdAt,
        current: options?.currentSessionId != null &&
          s.id === options.currentSessionId,
        revoked: s.revokedAt !== undefined,
      }));
  }

  /** Bind/clear the tenant context on the account's own live session
   * (session design 2.7); false for revoked/expired/other's. */
  async setSessionTenant(
    accountId: string,
    sessionId: string,
    tenantId: string | null,
  ): Promise<boolean> {
    return this.repo.setSessionTenant(
      accountId, sessionId, tenantId, this.iso(this.now()));
  }

  /**
   * Revoke one of the account's own sessions (session design
   * 2.5/2.8). `reason` names the path that asked — logout,
   * device_list (the default: the device-list route is the
   * plain caller) or fixation (login presenting an old cookie)
   * — and rides the audit event. Callers on the logout and
   * fixation paths must pass their reason explicitly, or the
   * event honestly records the default they asked for. Another
   * account's session id looks exactly like a missing one
   * (SESSION_REVOKED, no event); an own session already revoked
   * is a successful no-op and emits no second event — the audit
   * hook fires only for the call that actually killed it.
   */
  async revokeSession(
    accountId: string,
    sessionId: string,
    reason: SessionRevokeReason = "device_list",
  ): Promise<void> {
    if (reason !== "logout" && reason !== "device_list" &&
        reason !== "fixation") {
      throw new TypeError(
        `revokeSession reason must be logout, device_list or fixation, got ${String(reason)}`);
    }
    const outcome = await this.repo.revokeSessionById(
      accountId, sessionId, this.iso(this.now()));
    if (outcome === "not_found") throw new IdentityError("SESSION_REVOKED");
    if (outcome === "revoked") {
      await this.emitSessionEvent({
        outcome: "session_revoked",
        reason,
        accountId,
        sessionId,
        deviceLabel: await this.sessionDeviceLabel(accountId, sessionId),
      });
    }
  }

  /**
   * Revoke every not-yet-revoked session of the account in one
   * atomic repository step (session design 2.5), optionally
   * sparing `exceptSessionId` (the revoke-all route's
   * keepCurrent). `reason` distinguishes that route
   * (revoke_all, the default) from password recovery and
   * account closure, which pass theirs explicitly. Returns how
   * many this call revoked; the audit event fires only when at
   * least one session actually died, carrying that count — a
   * sweep that killed nothing is not recorded as a revocation.
   */
  async revokeAllSessions(
    accountId: string,
    exceptSessionId?: string | null,
    reason: Extract<SessionRevokeReason, "revoke_all" | "recovery" | "closure"> = "revoke_all",
  ): Promise<number> {
    if (reason !== "revoke_all" && reason !== "recovery" &&
        reason !== "closure") {
      throw new TypeError(
        `revokeAllSessions reason must be revoke_all, recovery or closure, got ${String(reason)}`);
    }
    const revokedCount = await this.repo.revokeAllSessions(
      accountId, this.iso(this.now()), exceptSessionId ?? null);
    if (revokedCount > 0) {
      await this.emitSessionEvent({
        outcome: "sessions_revoked_all",
        reason,
        accountId,
        revokedCount,
      });
    }
    return revokedCount;
  }

  /**
   * Single-use recovery (design 7.3): the new password is validated and
   * hashed before the atomic consume, so a weak password never spends a
   * live token; the consume is the gate, so exactly one racer resets
   * the password. A completed reset kills every other recovery token,
   * every session, every trusted device (login design 7.1), and any
   * login lock.
   */
  async consumeRecovery(tokenRaw: unknown, newPasswordRaw: unknown): Promise<{ accountId: string }> {
    this.killSwitch.assertEnabled("recovery");
    validatePassword(newPasswordRaw);
    if (typeof tokenRaw !== "string" || tokenRaw.length === 0) {
      throw new IdentityError("RECOVERY_INVALID");
    }
    const tokenHash = hashToken(tokenRaw);
    const record = await this.repo.findRecoveryTokenByHash(tokenHash);
    if (!record || !tokenHashEquals(record.tokenHash, tokenHash)) {
      throw new IdentityError("RECOVERY_INVALID");
    }
    const account = await this.repo.findAccountById(record.accountId);
    if (!account || account.status === "closed") {
      throw new IdentityError("RECOVERY_INVALID");
    }
    const password = validatePassword(newPasswordRaw, {
      emailLocal: account.email.slice(0, account.email.indexOf("@")),
      handle: account.handle,
    });
    const passwordHash = await hashPassword(password);
    const consumed = await this.repo.consumeRecoveryToken(
      tokenHash,
      this.iso(this.now()),
    );
    if (!consumed) throw new IdentityError("RECOVERY_INVALID");
    const fresh = await this.repo.findAccountById(record.accountId);
    if (!fresh || fresh.status === "closed") {
      // Token spent, password unchanged, no fake success: the owner can
      // request a fresh recovery link.
      throw new IdentityError("RECOVERY_INVALID");
    }
    const nowIso = this.iso(this.now());
    await this.repo.updatePasswordHash(fresh.id, passwordHash, nowIso);
    await this.repo.clearLoginFailures(fresh.id, nowIso);
    await this.repo.invalidateRecoveryTokens(fresh.id, nowIso);
    await this.revokeAllSessions(fresh.id, null, "recovery");
    await this.repo.revokeAllTrustedDevices(fresh.id, nowIso);
    await this.repo.invalidateMfaChallenges(fresh.id, nowIso);
    return { accountId: fresh.id };
  }

  // ---- MFA (TOTP) + step-up (SEC-30 / SEC-03) --------------------------
  // Enrollment: password proof -> pending secret (shown once) -> first
  // correct code activates. Once active, MFA is a true second factor
  // (SEC-35): login needs password + factor (challenge flow above),
  // step-up needs the factor, backup-code reissue needs password +
  // factor, disable needs password + factor. Money operations read
  // the step-up stamp from the host-bound actor context.

  private async verifyAccountPassword(
    account: Account, passwordRaw: unknown,
  ): Promise<void> {
    const password = typeof passwordRaw === "string" ? passwordRaw : "";
    if (!(await verifyPassword(password, account.passwordHash))) {
      throw new IdentityError("AUTH_INVALID");
    }
  }

  async getMfaStatus(accountId: string): Promise<{
    enabled: boolean; pending: boolean; confirmedAt: string | null;
  }> {
    await this.requireAccount(accountId);
    const credential = await this.repo.findMfaCredential(accountId);
    return {
      enabled: credential?.status === "active",
      pending: credential?.status === "pending",
      confirmedAt: credential?.confirmedAt ?? null,
    };
  }

  async beginMfaEnrollment(
    accountId: string, passwordRaw: unknown,
  ): Promise<{ secret: string; otpauthUri: string; status: "pending" }> {
    this.killSwitch.assertEnabled("module");
    const account = await this.requireAccount(accountId);
    await this.verifyAccountPassword(account, passwordRaw);
    const existing = await this.repo.findMfaCredential(accountId);
    if (existing?.status === "active") {
      throw new IdentityError("VALIDATION_ERROR", { field: "mfa", reason: "already_enabled" });
    }
    const secret = newTotpSecret();
    const nowIso = this.iso(this.now());
    await this.repo.upsertMfaCredential({
      accountId,
      secretCiphertext: encryptMfaSecret(secret, this.mfaEncryptionKey, accountId),
      status: "pending", lastUsedStep: null, failedAttempts: 0,
      lockedUntil: undefined, createdAt: nowIso, confirmedAt: undefined,
      updatedAt: nowIso,
    });
    const label = encodeURIComponent(`MAIN:${account.handle}`);
    return {
      secret, status: "pending",
      otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=MAIN` +
        "&algorithm=SHA1&digits=6&period=30",
    };
  }

  /** Verify a TOTP code against a credential; counts/locks failures. */
  private async checkTotp(
    credential: MfaCredential, codeRaw: unknown,
  ): Promise<boolean> {
    const now = this.now();
    if (credential.lockedUntil && new Date(credential.lockedUntil) > now) {
      throw new IdentityError("LOGIN_LOCKED");
    }
    const secret = decryptMfaSecret(
      credential.secretCiphertext, this.mfaEncryptionKey, credential.accountId);
    const step = secret
      ? verifyTotp(secret, codeRaw, now.getTime(), credential.lastUsedStep)
      : null;
    if (step === null) {
      credential.failedAttempts += 1;
      if (credential.failedAttempts >= this.config.mfaMaxFailedAttempts) {
        credential.failedAttempts = 0;
        credential.lockedUntil =
          this.iso(new Date(now.getTime() + this.config.mfaLockoutMs));
      }
      credential.updatedAt = this.iso(now);
      await this.repo.upsertMfaCredential(credential);
      return false;
    }
    credential.lastUsedStep = step;
    credential.failedAttempts = 0;
    credential.lockedUntil = undefined;
    credential.updatedAt = this.iso(now);
    await this.repo.upsertMfaCredential(credential);
    return true;
  }

  async confirmMfaEnrollment(
    accountId: string, codeRaw: unknown, sessionId?: string,
  ): Promise<{ enabled: true }> {
    this.killSwitch.assertEnabled("module");
    await this.requireAccount(accountId);
    const credential = await this.repo.findMfaCredential(accountId);
    if (!credential || credential.status !== "pending") {
      throw new IdentityError("MFA_REQUIRED", { reason: "no_pending_enrollment" });
    }
    if (!(await this.checkTotp(credential, codeRaw))) {
      throw new IdentityError("AUTH_INVALID");
    }
    credential.status = "active";
    credential.confirmedAt = this.iso(this.now());
    credential.updatedAt = credential.confirmedAt;
    await this.repo.upsertMfaCredential(credential);
    if (sessionId) await this.stampStepUp(accountId, sessionId);
    return { enabled: true };
  }

  async disableMfa(
    accountId: string, passwordRaw: unknown, codeRaw?: unknown,
  ): Promise<{ enabled: false }> {
    this.killSwitch.assertEnabled("module");
    const account = await this.requireAccount(accountId);
    await this.verifyAccountPassword(account, passwordRaw);
    const credential = await this.repo.findMfaCredential(accountId);
    if (!credential) return { enabled: false };
    if (credential.status === "active") {
      // Turning MFA off needs the second factor too (TOTP or backup
      // code), so a stolen password alone cannot strip it.
      const totpOk = codeRaw !== undefined &&
        await this.checkTotp(credential, codeRaw).catch(() => false);
      if (!totpOk) {
        try {
          await this.consumeBackupCode(accountId, codeRaw);
        } catch {
          throw new IdentityError("MFA_REQUIRED");
        }
      }
    }
    await this.repo.deleteMfaCredential(accountId);
    await this.repo.invalidateMfaChallenges(accountId, this.iso(this.now()));
    return { enabled: false };
  }

  private async stampStepUp(accountId: string, sessionId: string): Promise<string> {
    // Atomic stamp (session design 2.5): stepUpVerifiedAt and
    // lastActivityAt move together, only forward, only on the
    // account's own live session — no session copy is written
    // back, so a session that died after the proof was checked
    // cannot be stamped back to life. False is the same bare
    // SESSION_REVOKED as any other dead session.
    const nowIso = this.iso(this.now());
    const stamped = await this.repo.stampSessionStepUp(
      accountId, sessionId, nowIso);
    if (!stamped) throw new IdentityError("SESSION_REVOKED");
    return nowIso;
  }

  /**
   * Re-prove identity for sensitive operations (SEC-03 payout etc.).
   * Exactly one proof: current password, a TOTP code, or a
   * single-use backup code. SEC-35 rule, stated plainly: when MFA
   * is active the password alone is NOT a step-up proof — the
   * session already proves possession, so step-up must add the
   * factor (TOTP or backup code); password-only step-up remains
   * for accounts without MFA. Success stamps the session; the
   * stamp — never a client claim — is what money routes trust.
   */
  async stepUp(
    accountId: string, sessionId: string,
    proof: { password?: unknown; totpCode?: unknown; backupCode?: unknown },
  ): Promise<{ stepUpVerifiedAt: string; method: "password" | "totp" | "backup_code" }> {
    const account = await this.requireAccount(accountId);
    const provided = (["password", "totpCode", "backupCode"] as const)
      .filter((k) => proof?.[k] !== undefined);
    if (provided.length !== 1) {
      throw new IdentityError("VALIDATION_ERROR", { field: "proof" });
    }
    let method: "password" | "totp" | "backup_code";
    if (provided[0] === "password") {
      await this.verifyAccountPassword(account, proof.password);
      const credential = await this.repo.findMfaCredential(accountId);
      if (credential?.status === "active") {
        throw new IdentityError("MFA_REQUIRED", {
          reason: "mfa_enabled_factor_required",
        });
      }
      method = "password";
    } else if (provided[0] === "totpCode") {
      const credential = await this.repo.findMfaCredential(accountId);
      if (!credential || credential.status !== "active") {
        throw new IdentityError("MFA_REQUIRED", { reason: "mfa_not_enabled" });
      }
      if (!(await this.checkTotp(credential, proof.totpCode))) {
        throw new IdentityError("AUTH_INVALID");
      }
      method = "totp";
    } else {
      await this.consumeBackupCode(accountId, proof.backupCode);
      method = "backup_code";
    }
    return { stepUpVerifiedAt: await this.stampStepUp(accountId, sessionId), method };
  }

  /**
   * Issuing/reissuing backup codes needs the current password and,
   * when MFA is active, a second factor too (SEC-35): a stolen
   * password alone must not mint fresh backup codes that bypass
   * the factor. The factor may be a TOTP code or one existing
   * backup code (spent, then all codes are replaced). Accounts
   * without MFA keep the password-only rule.
   */
  async issueBackupCodes(
    accountId: string,
    passwordRaw: unknown,
    factor?: { totpCode?: unknown; backupCode?: unknown },
  ): Promise<string[]> {
    this.killSwitch.assertEnabled("module");
    const account = await this.requireAccount(accountId);
    const password = typeof passwordRaw === "string" ? passwordRaw : "";
    if (!(await verifyPassword(password, account.passwordHash))) {
      throw new IdentityError("AUTH_INVALID");
    }
    const credential = await this.repo.findMfaCredential(accountId);
    if (credential?.status === "active") {
      const proof = this.factorProof(factor ?? {});
      if (!proof) {
        throw new IdentityError("MFA_REQUIRED", {
          reason: "mfa_enabled_factor_required",
        });
      }
      if (!(await this.verifySecondFactor(accountId, credential, proof))) {
        throw new IdentityError("AUTH_INVALID");
      }
    }
    const codes = Array.from({ length: 10 }, () => newBackupCode());
    await this.repo.replaceBackupCodes(
      accountId,
      codes.map((code) => ({
        id: this.newId(),
        accountId,
        codeHash: hashToken(normalizeBackupCode(code)),
        createdAt: this.iso(this.now()),
        usedAt: undefined,
      })),
    );
    return codes; // plaintext shown once, only hashes stored
  }

  async consumeBackupCode(accountId: string, codeRaw: unknown): Promise<void> {
    if (typeof codeRaw !== "string") throw new IdentityError("BACKUP_CODE_USED");
    const codeHash = hashToken(normalizeBackupCode(codeRaw));
    const spent = await this.repo.consumeBackupCode(
      accountId,
      codeHash,
      this.iso(this.now()),
    );
    if (!spent) throw new IdentityError("BACKUP_CODE_USED");
  }

  async getPublicProfile(handleRaw: unknown): Promise<PublicProfile> {
    const handle = typeof handleRaw === "string" ? handleRaw.trim().toLowerCase() : "";
    const account = await this.repo.findAccountByHandle(handle);
    // Pending-verification accounts are not public yet (design 7.6
    // P2-4): pending, closed and nonexistent answer identically, so an
    // unverified squatter gets no public profile in someone's name.
    if (!account || account.status !== "active") {
      throw new IdentityError("ACCOUNT_NOT_FOUND");
    }
    const profile = await this.repo.findProfile(account.id);
    return {
      accountId: account.id,
      handle: account.handle,
      displayName: profile?.displayName ?? account.handle,
      bio: profile?.bio ?? "",
      locale: profile?.locale ?? "bn",
      avatarUrl: profile?.avatarUrl ?? null,
      verificationLevel: account.verificationLevel,
    };
  }

  async getPrivateProfile(accountId: string): Promise<PrivateProfile> {
    const account = await this.requireAccount(accountId);
    const profile = await this.repo.findProfile(account.id);
    return {
      accountId: account.id,
      handle: account.handle,
      displayName: profile?.displayName ?? account.handle,
      bio: profile?.bio ?? "",
      locale: profile?.locale ?? "bn",
      avatarUrl: profile?.avatarUrl ?? null,
      verificationLevel: account.verificationLevel,
      email: account.email,
      emailVerified: account.emailVerified,
      phone: account.phone,
      dateOfBirth: account.dateOfBirth,
      status: account.status,
      createdAt: account.createdAt,
    };
  }

  async updateProfile(
    accountId: string,
    patch: Record<string, unknown>,
  ): Promise<PrivateProfile> {
    this.killSwitch.assertEnabled("module");
    const account = await this.requireAccount(accountId);
    for (const key of Object.keys(patch)) {
      if (PROFILE_FORBIDDEN_FIELDS.has(key)) {
        throw new IdentityError("PROFILE_FIELD_FORBIDDEN", { field: key });
      }
    }
    const existing = await this.repo.findProfile(account.id);
    const profile = {
      accountId: account.id,
      displayName: existing?.displayName ?? account.handle,
      bio: existing?.bio ?? "",
      locale: existing?.locale ?? ("bn" as const),
      avatarUrl: existing?.avatarUrl ?? null,
      updatedAt: this.iso(this.now()),
    };
    if (patch.displayName !== undefined) {
      profile.displayName = requireString(patch.displayName, "displayName", 80);
    }
    if (patch.bio !== undefined) {
      if (typeof patch.bio !== "string" || patch.bio.length > 500) {
        throw new IdentityError("VALIDATION_ERROR", { field: "bio" });
      }
      profile.bio = patch.bio;
    }
    if (patch.locale !== undefined) {
      if (patch.locale !== "bn" && patch.locale !== "en") {
        throw new IdentityError("VALIDATION_ERROR", { field: "locale" });
      }
      profile.locale = patch.locale;
    }
    if (patch.avatarUrl !== undefined) {
      // Strict validation lives in validation.ts (Developer 2); the
      // service only makes the call and stores the normalized result.
      profile.avatarUrl = validateAvatarUrl(patch.avatarUrl);
    }
    await this.repo.upsertProfile(profile);
    return this.getPrivateProfile(accountId);
  }

  /**
   * Add a contact claim (design 7.2). Whatever the value's history —
   * brand new, another account's unverified claim, another account's
   * verified contact, another account's primary email — the caller
   * gets their own unverified claim back in exactly the same
   * four-field shape, so this endpoint cannot probe whether an email
   * or phone belongs to anyone. Re-adding an own verified contact
   * returns verified: true; that is the caller's own information.
   */
  async addContact(
    accountId: string,
    kind: ContactKind,
    valueRaw: unknown,
  ): Promise<ContactView> {
    this.killSwitch.assertEnabled("module");
    if (kind !== "email" && kind !== "phone") {
      throw new IdentityError("VALIDATION_ERROR", { field: "kind" });
    }
    await this.requireAccount(accountId);
    const value = kind === "email" ? normalizeEmail(valueRaw) : normalizePhone(valueRaw);
    const now = this.now();
    const own = (await this.repo.listContacts(accountId)).find(
      (c) => c.kind === kind && c.value === value,
    );
    if (own) {
      // Renew an expired own claim silently; an internally invalidated
      // claim stays invalidated and still answers the same shape.
      if (
        !own.verified &&
        own.claimInvalidatedAt === undefined &&
        own.claimExpiresAt !== undefined &&
        new Date(own.claimExpiresAt) <= now
      ) {
        own.claimExpiresAt = this.iso(
          new Date(now.getTime() + this.config.contactClaimTtlMs),
        );
        await this.repo.updateContact(own);
      }
      return { id: own.id, kind: own.kind, value: own.value, verified: own.verified };
    }
    const stored = await this.repo.insertContact(
      this.newContactClaim(accountId, kind, value, now),
    );
    return {
      id: stored.id,
      kind: stored.kind,
      value: stored.value,
      verified: stored.verified,
    };
  }

  /**
   * Verification level can only rise through an evidence-backed request
   * reviewed elsewhere; there is deliberately no method that sets the
   * level directly (developer-docs vol 1, chapter 1).
   */
  async requestVerification(
    accountId: string,
    level: Exclude<VerificationLevel, "none">,
    evidenceRefRaw: unknown,
  ): Promise<{ id: string; status: "pending" }> {
    this.killSwitch.assertEnabled("module");
    await this.requireAccount(accountId);
    const evidenceRef = requireString(evidenceRefRaw, "evidenceRef", 500);
    const request = {
      id: this.newId(),
      accountId,
      requestedLevel: level,
      evidenceRef,
      status: "pending" as const,
      createdAt: this.iso(this.now()),
    };
    await this.repo.insertVerificationRequest(request);
    return { id: request.id, status: "pending" };
  }

  async exportAccountData(accountId: string): Promise<Record<string, unknown>> {
    const profile = await this.getPrivateProfile(accountId);
    const contacts = await this.repo.listContacts(accountId);
    const sessions = await this.listSessions(accountId, { includeEnded: true });
    return {
      exportedAt: this.iso(this.now()),
      mfa: await this.getMfaStatus(accountId),
      profile,
      contacts: contacts.map((c) => ({ kind: c.kind, value: c.value, verified: c.verified })),
      sessions,
    };
  }

  async requestClosure(accountId: string): Promise<{ closed: true }> {
    this.killSwitch.assertEnabled("module");
    const account = await this.requireAccount(accountId);
    const blockers = this.closureBlockers
      ? await this.closureBlockers.listBlockers(accountId)
      : [];
    if (blockers.length > 0) {
      throw new IdentityError("CLOSURE_BLOCKED", { blockers });
    }
    account.status = "closed";
    account.closedAt = this.iso(this.now());
    account.updatedAt = this.iso(this.now());
    await this.repo.updateAccount(account);
    const nowIso = this.iso(this.now());
    await this.repo.supersedeEmailVerifications(accountId, nowIso);
    await this.repo.invalidateRecoveryTokens(accountId, nowIso);
    await this.revokeAllSessions(accountId, null, "closure");
    // No trusted device survives closure (login design 7.1).
    await this.repo.revokeAllTrustedDevices(accountId, nowIso);
    await this.repo.deleteMfaCredential(accountId);
    await this.repo.invalidateMfaChallenges(accountId, nowIso);
    return { closed: true };
  }
}
