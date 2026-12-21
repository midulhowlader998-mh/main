import { randomUUID } from "node:crypto";
import { TenantError } from "./errors.ts";
import { KillSwitch, type KillSwitchFlag } from "./kill-switch.ts";
import { SYSTEM_SUBDOMAINS, normalizeSlug, parseHostLabel } from "./slug.ts";
import {
  DEFAULT_TENANT_CONFIG,
  PLATFORM_TENANT_READ,
  PLATFORM_TENANT_REVIEW,
  PLATFORM_TENANT_SUSPEND,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  TENANT_KINDS,
  TENANT_STATUSES,
  TENANT_TRANSITIONS,
  type HostResolution,
  type Membership,
  type PlatformActor,
  type Tenant,
  type TenantConfig,
  type TenantContext,
  type TenantDeps,
  type TenantInvite,
  type TenantInviteSource,
  type TenantKind,
  type TenantPermission,
  type TenantRole,
  type TenantSettings,
  type TenantStatus,
} from "./types.ts";

export interface CreateTenantInput {
  slug: unknown;
  kind: unknown;
  displayName: unknown;
  locale?: unknown;
  timezone?: unknown;
  // No maxMembers: the cap comes from the owner's plan / server config
  // (SEC-11). A client-supplied value is refused, not silently honoured.
  maxMembers?: unknown;
}

/**
 * Owner-facing invite row (SEC-37). Account-addressed invites carry
 * the accountId the inviter themselves named. Identifier-addressed
 * invites NEVER carry an accountId — only the identifier the inviter
 * typed — and the row exists with this exact shape whether or not
 * any account matched, so the list cannot confirm existence,
 * verification, membership, or an account id. `identifier: null`
 * marks a pre-SEC-37 row whose addressing is unknown (anonymized
 * fail-closed until it expires; still revocable by id).
 */
export interface TenantInviteView {
  id: string;
  tenantId: string;
  source: TenantInviteSource;
  accountId?: string;
  identifier?: string | null;
  role: TenantRole;
  status: TenantInvite["status"];
  expiresAt: string;
  createdAt: string;
}

/** One pending invite addressed to the caller ("my invites", Wave 26). */
export interface MyTenantInviteView {
  id: string;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  tenantStatus: TenantStatus;
  role: TenantRole;
  status: "pending";
  expiresAt: string;
  createdAt: string;
}

/**
 * One row of the platform tenant list (Wave 30). Deliberately narrow:
 * no createdByAccountId, no member identities/emails, no settings
 * beyond the display name — ops triage needs identity, kind, status
 * and size, nothing that identifies a person.
 */
export interface PlatformTenantView {
  id: string;
  slug: string;
  name: string;
  kind: TenantKind;
  status: TenantStatus;
  memberCount: number;
  maxMembers: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformTenantList {
  tenants: PlatformTenantView[];
  total: number;
  limit: number;
  offset: number;
}

export interface TenantView {
  id: string;
  slug: string;
  kind: TenantKind;
  status: TenantStatus;
  settings: TenantSettings;
  memberCount: number;
  maxMembers: number;
  createdAt: string;
}

const ROLES: readonly TenantRole[] = ["owner", "admin", "manager", "member", "viewer"];
const BRAND_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function isValidTimezone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export class TenantService {
  private readonly repo: TenantDeps["repo"];
  private readonly config: TenantConfig;
  private readonly planLimits: TenantDeps["planLimits"];
  private readonly accountExists: TenantDeps["accountExists"];
  private readonly resolveInviteTarget: TenantDeps["resolveInviteTarget"];
  private readonly onInviteCreated: TenantDeps["onInviteCreated"];
  private readonly now: () => Date;
  private readonly newId: () => string;
  readonly killSwitch: KillSwitch;
  readonly onKillSwitchChange: TenantDeps["onKillSwitchChange"];

  constructor(deps: TenantDeps) {
    this.repo = deps.repo;
    this.config = { ...DEFAULT_TENANT_CONFIG, ...deps.config };
    for (const field of ["defaultMaxMembers", "maxMembersCeiling",
                         "maxTenantsPerAccount", "inviteTtlMs"] as const) {
      const value = this.config[field];
      if (!Number.isInteger(value) || value < 1) {
        throw new TenantError("VALIDATION_ERROR", { field: `config.${field}` });
      }
    }
    this.planLimits = deps.planLimits;
    this.accountExists = deps.accountExists;
    this.resolveInviteTarget = deps.resolveInviteTarget;
    this.onInviteCreated = deps.onInviteCreated;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
    this.killSwitch = deps.killSwitch ?? new KillSwitch({
      now: () => this.iso(this.now()),
    });
    this.onKillSwitchChange = deps.onKillSwitchChange;
  }

  /** Plan/config limit, validated; an invalid plan answer fails closed. */
  private async planLimit(
    resolve: (() => Promise<number> | number) | undefined,
    fallback: number,
    ceiling: number,
    field: string,
  ): Promise<number> {
    const value = resolve ? await resolve() : fallback;
    if (!Number.isInteger(value) || value < 1 || value > ceiling) {
      throw new TenantError("VALIDATION_ERROR", { field });
    }
    return value;
  }

  private iso(date: Date): string {
    return date.toISOString();
  }

  private async view(tenant: Tenant): Promise<TenantView> {
    const members = await this.repo.listMemberships(tenant.id);
    return {
      id: tenant.id,
      slug: tenant.slug,
      kind: tenant.kind,
      status: tenant.status,
      settings: structuredClone(tenant.settings),
      memberCount: members.length,
      maxMembers: tenant.maxMembers,
      createdAt: tenant.createdAt,
    };
  }

  /**
   * Load a tenant the actor belongs to. Non-members get TENANT_NOT_FOUND,
   * exactly like a missing tenant: existence is never leaked across the
   * isolation boundary.
   */
  private async requireMembership(
    tenantId: string,
    accountId: string,
  ): Promise<{ tenant: Tenant; membership: Membership }> {
    const tenant = await this.repo.findTenantById(tenantId);
    const membership = tenant
      ? await this.repo.findMembership(tenantId, accountId)
      : undefined;
    if (!tenant || tenant.status === "closed" || !membership) {
      throw new TenantError("TENANT_NOT_FOUND");
    }
    return { tenant, membership };
  }

  /** Mutations stop while suspended; only platform reactivation/close move it. */
  private requireNotSuspended(tenant: Tenant): void {
    if (tenant.status === "suspended") throw new TenantError("TENANT_SUSPENDED");
  }

  private requirePermission(membership: Membership, permission: TenantPermission): void {
    if (!ROLE_PERMISSIONS[membership.role].includes(permission)) {
      throw new TenantError("PERMISSION_DENIED", { permission });
    }
  }

  /**
   * Membership lookup for host wiring (e.g. RBAC sync / assignment
   * target checks). Returns null for non-members and unknown tenants
   * alike — existence is not leaked through this either.
   */
  async membershipRole(tenantId: string, accountId: string): Promise<TenantRole | null> {
    if (!tenantId || !accountId) return null;
    const tenant = await this.repo.findTenantById(tenantId);
    if (!tenant || tenant.status === "closed") return null;
    const membership = await this.repo.findMembership(tenantId, accountId);
    return membership?.role ?? null;
  }

  async checkSlugAvailable(rawSlug: unknown): Promise<{ slug: string; available: boolean }> {
    const slug = normalizeSlug(rawSlug); // throws NAME_RESERVED
    const existing = await this.repo.findTenantBySlug(slug);
    return { slug, available: existing === undefined };
  }

  /** Creates a draft tenant; the creator becomes its owner. */
  async createTenant(ownerAccountId: string, input: CreateTenantInput): Promise<TenantView> {
    this.killSwitch.assertEnabled("creation");
    if (typeof ownerAccountId !== "string" || ownerAccountId.trim().length === 0) {
      throw new TenantError("VALIDATION_ERROR", { field: "accountId" });
    }
    const slug = normalizeSlug(input.slug);
    if (typeof input.kind !== "string" || !TENANT_KINDS.includes(input.kind as TenantKind)) {
      throw new TenantError("VALIDATION_ERROR", { field: "kind" });
    }
    if (
      typeof input.displayName !== "string" ||
      input.displayName.trim().length === 0 ||
      input.displayName.length > 120
    ) {
      throw new TenantError("VALIDATION_ERROR", { field: "displayName" });
    }
    const locale = input.locale === "en" ? "en" : "bn";
    const timezone =
      typeof input.timezone === "string" && input.timezone.length > 0
        ? input.timezone
        : "Asia/Dhaka";
    if (!isValidTimezone(timezone)) {
      throw new TenantError("SETTINGS_INVALID", { field: "timezone" });
    }
    if (input.maxMembers !== undefined) {
      // The cap is a plan property (SEC-11); accepting a client value
      // here was a self-declared quota. Refuse loudly instead of
      // silently ignoring a value the caller believes took effect.
      throw new TenantError("VALIDATION_ERROR", { field: "maxMembers" });
    }
    const maxMembers = await this.planLimit(
      this.planLimits ? () => this.planLimits!.maxMembersFor(ownerAccountId) : undefined,
      this.config.defaultMaxMembers,
      this.config.maxMembersCeiling,
      "plan.maxMembers",
    );
    // Creation quota (SEC-11): one account cannot squat slugs without
    // bound. Counts tenants the account currently owns (non-closed).
    const maxTenants = await this.planLimit(
      this.planLimits?.maxTenantsFor
        ? () => this.planLimits!.maxTenantsFor!(ownerAccountId) : undefined,
      this.config.maxTenantsPerAccount,
      this.config.maxMembersCeiling,
      "plan.maxTenants",
    );
    const owned = await this.repo.listMembershipsForAccount(ownerAccountId);
    let ownedCount = 0;
    for (const membership of owned) {
      if (membership.role !== "owner") continue;
      const existing = await this.repo.findTenantById(membership.tenantId);
      if (existing && existing.status !== "closed") ownedCount++;
    }
    if (ownedCount >= maxTenants) {
      throw new TenantError("QUOTA_EXCEEDED", {
        tenantCount: ownedCount,
        maxTenants,
      });
    }
    if (await this.repo.findTenantBySlug(slug)) {
      throw new TenantError("SUBDOMAIN_TAKEN", { slug });
    }

    const now = this.now();
    const tenant: Tenant = {
      id: this.newId(),
      slug,
      kind: input.kind as TenantKind,
      status: "draft", // public site stays draft until review (vol 1, ch. 7)
      suspendedFrom: undefined,
      settings: {
        displayName: input.displayName.trim(),
        brandColor: "#14532d",
        locale,
        timezone,
      },
      maxMembers,
      createdByAccountId: ownerAccountId,
      createdAt: this.iso(now),
      updatedAt: this.iso(now),
    };
    await this.repo.insertTenant(tenant);
    await this.repo.insertMembership({
      id: this.newId(),
      tenantId: tenant.id,
      accountId: ownerAccountId,
      role: "owner",
      createdAt: this.iso(now),
      updatedAt: this.iso(now),
    });
    return this.view(tenant);
  }

  async getTenant(tenantId: string, accountId: string): Promise<TenantView> {
    const { tenant } = await this.requireMembership(tenantId, accountId);
    return this.view(tenant);
  }

  async listMyTenants(accountId: string): Promise<Array<TenantView & { role: TenantRole }>> {
    const memberships = await this.repo.listMembershipsForAccount(accountId);
    const result: Array<TenantView & { role: TenantRole }> = [];
    for (const membership of memberships) {
      const tenant = await this.repo.findTenantById(membership.tenantId);
      if (tenant && tenant.status !== "closed") {
        result.push({ ...(await this.view(tenant)), role: membership.role });
      }
    }
    return result;
  }

  /**
   * Platform-wide tenant list (Wave 30) — the read side of
   * platform.tenant.read, which existed in the RBAC catalog with no
   * route behind it. Permission is checked before anything is
   * loaded or validated, exactly like platformTransition: a tenant
   * member/owner holds no platform power by membership, and a
   * non-platform caller cannot probe counts or filter validity.
   * Closed tenants are included (this is the operator's full view;
   * status=closed narrows to them) unlike listMyTenants. Reads stay
   * available while the kill switch is off, like every other tenant
   * read (kill-switch.ts): freezing mutations must not blind ops.
   * No audit entry: the audit chain is per-tenant and this module
   * records none for platform reads/writes (activate/suspend
   * included) — inventing one here would be a fake trail.
   */
  async listTenantsForPlatform(
    actor: PlatformActor,
    query: { status?: unknown; kind?: unknown; limit?: unknown; offset?: unknown } = {},
  ): Promise<PlatformTenantList> {
    if (
      !actor || typeof actor.accountId !== "string" ||
      actor.accountId.trim().length === 0 ||
      !Array.isArray(actor.permissions) ||
      !actor.permissions.includes(PLATFORM_TENANT_READ)
    ) {
      throw new TenantError("PERMISSION_DENIED", { permission: PLATFORM_TENANT_READ });
    }
    const status = this.platformListEnum(query.status, TENANT_STATUSES, "status");
    const kind = this.platformListEnum(query.kind, TENANT_KINDS, "kind");
    const limit = this.platformListInt(query.limit, 50, 1, 200, "limit");
    const offset = this.platformListInt(query.offset, 0, 0, Number.MAX_SAFE_INTEGER, "offset");
    const { rows, total } = await this.repo.listTenantsForPlatform({
      status, kind, limit, offset,
    });
    return {
      tenants: rows.map(({ tenant, memberCount }) => ({
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.settings.displayName,
        kind: tenant.kind,
        status: tenant.status,
        memberCount,
        maxMembers: tenant.maxMembers,
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
      })),
      total,
      limit,
      offset,
    };
  }

  /** Optional enum filter: absent/empty = unfiltered, unknown = 400. */
  private platformListEnum<T extends string>(
    raw: unknown, allowed: readonly T[], field: string,
  ): T | undefined {
    if (raw === undefined || raw === null || raw === "") return undefined;
    if (typeof raw !== "string" || !allowed.includes(raw as T)) {
      throw new TenantError("VALIDATION_ERROR", { field });
    }
    return raw as T;
  }

  /** Pagination int from a query string or number; strict, no coercion games. */
  private platformListInt(
    raw: unknown, fallback: number, min: number, max: number, field: string,
  ): number {
    if (raw === undefined || raw === null || raw === "") return fallback;
    const value = typeof raw === "string" && /^-?\d+$/.test(raw.trim())
      ? Number(raw.trim())
      : raw;
    if (typeof value !== "number" || !Number.isInteger(value) ||
        value < min || value > max) {
      throw new TenantError("VALIDATION_ERROR", { field });
    }
    return value;
  }

  private async transition(
    tenantId: string,
    accountId: string,
    to: TenantStatus,
    permission: TenantPermission,
  ): Promise<TenantView> {
    const { tenant, membership } = await this.requireMembership(tenantId, accountId);
    this.requirePermission(membership, permission);
    if (to !== "closed") this.requireNotSuspended(tenant);
    if (!TENANT_TRANSITIONS[tenant.status].includes(to)) {
      throw new TenantError("INVALID_TRANSITION", { from: tenant.status, to });
    }
    if (to === "suspended") tenant.suspendedFrom = tenant.status;
    if (tenant.status === "suspended" && to !== "closed") tenant.suspendedFrom = undefined;
    tenant.status = to;
    tenant.updatedAt = this.iso(this.now());
    await this.repo.updateTenant(tenant);
    return this.view(tenant);
  }

  submitForReview(tenantId: string, accountId: string): Promise<TenantView> {
    this.killSwitch.assertEnabled("module");
    return this.transition(tenantId, accountId, "pending_review", "tenant:settings");
  }

  /**
   * Platform-only transition (SEC-11). The permission is checked
   * before the tenant is loaded, so a non-platform caller cannot even
   * probe existence; tenant membership confers no platform power, so
   * an owner/admin can neither activate nor un-suspend their tenant.
   */
  private async platformTransition(
    tenantId: string,
    actor: PlatformActor,
    to: TenantStatus | "restore",
    permission: string,
  ): Promise<TenantView> {
    if (
      !actor || typeof actor.accountId !== "string" ||
      actor.accountId.trim().length === 0 ||
      !Array.isArray(actor.permissions) ||
      !actor.permissions.includes(permission)
    ) {
      throw new TenantError("PERMISSION_DENIED", { permission });
    }
    const tenant = await this.repo.findTenantById(tenantId);
    if (!tenant || tenant.status === "closed") {
      throw new TenantError("TENANT_NOT_FOUND");
    }
    const target = to === "restore" ? (tenant.suspendedFrom ?? "draft") : to;
    if (!TENANT_TRANSITIONS[tenant.status].includes(target)) {
      throw new TenantError("INVALID_TRANSITION", { from: tenant.status, to: target });
    }
    if (target === "suspended") tenant.suspendedFrom = tenant.status;
    if (tenant.status === "suspended" && target !== "closed") {
      tenant.suspendedFrom = undefined;
    }
    tenant.status = target;
    tenant.updatedAt = this.iso(this.now());
    await this.repo.updateTenant(tenant);
    return this.view(tenant);
  }

  /** Review approval is a platform decision, never the tenant's own. */
  activate(tenantId: string, actor: PlatformActor): Promise<TenantView> {
    this.killSwitch.assertEnabled("module");
    return this.platformTransition(tenantId, actor, "active", PLATFORM_TENANT_REVIEW);
  }

  /** Suspension preserves all data and memberships; nothing is deleted. */
  suspend(tenantId: string, actor: PlatformActor): Promise<TenantView> {
    this.killSwitch.assertEnabled("module");
    return this.platformTransition(tenantId, actor, "suspended", PLATFORM_TENANT_SUSPEND);
  }

  /** Only platform ops lifts a suspension — not the suspended owner. */
  reactivate(tenantId: string, actor: PlatformActor): Promise<TenantView> {
    this.killSwitch.assertEnabled("module");
    return this.platformTransition(tenantId, actor, "restore", PLATFORM_TENANT_SUSPEND);
  }

  close(tenantId: string, accountId: string): Promise<TenantView> {
    this.killSwitch.assertEnabled("module");
    return this.transition(tenantId, accountId, "closed", "tenant:close");
  }

  async updateSettings(
    tenantId: string,
    accountId: string,
    patch: Partial<Record<keyof TenantSettings, unknown>>,
  ): Promise<TenantView> {
    this.killSwitch.assertEnabled("module");
    const { tenant, membership } = await this.requireMembership(tenantId, accountId);
    this.requirePermission(membership, "tenant:settings");
    this.requireNotSuspended(tenant);
    const settings = { ...tenant.settings };
    if (patch.displayName !== undefined) {
      if (
        typeof patch.displayName !== "string" ||
        patch.displayName.trim().length === 0 ||
        patch.displayName.length > 120
      ) {
        throw new TenantError("SETTINGS_INVALID", { field: "displayName" });
      }
      settings.displayName = patch.displayName.trim();
    }
    if (patch.brandColor !== undefined) {
      if (typeof patch.brandColor !== "string" || !BRAND_COLOR_PATTERN.test(patch.brandColor)) {
        throw new TenantError("SETTINGS_INVALID", { field: "brandColor" });
      }
      settings.brandColor = patch.brandColor.toLowerCase();
    }
    if (patch.locale !== undefined) {
      if (patch.locale !== "bn" && patch.locale !== "en") {
        throw new TenantError("SETTINGS_INVALID", { field: "locale" });
      }
      settings.locale = patch.locale;
    }
    if (patch.timezone !== undefined) {
      if (typeof patch.timezone !== "string" || !isValidTimezone(patch.timezone)) {
        throw new TenantError("SETTINGS_INVALID", { field: "timezone" });
      }
      settings.timezone = patch.timezone;
    }
    tenant.settings = settings;
    tenant.updatedAt = this.iso(this.now());
    await this.repo.updateTenant(tenant);
    return this.view(tenant);
  }

  async listMembers(
    tenantId: string,
    accountId: string,
  ): Promise<Array<{ accountId: string; role: TenantRole; joinedAt: string }>> {
    const { membership } = await this.requireMembership(tenantId, accountId);
    this.requirePermission(membership, "tenant:members:read");
    const members = await this.repo.listMemberships(tenantId);
    return members.map((m) => ({
      accountId: m.accountId,
      role: m.role,
      joinedAt: m.createdAt,
    }));
  }

  private assertRole(raw: unknown): TenantRole {
    if (typeof raw !== "string" || !ROLES.includes(raw as TenantRole)) {
      throw new TenantError("VALIDATION_ERROR", { field: "role" });
    }
    return raw as TenantRole;
  }

  /**
   * Sentinel account id for blind identifier invites (SEC-37). The
   * prefix can never be an identity account id the host resolves, the
   * suffix is unguessable, and accept/decline/my-invites refuse blind
   * rows explicitly as well — a blind row delivers nothing to anyone.
   */
  private static readonly BLIND_ACCOUNT_PREFIX = "blind-invite:";

  private isBlind(invite: TenantInvite): boolean {
    return invite.blind === true ||
      invite.accountId.startsWith(TenantService.BLIND_ACCOUNT_PREFIX);
  }

  private blindAccountId(): string {
    return `${TenantService.BLIND_ACCOUNT_PREFIX}${randomUUID()}`;
  }

  private inviteView(invite: TenantInvite): TenantInviteView {
    if (invite.source === "account") {
      return {
        id: invite.id,
        tenantId: invite.tenantId,
        source: "account",
        accountId: invite.accountId,
        role: invite.role,
        status: invite.status,
        expiresAt: invite.expiresAt,
        createdAt: invite.createdAt,
      };
    }
    // Identifier-addressed (or pre-SEC-37 unknown addressing): the
    // account id is withheld even when a real account matched. The
    // blind flag is withheld too — it IS the existence answer.
    return {
      id: invite.id,
      tenantId: invite.tenantId,
      source: "identifier",
      identifier: invite.identifier ?? null,
      role: invite.role,
      status: invite.status,
      expiresAt: invite.expiresAt,
      createdAt: invite.createdAt,
    };
  }

  /**
   * Invite an account to join (SEC-11). This creates NO membership:
   * the invited account must accept for itself (acceptInvite), so
   * nobody is added to a tenant without their own consent. A fresh
   * invite supersedes any pending invite for the same account.
   */
  async inviteMember(
    tenantId: string,
    actorAccountId: string,
    targetAccountId: string,
    roleRaw: unknown,
  ): Promise<TenantInviteView> {
    this.killSwitch.assertEnabled("membership");
    if (typeof targetAccountId !== "string" || targetAccountId.trim().length === 0 ||
        targetAccountId.startsWith(TenantService.BLIND_ACCOUNT_PREFIX)) {
      throw new TenantError("VALIDATION_ERROR", { field: "accountId" });
    }
    const { tenant, membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    this.requirePermission(actor, "tenant:members:manage");
    this.requireNotSuspended(tenant);
    const role = this.assertRole(roleRaw);
    if (ROLE_RANK[role] > ROLE_RANK[actor.role]) {
      throw new TenantError("ESCALATION_BLOCKED", { role });
    }
    if (await this.repo.findMembership(tenantId, targetAccountId)) {
      throw new TenantError("MEMBER_DUPLICATE", { accountId: targetAccountId });
    }
    if (this.accountExists && !(await this.accountExists(targetAccountId))) {
      throw new TenantError("MEMBER_NOT_FOUND", { accountId: targetAccountId });
    }
    const members = await this.repo.listMemberships(tenantId);
    const invites = await this.repo.listInvites(tenantId);
    const now = this.now();
    // Quota counts every live pending row that will still be pending
    // after this invite. A superseded account-addressed row is
    // revoked below, so it frees its slot; a superseded
    // identifier-addressed row is NOT revoked (SEC-37: its anonymized
    // entry must stay in the owner's list, or inviting a known
    // account id would reveal that the identifier belonged to it) —
    // it converts to a blind row and keeps its slot, exactly like
    // the blind row a nonexistent identifier leaves behind.
    const livePending = invites.filter(
      (i) => i.status === "pending" && new Date(i.expiresAt) > now &&
        !(i.accountId === targetAccountId && i.source === "account"),
    );
    if (members.length + livePending.length >= tenant.maxMembers) {
      throw new TenantError("QUOTA_EXCEEDED", {
        memberCount: members.length,
        maxMembers: tenant.maxMembers,
      });
    }
    // The live pending invite this one supersedes, if any (Wave 27):
    // reported to the host hook so a duplicate invite does not
    // notify twice. Expired pendings do not count as live.
    const previousLive = invites.find(
      (i) => i.accountId === targetAccountId && i.status === "pending" &&
        new Date(i.expiresAt) > now);
    for (const stale of invites) {
      if (stale.accountId === targetAccountId && stale.status === "pending") {
        if (stale.source === "account") {
          stale.status = "revoked";
          stale.respondedAt = this.iso(now);
        } else {
          // Identifier-addressed (or pre-SEC-37): detach it from the
          // account and leave the anonymized entry standing as a
          // blind row with its original label/role/expiry. The
          // invitee's live invite is now the account-addressed one
          // inserted below; the owner list gains that entry and
          // loses nothing — identical to the ghost-identifier case.
          stale.accountId = this.blindAccountId();
          stale.source = "identifier";
          stale.blind = true;
          stale.status = "pending";
          stale.respondedAt = undefined;
        }
        await this.repo.updateInvite(stale);
      }
    }
    const invite: TenantInvite = {
      id: this.newId(),
      tenantId,
      accountId: targetAccountId,
      role,
      invitedByAccountId: actorAccountId,
      status: "pending",
      createdAt: this.iso(now),
      expiresAt: this.iso(new Date(now.getTime() + this.config.inviteTtlMs)),
      respondedAt: undefined,
      source: "account",
      identifier: undefined,
      blind: false,
    };
    await this.repo.insertInvite(invite);
    // Wave 27: notify after the invite exists, never before. The
    // hook is the host's in-app notification wiring; see
    // TenantDeps.onInviteCreated for the failure contract.
    await this.onInviteCreated?.({
      invite: structuredClone(invite),
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        displayName: tenant.settings.displayName,
        locale: tenant.settings.locale,
      },
      previousLiveInvite: previousLive
        ? { id: previousLive.id, role: previousLive.role }
        : null,
    });
    return this.inviteView(invite);
  }

  /**
   * Pending invites, for members who manage membership. Identifier-
   * addressed rows are anonymized (SEC-37, see TenantInviteView):
   * one entry per identifier the inviter addressed, revocable by id,
   * with no account id and no hint whether anyone matched.
   */
  async listInvites(tenantId: string, accountId: string): Promise<TenantInviteView[]> {
    const { membership } = await this.requireMembership(tenantId, accountId);
    this.requirePermission(membership, "tenant:members:manage");
    const now = this.now();
    return (await this.repo.listInvites(tenantId))
      .filter((i) => i.status === "pending" && new Date(i.expiresAt) > now)
      .map((i) => this.inviteView(i));
  }

  /**
   * Pending invites addressed to the caller, across all tenants
   * (Wave 26). Bound to the authenticated account id only — there is
   * no parameter that could name someone else, so another account's
   * invites are unreachable, and invite ids never need to be handed
   * around out of band. Expired, accepted, declined and revoked
   * invites are excluded; invites from closed tenants are excluded
   * (accept would refuse them anyway). Suspended tenants stay listed
   * with their status, so the client can explain why accept waits.
   */
  async listMyInvites(accountId: string): Promise<MyTenantInviteView[]> {
    if (typeof accountId !== "string" || accountId.trim().length === 0) {
      throw new TenantError("TENANT_ACCESS_DENIED");
    }
    const now = this.now();
    const mine = (await this.repo.listInvitesForAccount(accountId))
      .filter((i) => i.accountId === accountId && !this.isBlind(i) &&
        i.status === "pending" && new Date(i.expiresAt) > now)
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) ||
        a.id.localeCompare(b.id))
      .slice(0, 100);
    const result: MyTenantInviteView[] = [];
    for (const invite of mine) {
      const tenant = await this.repo.findTenantById(invite.tenantId);
      if (!tenant || tenant.status === "closed") continue;
      result.push({
        id: invite.id,
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        tenantName: tenant.settings.displayName,
        tenantStatus: tenant.status,
        role: invite.role,
        status: "pending",
        expiresAt: invite.expiresAt,
        createdAt: invite.createdAt,
      });
    }
    return result;
  }

  /**
   * Invite by exact email or handle (Wave 26) — the lookup IS the
   * invite. There is deliberately no "does this account exist?"
   * answer: the response is the same { inviteSent: true } whether
   * the identifier matches an account, matches an existing member,
   * matches nobody, or the tenant is at its member cap, and no
   * account id, handle or invite id is ever returned. Only
   * actor-side failures surface (not a member, no manage permission,
   * role above the actor's rank, suspended tenant, malformed
   * identifier shape, membership kill switch) because none of those
   * depend on whether the target exists. Probing is additionally
   * bounded by the server rate-limit bucket for this route.
   * Without a host resolver this fails closed as unavailable rather
   * than pretending an invite was sent.
   *
   * SEC-37: the uniform answer was not enough — the owner's invite
   * list used to show the real invite (with account id) for a
   * verified target and nothing for a ghost, which is the same
   * oracle one request later. So every actor-valid attempt now
   * leaves exactly one identifier-addressed row, shown anonymized
   * (identifier as typed, role, expiry; never an account id):
   *   - deliverable (verified, not a member, quota allows, no other
   *     live invite for that account): the row IS the real invite;
   *     the invitee finds it in "my invites" and is notified.
   *   - otherwise (missing / unverified / already a member / at cap
   *     / account closed since resolution / a live invite for the
   *     resolved account already exists under another address): the
   *     row is blind — sentinel account id, delivers nothing, never
   *     notified, never acceptable.
   * Both count one pending-quota slot and expire on the same TTL,
   * and the owner manages either the same way: revoke by the row id
   * in their list. Re-inviting the same identifier replaces its row
   * (role/expiry refresh, duplicate-notification guard preserved).
   * A blind row never becomes deliverable later (member removed,
   * cap freed, account verified): the owner re-invites, which is
   * also what a ghost identifier requires — no observable difference.
   * Honest limit: response TIMING still differs (resolution,
   * membership/quota checks and the notification hook run only on
   * the deliverable path); this closes the deterministic list
   * oracle, not a statistical timing channel. The route rate limit
   * bounds probing speed either way.
   */
  async inviteByIdentifier(
    tenantId: string,
    actorAccountId: string,
    identifierRaw: unknown,
    roleRaw: unknown,
  ): Promise<{ inviteSent: true }> {
    this.killSwitch.assertEnabled("membership");
    if (typeof identifierRaw !== "string") {
      throw new TenantError("VALIDATION_ERROR", { field: "identifier" });
    }
    const trimmed = identifierRaw.trim().toLowerCase();
    const value = trimmed.startsWith("@") && !trimmed.includes("@", 1)
      ? trimmed.slice(1) : trimmed;
    if (value.length === 0 || value.length > 254 || /[\s\u0000-\u001f\u007f]/.test(value)) {
      throw new TenantError("VALIDATION_ERROR", { field: "identifier" });
    }
    const kind = value.includes("@") ? "email" as const : "handle" as const;
    // Actor-side checks first, identical for every target: a caller
    // who may not manage members learns nothing about the identifier.
    const { tenant, membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    this.requirePermission(actor, "tenant:members:manage");
    this.requireNotSuspended(tenant);
    const role = this.assertRole(roleRaw);
    if (ROLE_RANK[role] > ROLE_RANK[actor.role]) {
      throw new TenantError("ESCALATION_BLOCKED", { role });
    }
    if (!this.resolveInviteTarget) {
      throw new TenantError("MODULE_DISABLED", { reason: "invite-lookup-unavailable" });
    }
    const targetAccountId = await this.resolveInviteTarget({ kind, value });
    // The label is the inviter's own input, normalized the same way
    // resolution saw it; showing it back leaks nothing (SEC-37).
    const label = kind === "email" ? value : `@${value}`;
    const now = this.now();
    const invites = await this.repo.listInvites(tenantId);
    // This identifier's previous row, if any: replaced below in
    // every case, so re-inviting refreshes one entry, never stacks.
    const sameLabel = invites.filter(
      (i) => i.source !== "account" && i.identifier === label &&
        i.status === "pending");
    const previousLive = sameLabel.find(
      (i) => !this.isBlind(i) && new Date(i.expiresAt) > now);
    // Deliverable only when a real invite may be created. Every
    // target-dependent "no" folds into the blind row instead of an
    // error or a missing list entry.
    let deliverable = false;
    if (targetAccountId &&
        !targetAccountId.startsWith(TenantService.BLIND_ACCOUNT_PREFIX)) {
      const isMember = await this.repo.findMembership(tenantId, targetAccountId);
      const exists = !this.accountExists ||
        await this.accountExists(targetAccountId);
      // A live invite for this account under another address (email
      // vs handle, or account-addressed) already stands: replacing
      // or mutating it would collapse two list entries into one and
      // reveal the addresses belong to the same account. The new
      // row is blind instead; the standing invite keeps its role.
      const otherLive = invites.some(
        (i) => i.accountId === targetAccountId && i.status === "pending" &&
          new Date(i.expiresAt) > now && !sameLabel.includes(i));
      const members = await this.repo.listMemberships(tenantId);
      const livePending = invites.filter(
        (i) => i.status === "pending" && new Date(i.expiresAt) > now &&
          !sameLabel.includes(i));
      deliverable = !isMember && exists && !otherLive &&
        members.length + livePending.length < tenant.maxMembers;
    }
    for (const stale of sameLabel) {
      stale.status = "revoked";
      stale.respondedAt = this.iso(now);
      await this.repo.updateInvite(stale);
    }
    if (deliverable && targetAccountId) {
      // Expired pendings for the account (invisible in every list)
      // must clear the one-pending index before the insert.
      for (const stale of invites) {
        if (stale.accountId === targetAccountId &&
            stale.status === "pending" && !sameLabel.includes(stale)) {
          stale.status = "revoked";
          stale.respondedAt = this.iso(now);
          await this.repo.updateInvite(stale);
        }
      }
    }
    const invite: TenantInvite = {
      id: this.newId(),
      tenantId,
      accountId: deliverable && targetAccountId
        ? targetAccountId : this.blindAccountId(),
      role,
      invitedByAccountId: actorAccountId,
      status: "pending",
      createdAt: this.iso(now),
      expiresAt: this.iso(new Date(now.getTime() + this.config.inviteTtlMs)),
      respondedAt: undefined,
      source: "identifier",
      identifier: label,
      blind: !deliverable,
    };
    await this.repo.insertInvite(invite);
    if (deliverable) {
      // Notify after the invite exists, never before (Wave 27);
      // blind rows never notify — nobody exists to notify, and the
      // hook firing would be observable only through its absence.
      await this.onInviteCreated?.({
        invite: structuredClone(invite),
        tenant: {
          id: tenant.id,
          slug: tenant.slug,
          displayName: tenant.settings.displayName,
          locale: tenant.settings.locale,
        },
        previousLiveInvite: previousLive
          ? { id: previousLive.id, role: previousLive.role }
          : null,
      });
    }
    return { inviteSent: true };
  }

  /**
   * Accept an invite. Only the invited account, authenticated as
   * itself, can do this; anyone else sees INVITE_NOT_FOUND. Quota,
   * tenant status and the inviter's current standing are re-checked
   * at accept time, so a stale invite cannot smuggle in a role the
   * inviter no longer holds the rank to grant.
   */
  async acceptInvite(
    inviteId: string,
    accountId: string,
  ): Promise<{ accountId: string; role: TenantRole; tenantId: string }> {
    const invite = await this.repo.findInviteById(inviteId);
    if (!invite || this.isBlind(invite) || invite.accountId !== accountId) {
    this.killSwitch.assertEnabled("membership");
      throw new TenantError("INVITE_NOT_FOUND");
    }
    const now = this.now();
    if (invite.status !== "pending" || new Date(invite.expiresAt) <= now) {
      throw new TenantError("INVITE_INVALID");
    }
    const tenant = await this.repo.findTenantById(invite.tenantId);
    if (!tenant || tenant.status === "closed") throw new TenantError("INVITE_INVALID");
    this.requireNotSuspended(tenant);
    if (await this.repo.findMembership(invite.tenantId, accountId)) {
      throw new TenantError("MEMBER_DUPLICATE", { accountId });
    }
    const inviter = await this.repo.findMembership(
      invite.tenantId, invite.invitedByAccountId);
    if (
      !inviter ||
      !ROLE_PERMISSIONS[inviter.role].includes("tenant:members:manage") ||
      ROLE_RANK[invite.role] > ROLE_RANK[inviter.role]
    ) {
      throw new TenantError("INVITE_INVALID");
    }
    const members = await this.repo.listMemberships(invite.tenantId);
    if (members.length >= tenant.maxMembers) {
      throw new TenantError("QUOTA_EXCEEDED", {
        memberCount: members.length,
        maxMembers: tenant.maxMembers,
      });
    }
    await this.repo.insertMembership({
      id: this.newId(),
      tenantId: invite.tenantId,
      accountId,
      role: invite.role,
      createdAt: this.iso(now),
      updatedAt: this.iso(now),
    });
    invite.status = "accepted";
    invite.respondedAt = this.iso(now);
    await this.repo.updateInvite(invite);
    return { accountId, role: invite.role, tenantId: invite.tenantId };
  }

  /**
   * Decline an invite addressed to you. An identifier-addressed
   * invite converts to a blind row instead of "declined" (SEC-37):
   * if the owner's anonymized entry vanished on decline, its
   * disappearance would prove the account exists. The entry stands
   * until expiry or owner revoke, exactly like a ghost identifier's;
   * it is detached from the declining account, so it leaves their
   * "my invites" and can never be accepted. Re-inviting the same
   * identifier replaces it with a fresh deliverable invite.
   */
  async declineInvite(inviteId: string, accountId: string): Promise<{ declined: true }> {
    const invite = await this.repo.findInviteById(inviteId);
    if (!invite || this.isBlind(invite) || invite.accountId !== accountId) {
    this.killSwitch.assertEnabled("membership");
      throw new TenantError("INVITE_NOT_FOUND");
    }
    if (invite.status !== "pending") throw new TenantError("INVITE_INVALID");
    if (invite.source === "account") {
      invite.status = "declined";
      invite.respondedAt = this.iso(this.now());
    } else {
      invite.accountId = this.blindAccountId();
      invite.source = "identifier";
      invite.blind = true;
      invite.status = "pending";
      invite.respondedAt = undefined;
    }
    await this.repo.updateInvite(invite);
    return { declined: true };
  }

  /** Revoke a pending invite (membership managers only). */
  async revokeInvite(
    tenantId: string,
    actorAccountId: string,
    inviteId: string,
  ): Promise<{ revoked: true }> {
    const { membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    this.requirePermission(actor, "tenant:members:manage");
    const invite = await this.repo.findInviteById(inviteId);
    if (!invite || invite.tenantId !== tenantId) {
    this.killSwitch.assertEnabled("membership");
      throw new TenantError("INVITE_NOT_FOUND");
    }
    if (invite.status !== "pending") throw new TenantError("INVITE_INVALID");
    invite.status = "revoked";
    invite.respondedAt = this.iso(this.now());
    await this.repo.updateInvite(invite);
    return { revoked: true };
  }

  async changeRole(
    tenantId: string,
    actorAccountId: string,
    targetAccountId: string,
    roleRaw: unknown,
  ): Promise<{ accountId: string; role: TenantRole }> {
    const { tenant, membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    this.requirePermission(actor, "tenant:roles:manage");
    this.requireNotSuspended(tenant);
    const role = this.assertRole(roleRaw);
    // Nobody raises their own access, and nobody grants above their own rank.
    if (actorAccountId === targetAccountId) {
    this.killSwitch.assertEnabled("membership");
      throw new TenantError("ESCALATION_BLOCKED", { reason: "self" });
    }
    if (ROLE_RANK[role] > ROLE_RANK[actor.role]) {
      throw new TenantError("ESCALATION_BLOCKED", { role });
    }
    const target = await this.repo.findMembership(tenantId, targetAccountId);
    if (!target) throw new TenantError("MEMBER_NOT_FOUND");
    if (ROLE_RANK[target.role] > ROLE_RANK[actor.role]) {
      throw new TenantError("ESCALATION_BLOCKED", { reason: "target-rank" });
    }
    if (target.role === "owner" && role !== "owner") {
      const members = await this.repo.listMemberships(tenantId);
      if (members.filter((m) => m.role === "owner").length <= 1) {
        throw new TenantError("LAST_OWNER");
      }
    }
    target.role = role;
    target.updatedAt = this.iso(this.now());
    await this.repo.updateMembership(target);
    return { accountId: targetAccountId, role };
  }

  async removeMember(
    tenantId: string,
    actorAccountId: string,
    targetAccountId: string,
  ): Promise<{ removed: true }> {
    const { tenant, membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    const isSelf = actorAccountId === targetAccountId;
    if (!isSelf) {
    this.killSwitch.assertEnabled("membership");
      this.requirePermission(actor, "tenant:members:manage");
      this.requireNotSuspended(tenant);
    }
    const target = await this.repo.findMembership(tenantId, targetAccountId);
    if (!target) throw new TenantError("MEMBER_NOT_FOUND");
    if (!isSelf && ROLE_RANK[target.role] > ROLE_RANK[actor.role]) {
      throw new TenantError("ESCALATION_BLOCKED", { reason: "target-rank" });
    }
    if (target.role === "owner") {
      const members = await this.repo.listMemberships(tenantId);
      if (members.filter((m) => m.role === "owner").length <= 1) {
        throw new TenantError("LAST_OWNER");
      }
    }
    await this.repo.deleteMembership(tenantId, targetAccountId);
    return { removed: true };
  }

  /**
   * Enter a tenant context. Membership and status are revalidated on
   * every switch; a revoked membership or suspended tenant is denied
   * even if the caller held the context before.
   */
  async switchContext(accountId: string, tenantId: string): Promise<TenantContext> {
    const tenant = await this.repo.findTenantById(tenantId);
    const membership = tenant
      ? await this.repo.findMembership(tenantId, accountId)
      : undefined;
    if (!tenant || !membership) throw new TenantError("CONTEXT_MISMATCH");
    if (tenant.status === "suspended") throw new TenantError("TENANT_SUSPENDED");
    if (tenant.status === "closed") throw new TenantError("CONTEXT_MISMATCH");
    return {
      tenantId: tenant.id,
      slug: tenant.slug,
      accountId,
      role: membership.role,
      permissions: ROLE_PERMISSIONS[membership.role],
    };
  }

  /** Guard used by other modules before touching tenant-scoped data. */
  assertContextPermission(context: TenantContext, permission: TenantPermission): void {
    if (!context.permissions.includes(permission)) {
      throw new TenantError("PERMISSION_DENIED", { permission });
    }
  }

  /**
   * Resolve a Host header. Unknown or foreign hosts get HOST_NOT_FOUND
   * and no tenant data; reserved labels route to system panels.
   */
  async resolveHost(hostRaw: unknown): Promise<HostResolution> {
    const label = parseHostLabel(hostRaw, this.config.rootDomain);
    if (label === undefined) throw new TenantError("HOST_NOT_FOUND");
    if (SYSTEM_SUBDOMAINS.has(label)) return { kind: "system", system: label };
    const tenant = await this.repo.findTenantBySlug(label);
    if (!tenant || tenant.status === "closed") throw new TenantError("HOST_NOT_FOUND");
    return { kind: "tenant", tenantId: tenant.id, slug: tenant.slug, status: tenant.status };
  }

  /**
   * Export contains only this tenant's own data, stamped with the moment
   * it was taken. No other tenant and no account secrets ever appear.
   */
  async exportTenant(tenantId: string, accountId: string): Promise<Record<string, unknown>> {
    const { tenant, membership } = await this.requireMembership(tenantId, accountId);
    this.requirePermission(membership, "tenant:export");
    const members = await this.repo.listMemberships(tenantId);
    return {
      exportedAt: this.iso(this.now()),
      tenant: await this.view(tenant),
      members: members.map((m) => ({
        accountId: m.accountId,
        role: m.role,
        joinedAt: m.createdAt,
      })),
    };
  }
}
