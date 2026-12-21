import { ProfileError } from "./errors.ts";
import type {
  ProfileAccount,
  ProfileAuditRecord,
  ProfileRecord,
  ProfileSnapshot,
  ProfileStore,
  ProfileUpdateUnit,
} from "./types.ts";

/**
 * In-memory ProfileStore (tests/dev; production is PostgreSQL).
 * One mutex serialises reserve/commit/audit so the version check,
 * name-change limit and rate budget cannot be raced within a
 * process. Multi-instance memory mode has no such guarantee — that
 * limit is stated, not hidden. Seed it with accounts/profiles; an
 * unseeded store honestly answers not-found.
 */
export class MemoryProfileStore implements ProfileStore {
  private accounts = new Map<string, ProfileAccount>();
  private profiles = new Map<string, ProfileRecord>();
  private nameChanges = new Map<string, string[]>();
  private attempts = new Map<string, number[]>();
  private audit: ProfileAuditRecord[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(seed?: {
    accounts?: ProfileAccount[];
    profiles?: ProfileRecord[];
    nameChangeAts?: Record<string, string[]>;
  }) {
    for (const account of seed?.accounts ?? []) {
      this.accounts.set(account.id, { ...account });
    }
    for (const profile of seed?.profiles ?? []) {
      this.profiles.set(profile.accountId, { ...profile });
    }
    for (const [accountId, ats] of Object.entries(seed?.nameChangeAts ?? {})) {
      this.nameChanges.set(accountId, [...ats]);
    }
  }

  /** Test/dev helper: change account status as the identity layer would. */
  setAccountStatus(accountId: string, status: ProfileAccount["status"]): void {
    const account = this.accounts.get(accountId);
    if (account) account.status = status;
  }

  private locked<T>(fn: () => T): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private snapshot(account: ProfileAccount): ProfileSnapshot {
    const profile = this.profiles.get(account.id);
    return {
      account: { ...account },
      profile: profile ? { ...profile } : null,
      nameChangeAts: [...(this.nameChanges.get(account.id) ?? [])],
    };
  }

  async findByAccountId(
    accountId: string,
  ): Promise<ProfileSnapshot | undefined> {
    const account = this.accounts.get(accountId);
    return account ? this.snapshot(account) : undefined;
  }

  async findByHandle(
    handle: string,
  ): Promise<ProfileSnapshot | undefined> {
    for (const account of this.accounts.values()) {
      if (account.handle === handle) return this.snapshot(account);
    }
    return undefined;
  }

  reserveAttempt(
    accountId: string,
    max: number,
    sinceMs: number,
    nowMs: number,
  ): Promise<boolean> {
    return this.locked(() => {
      const kept = (this.attempts.get(accountId) ?? [])
        .filter((at) => at >= sinceMs);
      if (kept.length >= max) {
        this.attempts.set(accountId, kept);
        return false;
      }
      kept.push(nowMs);
      this.attempts.set(accountId, kept);
      return true;
    });
  }

  commitUpdate(unit: ProfileUpdateUnit): Promise<ProfileSnapshot> {
    return this.locked(() => {
      const account = this.accounts.get(unit.accountId);
      if (!account) throw new ProfileError("PROFILE_NOT_FOUND");
      if (account.status === "closed") {
        throw new ProfileError("ACCOUNT_CLOSED");
      }
      const current = this.profiles.get(unit.accountId);
      const currentVersion = current?.version ?? 0;
      if (currentVersion !== unit.expectedVersion) {
        throw new ProfileError("PROFILE_VERSION_CONFLICT", {
          currentVersion,
        });
      }
      if (unit.nameChange) {
        const recent = (this.nameChanges.get(unit.accountId) ?? [])
          .filter((at) => Date.parse(at) >= unit.nameLimit.sinceMs);
        if (recent.length >= unit.nameLimit.max) {
          throw new ProfileError("PROFILE_NAME_CHANGE_LIMITED");
        }
      }
      if (this.audit.some((row) => row.id === unit.audit.id)) {
        throw new ProfileError("PROFILE_FAILED", { reason: "id collision" });
      }
      // Preserve the legacy avatar column: this layer never writes it.
      this.profiles.set(unit.accountId, {
        ...unit.next,
        legacyAvatarUrl: current?.legacyAvatarUrl ?? null,
      });
      if (unit.nameChange) {
        const list = this.nameChanges.get(unit.accountId) ?? [];
        list.push(unit.nameChange.at);
        this.nameChanges.set(unit.accountId, list);
      }
      this.audit.push({ ...unit.audit, changedFields: [...unit.audit.changedFields] });
      return this.snapshot(account);
    });
  }

  appendAudit(record: ProfileAuditRecord): Promise<void> {
    return this.locked(() => {
      if (this.audit.some((row) => row.id === record.id)) {
        throw new ProfileError("PROFILE_FAILED", { reason: "id collision" });
      }
      this.audit.push({ ...record, changedFields: [...record.changedFields] });
    });
  }

  async listAuditRecords(accountId: string): Promise<ProfileAuditRecord[]> {
    return this.audit
      .filter((row) => row.accountId === accountId)
      .map((row) => ({ ...row, changedFields: [...row.changedFields] }));
  }
}
