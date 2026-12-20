import type {
  Account,
  BackupCode,
  ContactChannel,
  ContactKind,
  IdentityRepository,
  Profile,
  RecoveryToken,
  Session,
  VerificationRequest,
} from "./types.ts";

/**
 * In-memory IdentityRepository for tests and local development.
 * Records are cloned in and out so callers cannot mutate stored state
 * by holding a reference. Production uses a PostgreSQL adapter behind
 * the same port (architecture doc 03); uniqueness must also be enforced
 * by database constraints there.
 */
export class InMemoryIdentityRepository implements IdentityRepository {
  private accounts = new Map<string, Account>();
  private profiles = new Map<string, Profile>();
  private contacts = new Map<string, ContactChannel>();
  private sessions = new Map<string, Session>();
  private recoveryTokens = new Map<string, RecoveryToken>();
  private backupCodes = new Map<string, BackupCode>();
  private verificationRequests = new Map<string, VerificationRequest>();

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
  async findAccountByPhone(phone: string): Promise<Account | undefined> {
    return this.findAccount((a) => a.phone === phone);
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

  async upsertProfile(profile: Profile): Promise<void> {
    this.profiles.set(profile.accountId, structuredClone(profile));
  }
  async findProfile(accountId: string): Promise<Profile | undefined> {
    const found = this.profiles.get(accountId);
    return found ? structuredClone(found) : undefined;
  }

  async insertContact(contact: ContactChannel): Promise<void> {
    this.contacts.set(contact.id, structuredClone(contact));
  }
  async findContact(kind: ContactKind, value: string): Promise<ContactChannel | undefined> {
    for (const contact of this.contacts.values()) {
      if (contact.kind === kind && contact.value === value) return structuredClone(contact);
    }
    return undefined;
  }
  async listContacts(accountId: string): Promise<ContactChannel[]> {
    return [...this.contacts.values()]
      .filter((c) => c.accountId === accountId)
      .map((c) => structuredClone(c));
  }

  async insertSession(session: Session): Promise<void> {
    this.sessions.set(session.id, structuredClone(session));
  }
  async updateSession(session: Session): Promise<void> {
    this.sessions.set(session.id, structuredClone(session));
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

  async insertRecoveryToken(token: RecoveryToken): Promise<void> {
    this.recoveryTokens.set(token.id, structuredClone(token));
  }
  async updateRecoveryToken(token: RecoveryToken): Promise<void> {
    this.recoveryTokens.set(token.id, structuredClone(token));
  }
  async findRecoveryTokenByHash(tokenHash: string): Promise<RecoveryToken | undefined> {
    for (const token of this.recoveryTokens.values()) {
      if (token.tokenHash === tokenHash) return structuredClone(token);
    }
    return undefined;
  }

  async replaceBackupCodes(accountId: string, codes: BackupCode[]): Promise<void> {
    for (const [id, code] of this.backupCodes) {
      if (code.accountId === accountId) this.backupCodes.delete(id);
    }
    for (const code of codes) this.backupCodes.set(code.id, structuredClone(code));
  }
  async updateBackupCode(code: BackupCode): Promise<void> {
    this.backupCodes.set(code.id, structuredClone(code));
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
