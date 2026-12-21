/**
 * earning core-route OpenAPI schema overrides (35 operations —
 * every mounted earning route, Wave 29). Read from
 * server/ai-earning-wiring.js (body/query allowlists, public
 * redaction, raw-destination rejection, role-grant derivation)
 * and modules/earning routes.ts / listings.ts / coupons.ts /
 * orders.ts / ledger.ts / affiliate.ts / reviews.ts / errors.ts /
 * types.ts / kill-switch.ts.
 *
 * Honest money: the internal payment-confirmed route is NOT
 * mounted over HTTP, so a paid order stays pending_payment until
 * the host confirms a real gateway webhook in-process; free
 * orders settle with no provider. Refunds and payout-paid record
 * ledger debits / an operator-supplied provider reference — this
 * module collects and sends no money. Timestamps are epoch-ms
 * integers. Provenance/honesty rules are in the aggregator
 * header, ../openapi-overrides.js.
 */
import {
  arr, bool, enabledKillSwitchBody, enumOf, err, int, jsonBody,
  killSwitchRecord, killSwitchSnapshot, noBody, num, nullableStr,
  obj, ok, pageOf, queryParam, str,
} from "./helpers.js";

const EARNING_FLAGS = ["module", "listings", "orders", "payouts", "reviews"];
const epochMs = (description) => int({
  minimum: 0, description: description ?? "Epoch milliseconds.",
});
const nullableEpochMs = () => ({
  type: ["integer", "null"], minimum: 0,
  description: "Epoch milliseconds or null.",
});
const currency = str({
  pattern: "^[A-Z]{3}$",
  description: "Uppercase ISO code (e.g. BDT); lowercase is refused, never uppercased.",
});
const minor = (description, minimum = 0) => int({
  minimum, description: description ??
    "Integer minor units (poisha/cents); fractions are refused, never rounded.",
});
const pageParams = [
  queryParam("page", { type: "string" },
    "Read with Number(); a non-integer or < 1 value is coerced to page 1, never an error."),
  queryParam("pageSize", { type: "string" },
    "Read with Number(); default 20, integers clamped to 1-100, non-integers fall back to 20."),
];

const listingProps = {
  id: str(),
  slug: str({ description: "Derived from the title at creation; immutable." }),
  title: str({ maxLength: 160 }),
  description: str({ maxLength: 10000 }),
  category: enumOf(["course", "ebook", "software", "template",
    "theme", "plugin", "audio", "video", "design_asset",
    "consulting", "other_digital"], {
    description: "Digital only — there is no physical-goods category.",
  }),
  priceMinor: minor("Integer minor units; 0 means free."),
  currency,
  affiliateBps: int({ minimum: 0, maximum: 10000, description: "Affiliate commission in basis points of the paid amount." }),
  status: enumOf(["draft", "in_review", "published", "rejected",
    "suspended", "archived"]),
  ratingCount: int({ minimum: 0, description: "Visible reviews only." }),
  ratingAverage: num({ minimum: 0, maximum: 5, description: "0 when unrated; otherwise 1-5, 2dp." }),
  createdAt: epochMs(), updatedAt: epochMs(),
  publishedAt: nullableEpochMs(),
};
const listing = obj(
  [...Object.keys(listingProps), "sellerId", "reviewNote"],
  {
    ...listingProps,
    sellerId: str(),
    reviewNote: str({ description: "Review/suspension note; cleared on submit/reinstate." }),
  },
);
const publicListing = obj(Object.keys(listingProps), {
  ...listingProps,
  sellerId: str({ description: "Present only when the caller is the seller reading their own listing by slug; stripped for everyone else." }),
  reviewNote: str({ description: "Present only for the seller's own slug read; stripped otherwise." }),
});
const coupon = obj(
  ["id", "sellerId", "listingId", "code", "kind", "value",
    "currency", "minSpendMinor", "maxRedemptions", "reservedCount",
    "redeemedCount", "startsAt", "endsAt", "active", "createdAt"],
  {
    id: str(), sellerId: str(),
    listingId: nullableStr({ description: "Null = applies to every listing of this seller." }),
    code: str({ description: "Stored uppercase." }),
    kind: enumOf(["percent", "fixed"]),
    value: int({ minimum: 1, description: "percent: basis points (1000 = 10%); fixed: minor units." }),
    currency,
    minSpendMinor: minor(),
    maxRedemptions: { type: ["integer", "null"], minimum: 1 },
    reservedCount: int({ minimum: 0, description: "Slots held by unpaid orders." }),
    redeemedCount: int({ minimum: 0 }),
    startsAt: epochMs(), endsAt: epochMs(),
    active: bool(), createdAt: epochMs(),
  },
);
const orderProps = {
  id: str(), buyerId: str(), sellerId: str(), listingId: str(),
  listingTitle: str({ description: "Snapshot; later edits never rewrite history." }),
  currency,
  listPriceMinor: minor(), discountMinor: minor(),
  totalMinor: minor("listPriceMinor - discountMinor; 0 settles free immediately."),
  platformFeeMinor: minor(), affiliateMinor: minor(),
  sellerMinor: minor("platform + affiliate + seller always equals totalMinor exactly."),
  affiliateId: nullableStr(), couponId: nullableStr(),
  status: enumOf(["pending_payment", "paid", "cancelled", "expired",
    "partially_refunded", "refunded"]),
  refundedMinor: minor(),
  createdAt: epochMs(),
  expiresAt: epochMs({ description: "Unpaid orders expire (default TTL 30 min), releasing the coupon slot." }),
  paidAt: nullableEpochMs(),
  receiptConfirmedAt: nullableEpochMs(),
};
const order = obj(Object.keys(orderProps), {
  ...orderProps,
  providerRef: nullableStr({
    description: "Present only for a platform refund-grant reader; stripped for buyer/seller. Set only on real payment confirmation (\"free\" for zero-total orders).",
  }),
  idempotencyKey: str({
    description: "Present only for a platform refund-grant reader; stripped for buyer/seller.",
  }),
});
const reviewProps = {
  id: str(), listingId: str(),
  rating: int({ minimum: 1, maximum: 5 }),
  text: str({ maxLength: 2000 }),
  sellerReply: str({ maxLength: 2000 }),
  visible: bool(),
  createdAt: epochMs(), updatedAt: epochMs(),
};
const publicReview = obj(Object.keys(reviewProps), reviewProps);
const fullReview = obj(
  [...Object.keys(reviewProps), "orderId", "buyerId", "sellerId"],
  { ...reviewProps, orderId: str(), buyerId: str(), sellerId: str() },
);
const payout = obj(
  ["id", "userId", "amountMinor", "currency", "destinationRef",
    "status", "providerRef", "decisionNote", "createdAt",
    "decidedAt", "paidAt"],
  {
    id: str(), userId: str(),
    amountMinor: minor(undefined, 1),
    currency,
    destinationRef: str({ maxLength: 120, description: "Masked reference only; a full account/card number is rejected, never stored." }),
    status: enumOf(["requested", "approved", "paid", "rejected"]),
    providerRef: nullableStr({ description: "Set only when an operator records a real provider payment." }),
    decisionNote: str(),
    createdAt: epochMs(), decidedAt: nullableEpochMs(),
    paidAt: nullableEpochMs(),
  },
);
const disabled = (flag) => err(
  `503 MODULE_DISABLED — earning ${flag} (or module) kill-switch off; reads stay available.`);
const listingNotFound = err("404 NOT_FOUND — no such listing.");
const ownListing = {
  "403": err("403 FORBIDDEN — only the seller can do this to their listing."),
  "404": listingNotFound,
};

export const EARNING_OVERRIDES = Object.freeze({
  "GET /api/v1/earning/listings": {
    summary: "Public catalog of published digital listings",
    parameters: [
      queryParam("category", { type: "string" }, "Exact category filter; not validated."),
      queryParam("currency", { type: "string" }, "Exact currency filter; not validated."),
      queryParam("maxPriceMinor", { type: "string" },
        "Read with Number(); a non-numeric value becomes NaN and matches nothing."),
      queryParam("search", { type: "string" }, "Case-insensitive title/description substring."),
      ...pageParams,
    ],
    responses: {
      "200": ok("Published listings, newest first; sellerId/reviewNote stripped. A sellerId query is not read.", pageOf(publicListing)),
    },
  },
  "GET /api/v1/earning/listings/:slug": {
    summary: "Read a listing by slug (unpublished: seller only)",
    responses: {
      "200": ok("The listing; sellerId/reviewNote present only for the seller's own read.", publicListing),
      "404": err("404 NOT_FOUND — unknown slug, or an unpublished listing read by anyone but its seller."),
    },
  },
  "GET /api/v1/earning/listings/:id/reviews": {
    summary: "Visible reviews for a listing (public)",
    parameters: pageParams,
    responses: {
      "200": ok("Visible reviews, newest first, buyer/seller/order ids stripped. An unknown listing id is an empty page, not a 404.", pageOf(publicReview)),
    },
  },
  "POST /api/v1/earning/listings": {
    summary: "Create a draft digital listing",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "category", "priceMinor", "currency"],
      properties: {
        title: str({ maxLength: 160, description: "Trimmed, 1-160 chars." }),
        description: {
          type: ["string", "null"], maxLength: 10000,
          description: "Optional; absent/null becomes \"\". At least 20 chars are required before review submission.",
        },
        category: listingProps.category,
        priceMinor: minor("Integer minor units, >= 0; 0 means free."),
        currency,
        affiliateBps: int({
          minimum: 0, maximum: 10000,
          description: "Default 0; platform fee (default 1000bps) + affiliateBps must not exceed 10000.",
        }),
      },
    }, "Seller is the session account; body sellerId/status/slug are never read."),
    responses: {
      "201": ok("Draft listing; submit it for platform review to publish.", listing),
      "400": err("400 VALIDATION — title/category/price/currency/affiliateBps, or fee + commission over 100%."),
      "503": disabled("listings"),
    },
  },
  "GET /api/v1/earning/my/listings": {
    summary: "List the caller's own listings, any status",
    parameters: pageParams,
    responses: {
      "200": ok("Own listings, newest first.", pageOf(listing)),
    },
  },
  "PATCH /api/v1/earning/listings/:id": {
    summary: "Edit own listing (slug and currency immutable)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        title: str({ maxLength: 160 }),
        description: { type: ["string", "null"], maxLength: 10000, description: "Null clears to \"\"." },
        priceMinor: minor("Affects future orders only; orders snapshot."),
        affiliateBps: int({ minimum: 0, maximum: 10000 }),
      },
    }),
    responses: {
      "200": ok("Updated listing.", listing),
      "400": err("400 VALIDATION — field bounds or fee + commission over 100%."),
      ...ownListing,
      "409": err("409 INVALID_STATE — an archived or suspended listing cannot be edited."),
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/listings/:id/submit": {
    summary: "Submit a draft/rejected listing for platform review",
    requestBody: noBody(),
    responses: {
      "200": ok("In review; reviewNote cleared.", listing),
      "400": err("400 VALIDATION — description under 20 chars."),
      ...ownListing,
      "409": err("409 INVALID_STATE — only draft/rejected listings can be submitted."),
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/listings/:id/archive": {
    summary: "Archive own listing (buyer entitlements survive)",
    requestBody: noBody(),
    responses: {
      "200": ok("Archived; archiving again returns the same listing.", listing),
      ...ownListing,
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/admin/listings/:id/review": {
    summary: "Platform review: approve (publish) or reject a listing",
    requestBody: jsonBody({
      type: "object",
      properties: {
        decision: {
          type: "string",
          description: "\"approve\" publishes; \"reject\" rejects and requires a note. Any other value is treated as a rejection without the note requirement — send exactly approve or reject.",
        },
        note: {
          description: "String()-coerced (absent/null becomes \"\"), trimmed, stored as reviewNote.",
        },
      },
    }),
    responses: {
      "200": ok("Published (publishedAt set once) or rejected listing.", listing),
      "400": err("400 VALIDATION — rejection without a reason the seller can act on."),
      "403": err("403 FORBIDDEN — a seller cannot review their own listing."),
      "404": listingNotFound,
      "409": err("409 INVALID_STATE — listing is not awaiting review."),
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/admin/listings/:id/suspend": {
    summary: "Suspend a published listing (platform moderation)",
    requestBody: jsonBody({
      type: "object", required: ["reason"],
      properties: {
        reason: {
          description: "String()-coerced, then required non-empty <= 500 chars; stored as reviewNote.",
        },
      },
    }),
    responses: {
      "200": ok("Suspended listing.", listing),
      "400": err("400 VALIDATION — empty/overlong reason."),
      "403": err("403 FORBIDDEN — suspension is a platform action, not the seller's."),
      "404": listingNotFound,
      "409": err("409 INVALID_STATE — only a published listing can be suspended."),
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/admin/listings/:id/reinstate": {
    summary: "Reinstate a suspended listing (platform moderation)",
    requestBody: noBody(),
    responses: {
      "200": ok("Published again; reviewNote cleared.", listing),
      "403": err("403 FORBIDDEN — reinstatement is a platform action, not the seller's."),
      "404": listingNotFound,
      "409": err("409 INVALID_STATE — only a suspended listing can be reinstated."),
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/admin/reviews/:id/visibility": {
    summary: "Show/hide a review (platform moderation)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        visible: {
          description: "Only the JSON boolean true shows the review; anything else (incl. absent) hides it.",
        },
      },
    }),
    responses: {
      "200": ok("The full review (moderation view, ids included); the listing rating aggregate follows visible reviews.", fullReview),
      "403": err("403 FORBIDDEN — the buyer/seller of the review cannot moderate it."),
      "404": err("404 NOT_FOUND — no such review."),
      "503": disabled("reviews"),
    },
  },
  "POST /api/v1/earning/coupons": {
    summary: "Create a seller coupon",
    requestBody: jsonBody({
      type: "object",
      required: ["code", "kind", "value", "currency", "endsAt"],
      properties: {
        code: str({
          maxLength: 40,
          description: "Trimmed + uppercased, then ^[A-Z0-9][A-Z0-9_-]*$; unique per seller.",
        }),
        kind: enumOf(["percent", "fixed"]),
        value: int({
          minimum: 1,
          description: "percent: basis points 1-10000; fixed: minor units >= 1.",
        }),
        currency,
        listingId: {
          type: ["string", "null"],
          description: "Optional own listing (currency must match); absent/null/falsy applies to all the seller's listings.",
        },
        minSpendMinor: minor("Default 0."),
        maxRedemptions: {
          type: ["integer", "null"], minimum: 1,
          description: "Absent/null means unlimited; slots are reserved by unpaid orders.",
        },
        startsAt: epochMs("Optional; absent/null means now. Not otherwise validated."),
        endsAt: epochMs("Required; must be after startsAt."),
      },
    }),
    responses: {
      "201": ok("Active coupon.", coupon),
      "400": err("400 VALIDATION — code/kind/value/currency/window, or coupon currency != listing currency."),
      "403": err("403 FORBIDDEN — listingId belongs to another seller."),
      "404": listingNotFound,
      "409": err("409 CONFLICT — seller already has a coupon with this code."),
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/coupons/:id/active": {
    summary: "Activate/deactivate own coupon",
    requestBody: jsonBody({
      type: "object",
      properties: {
        active: {
          description: "Only the JSON boolean true activates; anything else deactivates.",
        },
      },
    }),
    responses: {
      "200": ok("Updated coupon.", coupon),
      "403": err("403 FORBIDDEN — only the coupon owner can change it."),
      "404": err("404 NOT_FOUND — no such coupon."),
      "503": disabled("listings"),
    },
  },
  "POST /api/v1/earning/orders": {
    summary: "Order a published listing (paid orders await real payment)",
    requestBody: jsonBody({
      type: "object", required: ["listingId", "idempotencyKey"],
      properties: {
        listingId: str({ maxLength: 128 }),
        couponCode: {
          type: ["string", "null"], maxLength: 40,
          description: "Optional; falsy is ignored, otherwise uppercased and validated against the listing (422 COUPON_INVALID / COUPON_EXHAUSTED).",
        },
        affiliateCode: {
          type: ["string", "null"], maxLength: 24,
          description: "Optional; falsy is ignored. Self/seller referral is 422 SELF_REFERRAL, a listing with affiliateBps 0 is 422 AFFILIATE_NOT_ENABLED, unknown code 404.",
        },
        idempotencyKey: str({
          maxLength: 128,
          description: "Required, trimmed 1-128 chars, scoped to the buyer: a replay returns the original order (still 201), whatever the other fields say.",
        }),
      },
    }, "Buyer is the session account. A zero-total order settles paid immediately (free); any other order stays pending_payment — no HTTP route can mark it paid, only the host confirming a verified gateway webhook in-process."),
    responses: {
      "201": ok("Order created or idempotent replay; providerRef/idempotencyKey stripped.", order),
      "400": err("400 VALIDATION — listingId/idempotencyKey/couponCode/affiliateCode shape."),
      "404": err("404 NOT_FOUND — listing or affiliate code."),
      "409": err("409 INVALID_STATE — listing is not published."),
      "422": err("422 SELF_PURCHASE / COUPON_INVALID / COUPON_EXHAUSTED / SELF_REFERRAL / AFFILIATE_NOT_ENABLED."),
      "503": disabled("orders"),
    },
  },
  "GET /api/v1/earning/orders/:id": {
    summary: "Read an order as buyer, seller, or platform refund operator",
    responses: {
      "200": ok("The order; providerRef/idempotencyKey present only for the platform refund-grant reader.", order),
      "404": err("404 NOT_FOUND — unknown order or caller is neither party nor platform (no existence leak)."),
    },
  },
  "GET /api/v1/earning/my/orders": {
    summary: "List the caller's orders as buyer or seller",
    parameters: [
      queryParam("role", { type: "string" },
        "\"seller\" lists sales; anything else (incl. absent) lists purchases."),
      ...pageParams,
    ],
    responses: {
      "200": ok("Orders, newest first; providerRef/idempotencyKey stripped.", pageOf(order)),
    },
  },
  "POST /api/v1/earning/orders/:id/cancel": {
    summary: "Cancel an unpaid order (buyer)",
    requestBody: noBody(),
    responses: {
      "200": ok("Cancelled; coupon slot released.", order),
      "403": err("403 FORBIDDEN — only the buyer can cancel."),
      "404": err("404 NOT_FOUND — no such order."),
      "409": err("409 INVALID_STATE — only pending_payment can cancel; paid orders refund instead."),
      "503": err("503 MODULE_DISABLED — module kill-switch off (money-unwinding rides module only)."),
    },
  },
  "POST /api/v1/earning/orders/:id/confirm-receipt": {
    summary: "Confirm receipt; earnings hold ends early (buyer)",
    requestBody: noBody(),
    responses: {
      "200": ok("Receipt confirmed (repeat calls return the same order).", order),
      "403": err("403 FORBIDDEN — only the buyer can confirm receipt."),
      "404": err("404 NOT_FOUND — no such order."),
      "409": err("409 INVALID_STATE — receipt only on a paid/partially-refunded order."),
      "503": err("503 MODULE_DISABLED — module kill-switch off."),
    },
  },
  "POST /api/v1/earning/orders/:id/refund": {
    summary: "Refund an order, full or partial (seller or platform)",
    requestBody: jsonBody({
      type: "object",
      required: ["amountMinor", "reason", "idempotencyKey"],
      properties: {
        amountMinor: minor("Integer minor units, >= 1, at most the still-refundable remainder.", 1),
        reason: str({ maxLength: 500, description: "Trimmed, 1-500 chars." }),
        idempotencyKey: str({
          maxLength: 128,
          description: "Scoped to the order: a replay returns the original refund (still 201).",
        }),
      },
    }, "Records the refund and mirroring ledger debits (seller/platform/affiliate shares reverse exactly; a full refund revokes the entitlement). No gateway refund is executed by this module."),
    responses: {
      "201": ok("Refund recorded or idempotent replay.", obj(
        ["id", "orderId", "amountMinor", "reason", "actorId",
          "idempotencyKey", "createdAt"],
        {
          id: str(), orderId: str(),
          amountMinor: minor(undefined, 1),
          reason: str(),
          actorId: str({ description: "Seller id, or \"platform\" for a platform refund." }),
          idempotencyKey: str(),
          createdAt: epochMs(),
        })),
      "400": err("400 VALIDATION — amount/reason/key, or amount over the refundable remainder."),
      "403": err("403 FORBIDDEN — only the seller or the platform can refund."),
      "404": err("404 NOT_FOUND — no such order."),
      "409": err("409 INVALID_STATE — only paid/partially-refunded orders refund."),
      "503": err("503 MODULE_DISABLED — module kill-switch off."),
    },
  },
  "GET /api/v1/earning/my/entitlements": {
    summary: "List the caller's live entitlements",
    responses: {
      "200": ok("Non-revoked entitlements, newest first (data is the array itself).", arr(obj(
        ["id", "buyerId", "listingId", "orderId", "grantedAt", "revokedAt"],
        {
          id: str(), buyerId: str(), listingId: str(), orderId: str(),
          grantedAt: epochMs(),
          revokedAt: nullableEpochMs({ description: "Always null here; revoked entitlements are excluded." }),
        }))),
    },
  },
  "GET /api/v1/earning/my/balance": {
    summary: "Available (post-hold) and pending balance",
    parameters: [
      queryParam("currency", { type: "string" },
        "Default BDT; must match ^[A-Z]{3}$ or 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Balance counted from the ledger.", obj(
        ["currency", "availableMinor", "pendingMinor"],
        {
          currency,
          availableMinor: int({ description: "Withdrawable now; may be negative after a post-payout refund." }),
          pendingMinor: int({ minimum: 0, description: "Earned but still inside the hold window (default 7 days, or until receipt confirmation)." }),
        })),
      "400": err("400 VALIDATION — currency shape."),
    },
  },
  "GET /api/v1/earning/my/ledger": {
    summary: "List the caller's ledger entries, newest first",
    parameters: [
      queryParam("currency", { type: "string" },
        "Optional exact currency filter; not validated."),
      ...pageParams,
    ],
    responses: {
      "200": ok("Ledger page (append-only; debits are negative).", pageOf(obj(
        ["id", "accountId", "type", "amountMinor", "currency",
          "orderId", "payoutId", "availableAt", "createdAt", "note"],
        {
          id: str(), accountId: str(),
          type: enumOf(["sale_credit", "platform_fee",
            "affiliate_commission", "refund_debit", "payout_debit",
            "payout_reversal"]),
          amountMinor: int({ description: "Signed minor units." }),
          currency,
          orderId: nullableStr(), payoutId: nullableStr(),
          availableAt: epochMs(),
          createdAt: epochMs(),
          note: str(),
        }))),
    },
  },
  "POST /api/v1/earning/my/payouts": {
    summary: "Request a payout of available balance",
    requestBody: jsonBody({
      type: "object",
      required: ["amountMinor", "currency", "destinationRef"],
      properties: {
        amountMinor: minor("Integer minor units, >= 1 and at least the configured minimum (default 1000).", 1),
        currency,
        destinationRef: str({
          maxLength: 120,
          description: "Masked destination reference (e.g. wallet/bank tail). A value with 10+ digits is 400 RAW_DESTINATION_REJECTED — full account/card numbers are never stored.",
        }),
      },
    }, "The amount is debited from the ledger immediately so it cannot be requested twice; no money is sent by this request."),
    responses: {
      "201": ok("Payout requested, awaiting platform decision.", payout),
      "400": err("400 VALIDATION / RAW_DESTINATION_REJECTED."),
      "422": err("422 BELOW_MINIMUM / INSUFFICIENT_BALANCE (amount over post-hold available balance)."),
      "503": disabled("payouts"),
    },
  },
  "GET /api/v1/earning/my/payouts": {
    summary: "List the caller's payouts, newest first",
    parameters: pageParams,
    responses: {
      "200": ok("Payout page.", pageOf(payout)),
    },
  },
  "POST /api/v1/earning/admin/payouts/:id/approve": {
    summary: "Approve a requested payout (platform wallet operator)",
    requestBody: noBody(),
    responses: {
      "200": ok("Approved; still not paid until a provider reference is recorded.", payout),
      "403": err("403 FORBIDDEN — you cannot approve your own payout."),
      "404": err("404 NOT_FOUND — no such payout."),
      "409": err("409 INVALID_STATE — only a requested payout can be approved."),
      "503": err("503 MODULE_DISABLED — module kill-switch off."),
    },
  },
  "POST /api/v1/earning/admin/payouts/:id/reject": {
    summary: "Reject a payout; funds return via reversal entry",
    requestBody: jsonBody({
      type: "object", required: ["reason"],
      properties: {
        reason: {
          description: "String()-coerced, then required non-empty <= 500 chars; stored as decisionNote.",
        },
      },
    }),
    responses: {
      "200": ok("Rejected; a payout_reversal ledger entry returns the funds.", payout),
      "400": err("400 VALIDATION — empty/overlong reason."),
      "403": err("403 FORBIDDEN — you cannot reject your own payout."),
      "404": err("404 NOT_FOUND — no such payout."),
      "409": err("409 INVALID_STATE — only requested/approved payouts can be rejected."),
      "503": err("503 MODULE_DISABLED — module kill-switch off."),
    },
  },
  "POST /api/v1/earning/admin/payouts/:id/paid": {
    summary: "Record a payout as paid with the provider reference",
    requestBody: jsonBody({
      type: "object", required: ["providerRef"],
      properties: {
        providerRef: {
          description: "String()-coerced, then required non-empty <= 200 chars. This records an operator-supplied reference for a payment made outside this module; nothing here sends money.",
        },
      },
    }),
    responses: {
      "200": ok("Paid, with providerRef and paidAt recorded.", payout),
      "400": err("400 VALIDATION — empty/overlong providerRef."),
      "403": err("403 FORBIDDEN — you cannot mark your own payout paid."),
      "404": err("404 NOT_FOUND — no such payout."),
      "409": err("409 INVALID_STATE — only an approved payout can be paid."),
      "503": err("503 MODULE_DISABLED — module kill-switch off."),
    },
  },
  "POST /api/v1/earning/affiliate/register": {
    summary: "Register as an affiliate (idempotent per account)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        code: str({
          maxLength: 24,
          description: "Optional requested code: trimmed + uppercased, then ^[A-Z0-9][A-Z0-9_-]{2,23}$. Absent generates an 8-char code. An existing affiliate gets their account back (still 201) and the requested code is ignored.",
        }),
      },
    }),
    responses: {
      "201": ok("Affiliate account (new or existing).", obj(
        ["userId", "code", "createdAt"],
        { userId: str(), code: str(), createdAt: epochMs() })),
      "400": err("400 VALIDATION — code shape."),
      "409": err("409 CONFLICT — referral code already taken."),
      "503": disabled("listings"),
    },
  },
  "GET /api/v1/earning/my/affiliate": {
    summary: "Affiliate stats counted from orders and ledger",
    responses: {
      "200": ok("Attributed/paid orders and net commission per currency.", obj(
        ["code", "attributedOrders", "paidOrders", "commissionByCurrency"],
        {
          code: str(),
          attributedOrders: int({ minimum: 0 }),
          paidOrders: int({ minimum: 0 }),
          commissionByCurrency: {
            type: "object",
            additionalProperties: { type: "integer" },
            description: "Net credited commission (refund debits subtracted), signed minor units per currency.",
          },
        })),
      "404": err("404 NOT_FOUND — no affiliate account for this user."),
    },
  },
  "POST /api/v1/earning/reviews": {
    summary: "Review a paid order (verified purchase, one per order)",
    requestBody: jsonBody({
      type: "object", required: ["orderId", "rating"],
      properties: {
        orderId: str({ maxLength: 128 }),
        rating: int({ minimum: 1, maximum: 5 }),
        text: {
          type: ["string", "null"], maxLength: 2000,
          description: "Optional; absent/null becomes \"\".",
        },
      },
    }),
    responses: {
      "201": ok("Review created; buyer/seller/order ids stripped.", publicReview),
      "400": err("400 VALIDATION — orderId, rating or text."),
      "403": err("403 FORBIDDEN — only the buyer of this order can review it."),
      "404": err("404 NOT_FOUND — no such order."),
      "409": err("409 ALREADY_REVIEWED (edit instead) / INVALID_STATE (order not paid/partially-refunded)."),
      "422": err("422 SELF_REVIEW — you cannot review your own product."),
      "503": disabled("reviews"),
    },
  },
  "PATCH /api/v1/earning/reviews/:id": {
    summary: "Edit own review",
    requestBody: jsonBody({
      type: "object",
      properties: {
        rating: int({ minimum: 1, maximum: 5 }),
        text: { type: ["string", "null"], maxLength: 2000, description: "Null clears to \"\"." },
      },
    }),
    responses: {
      "200": ok("Updated review; ids stripped, rating aggregate refreshed.", publicReview),
      "400": err("400 VALIDATION — rating or text."),
      "403": err("403 FORBIDDEN — only the review author can edit it."),
      "404": err("404 NOT_FOUND — no such review."),
      "503": disabled("reviews"),
    },
  },
  "POST /api/v1/earning/reviews/:id/reply": {
    summary: "Seller reply to a review",
    requestBody: jsonBody({
      type: "object", required: ["text"],
      properties: {
        text: {
          description: "String()-coerced, then required non-empty <= 2000 chars.",
        },
      },
    }),
    responses: {
      "200": ok("Review with sellerReply; ids stripped.", publicReview),
      "400": err("400 VALIDATION — empty/overlong text."),
      "403": err("403 FORBIDDEN — only the seller can reply."),
      "404": err("404 NOT_FOUND — no such review."),
      "503": disabled("reviews"),
    },
  },
  "GET /api/v1/earning/kill-switch": {
    summary: "Earning kill-switch snapshot (ops)",
    responses: {
      "200": ok("Flags and history; reads stay available while off.", killSwitchSnapshot(EARNING_FLAGS)),
    },
  },
  "POST /api/v1/earning/kill-switch": {
    summary: "Toggle an earning kill-switch flag (ops)",
    requestBody: enabledKillSwitchBody(EARNING_FLAGS),
    responses: {
      "200": ok("The recorded change. Money-unwinding paths ride module only, so a sub-flag cannot strand funds.", killSwitchRecord(EARNING_FLAGS)),
      "400": err("400 VALIDATION — enabled not boolean, unknown flag, or disabling without a non-empty string reason."),
    },
  },
});
