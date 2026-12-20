import { TenantError } from "./errors.js";
import type { TenantService } from "./service.js";

/**
 * Framework-agnostic route table (architecture doc 04). The HTTP layer
 * authenticates the session (identity module) and passes accountId in
 * ctx; every handler re-checks tenant membership server-side.
 */
export interface TenantRouteContext {
  params: Record<string, string>;
  body: Record<string, unknown>;
  accountId: string | undefined;
  requestId: string;
}

export interface TenantRouteResult {
  status: number;
  body: unknown;
}

export interface TenantRoute {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  permission: "authenticated";
  handler: (ctx: TenantRouteContext) => Promise<TenantRouteResult>;
}

function requireAccount(ctx: TenantRouteContext): string {
  if (!ctx.accountId) throw new TenantError("TENANT_ACCESS_DENIED");
  return ctx.accountId;
}

function tenantId(ctx: TenantRouteContext): string {
  return ctx.params.id ?? "";
}

export function tenantRoutes(service: TenantService): TenantRoute[] {
  return [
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
      method: "POST",
      path: "/api/v1/tenants/:id/members",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 201,
        body: await service.addMember(
          tenantId(ctx),
          requireAccount(ctx),
          typeof ctx.body.accountId === "string" ? ctx.body.accountId : "",
          ctx.body.role,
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
      method: "POST",
      path: "/api/v1/tenants/:id/suspension",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body:
          ctx.body.suspended === false
            ? await service.reactivate(tenantId(ctx), requireAccount(ctx))
            : await service.suspend(tenantId(ctx), requireAccount(ctx)),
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
