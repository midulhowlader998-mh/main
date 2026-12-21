/**
 * Payout HTTP contract (step 128): framework-agnostic route
 * definitions the shared server layer mounts. Spec paths:
 *   POST /api/payouts/requests
 *   GET  /api/payouts/requests
 *   POST /api/admin/payouts/{id}/approve
 * plus balance/cancel/reject/dispatch/reconcile/batch companions.
 * The actor is bound by the host from the session — a client-sent
 * account/tenant/role in the body or query is never read here.
 * Provider registration is host-only, never routed.
 */
import { PayoutError, payoutErrorBody } from "./errors.ts";
import { PAYOUT_LABELS, payoutScreen } from "./presentation.ts";
import { PAYOUT_PERMISSIONS, PayoutService } from "./service.ts";
import type { PayoutActor, PayoutStatus } from "./types.ts";

export interface PayoutHttpRequest {
  method: string;
  path: string;
  actor: PayoutActor;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface PayoutHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface PayoutRoute {
  method: "GET" | "POST";
  pattern: string;
  permission: string;
  handler: (
    service: PayoutService,
    req: PayoutHttpRequest,
    params: Record<string, string>,
  ) => Promise<{ status: number; data: unknown }>;
}

/** Raw bank/card/secret field names, anywhere in the body. */
const SENSITIVE_FIELD =
  /(^|[_-])(accountnumber|account_number|iban|routing|cardnumber|card_number|cvv|cvc|pan|secret|password|api[_-]?key|private[_-]?key|pin)($|[_-])/i;

function assertBodyClean(value: unknown): void {
  if (Array.isArray(value)) {
    for (const v of value) assertBodyClean(v);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELD.test(key)) {
        throw new PayoutError("SENSITIVE_DATA_FORBIDDEN", { field: key });
      }
      assertBodyClean(v);
    }
  }
}

function idempotencyKey(req: PayoutHttpRequest): string {
  const fromBody = req.body?.["idempotencyKey"];
  if (typeof fromBody === "string") return fromBody;
  return req.headers?.["idempotency-key"] ?? "";
}

function locale(req: PayoutHttpRequest): "bn" | "en" {
  return req.query?.["locale"] === "en" ? "en" : "bn";
}

export const payoutRoutes: PayoutRoute[] = [
  {
    method: "GET",
    pattern: "/api/payouts/balance",
    permission: PAYOUT_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: { balance: await s.getBalance(req.actor), provider: s.providerStatus() },
    }),
  },
  {
    method: "POST",
    pattern: "/api/payouts/requests",
    permission: PAYOUT_PERMISSIONS.request,
    handler: async (s, req) => {
      assertBodyClean(req.body ?? {});
      const { request, deduplicated } = await s.requestPayout(req.actor, {
        amountMinor: req.body?.["amountMinor"] as number,
        destinationId: req.body?.["destinationId"] as string,
        idempotencyKey: idempotencyKey(req),
        currency: typeof req.body?.["currency"] === "string" ? req.body["currency"] : undefined,
      });
      return {
        status: deduplicated ? 200 : 201,
        data: { request, deduplicated, screen: payoutScreen(request, "creator", locale(req)) },
      };
    },
  },
  {
    method: "GET",
    pattern: "/api/payouts/requests",
    permission: PAYOUT_PERMISSIONS.read,
    handler: async (s, req) => {
      const requests = await s.listOwnRequests(req.actor, {
        status: req.query?.["status"] as PayoutStatus | undefined,
      });
      return {
        status: 200,
        data: {
          requests,
          emptyLabel: requests.length === 0 ? { ...PAYOUT_LABELS.empty } : null,
        },
      };
    },
  },
  {
    method: "GET",
    pattern: "/api/payouts/requests/:id",
    permission: PAYOUT_PERMISSIONS.read,
    handler: async (s, req, params) => {
      const request = await s.getRequest(req.actor, params["id"] ?? "");
      const role = request.creatorAccountId === req.actor.accountId ? "creator" : "admin";
      return { status: 200, data: { request, screen: payoutScreen(request, role, locale(req)) } };
    },
  },
  {
    method: "POST",
    pattern: "/api/payouts/requests/:id/cancel",
    permission: PAYOUT_PERMISSIONS.request,
    handler: async (s, req, params) => ({
      status: 200,
      data: { request: await s.cancelRequest(req.actor, params["id"] ?? "") },
    }),
  },
  {
    method: "GET",
    pattern: "/api/admin/payouts/requests",
    permission: PAYOUT_PERMISSIONS.approve,
    handler: async (s, req) => ({
      status: 200,
      data: {
        requests: await s.listAdminQueue(req.actor, {
          status: req.query?.["status"] as PayoutStatus | undefined,
        }),
        provider: s.providerStatus(),
      },
    }),
  },
  {
    method: "POST",
    pattern: "/api/admin/payouts/:id/approve",
    permission: PAYOUT_PERMISSIONS.approve,
    handler: async (s, req, params) => {
      const request = await s.approveRequest(req.actor, params["id"] ?? "");
      return { status: 200, data: { request, screen: payoutScreen(request, "admin", locale(req)) } };
    },
  },
  {
    method: "POST",
    pattern: "/api/admin/payouts/:id/reject",
    permission: PAYOUT_PERMISSIONS.approve,
    handler: async (s, req, params) => ({
      status: 200,
      data: {
        request: await s.rejectRequest(
          req.actor,
          params["id"] ?? "",
          typeof req.body?.["reason"] === "string" ? req.body["reason"] : "",
        ),
      },
    }),
  },
  {
    method: "POST",
    pattern: "/api/admin/payouts/:id/dispatch",
    permission: PAYOUT_PERMISSIONS.dispatch,
    handler: async (s, req, params) => {
      const request = await s.dispatchRequest(req.actor, params["id"] ?? "");
      return { status: 200, data: { request, screen: payoutScreen(request, "admin", locale(req)) } };
    },
  },
  {
    method: "POST",
    pattern: "/api/admin/payouts/:id/reconcile",
    permission: PAYOUT_PERMISSIONS.dispatch,
    handler: async (s, req, params) => ({
      status: 200,
      data: { request: await s.reconcileRequest(req.actor, params["id"] ?? "") },
    }),
  },
  {
    method: "POST",
    pattern: "/api/admin/payout-batches",
    permission: PAYOUT_PERMISSIONS.dispatch,
    handler: async (s, req) => {
      assertBodyClean(req.body ?? {});
      const { batch, deduplicated } = await s.createBatch(req.actor, {
        requestIds: (req.body?.["requestIds"] as string[]) ?? [],
        idempotencyKey: idempotencyKey(req),
      });
      return { status: deduplicated ? 200 : 201, data: { batch, deduplicated } };
    },
  },
  {
    method: "GET",
    pattern: "/api/admin/payout-batches/:id",
    permission: PAYOUT_PERMISSIONS.dispatch,
    handler: async (s, req, params) => ({
      status: 200,
      data: { batch: await s.getBatch(req.actor, params["id"] ?? "") },
    }),
  },
  {
    method: "POST",
    pattern: "/api/admin/payout-batches/:id/dispatch",
    permission: PAYOUT_PERMISSIONS.dispatch,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.dispatchBatch(req.actor, params["id"] ?? ""),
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

function routeAllowed(route: PayoutRoute, actor: PayoutActor): boolean {
  const perms = actor.permissions;
  if (route.permission === PAYOUT_PERMISSIONS.read) {
    return (
      perms.includes(PAYOUT_PERMISSIONS.read) ||
      perms.includes(PAYOUT_PERMISSIONS.request) ||
      perms.includes(PAYOUT_PERMISSIONS.approve) ||
      perms.includes(PAYOUT_PERMISSIONS.dispatch)
    );
  }
  if (route.pattern === "/api/admin/payouts/requests") {
    return perms.includes(PAYOUT_PERMISSIONS.approve) || perms.includes(PAYOUT_PERMISSIONS.dispatch);
  }
  return perms.includes(route.permission);
}

/** Dispatch one request; unknown route = honest 404, missing permission = 403. */
export function createPayoutRouter(
  service: PayoutService,
): (req: PayoutHttpRequest) => Promise<PayoutHttpResponse> {
  return async (req) => {
    const requestId = req.actor.requestId;
    try {
      const path = req.path.split("?")[0] as string;
      for (const route of payoutRoutes) {
        if (route.method !== req.method) continue;
        const params = matchPattern(route.pattern, path);
        if (!params) continue;
        if (!routeAllowed(route, req.actor)) throw new PayoutError("FORBIDDEN");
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
      if (err instanceof PayoutError) {
        return { status: err.status, body: payoutErrorBody(err, requestId) };
      }
      throw err;
    }
  };
}
