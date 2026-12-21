import { ProfileError } from "./errors.ts";
import type { ProfileService } from "./service.ts";

/**
 * Profile routes (steps 51-55), framework-agnostic like ../routes.ts.
 * Coordinator wiring: these REPLACE the old GET/PATCH
 * /api/v1/identity/profile and GET /api/v1/identity/profiles/:handle
 * handlers (do not mount both; the router is first-match), the
 * preview path must precede profiles/:handle, ctx.accountId and
 * ctx.tenantId come from the authenticated session (tenant binding),
 * and ctx.platformPermissions from host RBAC — body/query values
 * naming an owner, tenant or admin are never honoured. Rate limits
 * are declared here and enforced by the server layer; declared is
 * not enforced.
 */
export interface ProfileRouteContext {
  params: Record<string, string>;
  body: unknown;
  accountId: string | undefined;
  tenantId?: string | null;
  platformPermissions?: readonly string[];
  requestId: string;
}

export interface ProfileRoute {
  method: "GET" | "PATCH";
  path: string;
  permission: "public" | "authenticated" | "platform.user.read";
  rateLimit: {
    buckets: Array<{ key: "ip" | "account"; limit: number; windowMs: number }>;
    onLimitStatus: 429;
  };
  handler: (
    ctx: ProfileRouteContext,
  ) => Promise<{ status: number; body: unknown }>;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function policy(
  ...buckets: Array<{ key: "ip" | "account"; limit: number; windowMs: number }>
): ProfileRoute["rateLimit"] {
  return { buckets, onLimitStatus: 429 };
}

export function profileRoutes(service: ProfileService): ProfileRoute[] {
  const requireAccount = (ctx: ProfileRouteContext): string => {
    if (!ctx.accountId) throw new ProfileError("PERMISSION_DENIED");
    return ctx.accountId;
  };
  return [
    {
      method: "GET",
      path: "/api/v1/identity/profile",
      permission: "authenticated",
      rateLimit: policy(
        { key: "ip", limit: 120, windowMs: MINUTE },
        { key: "account", limit: 120, windowMs: MINUTE },
      ),
      handler: async (ctx) => ({
        status: 200,
        body: await service.getOwnProfile(requireAccount(ctx)),
      }),
    },
    {
      method: "PATCH",
      path: "/api/v1/identity/profile",
      permission: "authenticated",
      rateLimit: policy(
        { key: "ip", limit: 60, windowMs: MINUTE },
        { key: "account", limit: 60, windowMs: MINUTE },
      ),
      handler: async (ctx) => ({
        status: 200,
        body: await service.updateOwnProfile(requireAccount(ctx), ctx.body),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/identity/profile/preview",
      permission: "authenticated",
      rateLimit: policy(
        { key: "ip", limit: 120, windowMs: MINUTE },
        { key: "account", limit: 120, windowMs: MINUTE },
      ),
      handler: async (ctx) => ({
        status: 200,
        body: await service.previewOwnPublicProfile(requireAccount(ctx)),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/identity/profiles/:handle",
      permission: "public",
      rateLimit: policy({ key: "ip", limit: 120, windowMs: MINUTE }),
      handler: async (ctx) => ({
        status: 200,
        body: await service.getProfileByHandle(ctx.params.handle ?? "", {
          accountId: ctx.accountId,
          tenantId: ctx.tenantId ?? undefined,
        }),
      }),
    },
    {
      method: "GET",
      path: "/api/v1/identity/admin/profiles/:handle",
      permission: "platform.user.read",
      rateLimit: policy(
        { key: "ip", limit: 60, windowMs: MINUTE },
        { key: "account", limit: 60, windowMs: HOUR },
      ),
      handler: async (ctx) => ({
        status: 200,
        body: await service.getAdminProfile(
          {
            accountId: ctx.accountId,
            isPlatformAdmin: (ctx.platformPermissions ?? [])
              .includes("platform.user.read"),
          },
          ctx.params.handle ?? "",
        ),
      }),
    },
  ];
}
