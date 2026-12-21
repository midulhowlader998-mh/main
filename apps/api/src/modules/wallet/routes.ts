/**
 * Wallet HTTP contract (architecture 04): /api/v1 prefix, a declared
 * permission on every endpoint, idempotency key on every money write,
 * paginated lists, machine-readable error code + bn/en message +
 * requestId on every response.
 *
 * Framework-agnostic on purpose: the shared server layer (owned outside
 * this module) adapts its framework request into WalletHttpRequest and
 * mounts `walletRoutes`. No route here trusts a client-sent balance or
 * amount beyond the operation input the service re-validates.
 */
import { WalletError, walletErrorBody } from "./errors.ts";
import { WALLET_PERMISSIONS, WalletService } from "./service.ts";
import type { ActorContext } from "./types.ts";

export interface WalletHttpRequest {
  method: string;
  /** Path without query string, e.g. "/api/v1/wallet/balance". */
  path: string;
  actor: ActorContext;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  headers?: Record<string, string | undefined>;
}

export interface WalletHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface WalletRoute {
  method: "GET" | "POST";
  /** Pattern with :param segments, e.g. "/api/v1/wallet/escrow/:id/release". */
  pattern: string;
  permission: string;
  handler: (
    service: WalletService,
    req: WalletHttpRequest,
    params: Record<string, string>,
  ) => Promise<{ status: number; data: unknown }>;
}

function idempotencyKey(req: WalletHttpRequest): string {
  const fromHeader = req.headers?.["idempotency-key"] ?? req.headers?.["Idempotency-Key"];
  const fromBody = req.body?.["idempotencyKey"];
  return (typeof fromHeader === "string" ? fromHeader : typeof fromBody === "string" ? fromBody : "");
}

function str(body: Record<string, unknown> | undefined, field: string): string {
  const v = body?.[field];
  return typeof v === "string" ? v : "";
}

function num(body: Record<string, unknown> | undefined, field: string): number {
  const v = body?.[field];
  return typeof v === "number" ? v : Number.NaN;
}

/**
 * Steps 91-95 ledger routes, exported separately on purpose: shared
 * money-wiring mounts `walletRoutes` fail-closed (every route needs a
 * dotted gate mapped there), so adding these to `walletRoutes`
 * before the Coordinator maps their gates would break server
 * startup. The Coordinator follow-up is to mount this list with
 * gates tenant.wallet.read / platform.wallet.operate + OpenAPI.
 * `createWalletRouter` below already dispatches them.
 */
export const walletLedgerRoutes: WalletRoute[] = [
  {
    // Owner history with kind labels (bn/en), reason, reference and
    // correction links (steps 91-95). Shared wiring/OpenAPI for this
    // and the reversal route below is Coordinator follow-up.
    method: "GET",
    pattern: "/api/v1/wallet/ledger-history",
    permission: WALLET_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: await s.getLedgerHistory(req.actor, req.query?.["walletId"] ?? "", {
        limit: req.query?.["limit"] ? Number(req.query["limit"]) : undefined,
        cursor: req.query?.["cursor"],
      }),
    }),
  },
  {
    // Ops-only correction: posts an inverse transaction, never edits
    // or deletes the original. Reason + idempotency key required.
    method: "POST",
    pattern: "/api/v1/wallet/ledger/:id/reverse",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 201,
      data: await s.reverseTransaction(req.actor, {
        transactionId: params["id"] ?? "",
        reason: str(req.body, "reason"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
];

export const walletRoutes: WalletRoute[] = [
  {
    method: "POST",
    pattern: "/api/v1/wallet/account",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      data: await s.openWallet(req.actor, { currency: str(req.body, "currency") }),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/wallet/balance",
    permission: WALLET_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: await s.getBalance(req.actor, req.query?.["walletId"] ?? ""),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/wallet/statement",
    permission: WALLET_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: await s.getStatement(req.actor, req.query?.["walletId"] ?? "", {
        limit: req.query?.["limit"] ? Number(req.query["limit"]) : undefined,
        cursor: req.query?.["cursor"],
      }),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/wallet/limits",
    permission: WALLET_PERMISSIONS.read,
    handler: async (s, req) => {
      const wallet = await s.getWallet(req.actor, req.query?.["walletId"] ?? "");
      return {
        status: 200,
        data: {
          walletId: wallet.id,
          status: wallet.status,
          kycTier: wallet.kycTier,
          limits: wallet.limits,
          freezeReason: wallet.freezeReason,
          appealPath: wallet.appealPath,
        },
      };
    },
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/topups",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      data: await s.createTopup(req.actor, {
        walletId: str(req.body, "walletId"),
        amountMinor: num(req.body, "amountMinor"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/topups/:id/confirm",
    permission: WALLET_PERMISSIONS.providerCallback,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.confirmTopup(req.actor, {
        topupId: params["id"] ?? "",
        confirmationRef: str(req.body, "confirmationRef"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/transfers",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      data: await s.transfer(req.actor, {
        fromWalletId: str(req.body, "fromWalletId"),
        toWalletId: str(req.body, "toWalletId"),
        amountMinor: num(req.body, "amountMinor"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/escrow",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      data: await s.createEscrow(req.actor, {
        buyerWalletId: str(req.body, "buyerWalletId"),
        sellerWalletId: str(req.body, "sellerWalletId"),
        amountMinor: num(req.body, "amountMinor"),
        reference: str(req.body, "reference"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/escrow/:id/release",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.releaseEscrow(req.actor, params["id"] ?? "", idempotencyKey(req)),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/escrow/:id/refund",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.refundEscrow(req.actor, params["id"] ?? "", idempotencyKey(req)),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/escrow/:id/dispute",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.disputeEscrow(req.actor, params["id"] ?? ""),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/escrow/:id/resolve",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => {
      const decision = str(req.body, "decision");
      if (decision !== "release" && decision !== "refund") {
        throw new WalletError("VALIDATION_FAILED", { field: "decision" });
      }
      return {
        status: 200,
        data: await s.resolveEscrow(req.actor, params["id"] ?? "", decision, idempotencyKey(req)),
      };
    },
  },
  {
    // SEC-03 destination flow: owner registers (service requires fresh
    // step-up), platform ops verify/reject, owner/ops disable. Any
    // `verified: true` in a body is ignored — status is server state.
    method: "POST",
    pattern: "/api/v1/wallet/payout-destinations",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      data: await s.addPayoutDestination(req.actor, {
        destinationRef: str(req.body, "destinationRef"),
        label: typeof req.body?.["label"] === "string" ? req.body["label"] : null,
        last4: typeof req.body?.["last4"] === "string" ? req.body["last4"] : null,
      }),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/wallet/payout-destinations",
    permission: WALLET_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: { destinations: await s.listPayoutDestinations(req.actor) },
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/payout-destinations/:id/verify",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.verifyPayoutDestination(
        req.actor, params["id"] ?? "", str(req.body, "verificationRef")),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/payout-destinations/:id/reject",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.rejectPayoutDestination(
        req.actor, params["id"] ?? "", str(req.body, "reason")),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/payout-destinations/:id/disable",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.disablePayoutDestination(req.actor, params["id"] ?? ""),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/payouts",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      // Step-up + destination ownership are read by the service from the
      // host-bound actor context only. Any `stepUpVerified` /
      // `destinationOwnershipVerified` fields in the body are ignored —
      // trusting them let any client self-certify a payout (Wave9).
      data: await s.requestPayout(req.actor, {
        walletId: str(req.body, "walletId"),
        amountMinor: num(req.body, "amountMinor"),
        destinationRef: str(req.body, "destinationRef"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/payouts/:id/execute",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.executePayout(req.actor, params["id"] ?? "", idempotencyKey(req)),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/payouts/:id/reject",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.rejectPayout(req.actor, params["id"] ?? "", idempotencyKey(req)),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/wallet/points",
    permission: WALLET_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: await s.getPoints(req.actor, req.query?.["walletId"] ?? ""),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/points/earn",
    permission: WALLET_PERMISSIONS.points,
    handler: async (s, req) => ({
      status: 200,
      data: await s.earnPoints(req.actor, {
        walletId: str(req.body, "walletId"),
        points: num(req.body, "points"),
        reason: str(req.body, "reason"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/points/spend",
    permission: WALLET_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 200,
      data: await s.spendPoints(req.actor, {
        walletId: str(req.body, "walletId"),
        points: num(req.body, "points"),
        reason: str(req.body, "reason"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/:id/freeze",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.freezeWallet(req.actor, params["id"] ?? "", {
        reason: str(req.body, "reason"),
        appealPath: str(req.body, "appealPath"),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/wallet/:id/unfreeze",
    permission: WALLET_PERMISSIONS.ops,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.unfreezeWallet(req.actor, params["id"] ?? ""),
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
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(actual);
    else if (p !== actual) return null;
  }
  return params;
}

/** Dispatch one request; unknown route = honest 404, missing permission = 403. */
export function createWalletRouter(
  service: WalletService,
): (req: WalletHttpRequest) => Promise<WalletHttpResponse> {
  return async (req) => {
    const requestId = req.actor.requestId;
    try {
      for (const route of [...walletLedgerRoutes, ...walletRoutes]) {
        if (route.method !== req.method) continue;
        const params = matchPattern(route.pattern, req.path);
        if (!params) continue;
        const allowed =
          req.actor.permissions.includes(route.permission) ||
          // Ops may read/act for support; service still enforces ownership rules.
          (route.permission === WALLET_PERMISSIONS.read &&
            req.actor.permissions.includes(WALLET_PERMISSIONS.ops)) ||
          (route.permission === WALLET_PERMISSIONS.providerCallback &&
            req.actor.permissions.includes(WALLET_PERMISSIONS.ops)) ||
          (route.permission === WALLET_PERMISSIONS.points &&
            req.actor.permissions.includes(WALLET_PERMISSIONS.ops));
        if (!allowed) throw new WalletError("FORBIDDEN", { permission: route.permission });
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
      if (err instanceof WalletError) {
        return { status: err.status, body: walletErrorBody(err, requestId) };
      }
      throw err;
    }
  };
}
