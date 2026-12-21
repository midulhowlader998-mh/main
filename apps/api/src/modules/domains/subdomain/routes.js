import { fail } from "./errors.js";

/**
 * Framework-agnostic route descriptors (same shape as other modules:
 * {method, path, permission, handler(ctx)}).
 *
 * Coordinator wiring contract:
 * - Mount these INSTEAD of the old DomainsService slug handlers on the
 *   same paths (do not mount both; first match wins and the old path
 *   has no authorization/rate-limit/idempotency).
 * - ctx.accountId and ctx.tenantId must come from the authenticated
 *   session. A missing tenant context is an honest error, never a
 *   body-supplied tenant. Body fields naming a tenant/actor/role are
 *   rejected by the service.
 * - Idempotency-Key header wins over the body field for mutations.
 * - Map SubdomainError codes with SUBDOMAIN_ERROR_STATUS and the
 *   bn/en ERROR_MESSAGES; do not reflect internal details.
 */
export function subdomainRoutes(service) {
  const requireContext = (ctx) => {
    if (!ctx.accountId) fail("SUBDOMAIN_FORBIDDEN", "authentication required");
    if (!ctx.tenantId) {
      fail("VALIDATION_ERROR", "tenant context is required");
    }
    return [ctx.accountId, ctx.tenantId];
  };
  const bodyOf = (ctx) => (ctx.body && typeof ctx.body === "object" &&
    !Array.isArray(ctx.body) ? ctx.body : {});
  const withKey = (ctx) => {
    const body = bodyOf(ctx);
    const headerKey = ctx.headers?.["idempotency-key"];
    return { ...body, idempotencyKey: headerKey ?? body.idempotencyKey };
  };
  return [
    {
      method: "GET",
      path: "/api/v1/domains/slug/check",
      permission: "authenticated",
      handler: async (ctx) => {
        const [actor, tenant] = requireContext(ctx);
        return { status: 200, body: await service.checkAvailability(
          actor, tenant,
          { slug: ctx.query?.slug, locale: ctx.query?.locale }) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/domains/slug/suggestions",
      permission: "authenticated",
      handler: async (ctx) => {
        const [actor, tenant] = requireContext(ctx);
        return { status: 200, body: await service.suggest(actor, tenant, {
          base: ctx.query?.base,
          limit: ctx.query?.limit === undefined
            ? undefined : Number(ctx.query.limit),
          locale: ctx.query?.locale,
        }) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/domains/slug",
      permission: "tenant.profile.read",
      handler: async (ctx) => {
        const [actor, tenant] = requireContext(ctx);
        return { status: 200, body: await service.getCurrent(actor, tenant) };
      },
    },
    {
      method: "GET",
      path: "/api/v1/domains/slug/settings",
      permission: "tenant.profile.read",
      handler: async (ctx) => {
        const [actor, tenant] = requireContext(ctx);
        return { status: 200, body: await service.settingsView(
          actor, tenant, { locale: ctx.query?.locale }) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/domains/slug",
      permission: "tenant.settings.update",
      handler: async (ctx) => {
        const [actor, tenant] = requireContext(ctx);
        const result = await service.claim(actor, tenant, withKey(ctx));
        return { status: result.replayed ? 200 : 201, body: result };
      },
    },
    {
      method: "PATCH",
      path: "/api/v1/domains/slug",
      permission: "tenant.settings.update",
      handler: async (ctx) => {
        const [actor, tenant] = requireContext(ctx);
        return { status: 200,
          body: await service.rename(actor, tenant, withKey(ctx)) };
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/domains/slug",
      permission: "tenant.settings.update",
      handler: async (ctx) => {
        const [actor, tenant] = requireContext(ctx);
        return { status: 200,
          body: await service.release(actor, tenant, withKey(ctx)) };
      },
    },
  ];
}
