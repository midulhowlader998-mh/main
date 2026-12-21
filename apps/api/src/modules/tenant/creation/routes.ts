import { TenantError } from "../errors.ts";
import type { TenantRoute } from "../routes.ts";
import type { TenantCreationService } from "./service.ts";

/**
 * Creation routes (steps 36-40), same framework-agnostic shape as
 * ../routes.ts. Coordinator wiring: POST /api/v1/tenants here REPLACES
 * the old TenantService.createTenant handler (do not mount both; the
 * router is first-match), the static creation-status path must precede
 * GET /api/v1/tenants/:id, and ctx.accountId must come from the
 * authenticated session — body fields naming an owner are rejected by
 * validation, never honoured. Idempotency-Key header wins over the
 * body field so retries from HTTP clients dedupe even if the body is
 * rebuilt; a missing key is a validation error, not a silent mint.
 */
export function tenantCreationRoutes(
  service: TenantCreationService,
): TenantRoute[] {
  const requireAccount = (ctx: { accountId: string | undefined }): string => {
    if (!ctx.accountId) throw new TenantError("TENANT_ACCESS_DENIED");
    return ctx.accountId;
  };
  return [
    {
      method: "POST",
      path: "/api/v1/tenants",
      permission: "authenticated",
      handler: async (ctx) => {
        const headerKey = (ctx as { headers?: Record<string, unknown> })
          .headers?.["idempotency-key"];
        const body = ctx.body && typeof ctx.body === "object" &&
            !Array.isArray(ctx.body)
          ? ctx.body
          : {};
        const result = await service.createTenant(requireAccount(ctx), {
          ...body,
          idempotencyKey: headerKey ?? body.idempotencyKey,
        } as never);
        return { status: result.replayed ? 200 : 201, body: result };
      },
    },
    {
      method: "GET",
      path: "/api/v1/tenants/creation/:key",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.getCreationStatus(
          requireAccount(ctx), ctx.params.key ?? ""),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/tenants/slug-check/:slug",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: await service.checkSlugAvailable(
          requireAccount(ctx), ctx.params.slug ?? ""),
      }),
    },
  ];
}
