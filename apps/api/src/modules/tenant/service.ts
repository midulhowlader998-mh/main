import { randomUUID } from "node:crypto";
import { TenantError } from "./errors.js";
import { SYSTEM_SUBDOMAINS, normalizeSlug, parseHostLabel } from "./slug.js";
import {
  DEFAULT_TENANT_CONFIG,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  TENANT_KINDS,
  TENANT_TRANSITIONS,
  type HostResolution,
  type Membership,
  type Tenant,
  type TenantConfig,
  type TenantContext,
  type TenantDeps,
  type TenantKind,
  type TenantPermission,
  type TenantRole,
  type TenantSettings,
  type TenantStatus,
} from "./types.js";

export interface CreateTenantInput {
  slug: unknown;
  kind: unknown;
  displayName: unknown;
  locale?: unknown;
  timezone?: unknown;
  maxMembers?: unknown;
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
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(deps: TenantDeps) {
    this.repo = deps.repo;
    this.config = { ...DEFAULT_TENANT_CONFIG, ...deps.config };
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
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
    if (!tenant || !membership) throw new TenantError("TENANT_NOT_FOUND");
    return { tenant, membership };
  }

  private requirePermission(membership: Membership, permission: TenantPermission): void {
    if (!ROLE_PERMISSIONS[membership.role].includes(permission)) {
      throw new TenantError("PERMISSION_DENIED", { permission });
    }
  }

  async checkSlugAvailable(rawSlug: unknown): Promise<{ slug: string; available: boolean }> {
    const slug = normalizeSlug(rawSlug); // throws NAME_RESERVED
    const existing = await this.repo.findTenantBySlug(slug);
    return { slug, available: existing === undefined };
  }

  /** Creates a draft tenant; the creator becomes its owner. */
  async createTenant(ownerAccountId: string, input: CreateTenantInput): Promise<TenantView> {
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
    let maxMembers = this.config.defaultMaxMembers;
    if (input.maxMembers !== undefined) {
      if (
        typeof input.maxMembers !== "number" ||
        !Number.isInteger(input.maxMembers) ||
        input.maxMembers < 1
      ) {
        throw new TenantError("VALIDATION_ERROR", { field: "maxMembers" });
      }
      maxMembers = input.maxMembers;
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

  private async transition(
    tenantId: string,
    accountId: string,
    to: TenantStatus,
    permission: TenantPermission,
  ): Promise<TenantView> {
    const { tenant, membership } = await this.requireMembership(tenantId, accountId);
    this.requirePermission(membership, permission);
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
    return this.transition(tenantId, accountId, "pending_review", "tenant:settings");
  }

  /** Activation is an ops decision in production; permission gate lives here. */
  activate(tenantId: string, accountId: string): Promise<TenantView> {
    return this.transition(tenantId, accountId, "active", "tenant:settings");
  }

  /** Suspension preserves all data and memberships; nothing is deleted. */
  suspend(tenantId: string, accountId: string): Promise<TenantView> {
    return this.transition(tenantId, accountId, "suspended", "tenant:suspend");
  }

  async reactivate(tenantId: string, accountId: string): Promise<TenantView> {
    const { tenant } = await this.requireMembership(tenantId, accountId);
    const target = tenant.suspendedFrom ?? "draft";
    return this.transition(tenantId, accountId, target, "tenant:suspend");
  }

  close(tenantId: string, accountId: string): Promise<TenantView> {
    return this.transition(tenantId, accountId, "closed", "tenant:close");
  }

  async updateSettings(
    tenantId: string,
    accountId: string,
    patch: Partial<Record<keyof TenantSettings, unknown>>,
  ): Promise<TenantView> {
    const { tenant, membership } = await this.requireMembership(tenantId, accountId);
    this.requirePermission(membership, "tenant:settings");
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

  async addMember(
    tenantId: string,
    actorAccountId: string,
    targetAccountId: string,
    roleRaw: unknown,
  ): Promise<{ accountId: string; role: TenantRole }> {
    const { tenant, membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    this.requirePermission(actor, "tenant:members:manage");
    const role = this.assertRole(roleRaw);
    if (ROLE_RANK[role] > ROLE_RANK[actor.role]) {
      throw new TenantError("ESCALATION_BLOCKED", { role });
    }
    if (await this.repo.findMembership(tenantId, targetAccountId)) {
      throw new TenantError("MEMBER_DUPLICATE", { accountId: targetAccountId });
    }
    const members = await this.repo.listMemberships(tenantId);
    if (members.length >= tenant.maxMembers) {
      throw new TenantError("QUOTA_EXCEEDED", {
        memberCount: members.length,
        maxMembers: tenant.maxMembers,
      });
    }
    const now = this.now();
    await this.repo.insertMembership({
      id: this.newId(),
      tenantId,
      accountId: targetAccountId,
      role,
      createdAt: this.iso(now),
      updatedAt: this.iso(now),
    });
    return { accountId: targetAccountId, role };
  }

  async changeRole(
    tenantId: string,
    actorAccountId: string,
    targetAccountId: string,
    roleRaw: unknown,
  ): Promise<{ accountId: string; role: TenantRole }> {
    const { membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    this.requirePermission(actor, "tenant:roles:manage");
    const role = this.assertRole(roleRaw);
    // Nobody raises their own access, and nobody grants above their own rank.
    if (actorAccountId === targetAccountId) {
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
    const { membership: actor } = await this.requireMembership(tenantId, actorAccountId);
    const isSelf = actorAccountId === targetAccountId;
    if (!isSelf) this.requirePermission(actor, "tenant:members:manage");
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
