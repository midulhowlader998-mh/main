import { TenantError } from "./errors.ts";
import type { TenantService } from "./service.ts";

/**
 * Framework-agnostic route table (architecture doc 04). The HTTP layer
 * authenticates the session (identity module) and passes accountId in
 * ctx; every handler re-checks tenant membership server-side.
 */
export interface TenantRouteContext {
  params: Record<string, string>;
  body: Record<string, unknown>;
  /** Query-string values (strings), as the host parsed them. */
  query?: Record<string, string>;
  accountId: string | undefined;
  /**
   * Platform grants of the authenticated account, resolved by the host
   * from RBAC (SEC-11). Never read from body/headers: the host must
   * overwrite this from its own session/RBAC state on every request.
   */
  platformPermissions?: readonly string[];
  requestId: string;
}

export interface TenantRouteResult {
  status: number;
  body: unknown;
}

export interface TenantRoute {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  /** "authenticated", or a dotted platform permission (SEC-11). */
  permission: string;
  handler: (ctx: TenantRouteContext) => Promise<TenantRouteResult>;
}

function requireAccount(ctx: TenantRouteContext): string {
  if (!ctx.accountId) throw new TenantError("TENANT_ACCESS_DENIED");
  return ctx.accountId;
}

function tenantId(ctx: TenantRouteContext): string {
  return ctx.params.id ?? "";
}

function platformActor(ctx: TenantRouteContext): {
  accountId: string;
  permissions: readonly string[];
} {
  return {
    accountId: requireAccount(ctx),
    permissions: ctx.platformPermissions ?? [],
  };
}

export function tenantRoutes(service: TenantService): TenantRoute[] {
  return [
    {
      // Kill switch (Wave 22), first in the table: the router is
      // first-match, so this static path must precede GET /tenants/:id.
      // Platform toggle, same gates as every
      // other module (GET platform.audit.read, POST
      // platform.kill_switch.toggle). The dotted gate is enforced by
      // the host; the handler re-checks ctx.platformPermissions,
      // which the host derives from RBAC, never from the body.
      method: "GET",
      path: "/api/v1/tenants/kill-switch",
      permission: "platform.audit.read",
      handler: async (ctx) => {
        if (!(ctx.platformPermissions ?? []).includes("platform.audit.read")) {
          throw new TenantError("PERMISSION_DENIED", { permission: "platform.audit.read" });
        }
        return { status: 200, body: service.killSwitch.snapshot() };
      },
    },
    {
      method: "POST",
      path: "/api/v1/tenants/kill-switch",
      permission: "platform.kill_switch.toggle",
      handler: async (ctx) => {
        if (!(ctx.platformPermissions ?? []).includes("platform.kill_switch.toggle")) {
          throw new TenantError("PERMISSION_DENIED", { permission: "platform.kill_switch.toggle" });
        }
        if (typeof ctx.body.enabled !== "boolean") {
          throw new TenantError("VALIDATION_ERROR", { field: "enabled" });
        }
        const before = service.killSwitch.snapshot();
        const record = service.killSwitch.set(
          ctx.body.flag as never,
          ctx.body.enabled,
          {
            by: requireAccount(ctx),
            reason: typeof ctx.body.reason === "string" ? ctx.body.reason : null,
          },
        );
        try {
          await service.onKillSwitchChange?.(record);
        } catch (err) {
          // Durability failed: roll the flag back rather than report
          // a toggle a restart would silently undo.
          service.killSwitch.flags = { ...before.flags };
          service.killSwitch.history = before.history;
          throw err;
        }
        return { status: 200, body: record };
      },
    },
    {
      // Platform tenant list (Wave 30): every tenant, for operators.
      // Distinct from GET /api/v1/tenants (the caller's own
      // memberships only). The dotted gate is enforced by the host
      // (anon 401, signed-in without the grant 403); the service
      // re-checks ctx.platformPermissions, which the host derives
      // from RBAC effective permissions, never from the request.
      // Query: ?status=&kind=&limit= (1-200, default 50)&offset=.
      method: "GET",
      path: "/api/v1/tenants/platform-list",
      permission: "platform.tenant.read",
      handler: async (ctx) => {
        // Anon is 401 even if a host ever lets it reach the handler;
        // signed-in without the grant is the service's 403 below.
        if (!ctx.accountId) throw new TenantError("UNAUTHENTICATED");
        return {
        status: 200,
        body: await service.listTenantsForPlatform(platformActor(ctx), {
          status: ctx.query?.status,
          kind: ctx.query?.kind,
          limit: ctx.query?.limit,
          offset: ctx.query?.offset,
        }),
        };
      },
    },
    {
      method: "POST",
      path: "/api/v1/tenants",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 201,
        body: await service.createTenant(requireAccount(ctx), {
          slug: ctx.body.slug,
          kind: ctx.body.kind,
          displayName: ctx.body.displayName,
          locale: ctx.body.locale,
          timezone: ctx.body.timezone,
        }),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/tenants",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: { tenants: await service.listMyTenants(requireAccount(ctx)) },
      }),
    },
    {
      // "My invites" (Wave 26): pending invites addressed to the
      // authenticated account only. Static path must precede
      // GET /tenants/:id (first-match router). No tenant context or
      // dotted gate: the invitee is not a member yet, exactly like
      // accept/decline below.
      method: "GET",
      path: "/api/v1/tenants/my-invites",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: { invites: await service.listMyInvites(requireAccount(ctx)) },
      }),
    },
    {
      method: "GET",
      path: "/api/v1/tenants/:id",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.getTenant(tenantId(ctx), requireAccount(ctx)),
      }),
    },
    {
      method: "PATCH",
      path: "/api/v1/tenants/:id/settings",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.updateSettings(tenantId(ctx), requireAccount(ctx), ctx.body),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/tenants/:id/members",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: { members: await service.listMembers(tenantId(ctx), requireAccount(ctx)) },
      }),
    },
    {
      // Invite only (SEC-11): 202, no membership exists until the
      // invited account accepts for itself. The host must NOT mirror
      // any role grant for this response.
      method: "POST",
      path: "/api/v1/tenants/:id/members",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 202,
        body: await service.inviteMember(
          tenantId(ctx),
          requireAccount(ctx),
          typeof ctx.body.accountId === "string" ? ctx.body.accountId : "",
          ctx.body.role,
        ),
      }),
    },
    {
      // Invite by exact email/handle (Wave 26): the lookup is the
      // invite. Always 202 { inviteSent: true } for actor-valid
      // requests — existing, already-member and nonexistent targets
      // are indistinguishable, and no account/invite id is returned,
      // so this is not an existence oracle. The invited account
      // finds the invite via GET /tenants/my-invites. SEC-37: the
      // owner's GET /:id/invites likewise shows one anonymized
      // entry (identifier as typed, no accountId) in every case,
      // revocable by that entry's id via DELETE /:id/invites/:id.
      method: "POST",
      path: "/api/v1/tenants/:id/members/invite",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 202,
        body: await service.inviteByIdentifier(
          tenantId(ctx),
          requireAccount(ctx),
          ctx.body.identifier,
          ctx.body.role,
        ),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/tenants/:id/invites",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: { invites: await service.listInvites(tenantId(ctx), requireAccount(ctx)) },
      }),
    },
    {
      method: "POST",
      path: "/api/v1/tenants/invites/:inviteId/accept",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 201,
        body: await service.acceptInvite(ctx.params.inviteId ?? "", requireAccount(ctx)),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/tenants/invites/:inviteId/decline",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.declineInvite(ctx.params.inviteId ?? "", requireAccount(ctx)),
      }),
    },
    {
      method: "DELETE",
      path: "/api/v1/tenants/:id/invites/:inviteId",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.revokeInvite(
          tenantId(ctx),
          requireAccount(ctx),
          ctx.params.inviteId ?? "",
        ),
      }),
    },
    {
      method: "PATCH",
      path: "/api/v1/tenants/:id/members/:accountId/role",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.changeRole(
          tenantId(ctx),
          requireAccount(ctx),
          ctx.params.accountId ?? "",
          ctx.body.role,
        ),
      }),
    },
    {
      method: "DELETE",
      path: "/api/v1/tenants/:id/members/:accountId",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.removeMember(
          tenantId(ctx),
          requireAccount(ctx),
          ctx.params.accountId ?? "",
        ),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/tenants/context",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.switchContext(
          requireAccount(ctx),
          typeof ctx.body.tenantId === "string" ? ctx.body.tenantId : "",
        ),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/tenants/:id/submit-review",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.submitForReview(tenantId(ctx), requireAccount(ctx)),
      }),
    },
    {
      // Review approval: platform permission only (SEC-11). The dotted
      // gate is enforced by the host; the service re-checks it against
      // ctx.platformPermissions, which the host derives from RBAC.
      method: "POST",
      path: "/api/v1/tenants/:id/activate",
      permission: "platform.tenant.review",
      handler: async (ctx) => ({
        status: 200,
        body: await service.activate(tenantId(ctx), platformActor(ctx)),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/tenants/:id/suspension",
      permission: "platform.tenant.suspend",
      handler: async (ctx) => ({
        status: 200,
        body:
          ctx.body.suspended === false
            ? await service.reactivate(tenantId(ctx), platformActor(ctx))
            : await service.suspend(tenantId(ctx), platformActor(ctx)),
      }),
    },
    {
      method: "POST",
      path: "/api/v1/tenants/:id/exports",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.exportTenant(tenantId(ctx), requireAccount(ctx)),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/tenants/:id/quotas",
      permission: "authenticated",
      handler: async (ctx) => {
        const tenant = await service.getTenant(tenantId(ctx), requireAccount(ctx));
        return {
          status: 200,
          body: { memberCount: tenant.memberCount, maxMembers: tenant.maxMembers },
        };
      },
    },
  ];
}
