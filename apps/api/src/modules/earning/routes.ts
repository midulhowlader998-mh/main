// Framework-agnostic HTTP route table for the earning module.
// The integrator mounts these on whatever server the API app uses:
// match method+pattern, build a RouteContext from the authenticated
// session (actorId + roles come from identity/RBAC, never from the body),
// call handler, send {status, body}. Every route declares its permission.

import { DomainError, fail } from "./errors.ts";
import type { EarningService } from "./service.ts";
import { PLATFORM_ACCOUNT } from "./types.ts";

export interface RouteContext {
  actorId: string | null; // null = unauthenticated
  roles: string[]; // e.g. ["platform_admin"]
  params: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
}

export interface RouteResult {
  status: number;
  body: unknown;
}

export interface Route {
  method: "GET" | "POST" | "PATCH";
  pattern: string; // /api/v1/earning/listings/:slug
  permission: string; // declared permission, checked by integrator + handler
  handler: (ctx: RouteContext) => Promise<RouteResult>;
}

function actor(ctx: RouteContext): string {
  if (!ctx.actorId) fail("FORBIDDEN", "sign-in required", "লগইন আবশ্যক");
  return ctx.actorId as string;
}

function platformActor(ctx: RouteContext): string {
  const id = actor(ctx);
  if (!ctx.roles.includes("platform_admin")) {
    fail("FORBIDDEN", "platform admin permission required", "প্ল্যাটফর্ম প্রশাসকের অনুমতি আবশ্যক");
  }
  return id;
}

// Async: in write-through mode mutating service methods resolve only
// after PostgreSQL accepted the write (Wave 18); reads resolve at once.
const ok = async (body: unknown): Promise<RouteResult> =>
  ({ status: 200, body: await body });
const created = async (body: unknown): Promise<RouteResult> =>
  ({ status: 201, body: await body });
const num = (v: string | undefined): number | undefined => (v === undefined ? undefined : Number(v));

export function earningRoutes(svc: EarningService): Route[] {
  return [
    // Catalog (public read)
    {
      method: "GET", pattern: "/api/v1/earning/listings", permission: "public",
      handler: (ctx) => ok(svc.listPublishedListings({
        category: ctx.query.category, sellerId: ctx.query.sellerId, currency: ctx.query.currency,
        maxPriceMinor: num(ctx.query.maxPriceMinor), search: ctx.query.search,
        page: num(ctx.query.page), pageSize: num(ctx.query.pageSize),
      })),
    },
    {
      method: "GET", pattern: "/api/v1/earning/listings/:slug", permission: "public",
      handler: (ctx) => {
        const listing = svc.getListingBySlug(ctx.params.slug);
        if (listing.status !== "published" && listing.sellerId !== ctx.actorId) {
          fail("NOT_FOUND", "listing not found", "পণ্য পাওয়া যায়নি");
        }
        return ok(listing);
      },
    },
    {
      method: "GET", pattern: "/api/v1/earning/listings/:id/reviews", permission: "public",
      handler: (ctx) => ok(svc.listReviews(ctx.params.id, num(ctx.query.page), num(ctx.query.pageSize))),
    },

    // Seller listings
    {
      method: "POST", pattern: "/api/v1/earning/listings", permission: "earning.listing.create",
      handler: (ctx) => created(svc.createListing(actor(ctx), ctx.body as never)),
    },
    {
      method: "GET", pattern: "/api/v1/earning/my/listings", permission: "earning.listing.own.read",
      handler: (ctx) => ok(svc.listSellerListings(actor(ctx), num(ctx.query.page), num(ctx.query.pageSize))),
    },
    {
      method: "PATCH", pattern: "/api/v1/earning/listings/:id", permission: "earning.listing.own.update",
      handler: (ctx) => ok(svc.updateListing(actor(ctx), ctx.params.id, ctx.body as never)),
    },
    {
      method: "POST", pattern: "/api/v1/earning/listings/:id/submit", permission: "earning.listing.own.submit",
      handler: (ctx) => ok(svc.submitForReview(actor(ctx), ctx.params.id)),
    },
    {
      method: "POST", pattern: "/api/v1/earning/listings/:id/archive", permission: "earning.listing.own.archive",
      handler: (ctx) => ok(svc.archiveListing(actor(ctx), ctx.params.id)),
    },

    // Platform review / moderation of listings
    {
      method: "POST", pattern: "/api/v1/earning/admin/listings/:id/review", permission: "platform.listing.review",
      handler: (ctx) => ok(svc.reviewListing(
        platformActor(ctx), ctx.params.id,
        ctx.body.decision as "approve" | "reject", String(ctx.body.note ?? ""),
      )),
    },
    {
      method: "POST", pattern: "/api/v1/earning/admin/listings/:id/suspend", permission: "platform.listing.suspend",
      handler: (ctx) => ok(svc.suspendListing(platformActor(ctx), ctx.params.id, String(ctx.body.reason ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/earning/admin/listings/:id/reinstate", permission: "platform.listing.suspend",
      handler: (ctx) => ok(svc.reinstateListing(platformActor(ctx), ctx.params.id)),
    },
    {
      method: "POST", pattern: "/api/v1/earning/admin/reviews/:id/visibility", permission: "platform.review.moderate",
      handler: (ctx) => ok(svc.setReviewVisibility(platformActor(ctx), ctx.params.id, ctx.body.visible === true)),
    },

    // Coupons
    {
      method: "POST", pattern: "/api/v1/earning/coupons", permission: "earning.coupon.create",
      handler: (ctx) => created(svc.createCoupon(actor(ctx), ctx.body as never)),
    },
    {
      method: "POST", pattern: "/api/v1/earning/coupons/:id/active", permission: "earning.coupon.own.update",
      handler: (ctx) => ok(svc.setCouponActive(actor(ctx), ctx.params.id, ctx.body.active === true)),
    },

    // Orders
    {
      method: "POST", pattern: "/api/v1/earning/orders", permission: "earning.order.create",
      handler: (ctx) => created(svc.createOrder(actor(ctx), ctx.body as never)),
    },
    {
      method: "GET", pattern: "/api/v1/earning/orders/:id", permission: "earning.order.party.read",
      handler: (ctx) => ok(svc.getOrderForActor(
        ctx.roles.includes("platform_admin") ? PLATFORM_ACCOUNT : actor(ctx), ctx.params.id,
      )),
    },
    {
      method: "GET", pattern: "/api/v1/earning/my/orders", permission: "earning.order.own.read",
      handler: (ctx) => ok(svc.listOrders(
        actor(ctx), ctx.query.role === "seller" ? "seller" : "buyer",
        num(ctx.query.page), num(ctx.query.pageSize),
      )),
    },
    {
      method: "POST", pattern: "/api/v1/earning/orders/:id/cancel", permission: "earning.order.own.cancel",
      handler: (ctx) => ok(svc.cancelOrder(actor(ctx), ctx.params.id)),
    },
    {
      method: "POST", pattern: "/api/v1/earning/orders/:id/confirm-receipt", permission: "earning.order.own.receipt",
      handler: (ctx) => ok(svc.confirmReceipt(actor(ctx), ctx.params.id)),
    },
    {
      // Server-to-server only: the payments module calls the service method
      // after verifying the provider webhook. Never exposed to buyers.
      method: "POST", pattern: "/api/v1/earning/internal/orders/:id/payment-confirmed",
      permission: "internal.payments.confirm",
      handler: (ctx) => {
        if (!ctx.roles.includes("internal_payments")) {
          fail("FORBIDDEN", "internal payments caller required", "অভ্যন্তরীণ পেমেন্ট কলার আবশ্যক");
        }
        return ok(svc.confirmPayment(ctx.params.id, ctx.body as never));
      },
    },
    {
      method: "POST", pattern: "/api/v1/earning/orders/:id/refund", permission: "earning.order.seller.refund",
      handler: (ctx) => created(svc.refundOrder(
        ctx.roles.includes("platform_admin") ? PLATFORM_ACCOUNT : actor(ctx),
        ctx.params.id, ctx.body as never,
      )),
    },
    {
      method: "GET", pattern: "/api/v1/earning/my/entitlements", permission: "earning.entitlement.own.read",
      handler: (ctx) => ok(svc.listEntitlements(actor(ctx))),
    },

    // Balance / ledger / payouts
    {
      method: "GET", pattern: "/api/v1/earning/my/balance", permission: "earning.balance.own.read",
      handler: (ctx) => ok(svc.balanceOf(actor(ctx), ctx.query.currency ?? "BDT")),
    },
    {
      method: "GET", pattern: "/api/v1/earning/my/ledger", permission: "earning.ledger.own.read",
      handler: (ctx) => ok(svc.listLedger(actor(ctx), ctx.query.currency, num(ctx.query.page), num(ctx.query.pageSize))),
    },
    {
      method: "POST", pattern: "/api/v1/earning/my/payouts", permission: "earning.payout.own.request",
      handler: (ctx) => created(svc.requestPayout(actor(ctx), ctx.body as never)),
    },
    {
      method: "GET", pattern: "/api/v1/earning/my/payouts", permission: "earning.payout.own.read",
      handler: (ctx) => ok(svc.listPayouts(actor(ctx), num(ctx.query.page), num(ctx.query.pageSize))),
    },
    {
      method: "POST", pattern: "/api/v1/earning/admin/payouts/:id/approve", permission: "platform.payout.decide",
      handler: (ctx) => ok(svc.approvePayout(platformActor(ctx), ctx.params.id)),
    },
    {
      method: "POST", pattern: "/api/v1/earning/admin/payouts/:id/reject", permission: "platform.payout.decide",
      handler: (ctx) => ok(svc.rejectPayout(platformActor(ctx), ctx.params.id, String(ctx.body.reason ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/earning/admin/payouts/:id/paid", permission: "platform.payout.decide",
      handler: (ctx) => ok(svc.markPayoutPaid(platformActor(ctx), ctx.params.id, String(ctx.body.providerRef ?? ""))),
    },

    // Affiliate
    {
      method: "POST", pattern: "/api/v1/earning/affiliate/register", permission: "earning.affiliate.register",
      handler: (ctx) => created(svc.registerAffiliate(actor(ctx), ctx.body.code as string | undefined)),
    },
    {
      method: "GET", pattern: "/api/v1/earning/my/affiliate", permission: "earning.affiliate.own.read",
      handler: (ctx) => ok(svc.affiliateStats(actor(ctx))),
    },

    // Reviews
    {
      method: "POST", pattern: "/api/v1/earning/reviews", permission: "earning.review.create",
      handler: (ctx) => created(svc.createReview(actor(ctx), ctx.body as never)),
    },
    {
      method: "PATCH", pattern: "/api/v1/earning/reviews/:id", permission: "earning.review.own.update",
      handler: (ctx) => ok(svc.updateReview(actor(ctx), ctx.params.id, ctx.body as never)),
    },
    {
      method: "POST", pattern: "/api/v1/earning/reviews/:id/reply", permission: "earning.review.seller.reply",
      handler: (ctx) => ok(svc.replyToReview(actor(ctx), ctx.params.id, String(ctx.body.text ?? ""))),
    },
  ];
}

/** Match + dispatch helper so the integrator (and tests) need no framework. */
export async function dispatchEarning(
  svc: EarningService,
  method: string,
  path: string,
  ctx: Omit<RouteContext, "params">,
): Promise<RouteResult> {
  try {
    for (const route of earningRoutes(svc)) {
      if (route.method !== method) continue;
      const params = matchPattern(route.pattern, path);
      if (params) return await route.handler({ ...ctx, params });
    }
    return { status: 404, body: { error: { code: "NOT_FOUND", message: "route not found", messageBn: "পথ পাওয়া যায়নি" } } };
  } catch (err) {
    if (err instanceof DomainError) {
      return { status: err.httpStatus, body: { error: { code: err.code, message: err.message, messageBn: err.messageBn } } };
    }
    throw err;
  }
}

export function matchPattern(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean);
  const a = path.split("/").filter(Boolean);
  if (p.length !== a.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(":")) params[p[i].slice(1)] = decodeURIComponent(a[i]);
    else if (p[i] !== a[i]) return null;
  }
  return params;
}
