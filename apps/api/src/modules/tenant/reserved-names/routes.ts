import type { TenantRoute, TenantRouteContext } from "../routes.ts";
import { ReservedNamesError } from "./errors.ts";
import type { ReservedNamesService } from "./service.ts";
import type { NameContext } from "./types.ts";

/**
 * Reserved-names routes (steps 46-50), same framework-agnostic shape
 * as ../routes.ts. NOT mounted by this topic (disjoint boundary):
 * the coordinator mounts this table, adds OpenAPI, and binds the
 * entry points (subdomain claim, handle registration, institution
 * create/rename) to ReservedNamesService.assertAllowed.
 *
 * Permission rules: the check endpoint needs an authenticated
 * account (ctx.accountId from the session, never the body) and is
 * rate-limited per account in the service. Ops endpoints re-check
 * ctx.platformPermissions in the handler -- host-derived RBAC grants,
 * never body fields -- so a body claiming a permission gains nothing.
 */

export const RESERVED_NAMES_MANAGE = "platform.reserved_names.manage";
export const RESERVED_NAMES_READ = "platform.reserved_names.manage";

function requireAccount(ctx: TenantRouteContext): string {
  if (!ctx.accountId) {
    throw new ReservedNamesError("PERMISSION_DENIED");
  }
  return ctx.accountId;
}

function requirePermission(ctx: TenantRouteContext, permission: string): string {
  const accountId = requireAccount(ctx);
  // Array check first: a bare string grant would substring-match.
  if (!Array.isArray(ctx.platformPermissions) ||
      !ctx.platformPermissions.includes(permission)) {
    throw new ReservedNamesError("PERMISSION_DENIED");
  }
  return accountId;
}

function bodyOf(ctx: TenantRouteContext): Record<string, unknown> {
  return ctx.body && typeof ctx.body === "object" && !Array.isArray(ctx.body)
    ? ctx.body
    : {};
}

function rejectUnknownFields(
  body: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const field of Object.keys(body)) {
    if (!allowed.includes(field)) {
      // Never reflect the attacker-chosen field name back.
      throw new ReservedNamesError("VALIDATION_ERROR", { field: "unknown" });
    }
  }
}

export function reservedNamesRoutes(
  service: ReservedNamesService,
): TenantRoute[] {
  return [
    {
      method: "POST",
      path: "/api/v1/reserved-names/check",
      permission: "authenticated",
      handler: async (ctx) => {
        const accountId = requireAccount(ctx);
        const body = bodyOf(ctx);
        rejectUnknownFields(body, ["context", "name"]);
        const verdict = await service.checkPublic(
          accountId,
          body.context as NameContext,
          body.name,
        );
        // Public verdict only: no matched word, no category.
        return { status: 200, body: verdict };
      },
    },
    {
      method: "GET",
      path: "/api/v1/reserved-names",
      permission: RESERVED_NAMES_READ,
      handler: async (ctx) => {
        requirePermission(ctx, RESERVED_NAMES_READ);
        return {
          status: 200,
          body: {
            ...service.snapshot(),
            dynamic: await service.listDynamic(),
          },
        };
      },
    },
    {
      method: "POST",
      path: "/api/v1/reserved-names/dynamic",
      permission: RESERVED_NAMES_MANAGE,
      handler: async (ctx) => {
        const accountId = requirePermission(ctx, RESERVED_NAMES_MANAGE);
        const body = bodyOf(ctx);
        rejectUnknownFields(body, ["name", "category", "contexts", "reason"]);
        const result = await service.addDynamic({
          name: body.name,
          category: body.category,
          contexts: body.contexts,
          // Actor is the session account; a body "by" is an unknown
          // field and rejected above, never honoured.
          by: accountId,
          reason: body.reason,
        });
        return { status: result.duplicate ? 200 : 201, body: result };
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/reserved-names/dynamic/:name",
      permission: RESERVED_NAMES_MANAGE,
      handler: async (ctx) => {
        const accountId = requirePermission(ctx, RESERVED_NAMES_MANAGE);
        const body = bodyOf(ctx);
        rejectUnknownFields(body, ["reason"]);
        const result = await service.removeDynamic({
          name: ctx.params.name ?? "",
          by: accountId,
          reason: body.reason,
        });
        return { status: 200, body: result };
      },
    },
  ];
}
