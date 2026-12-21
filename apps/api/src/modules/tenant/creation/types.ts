import type {
  Membership,
  Tenant,
  TenantPermission,
  TenantRepository,
  TenantRole,
  TenantSettings,
} from "../types.ts";

/**
 * Tenant creation ports (steps 36-40). The existing TenantService
 * createTenant writes tenant and owner membership as two separate
 * calls: a failure between them leaves an ownerless tenant squatting
 * its slug forever, and check-then-insert races let two creates claim
 * one slug in the in-memory store. This layer closes those gaps with
 * one atomic commit unit; it does not reimplement tenant management.
 */

export interface CreateTenantRequest {
  slug: unknown;
  kind: unknown;
  displayName: unknown;
  locale?: unknown;
  timezone?: unknown;
  brandColor?: unknown;
  idempotencyKey: unknown;
  // Anything else (ownerAccountId, role, status, id, maxMembers, ...)
  // is rejected: the actor comes from the session, never the body.
  [field: string]: unknown;
}

/** Initial settings + role seed written in the same commit unit. */
export interface TenantCreationSeed {
  seedVersion: number;
  settings: TenantSettings;
  ownerRole: "owner";
  /** Derived from ROLE_PERMISSIONS, never a second hand-written list. */
  roles: ReadonlyArray<{
    role: TenantRole;
    permissions: readonly TenantPermission[];
  }>;
}

export type CreationRecordStatus = "completed" | "failed" | "orphaned";

export interface CreationRecord {
  accountId: string;
  idempotencyKey: string;
  /** SHA-256 of the canonical request; same key + other data conflicts. */
  fingerprint: string;
  status: CreationRecordStatus;
  tenantId: string | undefined;
  slug: string;
  /** Honest failure note (failed/orphaned only); never a success claim. */
  failure: string | undefined;
  createdAt: string;
}

export interface CreationAuditRecord {
  id: string;
  tenantId: string;
  accountId: string;
  slug: string;
  kind: string;
  event: "tenant.created";
  createdAt: string;
}

/** Everything that must land together or not at all. */
export interface CreationUnit {
  tenant: Tenant;
  ownerMembership: Membership;
  seed: TenantCreationSeed;
  record: CreationRecord;
  audit: CreationAuditRecord;
  /**
   * Quota re-checked inside the store lock/transaction, so concurrent
   * creates by one account cannot both pass a stale count.
   */
  quota: { maxOpenOwned: number; maxLifetimeOwned: number };
}

export type AttemptKind = "create" | "slug_check";

export interface CreationAttempt {
  accountId: string;
  kind: AttemptKind;
  /**
   * Budget is reserved BEFORE the work ("attempted"), atomically with
   * the count, so a concurrent burst cannot all pass a stale count.
   * The work's own outcome lives in the creation record/audit outbox.
   */
  outcome: "attempted" | "completed" | "rejected" | "failed";
  createdAtMs: number;
}

/**
 * Store port. commitCreation is the atomic boundary:
 * - PostgreSQL: one transaction, unique constraints decide races.
 * - Memory: one mutex around check+write, compensation on failure.
 * Implementations throw TenantError SUBDOMAIN_TAKEN when the slug is
 * lost to a concurrent create, and CreationError IDEMPOTENCY_CONFLICT
 * (or return the prior record via findRecord) for key reuse.
 */
export interface TenantCreationStore {
  findRecord(
    accountId: string,
    idempotencyKey: string,
  ): Promise<CreationRecord | undefined>;
  commitCreation(unit: CreationUnit): Promise<void>;
  /** Record a failed/orphaned creation honestly (memory compensation). */
  recordFailure(record: CreationRecord): Promise<void>;
  /**
   * Atomically count-and-record one attempt against the budget.
   * Returns false when the budget is already spent. This is the only
   * rate-limit gate: a separate count-then-record race lets a
   * concurrent burst through (Security P2).
   */
  reserveAttempt(
    accountId: string,
    kind: AttemptKind,
    max: number,
    sinceMs: number,
    nowMs: number,
  ): Promise<boolean>;
  countAttempts(
    accountId: string,
    kind: AttemptKind,
    sinceMs: number,
  ): Promise<number>;
  /**
   * Lifetime creations by this account from creation history, not
   * current membership: transferring ownership away and leaving must
   * not reset the anti-squatting cap (Security P2).
   */
  countCreationsByAccount(accountId: string): Promise<number>;
  /** Seed snapshot written at creation (replay returns this, not live). */
  getSeed(tenantId: string): Promise<TenantCreationSeed | undefined>;
  listAuditRecords(tenantId: string): Promise<CreationAuditRecord[]>;
}

export interface TenantCreationConfig {
  /** Create attempts (failures included, replays excluded) per window. */
  maxAttemptsPerWindow: number;
  attemptWindowMs: number;
  /** Slug availability checks per window (enumeration brake). */
  maxSlugChecksPerWindow: number;
  /** Non-closed owned tenants cap when no plan resolver answers. */
  maxTenantsPerAccount: number;
  /** Lifetime cap incl. closed: create->close slug squatting brake. */
  maxLifetimeTenantsPerAccount: number;
  defaultMaxMembers: number;
  maxMembersCeiling: number;
}

export const DEFAULT_CREATION_CONFIG: TenantCreationConfig = {
  maxAttemptsPerWindow: 10,
  attemptWindowMs: 60 * 60 * 1000,
  maxSlugChecksPerWindow: 60,
  maxTenantsPerAccount: 5,
  maxLifetimeTenantsPerAccount: 20,
  defaultMaxMembers: 100,
  maxMembersCeiling: 1_000_000,
};

export interface TenantCreationDeps {
  /** Existing tenant repository, read side + memory-store writes. */
  repo: TenantRepository;
  store: TenantCreationStore;
  /**
   * Host identity check: account exists and may create (active, not
   * suspended/closed). Required — construction fails without it, so a
   * tenant can never be created for a ghost or ineligible account by
   * silently skipping the check. The reason never reaches the caller.
   */
  accountEligible: (accountId: string) => Promise<boolean> | boolean;
  planLimits?: {
    maxMembersFor(ownerAccountId: string): Promise<number> | number;
    maxTenantsFor?(ownerAccountId: string): Promise<number> | number;
  };
  /** Kill switch from the tenant module; creation stops when disabled. */
  killSwitch?: { assertEnabled(flag: "creation"): void };
  /**
   * Post-commit audit hook. The audit record is already persisted in
   * the commit unit (outbox); this hook only notifies. Throwing does
   * not undo creation and is reported as auditHookDelivered: false.
   */
  onCreationEvent?: (event: CreationAuditRecord) => Promise<void> | void;
  config?: Partial<TenantCreationConfig>;
  now?: () => Date;
  newId?: () => string;
}

export interface CreateTenantResult {
  tenantId: string;
  slug: string;
  kind: Tenant["kind"];
  status: Tenant["status"];
  settings: TenantSettings;
  ownerRole: "owner";
  seed: TenantCreationSeed;
  /** True when an idempotent replay returned the original result. */
  replayed: boolean;
  /**
   * Live-hook delivery for THIS call; null on replay, where no hook
   * runs and claiming delivery would be a fake success. The audit
   * record itself is in the outbox either way.
   */
  auditHookDelivered: boolean | null;
  createdAt: string;
}

export interface CreationStatusView {
  status: CreationRecordStatus;
  tenantId: string | undefined;
  slug: string;
  failure: string | undefined;
  createdAt: string;
}
