/**
 * Profile ports and views (steps 51-55). This layer closes the gaps in
 * the original IdentityService profile methods: per-field visibility,
 * optimistic concurrency, display-name change limits, closed-account
 * refusal, admin view with audit, and a read-only avatar interface for
 * the photo-upload topic (steps 56-60). It never uploads a photo,
 * never computes reputation, and never carries email/phone/date of
 * birth — those stay in the identity layer.
 */

export type Visibility = "public" | "members" | "private";
export type ProfileLocale = "bn" | "en";
export type AccountStatus = "pending_verification" | "active" | "closed";
export type VerificationLevel = "none" | "contact" | "document" | "enhanced";

export interface ProfileAccount {
  id: string;
  handle: string;
  status: AccountStatus;
  verificationLevel: VerificationLevel;
}

export interface ProfileRecord {
  accountId: string;
  displayName: string;
  bio: string;
  locale: ProfileLocale;
  bioVisibility: Visibility;
  localeVisibility: Visibility;
  avatarVisibility: Visibility;
  /** Optimistic-concurrency version; a missing row is version 0. */
  version: number;
  updatedAt: string;
  /**
   * Legacy avatar_url column value (pre photo-topic). Read-only here;
   * the avatar port, when wired, wins over this fallback.
   */
  legacyAvatarUrl: string | null;
}

export interface ProfileSnapshot {
  account: ProfileAccount;
  profile: ProfileRecord | null;
  /** ISO times of past display-name changes, oldest first. */
  nameChangeAts: string[];
}

export interface ProfileAuditRecord {
  id: string;
  /** Subject account (internal only; never in a client view). */
  accountId: string;
  /** Actor account: the owner for updates, the admin for admin views. */
  actorAccountId: string;
  event: "profile.updated" | "profile.admin_viewed";
  /** Field NAMES only, never values (bio/name stay private). */
  changedFields: string[];
  versionBefore: number | null;
  versionAfter: number | null;
  createdAt: string;
}

export interface ProfileUpdateUnit {
  accountId: string;
  expectedVersion: number;
  next: ProfileRecord;
  changedFields: string[];
  /** Present only when the display name actually changed. */
  nameChange: { id: string; at: string } | null;
  nameLimit: { max: number; sinceMs: number };
  audit: ProfileAuditRecord;
}

/**
 * Store port. commitUpdate is the atomic boundary: account status,
 * version and the name-change limit are re-checked inside the same
 * lock/transaction as the write, so concurrent devices cannot lose
 * each other's changes or overshoot the name limit.
 */
export interface ProfileStore {
  findByAccountId(accountId: string): Promise<ProfileSnapshot | undefined>;
  findByHandle(handle: string): Promise<ProfileSnapshot | undefined>;
  /**
   * Atomically count-and-record one update attempt against the budget
   * BEFORE the work. Returns false when the budget is already spent.
   */
  reserveAttempt(
    accountId: string,
    max: number,
    sinceMs: number,
    nowMs: number,
  ): Promise<boolean>;
  commitUpdate(unit: ProfileUpdateUnit): Promise<ProfileSnapshot>;
  appendAudit(record: ProfileAuditRecord): Promise<void>;
  listAuditRecords(accountId: string): Promise<ProfileAuditRecord[]>;
}

/**
 * Photo-upload topic interface (steps 56-60), read side only. Returns
 * the current photo result for an account, or null for "no photo".
 * Profile never accepts an upload or a client-supplied avatar URL.
 */
export interface ProfileAvatarPort {
  avatarFor(
    accountId: string,
  ): Promise<{ url: unknown } | null | undefined>;
}

export interface ViewerContext {
  /** From the authenticated session only, never body/query. */
  accountId?: unknown;
  /** Host RBAC (platform.user.read); only literal true counts. */
  isPlatformAdmin?: unknown;
  /** Tenant context from the session binding, never body/query. */
  tenantId?: unknown;
}

export type AvatarState = "photo" | "initials" | "unavailable";

/** What anyone (or a same-tenant member) may see. Hidden fields absent. */
export interface PublicProfileView {
  handle: string;
  displayName: string;
  initials: string;
  avatarUrl: string | null;
  avatarState: AvatarState;
  verificationLevel: VerificationLevel;
  canEdit: boolean;
  bio?: string;
  locale?: ProfileLocale;
}

export interface OwnerProfileView {
  handle: string;
  displayName: string;
  bio: string;
  locale: ProfileLocale;
  visibility: { bio: Visibility; locale: Visibility; avatar: Visibility };
  initials: string;
  avatarUrl: string | null;
  avatarState: AvatarState;
  verificationLevel: VerificationLevel;
  status: AccountStatus;
  version: number;
  updatedAt: string | null;
  nameChanges: {
    used: number;
    limit: number;
    windowDays: number;
    remaining: number;
    nextAllowedAt: string | null;
  };
  canEdit: true;
  /** Exactly what the public sees, computed by the same code path. */
  publicPreview: PublicProfileView;
}

export interface AdminProfileView {
  handle: string;
  status: AccountStatus;
  verificationLevel: VerificationLevel;
  /** Null on a closed-account tombstone. */
  displayName: string | null;
  bio: string | null;
  locale: ProfileLocale | null;
  visibility: { bio: Visibility; locale: Visibility; avatar: Visibility } | null;
  version: number | null;
  updatedAt: string | null;
  tombstone: boolean;
  canEdit: false;
}

export interface ProfileUpdateResult extends OwnerProfileView {
  changedFields: string[];
  /** Post-commit hook delivery; the outbox record exists either way. */
  auditHookDelivered: boolean;
}

export interface ProfileConfig {
  maxNameChangesPerWindow: number;
  nameChangeWindowMs: number;
  maxUpdateAttemptsPerWindow: number;
  updateAttemptWindowMs: number;
}

export const DEFAULT_PROFILE_CONFIG: ProfileConfig = {
  maxNameChangesPerWindow: 5,
  nameChangeWindowMs: 30 * 24 * 60 * 60 * 1000,
  maxUpdateAttemptsPerWindow: 30,
  updateAttemptWindowMs: 60 * 60 * 1000,
};

export interface ProfileDeps {
  store: ProfileStore;
  /** Photo topic (56-60) read interface; absent = legacy column only. */
  avatarPort?: ProfileAvatarPort;
  /**
   * Host tenant-membership check for `members` visibility. Absent or
   * throwing means members fields stay hidden (fail closed).
   */
  sharesTenant?: (
    viewerAccountId: string,
    subjectAccountId: string,
    tenantId: string,
  ) => Promise<boolean> | boolean;
  killSwitch?: { assertEnabled(flag: "module"): void };
  /** Post-commit notification; the audit outbox row is already stored. */
  onProfileEvent?: (event: ProfileAuditRecord) => Promise<void> | void;
  config?: Partial<ProfileConfig>;
  now?: () => Date;
  newId?: () => string;
}
