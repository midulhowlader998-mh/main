/**
 * Balance HTTP contract (step 98): framework-agnostic route
 * definitions the shared server layer mounts. The actor is bound by
 * the host from the session — a client-sent account/tenant in the
 * body or query is never read here.
 */
import { BalanceError, balanceErrorBody } from "./errors.ts";
import { BALANCE_PERMISSIONS, BalanceService } from "./service.ts";
import type { BalanceActor } from "./types.ts";

export interface BalanceHttpRequest {
  method: string;
  path: string;
  actor: BalanceActor;
  query?: Record<string, string>;
}

export interface BalanceHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface BalanceRoute {
  method: "GET" | "POST";
  pattern: string;
  permission: string;
  handler: (
    service: BalanceService,
    req: BalanceHttpRequest,
    params: Record<string, string>,
  ) => Promise<{ status: number; data: unknown }>;
}

export const balanceRoutes: BalanceRoute[] = [
  {
    method: "GET",
    pattern: "/api/v1/balance/wallets/:walletId",
    permission: BALANCE_PERMISSIONS.read,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.getBalance(req.actor, params["walletId"] ?? ""),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/balance/wallets/:walletId/verify",
    permission: BALANCE_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.verifyBalance(req.actor, params["walletId"] ?? ""),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/balance/wallets/:walletId/snapshot/refresh",
    permission: BALANCE_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.refreshSnapshot(req.actor, params["walletId"] ?? ""),
    }),
  },
];

function matchPattern(pattern: string, path: string): Record<string, string> | null {
  const patternParts = pattern.split("/").filter(Boolean);
  const pathParts = path.split("/").filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const p = patternParts[i] as string;
    const actual = pathParts[i] as string;
    if (p.startsWith(":")) {
      try {
        params[p.slice(1)] = decodeURIComponent(actual);
      } catch {
        return null;
      }
    } else if (p !== actual) return null;
  }
  return params;
}

function routeAllowed(route: BalanceRoute, actor: BalanceActor): boolean {
  const perms = actor.permissions;
  if (route.permission === BALANCE_PERMISSIONS.read) {
    return (
      perms.includes(BALANCE_PERMISSIONS.read) ||
      perms.includes(BALANCE_PERMISSIONS.walletRead) ||
      perms.includes(BALANCE_PERMISSIONS.ops) ||
      perms.includes(BALANCE_PERMISSIONS.walletOps)
    );
  }
  return perms.includes(BALANCE_PERMISSIONS.ops) || perms.includes(BALANCE_PERMISSIONS.walletOps);
}

/** Dispatch one request; unknown route = honest 404, missing permission = 403. */
export function createBalanceRouter(
  service: BalanceService,
): (req: BalanceHttpRequest) => Promise<BalanceHttpResponse> {
  return async (req) => {
    const requestId = req.actor.requestId;
    try {
      const path = req.path.split("?")[0] as string;
      for (const route of balanceRoutes) {
        if (route.method !== req.method) continue;
        const params = matchPattern(route.pattern, path);
        if (!params) continue;
        if (!routeAllowed(route, req.actor)) throw new BalanceError("FORBIDDEN");
        const { status, data } = await route.handler(service, req, params);
        return { status, body: { data, requestId } };
      }
      return {
        status: 404,
        body: {
          error: {
            code: "ROUTE_NOT_FOUND",
            message: { bn: "পথ পাওয়া যায়নি।", en: "Route not found." },
          },
          requestId,
        },
      };
    } catch (err) {
      if (err instanceof BalanceError) {
        return { status: err.status, body: balanceErrorBody(err, requestId) };
      }
      throw err;
    }
  };
}
