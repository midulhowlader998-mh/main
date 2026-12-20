/**
 * Identity domain types and ports.
 *
 * Architecture rules encoded here (docs/architecture + developer-docs vol 1):
 * - One person, one lifetime account; roles attach to the account elsewhere.
 * - Public and private profile fields are separated in the schema itself.
 * - Secrets are only ever stored hashed (password, session token,
 *   recovery token, backup code). Plaintext never reaches the repository.
 * - Email verification is claimed only when a real mail provider delivered;
 *   otherwise the honest state is "not_configured" / "failed".
 */

export type AccountStatus = "active" | "closed";
export type VerificationLevel = "none" | "contact" | "document" | "enhanced";
export type ContactKind = "email" | "phone";
export type DeliveryState = "queued" | "not_configured" | "failed";

export interface Account {
  id: string;
  email: string; // normalized, unique
  phone: string | undefined; // normalized E.164, unique when present
  handle: string; // normalized, unique
  passwordHash: string;
  status: AccountStatus;
  emailVerified: boolean;
  verificationLevel: VerificationLevel;
  dateOfBirth: string; // ISO date, private field
  failedLoginAttempts: number;
  lockedUntil: string | undefined; // ISO timestamp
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
  value: string; // normalized, unique across all accounts
  verified: boolean;
  createdAt: string;
}

export interface Session {
  id: string;
  accountId: string;
  tokenHash: string; // sha256 of the opaque token; token itself never stored
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | undefined;
}

export interface RecoveryToken {
  id: string;
  accountId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | undefined;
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

/**
 * Repository port. The production adapter is PostgreSQL (architecture doc 03);
 * the in-memory adapter in this module is for tests and local development.
 * Implementations must enforce the uniqueness noted on each field in the
 * database as well, so concurrent writes cannot create duplicates.
 */
export interface IdentityRepository {
  insertAccount(account: Account): Promise<void>;
  updateAccount(account: Account): Promise<void>;
  findAccountById(id: string): Promise<Account | undefined>;
  findAccountByEmail(email: string): Promise<Account | undefined>;
  findAccountByPhone(phone: string): Promise<Account | undefined>;
  findAccountByHandle(handle: string): Promise<Account | undefined>;

  upsertProfile(profile: Profile): Promise<void>;
  findProfile(accountId: string): Promise<Profile | undefined>;

  insertContact(contact: ContactChannel): Promise<void>;
  findContact(kind: ContactKind, value: string): Promise<ContactChannel | undefined>;
  listContacts(accountId: string): Promise<ContactChannel[]>;

  insertSession(session: Session): Promise<void>;
  updateSession(session: Session): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<Session | undefined>;
  listSessions(accountId: string): Promise<Session[]>;

  insertRecoveryToken(token: RecoveryToken): Promise<void>;
  updateRecoveryToken(token: RecoveryToken): Promise<void>;
  findRecoveryTokenByHash(tokenHash: string): Promise<RecoveryToken | undefined>;

  replaceBackupCodes(accountId: string, codes: BackupCode[]): Promise<void>;
  updateBackupCode(code: BackupCode): Promise<void>;
  listBackupCodes(accountId: string): Promise<BackupCode[]>;

  insertVerificationRequest(request: VerificationRequest): Promise<void>;
  listVerificationRequests(accountId: string): Promise<VerificationRequest[]>;
}

/** Mail port. Absent provider must surface as an honest state, never fake success. */
export interface IdentityMailer {
  sendVerificationEmail(email: string, token: string): Promise<void>;
  sendRecoveryEmail(email: string, token: string): Promise<void>;
}

/**
 * Closure blockers are owned by other modules (billing dues, disputes,
 * legal hold). Identity asks through this port; it never guesses.
 */
export interface ClosureBlockerPort {
  listBlockers(accountId: string): Promise<string[]>;
}

export interface IdentityConfig {
  sessionTtlMs: number;
  recoveryTtlMs: number;
  maxFailedLogins: number;
  lockoutMs: number;
  minAge: number;
  maxAge: number;
}

export const DEFAULT_IDENTITY_CONFIG: IdentityConfig = {
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
  recoveryTtlMs: 60 * 60 * 1000,
  maxFailedLogins: 5,
  lockoutMs: 15 * 60 * 1000,
  minAge: 18,
  maxAge: 60,
};

export interface IdentityDeps {
  repo: IdentityRepository;
  config?: Partial<IdentityConfig>;
  mailer?: IdentityMailer;
  closureBlockers?: ClosureBlockerPort;
  now?: () => Date;
  newId?: () => string;
}
