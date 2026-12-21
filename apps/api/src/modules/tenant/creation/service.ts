import { randomUUID } from "node:crypto";
import { TenantError } from "../errors.ts";
import { normalizeSlug } from "../slug.ts";
import {
  ROLE_PERMISSIONS,
  type Membership,
  type Tenant,
  type TenantRole,
} from "../types.ts";
import { CreationError } from "./errors.ts";
import {
  DEFAULT_CREATION_CONFIG,
  type CreateTenantRequest,
  type CreateTenantResult,
  type CreationRecord,
  type CreationStatusView,
  type TenantCreationConfig,
  type TenantCreationDeps,
  type TenantCreationSeed,
} from "./types.ts";
import {
  validateActorAccountId,
  validateCreateInput,
  validateIdempotencyKey,
  type ValidatedCreateInput,
} from "./validation.ts";

const SEED_VERSION = 1;
const ROLES: readonly TenantRole[] =
  ["owner", "admin", "manager", "member", "viewer"];

export function buildCreationSeed(
  settings: Tenant["settings"],
): TenantCreationSeed {
  return {
    seedVersion: SEED_VERSION,
    settings: structuredClone(settings),
    ownerRole: "owner",
    roles: ROLES.map((role) => ({
      role,
      permissions: [...ROLE_PERMISSIONS[role]],
    })),
  };
}

/**
 * Tenant creation with the gaps closed (steps 36-40): actor only from
 * the session, host-verified eligibility, strict validation, attempt
 * rate limit + owned/lifetime quotas, idempotent replay, one atomic
 * commit (tenant + owner-admin membership + seed + record + audit
 * outbox), honest failure states. Tenant management itself stays in
 * TenantService; this service only births the tenant.
 */
export class TenantCreationService {
  private readonly deps: TenantCreationDeps;
  private readonly config: TenantCreationConfig;
  private readonly now: () => Date;
  private readonly newId: () => string;
  /** Same account+key+fingerprint creates in flight join one promise,
   * so a concurrent double-submit cannot spend the budget twice or
   * rate-limit its own twin (single-process; PG record check covers
   * the cross-instance commit race). */
  private inFlight = new Map<string, {
    fingerprint: string;
    promise: Promise<CreateTenantResult>;
  }>();

  constructor(deps: TenantCreationDeps) {
    if (!deps || !deps.repo || !deps.store) {
      throw new TypeError("TenantCreationService needs { repo, store }");
    }
    if (typeof deps.accountEligible !== "function") {
      // Fail closed at construction: creating for an unverified or
      // ghost account must be impossible, not a wiring oversight.
      throw new TypeError(
        "TenantCreationService needs accountEligible from identity wiring");
    }
    this.deps = deps;
    this.config = { ...DEFAULT_CREATION_CONFIG, ...deps.config };
    for (const [field, value] of Object.entries(this.config)) {
      if (!Number.isInteger(value) || value < 1) {
        throw new TenantError("VALIDATION_ERROR", {
          field: `config.${field}`,
        });
      }
    }
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  private async planLimit(
    resolve: (() => Promise<number> | number) | undefined,
    fallback: number,
    ceiling: number,
    field: string,
  ): Promise<number> {
    let value: number;
    try {
      value = resolve ? await resolve() : fallback;
    } catch {
      throw new CreationError("CREATION_FAILED", {
        reason: "plan limit check failed",
      });
    }
    if (!Number.isInteger(value) || value < 1 || value > ceiling) {
      throw new TenantError("VALIDATION_ERROR", { field });
    }
    return value;
  }

  /**
   * Reserve one attempt against the budget BEFORE the work, atomically
   * in the store. A reservation failure blocks honestly before any
   * tenant exists; there is no post-commit bookkeeping to fake-fail.
   */
  private async reserve(
    accountId: string,
    kind: "create" | "slug_check",
    max: number,
  ): Promise<void> {
    const nowMs = this.now().getTime();
    let reserved: boolean;
    try {
      reserved = await this.deps.store.reserveAttempt(
        accountId, kind, max, nowMs - this.config.attemptWindowMs, nowMs);
    } catch {
      throw new CreationError("CREATION_FAILED", {
        reason: "attempt budget could not be reserved",
      });
    }
    if (!reserved) {
      throw new CreationError("CREATION_RATE_LIMITED", { kind });
    }
  }

  /** Strict eligibility: only an exact true passes (fail closed). */
  private async assertEligible(accountId: string): Promise<void> {
    let eligible: unknown;
    try {
      eligible = await this.deps.accountEligible(accountId);
    } catch {
      throw new CreationError("CREATION_FAILED", {
        reason: "eligibility check failed",
      });
    }
    if (eligible !== true) {
      throw new CreationError("ACCOUNT_NOT_ELIGIBLE");
    }
  }

  /** Replay/conflict resolution for an existing record. */
  private async replay(
    record: CreationRecord,
    input: ValidatedCreateInput,
  ): Promise<CreateTenantResult> {
    if (record.fingerprint !== input.fingerprint) {
      throw new CreationError("IDEMPOTENCY_CONFLICT");
    }
    if (record.status !== "completed" || !record.tenantId) {
      // The original attempt failed honestly; the same key returns
      // that truth instead of silently creating a second tenant.
      throw new CreationError("CREATION_FAILED", {
        reason: record.failure ?? record.status,
      });
    }
    const tenant = await this.deps.repo.findTenantById(record.tenantId);
    if (!tenant) {
      throw new CreationError("CREATION_FAILED", {
        reason: "creation record points at a missing tenant",
      });
    }
    // Replay returns the caller's own earlier result. A current member
    // sees live settings/status; a former member (removed since) sees
    // only the creation snapshot, never current tenant data.
    const membership = await this.deps.repo.findMembership(
      tenant.id, record.accountId);
    const storedSeed = await this.deps.store.getSeed(tenant.id);
    const live = membership !== undefined && tenant.status !== "closed";
    if (!storedSeed && !live) {
      // No snapshot and no membership: fail closed rather than leak
      // current settings to a former member.
      throw new CreationError("CREATION_FAILED", {
        reason: "creation seed snapshot missing",
      });
    }
    const seed = storedSeed ?? buildCreationSeed(tenant.settings);
    return {
      tenantId: tenant.id,
      slug: tenant.slug,
      kind: tenant.kind,
      status: live ? tenant.status : "draft",
      settings: live
        ? structuredClone(tenant.settings)
        : structuredClone(seed.settings),
      ownerRole: "owner",
      seed,
      replayed: true,
      auditHookDelivered: null,
      createdAt: tenant.createdAt,
    };
  }

  async createTenant(
    actorAccountId: string,
    input: CreateTenantRequest,
  ): Promise<CreateTenantResult> {
    const accountId = validateActorAccountId(actorAccountId);
    const validated = validateCreateInput(input);
    const flightKey = `${accountId}\n${validated.idempotencyKey}`;
    const flying = this.inFlight.get(flightKey);
    if (flying && flying.fingerprint === validated.fingerprint) {
      const result = await flying.promise;
      return { ...result, replayed: true, auditHookDelivered: null };
    }
    const promise = this.createTenantInner(accountId, validated);
    this.inFlight.set(flightKey, {
      fingerprint: validated.fingerprint, promise,
    });
    try {
      return await promise;
    } finally {
      if (this.inFlight.get(flightKey)?.promise === promise) {
        this.inFlight.delete(flightKey);
      }
    }
  }

  private async createTenantInner(
    accountId: string,
    validated: ValidatedCreateInput,
  ): Promise<CreateTenantResult> {
    const prior = await this.deps.store.findRecord(
      accountId, validated.idempotencyKey);
    // Replay is a read of the caller's own earlier result, not a new
    // creation: it answers even while the creation kill switch is on
    // or eligibility has since changed (design decision, QA loop).
    if (prior) return this.replay(prior, validated);
    this.deps.killSwitch?.assertEnabled("creation");
    // Budget first: ineligible/failing attempts consume it too, so the
    // attempt log stays bounded and failures cannot spam past the cap.
    try {
      await this.reserve(
        accountId, "create", this.config.maxAttemptsPerWindow);
    } catch (err) {
      // Concurrent double-submit with a spent budget: if the twin
      // request already committed, replay it instead of rate-limiting
      // a retry of work that already happened.
      if (err instanceof CreationError &&
          err.code === "CREATION_RATE_LIMITED") {
        const raced = await this.deps.store.findRecord(
          accountId, validated.idempotencyKey);
        if (raced) return this.replay(raced, validated);
      }
      throw err;
    }
    await this.assertEligible(accountId);

    try {
      const maxMembers = await this.planLimit(
        this.deps.planLimits
          ? () => this.deps.planLimits!.maxMembersFor(accountId)
          : undefined,
        this.config.defaultMaxMembers,
        this.config.maxMembersCeiling,
        "plan.maxMembers",
      );
      const maxTenants = await this.planLimit(
        this.deps.planLimits?.maxTenantsFor
          ? () => this.deps.planLimits!.maxTenantsFor!(accountId)
          : undefined,
        this.config.maxTenantsPerAccount,
        this.config.maxMembersCeiling,
        "plan.maxTenants",
      );
      // Owned (non-closed) quota + lifetime cap incl. closed, so the
      // create->close cycle cannot squat slugs without bound. This
      // count is the fast path; the store re-checks both caps inside
      // its lock/transaction (unit.quota), so concurrent creates by
      // one account cannot overshoot on a stale count.
      const memberships =
        await this.deps.repo.listMembershipsForAccount(accountId);
      let ownedOpen = 0;
      let ownedCurrent = 0;
      for (const membership of memberships) {
        if (membership.role !== "owner") continue;
        const existing = await this.deps.repo.findTenantById(membership.tenantId);
        if (!existing) continue;
        ownedCurrent++;
        if (existing.status !== "closed") ownedOpen++;
      }
      // Lifetime from creation history: transferring ownership away
      // and leaving must not reset the cap. The store re-checks the
      // exact sum inside its lock/transaction; this fast path uses
      // history plus current ownership as an upper-bound estimate
      // only when history is smaller (legacy tenants).
      const history = await this.deps.store.countCreationsByAccount(accountId);
      const ownedLifetime = Math.max(ownedCurrent, history);
      if (ownedOpen >= maxTenants) {
        throw new TenantError("QUOTA_EXCEEDED", {
          tenantCount: ownedOpen, maxTenants,
        });
      }
      if (ownedLifetime >= this.config.maxLifetimeTenantsPerAccount) {
        throw new TenantError("QUOTA_EXCEEDED", {
          tenantCount: ownedLifetime,
          maxTenants: this.config.maxLifetimeTenantsPerAccount,
          lifetime: true,
        });
      }

      const nowIso = this.now().toISOString();
      const tenant: Tenant = {
        id: this.newId(),
        slug: validated.slug,
        kind: validated.kind,
        status: "draft", // public site stays draft until review
        suspendedFrom: undefined,
        settings: structuredClone(validated.settings),
        maxMembers,
        createdByAccountId: accountId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const ownerMembership: Membership = {
        id: this.newId(),
        tenantId: tenant.id,
        accountId,
        role: "owner", // superset of admin; RBAC mirror: tenant_owner
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const seed = buildCreationSeed(tenant.settings);
      const record: CreationRecord = {
        accountId,
        idempotencyKey: validated.idempotencyKey,
        fingerprint: validated.fingerprint,
        status: "completed",
        tenantId: tenant.id,
        slug: tenant.slug,
        failure: undefined,
        createdAt: nowIso,
      };
      const audit = {
        id: this.newId(),
        tenantId: tenant.id,
        accountId,
        slug: tenant.slug,
        kind: tenant.kind,
        event: "tenant.created" as const,
        createdAt: nowIso,
      };
      await this.deps.store.commitCreation({
        tenant, ownerMembership, seed, record, audit,
        quota: {
          maxOpenOwned: maxTenants,
          maxLifetimeOwned: this.config.maxLifetimeTenantsPerAccount,
        },
      });
      let auditHookDelivered = true;
      if (this.deps.onCreationEvent) {
        try {
          await this.deps.onCreationEvent(structuredClone(audit));
        } catch {
          // Audit record is already in the outbox; only the live hook
          // failed, and the result says so instead of claiming delivery.
          auditHookDelivered = false;
        }
      }
      return {
        tenantId: tenant.id,
        slug: tenant.slug,
        kind: tenant.kind,
        status: tenant.status,
        settings: structuredClone(tenant.settings),
        ownerRole: "owner",
        seed,
        replayed: false,
        auditHookDelivered,
        createdAt: tenant.createdAt,
      };
    } catch (err) {
      if ((err instanceof CreationError &&
            err.code === "IDEMPOTENCY_CONFLICT") ||
          (err instanceof TenantError && err.code === "QUOTA_EXCEEDED")) {
        // A concurrent twin may have committed while this request was
        // in the quota fast-path: replay its result instead of
        // reporting quota/conflict for work that already happened.
        const raced = await this.deps.store.findRecord(
          accountId, validated.idempotencyKey);
        if (raced) return this.replay(raced, validated);
        throw err;
      }
      throw err;
    }
  }

  /**
   * Slug availability for the creation screen. The answer inherently
   * reveals taken/reserved (subdomain reality); the defence is the
   * per-account check budget, not pretending otherwise.
   */
  async checkSlugAvailable(
    actorAccountId: string,
    rawSlug: unknown,
  ): Promise<{ slug: string; available: boolean }> {
    const accountId = validateActorAccountId(actorAccountId);
    const slug = normalizeSlug(rawSlug);
    await this.reserve(
      accountId, "slug_check", this.config.maxSlugChecksPerWindow);
    // Enumeration is for accounts that could actually create.
    await this.assertEligible(accountId);
    const existing = await this.deps.repo.findTenantBySlug(slug);
    return { slug, available: existing === undefined };
  }

  /** Own creation record only; another account's key looks unknown. */
  async getCreationStatus(
    actorAccountId: string,
    rawKey: unknown,
  ): Promise<CreationStatusView> {
    const accountId = validateActorAccountId(actorAccountId);
    const key = validateIdempotencyKey(rawKey);
    const record = await this.deps.store.findRecord(accountId, key);
    if (!record) throw new CreationError("CREATION_NOT_FOUND");
    return {
      status: record.status,
      tenantId: record.tenantId,
      slug: record.slug,
      failure: record.failure,
      createdAt: record.createdAt,
    };
  }

  /**
   * Read a created tenant as its member. Non-members and unknown
   * tenants get the identical TENANT_NOT_FOUND: existence never leaks.
   */
  async getCreatedTenant(
    tenantId: string,
    actorAccountId: string,
  ): Promise<{
    tenantId: string;
    slug: string;
    kind: Tenant["kind"];
    status: Tenant["status"];
    settings: Tenant["settings"];
    role: TenantRole;
  }> {
    const accountId = validateActorAccountId(actorAccountId);
    const tenant = typeof tenantId === "string" && tenantId.length > 0
      ? await this.deps.repo.findTenantById(tenantId)
      : undefined;
    const membership = tenant
      ? await this.deps.repo.findMembership(tenant.id, accountId)
      : undefined;
    if (!tenant || tenant.status === "closed" || !membership) {
      throw new TenantError("TENANT_NOT_FOUND");
    }
    return {
      tenantId: tenant.id,
      slug: tenant.slug,
      kind: tenant.kind,
      status: tenant.status,
      settings: structuredClone(tenant.settings),
      role: membership.role,
    };
  }
}
