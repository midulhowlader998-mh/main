/**
 * Billing HTTP contract (architecture 04): /api/v1 prefix, declared
 * permission per endpoint, idempotency key on money writes, paginated
 * lists, bn/en error envelope with requestId.
 *
 * The webhook route is the one exception to session auth: it is
 * authenticated by the gateway signature over the raw body, verified in
 * the adapter before anything is trusted. The shared server layer must
 * pass the RAW body (not re-serialized JSON) and the signature header.
 */
import { BillingError, billingErrorBody } from "./errors.ts";
import { BILLING_PERMISSIONS, BillingService } from "./service.ts";
import type { ActorContext, PriceInterval } from "./types.ts";

export interface BillingHttpRequest {
  method: string;
  path: string;
  actor: ActorContext;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  headers?: Record<string, string | undefined>;
  /** Raw request body for webhook signature verification. */
  rawBody?: string;
}

export interface BillingHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface BillingRoute {
  method: "GET" | "POST";
  pattern: string;
  /** Permission string, or "public:signature-verified" for gateway webhooks. */
  permission: string;
  handler: (
    service: BillingService,
    req: BillingHttpRequest,
    params: Record<string, string>,
  ) => Promise<{ status: number; data: unknown }>;
}

function idempotencyKey(req: BillingHttpRequest): string {
  const fromHeader = req.headers?.["idempotency-key"] ?? req.headers?.["Idempotency-Key"];
  const fromBody = req.body?.["idempotencyKey"];
  return typeof fromHeader === "string" ? fromHeader : typeof fromBody === "string" ? fromBody : "";
}

function str(body: Record<string, unknown> | undefined, field: string): string {
  const v = body?.[field];
  return typeof v === "string" ? v : "";
}

function num(body: Record<string, unknown> | undefined, field: string): number {
  const v = body?.[field];
  return typeof v === "number" ? v : Number.NaN;
}

export const billingRoutes: BillingRoute[] = [
  {
    method: "GET",
    pattern: "/api/v1/billing/prices",
    permission: BILLING_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: await s.listPrices(req.actor, {
        limit: req.query?.["limit"] ? Number.parseInt(req.query["limit"], 10) : undefined,
        cursor: req.query?.["cursor"],
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/prices",
    permission: BILLING_PERMISSIONS.seller,
    handler: async (s, req) => ({
      status: 201,
      data: await s.createPrice(req.actor, {
        productRef: str(req.body, "productRef"),
        currency: str(req.body, "currency"),
        amountMinor: num(req.body, "amountMinor"),
        interval: str(req.body, "interval") as PriceInterval,
        taxRateBps: typeof req.body?.["taxRateBps"] === "number" ? num(req.body, "taxRateBps") : undefined,
        taxInclusive: req.body?.["taxInclusive"] === true,
        // Seller/ops route only: the plan's trial offer is defined here.
        trialDays: typeof req.body?.["trialDays"] === "number" ? num(req.body, "trialDays") : undefined,
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/checkout-sessions",
    permission: BILLING_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      data: await s.createCheckout(req.actor, {
        priceId: str(req.body, "priceId"),
        subscriptionId: str(req.body, "subscriptionId") || undefined,
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/payment-intents",
    permission: BILLING_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      data: await s.createPaymentIntent(req.actor, {
        checkoutSessionId: str(req.body, "checkoutSessionId"),
        gatewayId: str(req.body, "gatewayId"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/webhooks/:gateway",
    permission: "public:signature-verified",
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.handleWebhook(params["gateway"] ?? "", {
        rawBody: req.rawBody ?? "",
        signature: req.headers?.["x-webhook-signature"] ?? req.headers?.["X-Webhook-Signature"] ?? "",
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/subscriptions",
    permission: BILLING_PERMISSIONS.write,
    handler: async (s, req) => ({
      status: 201,
      // Any `trialDays` in the buyer body is ignored: trial length is
      // the seller-set price.trialDays, once per account+product (Wave9).
      data: await s.createSubscription(req.actor, {
        priceId: str(req.body, "priceId"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/subscriptions/:id/cancel",
    permission: BILLING_PERMISSIONS.write,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.cancelSubscription(req.actor, params["id"] ?? "", {
        atPeriodEnd: req.body?.["atPeriodEnd"] === true,
      }),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/billing/invoices",
    permission: BILLING_PERMISSIONS.read,
    handler: async (s, req) => ({
      status: 200,
      data: await s.listInvoices(req.actor, {
        limit: req.query?.["limit"] ? Number.parseInt(req.query["limit"], 10) : undefined,
        cursor: req.query?.["cursor"],
      }),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/billing/invoices/:id",
    permission: BILLING_PERMISSIONS.read,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.getInvoice(req.actor, params["id"] ?? ""),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/refunds",
    permission: BILLING_PERMISSIONS.ops,
    handler: async (s, req) => ({
      status: 201,
      data: await s.createRefund(req.actor, {
        paymentIntentId: str(req.body, "paymentIntentId"),
        amountMinor: num(req.body, "amountMinor"),
        reason: str(req.body, "reason"),
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/billing/splits",
    permission: BILLING_PERMISSIONS.seller,
    handler: async (s, req) => ({
      status: 201,
      data: await s.recordSplit(req.actor, {
        orderRef: str(req.body, "orderRef"),
        totalMinor: num(req.body, "totalMinor"),
        currency: str(req.body, "currency"),
        shares: Array.isArray(req.body?.["shares"])
          ? (req.body["shares"] as { partyId: string; bps: number }[])
          : [],
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/billing/splits/:orderRef",
    permission: BILLING_PERMISSIONS.read,
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.getSplit(req.actor, params["orderRef"] ?? ""),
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

export function createBillingRouter(
  service: BillingService,
): (req: BillingHttpRequest) => Promise<BillingHttpResponse> {
  return async (req) => {
    const requestId = req.actor.requestId;
    try {
      for (const route of billingRoutes) {
        if (route.method !== req.method) continue;
        const params = matchPattern(route.pattern, req.path);
        if (!params) continue;
        const allowed =
          route.permission === "public:signature-verified" ||
          req.actor.permissions.includes(route.permission) ||
          (route.permission === BILLING_PERMISSIONS.read &&
            req.actor.permissions.includes(BILLING_PERMISSIONS.ops)) ||
          (route.permission === BILLING_PERMISSIONS.write &&
            req.actor.permissions.includes(BILLING_PERMISSIONS.ops)) ||
          (route.permission === BILLING_PERMISSIONS.seller &&
            req.actor.permissions.includes(BILLING_PERMISSIONS.ops));
        if (!allowed) throw new BillingError("FORBIDDEN", { permission: route.permission });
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
      if (err instanceof BillingError) {
        return { status: err.status, body: billingErrorBody(err, requestId) };
      }
      throw err;
    }
  };
}
