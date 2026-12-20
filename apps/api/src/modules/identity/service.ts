import { randomUUID } from "node:crypto";
import { IdentityError } from "./errors.js";
import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  hashToken,
  newBackupCode,
  newOpaqueToken,
  normalizeBackupCode,
  verifyPassword,
} from "./secrets.js";
import {
  DEFAULT_IDENTITY_CONFIG,
  type Account,
  type ContactChannel,
  type ContactKind,
  type DeliveryState,
  type IdentityConfig,
  type IdentityDeps,
  type PrivateProfile,
  type PublicProfile,
  type Session,
  type VerificationLevel,
} from "./types.js";
import {
  assertAgeEligible,
  normalizeEmail,
  normalizeHandle,
  normalizePhone,
  requireString,
  validatePassword,
} from "./validation.js";

export interface RegisterInput {
  email: unknown;
  phone?: unknown;
  handle: unknown;
  displayName: unknown;
  password: unknown;
  dateOfBirth: unknown;
  locale?: unknown;
}

export interface RegisterResult {
  accountId: string;
  handle: string;
  emailVerified: false;
  /** Honest delivery state; "queued" only when a real mailer accepted it. */
  verificationDelivery: DeliveryState;
}

export interface LoginResult {
  accountId: string;
  sessionId: string;
  /** Opaque session token, returned once. Only its hash is stored. */
  sessionToken: string;
  expiresAt: string;
}

export interface SessionView {
  id: string;
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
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
  private readonly closureBlockers: IdentityDeps["closureBlockers"];
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(deps: IdentityDeps) {
    this.repo = deps.repo;
    this.config = { ...DEFAULT_IDENTITY_CONFIG, ...deps.config };
    this.mailer = deps.mailer;
    this.closureBlockers = deps.closureBlockers;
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

  async checkHandleAvailable(rawHandle: unknown): Promise<{ handle: string; available: boolean }> {
    const handle = normalizeHandle(rawHandle); // throws HANDLE_RESERVED
    const existing = await this.repo.findAccountByHandle(handle);
    return { handle, available: existing === undefined };
  }

  async register(input: RegisterInput): Promise<RegisterResult> {
    const email = normalizeEmail(input.email);
    const phone = input.phone === undefined ? undefined : normalizePhone(input.phone);
    const handle = normalizeHandle(input.handle);
    const displayName = requireString(input.displayName, "displayName", 80);
    const password = validatePassword(input.password);
    const dateOfBirth = assertAgeEligible(
      input.dateOfBirth,
      this.now(),
      this.config.minAge,
      this.config.maxAge,
    );
    const locale = input.locale === "en" ? "en" : "bn";

    // One person, one account: a verified contact cannot open a second one.
    if (await this.repo.findAccountByEmail(email)) {
      throw new IdentityError("IDENTITY_DUPLICATE", { field: "email" });
    }
    if (phone !== undefined && (await this.repo.findAccountByPhone(phone))) {
      throw new IdentityError("IDENTITY_DUPLICATE", { field: "phone" });
    }
    if (await this.repo.findAccountByHandle(handle)) {
      throw new IdentityError("HANDLE_TAKEN", { handle });
    }

    const now = this.now();
    const account: Account = {
      id: this.newId(),
      email,
      phone,
      handle,
      passwordHash: await hashPassword(password),
      status: "active",
      emailVerified: false,
      verificationLevel: "none",
      dateOfBirth,
      failedLoginAttempts: 0,
      lockedUntil: undefined,
      createdAt: this.iso(now),
      updatedAt: this.iso(now),
      closedAt: undefined,
    };
    await this.repo.insertAccount(account);
    await this.repo.upsertProfile({
      accountId: account.id,
      displayName,
      bio: "",
      locale,
      avatarUrl: null,
      updatedAt: this.iso(now),
    });
    await this.repo.insertContact({
      id: this.newId(),
      accountId: account.id,
      kind: "email",
      value: email,
      verified: false,
      createdAt: this.iso(now),
    });
    if (phone !== undefined) {
      await this.repo.insertContact({
        id: this.newId(),
        accountId: account.id,
        kind: "phone",
        value: phone,
        verified: false,
        createdAt: this.iso(now),
      });
    }

    // Honest state: without a configured mail provider nothing was sent,
    // and the account is not blocked on a verification that cannot arrive
    // (architecture doc 05).
    let verificationDelivery: DeliveryState = "not_configured";
    if (this.mailer) {
      try {
        await this.mailer.sendVerificationEmail(email, newOpaqueToken());
        verificationDelivery = "queued";
      } catch {
        verificationDelivery = "failed";
      }
    }
    return { accountId: account.id, handle, emailVerified: false, verificationDelivery };
  }

  async login(emailRaw: unknown, passwordRaw: unknown, deviceLabel = "unknown"): Promise<LoginResult> {
    const email = normalizeEmail(emailRaw);
    const password = typeof passwordRaw === "string" ? passwordRaw : "";
    const account = await this.repo.findAccountByEmail(email);
    const now = this.now();

    if (!account) {
      // Equalize timing and never reveal whether the account exists.
      await verifyPassword(password, DUMMY_PASSWORD_HASH);
      throw new IdentityError("AUTH_INVALID");
    }
    if (account.status === "closed") throw new IdentityError("ACCOUNT_CLOSED");
    if (account.lockedUntil && new Date(account.lockedUntil) > now) {
      throw new IdentityError("LOGIN_LOCKED", { lockedUntil: account.lockedUntil });
    }

    const ok = await verifyPassword(password, account.passwordHash);
    if (!ok) {
      account.failedLoginAttempts += 1;
      if (account.failedLoginAttempts >= this.config.maxFailedLogins) {
        account.lockedUntil = this.iso(new Date(now.getTime() + this.config.lockoutMs));
        account.failedLoginAttempts = 0;
      }
      account.updatedAt = this.iso(now);
      await this.repo.updateAccount(account);
      throw new IdentityError("AUTH_INVALID");
    }

    account.failedLoginAttempts = 0;
    account.lockedUntil = undefined;
    account.updatedAt = this.iso(now);
    await this.repo.updateAccount(account);

    const token = newOpaqueToken();
    const session: Session = {
      id: this.newId(),
      accountId: account.id,
      tokenHash: hashToken(token),
      deviceLabel: deviceLabel.slice(0, 120),
      createdAt: this.iso(now),
      expiresAt: this.iso(new Date(now.getTime() + this.config.sessionTtlMs)),
      revokedAt: undefined,
    };
    await this.repo.insertSession(session);
    return {
      accountId: account.id,
      sessionId: session.id,
      sessionToken: token,
      expiresAt: session.expiresAt,
    };
  }

  /** Resolve a session token to its account; revoked/expired fails immediately. */
  async authenticate(sessionToken: string): Promise<{ accountId: string; sessionId: string }> {
    if (typeof sessionToken !== "string" || sessionToken.length === 0) {
      throw new IdentityError("SESSION_REVOKED");
    }
    const session = await this.repo.findSessionByTokenHash(hashToken(sessionToken));
    if (!session || session.revokedAt !== undefined || new Date(session.expiresAt) <= this.now()) {
      throw new IdentityError("SESSION_REVOKED");
    }
    const account = await this.requireAccount(session.accountId);
    if (account.status === "closed") throw new IdentityError("ACCOUNT_CLOSED");
    return { accountId: account.id, sessionId: session.id };
  }

  async listSessions(accountId: string): Promise<SessionView[]> {
    await this.requireAccount(accountId);
    const sessions = await this.repo.listSessions(accountId);
    return sessions
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((s) => ({
        id: s.id,
        deviceLabel: s.deviceLabel,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        revoked: s.revokedAt !== undefined,
      }));
  }

  async revokeSession(accountId: string, sessionId: string): Promise<void> {
    const sessions = await this.repo.listSessions(accountId);
    const session = sessions.find((s) => s.id === sessionId);
    // Another account's session id looks exactly like a missing one.
    if (!session) throw new IdentityError("SESSION_REVOKED");
    if (session.revokedAt === undefined) {
      session.revokedAt = this.iso(this.now());
      await this.repo.updateSession(session);
    }
  }

  async revokeAllSessions(accountId: string): Promise<number> {
    const sessions = await this.repo.listSessions(accountId);
    let revoked = 0;
    for (const session of sessions) {
      if (session.revokedAt === undefined) {
        session.revokedAt = this.iso(this.now());
        await this.repo.updateSession(session);
        revoked++;
      }
    }
    return revoked;
  }

  /**
   * Always reports acceptance so the endpoint cannot enumerate accounts.
   * Delivery state is honest: no mailer means nothing was sent.
   */
  async requestRecovery(emailRaw: unknown): Promise<{ accepted: true; delivery: DeliveryState }> {
    const email = normalizeEmail(emailRaw);
    const account = await this.repo.findAccountByEmail(email);
    if (!account || account.status === "closed") {
      return { accepted: true, delivery: this.mailer ? "queued" : "not_configured" };
    }
    const token = newOpaqueToken();
    const now = this.now();
    await this.repo.insertRecoveryToken({
      id: this.newId(),
      accountId: account.id,
      tokenHash: hashToken(token),
      createdAt: this.iso(now),
      expiresAt: this.iso(new Date(now.getTime() + this.config.recoveryTtlMs)),
      usedAt: undefined,
    });
    if (!this.mailer) return { accepted: true, delivery: "not_configured" };
    try {
      await this.mailer.sendRecoveryEmail(email, token);
      return { accepted: true, delivery: "queued" };
    } catch {
      return { accepted: true, delivery: "failed" };
    }
  }

  /** Single-use recovery: resets the password and revokes every session. */
  async consumeRecovery(tokenRaw: unknown, newPasswordRaw: unknown): Promise<{ accountId: string }> {
    const password = validatePassword(newPasswordRaw);
    if (typeof tokenRaw !== "string" || tokenRaw.length === 0) {
      throw new IdentityError("RECOVERY_INVALID");
    }
    const record = await this.repo.findRecoveryTokenByHash(hashToken(tokenRaw));
    if (!record || record.usedAt !== undefined || new Date(record.expiresAt) <= this.now()) {
      throw new IdentityError("RECOVERY_INVALID");
    }
    const account = await this.requireAccount(record.accountId);
    record.usedAt = this.iso(this.now());
    await this.repo.updateRecoveryToken(record);
    account.passwordHash = await hashPassword(password);
    account.failedLoginAttempts = 0;
    account.lockedUntil = undefined;
    account.updatedAt = this.iso(this.now());
    await this.repo.updateAccount(account);
    await this.revokeAllSessions(account.id);
    return { accountId: account.id };
  }

  /** Step-up required: issuing backup codes needs the current password. */
  async issueBackupCodes(accountId: string, passwordRaw: unknown): Promise<string[]> {
    const account = await this.requireAccount(accountId);
    const password = typeof passwordRaw === "string" ? passwordRaw : "";
    if (!(await verifyPassword(password, account.passwordHash))) {
      throw new IdentityError("AUTH_INVALID");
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
    const codes = await this.repo.listBackupCodes(accountId);
    const match = codes.find((c) => c.codeHash === codeHash && c.usedAt === undefined);
    if (!match) throw new IdentityError("BACKUP_CODE_USED");
    match.usedAt = this.iso(this.now());
    await this.repo.updateBackupCode(match);
  }

  async getPublicProfile(handleRaw: unknown): Promise<PublicProfile> {
    const handle = typeof handleRaw === "string" ? handleRaw.trim().toLowerCase() : "";
    const account = await this.repo.findAccountByHandle(handle);
    if (!account || account.status === "closed") throw new IdentityError("ACCOUNT_NOT_FOUND");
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
      if (patch.avatarUrl !== null && typeof patch.avatarUrl !== "string") {
        throw new IdentityError("VALIDATION_ERROR", { field: "avatarUrl" });
      }
      profile.avatarUrl = patch.avatarUrl;
    }
    await this.repo.upsertProfile(profile);
    return this.getPrivateProfile(accountId);
  }

  async addContact(
    accountId: string,
    kind: ContactKind,
    valueRaw: unknown,
  ): Promise<ContactChannel> {
    await this.requireAccount(accountId);
    const value = kind === "email" ? normalizeEmail(valueRaw) : normalizePhone(valueRaw);
    const existing = await this.repo.findContact(kind, value);
    if (existing && existing.accountId !== accountId) {
      throw new IdentityError("CONTACT_IN_USE", { kind });
    }
    if (existing) return existing;
    const contact: ContactChannel = {
      id: this.newId(),
      accountId,
      kind,
      value,
      // Unverified contacts are never used for recovery or security alerts.
      verified: false,
      createdAt: this.iso(this.now()),
    };
    await this.repo.insertContact(contact);
    return contact;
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
    const sessions = await this.listSessions(accountId);
    return {
      exportedAt: this.iso(this.now()),
      profile,
      contacts: contacts.map((c) => ({ kind: c.kind, value: c.value, verified: c.verified })),
      sessions,
    };
  }

  async requestClosure(accountId: string): Promise<{ closed: true }> {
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
    await this.revokeAllSessions(accountId);
    return { closed: true };
  }
}
