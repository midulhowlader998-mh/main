import { IdentityError } from "../errors.ts";
import { MAX_STORED_CHALLENGES } from "./types.ts";
import type {
  PasskeyCredential,
  PasskeyRepository,
  RevokeCredentialResult,
  WebAuthnChallenge,
} from "./types.ts";

/**
 * In-memory PasskeyRepository for tests and local development.
 * Records are cloned in and out. Atomic methods contain no `await`
 * between checking and mutating, so check-and-set completes in one
 * turn of the event loop and exactly one racer can win — the same
 * discipline as InMemoryIdentityRepository. Production uses the
 * PostgreSQL adapter behind the same port with identical meaning.
 */

const CHALLENGE_CLEANUP_BATCH = 100;

export class InMemoryPasskeyRepository implements PasskeyRepository {
  private credentials = new Map<string, PasskeyCredential>();
  private challenges = new Map<string, WebAuthnChallenge>();
  private userHandles = new Map<string, string>();

  async insertChallenge(challenge: WebAuthnChallenge, nowIso: string): Promise<void> {
    // Bounded cleanup of expired challenges rides the insert (2.2).
    let cleaned = 0;
    for (const [id, existing] of this.challenges) {
      if (cleaned >= CHALLENGE_CLEANUP_BATCH) break;
      if (existing.expiresAt <= nowIso) {
        this.challenges.delete(id);
        cleaned++;
      }
    }
    if (this.challenges.size >= MAX_STORED_CHALLENGES) {
      // Oldest first, id as tie-break: deterministic parity with the
      // PostgreSQL eviction ordering (created_at DESC, id DESC).
      const oldestFirst = [...this.challenges.values()]
        .sort((a, b) =>
          a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1
          : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      for (const existing of oldestFirst) {
        if (this.challenges.size < MAX_STORED_CHALLENGES) break;
        this.challenges.delete(existing.id);
      }
    }
    for (const existing of this.challenges.values()) {
      if (existing.challengeHash === challenge.challengeHash) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "challenge" });
      }
    }
    this.challenges.set(challenge.id, structuredClone(challenge));
  }

  async consumeChallenge(
    challengeHash: string, nowIso: string,
  ): Promise<WebAuthnChallenge | null> {
    for (const existing of this.challenges.values()) {
      if (existing.challengeHash !== challengeHash) continue;
      if (existing.usedAt !== undefined || existing.expiresAt <= nowIso) return null;
      existing.usedAt = nowIso;
      return structuredClone(existing);
    }
    return null;
  }

  async insertCredential(
    credential: PasskeyCredential, maxLivePerAccount: number,
  ): Promise<void> {
    // Fail closed: a missing/NaN/non-integer cap must never mean
    // "no cap" (live >= undefined is false).
    if (!Number.isInteger(maxLivePerAccount) || maxLivePerAccount < 1) {
      throw new TypeError(
        `maxLivePerAccount must be an integer >= 1, got ${maxLivePerAccount}`);
    }
    // Duplicate check, live-cap check and insert in one synchronous
    // step: parallel finishes cannot exceed the cap (design 2.3).
    if (this.credentials.has(credential.id)) {
      throw new IdentityError("IDENTITY_DUPLICATE", { field: "id" });
    }
    let live = 0;
    for (const existing of this.credentials.values()) {
      if (existing.credentialId === credential.credentialId) {
        throw new IdentityError("IDENTITY_DUPLICATE", { field: "credentialId" });
      }
      if (existing.accountId === credential.accountId &&
          existing.revokedAt === undefined) live++;
    }
    if (live >= maxLivePerAccount) {
      throw new IdentityError("VALIDATION_ERROR",
        { field: "passkey", reason: "limit_reached" });
    }
    this.credentials.set(credential.id, structuredClone(credential));
  }

  async reserveUserHandle(accountId: string, candidate: string): Promise<string> {
    const existing = this.userHandles.get(accountId);
    if (existing !== undefined) return existing;
    this.userHandles.set(accountId, candidate);
    return candidate;
  }

  async findCredentialByCredentialId(
    credentialId: string,
  ): Promise<PasskeyCredential | null> {
    for (const existing of this.credentials.values()) {
      if (existing.credentialId === credentialId) return structuredClone(existing);
    }
    return null;
  }

  async listCredentialsByAccount(accountId: string): Promise<PasskeyCredential[]> {
    return [...this.credentials.values()]
      .filter((c) => c.accountId === accountId)
      .sort((a, b) =>
        a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1
        : a.id > b.id ? -1 : a.id < b.id ? 1 : 0)
      .map((c) => structuredClone(c));
  }

  async findUserHandleByAccount(accountId: string): Promise<string | null> {
    return this.userHandles.get(accountId) ?? null;
  }

  async countLiveCredentials(accountId: string): Promise<number> {
    let count = 0;
    for (const existing of this.credentials.values()) {
      if (existing.accountId === accountId && existing.revokedAt === undefined) count++;
    }
    return count;
  }

  async revokeCredential(
    accountId: string, credentialRowId: string, nowIso: string,
  ): Promise<RevokeCredentialResult> {
    const existing = this.credentials.get(credentialRowId);
    if (!existing || existing.accountId !== accountId) return "not_found";
    if (existing.revokedAt !== undefined) return "already_revoked";
    existing.revokedAt = nowIso;
    return "revoked";
  }

  async recordAuthentication(
    credentialRowId: string, presentedSignCount: number, nowIso: string,
  ): Promise<boolean> {
    const existing = this.credentials.get(credentialRowId);
    if (!existing || existing.revokedAt !== undefined) return false;
    const advances = presentedSignCount > existing.signCount ||
      (presentedSignCount === 0 && existing.signCount === 0);
    if (!advances) return false;
    existing.signCount = presentedSignCount;
    existing.lastUsedAt = nowIso;
    return true;
  }

  async markCloneSuspected(credentialRowId: string, nowIso: string): Promise<void> {
    const existing = this.credentials.get(credentialRowId);
    if (existing && existing.cloneSuspectedAt === undefined) {
      existing.cloneSuspectedAt = nowIso;
    }
  }
}
