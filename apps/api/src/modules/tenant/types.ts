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
  | "tenant:suspend"
  | "tenant:close";

/** Least privilege: each role holds only what its work needs. */
export const ROLE_PERMISSIONS: Record<TenantRole, readonly TenantPermission[]> = {
  owner: [
    "tenant:read", "tenant:settings", "tenant:members:read",
    "tenant:members:manage", "tenant:roles:manage", "tenant:export",
    "tenant:suspend", "tenant:close",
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

export interface TenantRepository {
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
}

export interface TenantConfig {
  /** Root domain tenants live under, e.g. "example.com" -> slug.example.com. */
  rootDomain: string;
  defaultMaxMembers: number;
}

export const DEFAULT_TENANT_CONFIG: TenantConfig = {
  rootDomain: "localhost",
  defaultMaxMembers: 100,
};

export interface TenantDeps {
  repo: TenantRepository;
  config?: Partial<TenantConfig>;
  now?: () => Date;
  newId?: () => string;
}
