/**
 * Tenant domain types and ports.
 *
 * Architecture rules (docs/architecture 01-03, developer-docs vol 1 ch. 7-8):
 * - Every tenant row carries tenant context; isolation is enforced here in
 *   the service and must also be enforced by PostgreSQL RLS in production.
 * - A non-member cannot even learn that a tenant exists.
 * - Each system panel lives on its own reserved subdomain; tenants can
 *   never claim a reserved or look-alike name.
 * - Suspension preserves data; it never deletes it.
 */

export type TenantKind =
  | "kindergarten"
  | "primary_school"
  | "school"
  | "college"
  | "school_and_college"
  | "madrasa"
  | "university"
  | "polytechnic"
  | "coaching"
  | "shop"
  | "creator_space"
  | "custom";

export const TENANT_KINDS: readonly TenantKind[] = [
  "kindergarten", "primary_school", "school", "college", "school_and_college",
  "madrasa", "university", "polytechnic", "coaching", "shop",
  "creator_space", "custom",
];

/**
 * Status state machine. Invalid transitions are rejected server-side.
 * draft -> pending_review -> active; active/draft -> suspended -> back;
 * any non-closed -> closed (terminal).
 */
export type TenantStatus = "draft" | "pending_review" | "active" | "suspended" | "closed";

export const TENANT_STATUSES: readonly TenantStatus[] = [
  "draft", "pending_review", "active", "suspended", "closed",
];

export const TENANT_TRANSITIONS: Record<TenantStatus, readonly TenantStatus[]> = {
  draft: ["pending_review", "suspended", "closed"],
  pending_review: ["active", "draft", "suspended", "closed"],
  active: ["suspended", "closed"],
  suspended: ["draft", "pending_review", "active", "closed"],
  closed: [],
};

/** One active role per account per tenant (developer-docs vol 1, ch. 3). */
export type TenantRole = "owner" | "admin" | "manager" | "member" | "viewer";

export const ROLE_RANK: Record<TenantRole, number> = {
  owner: 40,
  admin: 30,
  manager: 20,
  member: 10,
  viewer: 0,
};

export type TenantPermission =
  | "tenant:read"
  | "tenant:settings"
  | "tenant:members:read"
  | "tenant:members:manage"
  | "tenant:roles:manage"
  | "tenant:export"
  | "tenant:close";
// Deliberately no "tenant:suspend": suspension and review activation are
// platform decisions (SEC-11), never a tenant role's own power. See
// PlatformActor below.

/** Least privilege: each role holds only what its work needs. */
export const ROLE_PERMISSIONS: Record<TenantRole, readonly TenantPermission[]> = {
  owner: [
    "tenant:read", "tenant:settings", "tenant:members:read",
    "tenant:members:manage", "tenant:roles:manage", "tenant:export",
    "tenant:close",
  ],
  admin: [
    "tenant:read", "tenant:settings", "tenant:members:read",
    "tenant:members:manage", "tenant:roles:manage", "tenant:export",
  ],
  manager: ["tenant:read", "tenant:members:read"],
  member: ["tenant:read"],
  viewer: ["tenant:read"],
};

export interface TenantSettings {
  displayName: string;
  brandColor: string; // #RRGGBB
  locale: "bn" | "en";
  timezone: string; // IANA name
}

export interface Tenant {
  id: string;
  slug: string; // unique subdomain label
  kind: TenantKind;
  status: TenantStatus;
  /** Status to restore when a suspension is lifted. */
  suspendedFrom: TenantStatus | undefined;
  settings: TenantSettings;
  maxMembers: number;
  createdByAccountId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Membership {
  id: string;
  tenantId: string;
  accountId: string;
  role: TenantRole;
  createdAt: string;
  updatedAt: string;
}

/**
 * A pending invitation to join a tenant (SEC-11). Nobody becomes a
 * member by being named: the invited account itself must accept while
 * authenticated as that account. Invites expire and can be declined or
 * revoked; accepting re-validates quota, tenant status and the
 * inviter's current rank, so a stale invite grants nothing.
 */
export type TenantInviteStatus = "pending" | "accepted" | "declined" | "revoked";

/**
 * How the invite was addressed (SEC-37). "account": the inviter named
 * an account id they already knew, so the owner list may show that id.
 * "identifier": the inviter named an email/handle and must learn
 * nothing back — not whether an account exists, is verified, is
 * already a member, or what its account id is. Absent on rows written
 * before SEC-37; the service treats an absent source as "identifier"
 * (fail closed: anonymized in the owner list until it expires).
 */
export type TenantInviteSource = "account" | "identifier";

export interface TenantInvite {
  id: string;
  tenantId: string;
  /**
   * The only account that may accept this invite. For a blind
   * identifier invite (below) this is an unguessable sentinel that no
   * account can authenticate as, never a real account id.
   */
  accountId: string;
  role: TenantRole;
  invitedByAccountId: string;
  status: TenantInviteStatus;
  createdAt: string;
  expiresAt: string;
  respondedAt: string | undefined;
  source?: TenantInviteSource | undefined;
  /**
   * Identifier invites only: the normalized identifier exactly as the
   * inviter addressed it (email, or "@handle"). This is data the
   * inviter themselves supplied, so showing it back in their own
   * invite list leaks nothing about any account.
   */
  identifier?: string | undefined;
  /**
   * Identifier invites only (SEC-37): true when this row delivers
   * nothing — the identifier matched no invitable account (missing,
   * unverified, already a member, tenant at cap, or a live invite for
   * the resolved account already exists under another address). A
   * blind row exists so the owner's invite list has exactly the same
   * shape in every case; it can never be accepted or declined, never
   * appears in anyone's "my invites", and is never notified. It
   * counts toward the pending-invite quota like a real invite, so
   * quota answers stay uniform too, and the owner frees the slot by
   * revoking it (or it expires with the usual TTL).
   */
  blind?: boolean | undefined;
}

/**
 * Platform (ops) actor for review activation and suspension (SEC-11).
 * The host builds this from the authenticated session + RBAC platform
 * grants — permissions must never come from a request body or header.
 * A tenant owner/admin holds no platform permission by virtue of
 * owning a tenant, so they cannot activate or un-suspend themselves.
 */
export interface PlatformActor {
  accountId: string;
  permissions: readonly string[];
}

/** Platform permission that lists tenants platform-wide (Wave 30). */
export const PLATFORM_TENANT_READ = "platform.tenant.read";
/** Platform permission that approves a tenant under review. */
export const PLATFORM_TENANT_REVIEW = "platform.tenant.review";
/** Platform permission that suspends / reactivates a tenant. */
export const PLATFORM_TENANT_SUSPEND = "platform.tenant.suspend";

/** Resolved request context; permissions are re-derived on every switch. */
export interface TenantContext {
  tenantId: string;
  slug: string;
  accountId: string;
  role: TenantRole;
  permissions: readonly TenantPermission[];
}

export type HostResolution =
  | { kind: "system"; system: string }
  | { kind: "tenant"; tenantId: string; slug: string; status: TenantStatus };

/**
 * Platform-wide tenant list (Wave 30): cross-tenant by definition, so
 * implementations run it as a pre-context/platform read (the service
 * gates it on platform.tenant.read before calling). Newest first
 * (createdAt desc, id desc tiebreak) so the order is deterministic
 * and pages never overlap or skip rows between identical timestamps.
 * `total` counts every row matching the filters, not just the page.
 */
export interface PlatformTenantListFilter {
  status?: TenantStatus;
  kind?: TenantKind;
  limit: number;
  offset: number;
}

export interface PlatformTenantRow {
  tenant: Tenant;
  memberCount: number;
}

export interface TenantRepository {
  listTenantsForPlatform(
    filter: PlatformTenantListFilter,
  ): Promise<{ rows: PlatformTenantRow[]; total: number }>;

  insertTenant(tenant: Tenant): Promise<void>;
  updateTenant(tenant: Tenant): Promise<void>;
  findTenantById(id: string): Promise<Tenant | undefined>;
  findTenantBySlug(slug: string): Promise<Tenant | undefined>;

  insertMembership(membership: Membership): Promise<void>;
  updateMembership(membership: Membership): Promise<void>;
  deleteMembership(tenantId: string, accountId: string): Promise<void>;
  findMembership(tenantId: string, accountId: string): Promise<Membership | undefined>;
  listMemberships(tenantId: string): Promise<Membership[]>;
  listMembershipsForAccount(accountId: string): Promise<Membership[]>;

  insertInvite(invite: TenantInvite): Promise<void>;
  updateInvite(invite: TenantInvite): Promise<void>;
  findInviteById(id: string): Promise<TenantInvite | undefined>;
  listInvites(tenantId: string): Promise<TenantInvite[]>;
  /** Cross-tenant, invitee-scoped ("my invites"): only rows addressed
   * to this exact account, like listMembershipsForAccount. */
  listInvitesForAccount(accountId: string): Promise<TenantInvite[]>;
}

export interface TenantConfig {
  /** Root domain tenants live under, e.g. "example.com" -> slug.example.com. */
  rootDomain: string;
  /** Member cap when no plan resolver is injected (server-side, SEC-11). */
  defaultMaxMembers: number;
  /** Sanity ceiling no plan answer may exceed. */
  maxMembersCeiling: number;
  /** Tenants one account may own at once when no plan resolver answers. */
  maxTenantsPerAccount: number;
  /** How long a membership invite stays acceptable. */
  inviteTtlMs: number;
}

export const DEFAULT_TENANT_CONFIG: TenantConfig = {
  rootDomain: "localhost",
  defaultMaxMembers: 100,
  maxMembersCeiling: 1_000_000,
  maxTenantsPerAccount: 5,
  inviteTtlMs: 7 * 24 * 60 * 60 * 1000,
};

/**
 * Plan limits port (billing owns plans; SEC-11). When injected, the
 * member cap and the per-account tenant quota come from the owner's
 * plan — never from client input. An invalid plan answer fails closed.
 */
export interface TenantPlanLimits {
  maxMembersFor(ownerAccountId: string): Promise<number> | number;
  maxTenantsFor?(ownerAccountId: string): Promise<number> | number;
}

/**
 * Invite-created event for the host's notification wiring (Wave 27).
 * Fired AFTER the invite row is inserted (a notification must never
 * reference a phantom invite), for both invite paths. A blind
 * identifier invite (SEC-37, see TenantInvite.blind) never fires it:
 * there is no account to notify, and firing would be the oracle.
 * A fresh invite
 * supersedes any pending invite for the same account;
 * previousLiveInvite names that superseded invite when it was still
 * live (pending + unexpired), so the host can avoid notifying twice
 * for a duplicate invite while still notifying on a role change or
 * a re-invite after decline/revoke/expiry.
 */
export interface TenantInviteCreatedEvent {
  invite: TenantInvite;
  tenant: {
    id: string;
    slug: string;
    displayName: string;
    locale: "bn" | "en";
  };
  previousLiveInvite: { id: string; role: TenantRole } | null;
}

export interface TenantDeps {
  repo: TenantRepository;
  config?: Partial<TenantConfig>;
  planLimits?: TenantPlanLimits;
  /**
   * Identity existence check for invite targets. When injected, an
   * invite to a nonexistent/closed account is refused; the host wires
   * this to the identity module. Without it the invite can still only
   * be accepted by an authenticated session for that exact account id.
   */
  accountExists?: (accountId: string) => Promise<boolean> | boolean;
  /**
   * Host-only identifier resolver for invite-by-email/handle (Wave 26).
   * Returns the account id for an exact, already-normalized identifier,
   * or undefined. The result NEVER reaches the caller: the invite
   * endpoint answers one uniform shape whether the account exists,
   * is already a member, or does not exist, and (SEC-37) the owner's
   * invite list shows one anonymized entry in every case, so neither
   * can be used as an existence oracle. The host wires this to the
   * identity module, which owns normalization and which accounts are
   * invitable.
   */
  resolveInviteTarget?: (
    identifier: { kind: "email" | "handle"; value: string },
  ) => Promise<string | undefined> | string | undefined;
  /**
   * Host notification hook (Wave 27): called after an invite is
   * inserted. Throwing does NOT undo the invite — a host whose
   * notification is secondary to the invite record should catch and
   * log inside the hook rather than fail the invite request.
   */
  onInviteCreated?: (
    event: TenantInviteCreatedEvent,
  ) => Promise<void> | void;
  now?: () => Date;
  newId?: () => string;
  /** Kill switch (Wave 22); host may inject a persisted one. */
  killSwitch?: import("./kill-switch.ts").KillSwitch;
  /**
   * Persist a kill-switch flip (host wires the PG history append).
   * The route rolls the in-memory flag back if this rejects, so a
   * toggle never reports success without durability in PG mode.
   */
  onKillSwitchChange?: (
    record: import("./kill-switch.ts").KillSwitchRecord,
  ) => Promise<void> | void;
}
