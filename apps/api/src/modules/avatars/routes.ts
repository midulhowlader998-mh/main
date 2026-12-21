import { AvatarError } from "./errors.ts";
import type { AvatarService } from "./service.ts";
import { decodeBase64Image, parseCrop } from "./validation.ts";

/**
 * Framework-agnostic route handlers (steps 56-60). Coordinator wiring:
 * mount these, supply ctx.accountId from the authenticated session (never
 * the body), and adapt multipart uploads to imageBase64 or call the
 * service directly with bytes. Blocked states (no storage/processor/scan)
 * answer 503 with the honest bilingual reason — never a fake success.
 */
export interface AvatarRouteContext {
  accountId?: string;
  params: Record<string, string>;
  body?: unknown;
  headers?: Record<string, unknown>;
}
export interface AvatarRoute {
  method: string;
  path: string;
  permission: "authenticated" | "public";
  handler: (ctx: AvatarRouteContext) =>
    Promise<{ status: number; body: unknown }>;
}

export function avatarRoutes(service: AvatarService): AvatarRoute[] {
  const requireAccount = (ctx: AvatarRouteContext): string => {
    if (!ctx.accountId)
      throw new AvatarError("AVATAR_ACCESS_DENIED",
                            "an authenticated account is required", 401);
    return ctx.accountId;
  };
  return [
    {
      method: "POST", path: "/api/v1/profile/avatar",
      permission: "authenticated",
      handler: async (ctx) => {
        const accountId = requireAccount(ctx);
        const body = ctx.body && typeof ctx.body === "object" &&
            !Array.isArray(ctx.body)
          ? ctx.body as Record<string, unknown> : {};
        const allowed = new Set(["imageBase64", "contentType", "crop",
                                 "idempotencyKey"]);
        for (const key of Object.keys(body))
          if (!allowed.has(key))
            throw new AvatarError("VALIDATION_ERROR",
                                  `unexpected field: ${key}`, 422);
        const headerKey = ctx.headers?.["idempotency-key"];
        const result = await service.uploadAvatar(accountId, {
          bytes: decodeBase64Image(body.imageBase64),
          declaredContentType: body.contentType ?? null,
          crop: parseCrop(body.crop),
          idempotencyKey: headerKey ?? body.idempotencyKey,
        });
        const status = result.published ? (result.replayed ? 200 : 201)
          : result.status.startsWith("blocked_") ? 503
          : result.status === "rejected_infected" ? 422 : 502;
        return { status, body: result };
      },
    },
    {
      method: "DELETE", path: "/api/v1/profile/avatar",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200, body: await service.deleteAvatar(requireAccount(ctx)),
      }),
    },
    {
      method: "GET", path: "/api/v1/profile/avatar",
      permission: "authenticated",
      handler: async (ctx) => ({
        status: 200,
        body: { ...service.getAvatar(requireAccount(ctx)),
                policy: service.uploadPolicy() },
      }),
    },
    {
      method: "GET", path: "/api/v1/accounts/:id/avatar",
      permission: "public",
      handler: async (ctx) => ({
        status: 200, body: service.getAvatar(ctx.params.id ?? ""),
      }),
    },
  ];
}
