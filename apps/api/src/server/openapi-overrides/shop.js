/**
 * shop core-route OpenAPI schema overrides (12 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  MAX_SAFE,
  dateTime,
  err,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


const shopPhysicalProps = Object.fromEntries(
  ["shippingAddress", "shippingMethod", "shippingMinor", "weightGrams",
   "dimensions", "inventoryLocation", "deliveryAddress", "courier",
   "trackingNumber"].map((name) => [name, {
    description:
      "Digital-only shop: a non-null value is forwarded precisely so " +
      "the service rejects it with 400 PHYSICAL_GOODS_FORBIDDEN; " +
      "absent or null is ignored.",
  }]),
);
const shopShopProps = {
  id: str(), name: str(), slug: str(), description: nullableStr(),
  status: { type: "string", enum: ["active", "suspended", "closed"] },
  createdAt: dateTime(), updatedAt: dateTime(),
};
const shopPublicShop = obj(Object.keys(shopShopProps), shopShopProps);
const shopOwnShop = obj(
  [...Object.keys(shopShopProps), "ownerId", "suspendedReason"],
  { ...shopShopProps, ownerId: str(), suspendedReason: nullableStr() },
);
const shopProductProps = {
  id: str(), shopId: str(), title: str(), description: nullableStr(),
  kind: {
    type: "string",
    enum: ["ebook", "course", "software", "template", "audio", "video",
           "document", "dataset", "license", "other_digital"],
  },
  deliveryType: { type: "string", enum: ["download", "access_grant", "license_key"] },
  priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
  currency: str({ pattern: "^[A-Z]{3}$" }),
  status: { type: "string", enum: ["draft", "published", "paused", "archived", "suspended"] },
  saleStartsAt: nullableDateTime(), saleEndsAt: nullableDateTime(),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const shopPublicProduct = obj(Object.keys(shopProductProps), {
  ...shopProductProps,
  description: nullableStr({
    description: "Public view: assetRef, licenseStock, reservedStock and sellerId are stripped, never sent.",
  }),
});
const shopOwnProduct = obj(
  [...Object.keys(shopProductProps), "sellerId", "assetRef", "licenseStock", "reservedStock"],
  {
    ...shopProductProps,
    sellerId: str(), assetRef: nullableStr(),
    licenseStock: {
      type: ["integer", "null"], minimum: 0,
      description: "Null means unlimited; otherwise units remaining.",
    },
    reservedStock: int({ minimum: 0, description: "Units held by unpaid checkouts." }),
  },
);
const shopOrderItem = obj(
  ["productId", "title", "kind", "deliveryType", "qty", "unitPriceMinor", "lineMinor"],
  {
    productId: str(), title: str(),
    kind: shopProductProps.kind, deliveryType: shopProductProps.deliveryType,
    qty: int({ minimum: 1 }), unitPriceMinor: int({ minimum: 0 }),
    lineMinor: int({ minimum: 0 }),
    assetRef: nullableStr({
      description:
        "Present only once the buyer may see the goods (delivered/" +
        "completed/partially_refunded/disputed, or the seller/ops " +
        "view); stripped from a buyer's pre-delivery order.",
    }),
  },
);
const shopOrder = obj(
  ["id", "shopId", "sellerId", "buyerId", "items", "currency", "totalMinor",
   "refundedMinor", "status", "escrow", "paidAt", "deliveredAt",
   "buyerConfirmedAt", "dispute", "expiresAt", "createdAt", "updatedAt"],
  {
    id: str(), shopId: str(), sellerId: str(), buyerId: str(),
    items: { type: "array", items: shopOrderItem, minItems: 1 },
    currency: str({ pattern: "^[A-Z]{3}$" }),
    totalMinor: int({ minimum: 0 }), refundedMinor: int({ minimum: 0 }),
    status: {
      type: "string",
      enum: ["pending_payment", "paid_escrow", "delivered", "completed",
             "disputed", "cancelled", "refunded", "partially_refunded"],
    },
    escrow: obj(
      ["status", "grossMinor", "feeMinor", "sellerNetMinor", "heldMinor",
       "releasedMinor", "refundedMinor", "releaseDueAt", "releasedAt"],
      {
        status: {
          type: "string",
          enum: ["none", "held", "frozen_dispute", "released", "refunded", "partially_refunded"],
        },
        grossMinor: int({ minimum: 0 }), feeMinor: int({ minimum: 0 }),
        sellerNetMinor: int({ minimum: 0 }), heldMinor: int({ minimum: 0 }),
        releasedMinor: int({ minimum: 0 }), refundedMinor: int({ minimum: 0 }),
        releaseDueAt: nullableDateTime(), releasedAt: nullableDateTime(),
      },
    ),
    paymentRef: nullableStr({
      description: "Deleted from the seller's view; the buyer/ops view carries it (null until paid).",
    }),
    paidAt: nullableDateTime(), deliveredAt: nullableDateTime(),
    buyerConfirmedAt: nullableDateTime(),
    dispute: {
      type: ["object", "null"],
      required: ["reason", "openedAt", "openedBy", "resolution", "resolvedAt", "resolvedBy"],
      properties: {
        reason: str(), openedAt: dateTime(), openedBy: str(),
        resolution: nullableStr(), resolvedAt: nullableDateTime(),
        resolvedBy: nullableStr(),
      },
      additionalProperties: false,
    },
    expiresAt: dateTime(), createdAt: dateTime(), updatedAt: dateTime(),
    duplicateDelivery: {
      type: "boolean", const: true,
      description: "On checkout only: present when the idempotency key replayed the original order (still 201).",
    },
  },
);
const shopSaleDate = (name) => ({
  type: ["string", "number", "null"],
  description:
    `Absent or null means no bound; otherwise parsed with new Date() ` +
    `(so any value Date accepts, incl. a JSON number, is coerced) and ` +
    `normalised to ISO. Unparseable is 400 VALIDATION; ${name} must ` +
    "keep saleStartsAt before saleEndsAt.",
});

export const SHOP_OVERRIDES = Object.freeze({
  // ---- shop core (Wave 25) -----------------------------------------------
  "GET /api/v1/shop/shops": {
    summary: "Public catalog: active shops, redacted",
    responses: {
      "200": ok("Active shops without ownerId/suspendedReason; no paging, no query parameters are read.", obj(["shops"], {
        shops: { type: "array", items: shopPublicShop },
      })),
    },
  },

  "GET /api/v1/shop/shops/:id": {
    summary: "Public shop detail (active only, redacted)",
    responses: {
      "200": ok("The active shop without ownerId/suspendedReason.", shopPublicShop),
      "404": err("404 NOT_FOUND — unknown id, or the shop is suspended/closed (indistinguishable)."),
    },
  },

  "GET /api/v1/shop/products": {
    summary: "Public catalog: published products of active shops, redacted",
    parameters: [
      queryParam("shopId", { type: "string" }, "Exact shop filter; absent means all active shops."),
      queryParam("kind", { type: "string" },
        "Exact kind filter; an unknown kind simply matches nothing (empty list), never an error."),
    ],
    responses: {
      "200": ok("Published products without assetRef/licenseStock/reservedStock/sellerId; no paging.", obj(["products"], {
        products: { type: "array", items: shopPublicProduct },
      })),
    },
  },

  "GET /api/v1/shop/products/:id": {
    summary: "Public product detail (published, active shop, redacted)",
    responses: {
      "200": ok("The published product without assetRef/stock/seller internals.", shopPublicProduct),
      "404": err("404 NOT_FOUND — unknown id, unpublished product, or its shop is not active (indistinguishable)."),
    },
  },

  "POST /api/v1/shop/shops": {
    summary: "Create a shop owned by the caller",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "slug"],
      properties: {
        name: str({ minLength: 2, maxLength: 100, description: "Trimmed, 2-100 chars." }),
        slug: str({
          minLength: 3, maxLength: 60, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
          description: "Trimmed and lowercased server-side before the 3-60 kebab-case check.",
        }),
        description: {
          type: ["string", "null"], minLength: 1, maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars.",
        },
        ...shopPhysicalProps,
      },
    }, "Only the named fields are read; owner-naming fields and " +
       "unknowns are ignored, physical-goods fields are rejected (below)."),
    responses: {
      "201": ok("The created active shop, including ownerId (own view).", shopOwnShop),
      "400": err("400 VALIDATION (name/slug/description bound) or PHYSICAL_GOODS_FORBIDDEN (a non-null physical-goods field)."),
      "409": err("409 SLUG_TAKEN — a non-closed shop already uses this slug."),
      "503": err("503 MODULE_DISABLED — shop-creation kill switch is off."),
    },
  },

  "GET /api/v1/shop/my-shops": {
    summary: "Shops the caller owns (all statuses, own view)",
    responses: {
      "200": ok("The caller's shops including ownerId/suspendedReason; no query parameters are read.", obj(["shops"], {
        shops: { type: "array", items: shopOwnShop },
      })),
    },
  },

  "POST /api/v1/shop/shops/:id/products": {
    summary: "Add a draft digital product to the caller's shop",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "kind", "priceMinor", "currency"],
      properties: {
        title: str({ minLength: 2, maxLength: 160, description: "Trimmed, 2-160 chars." }),
        description: {
          type: ["string", "null"], minLength: 1, maxLength: 5000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 5000 chars.",
        },
        kind: shopProductProps.kind,
        deliveryType: {
          type: ["string", "null"],
          enum: ["download", "access_grant", "license_key", null],
          description:
            "Absent or null defaults to license_key for kind=license, " +
            "otherwise download.",
        },
        assetRef: {
          type: ["string", "null"], minLength: 1, maxLength: 512,
          description:
            "Opaque asset reference (the paid goods). Required for " +
            "download/access_grant; optional for license_key (keys are " +
            "generated). Trimmed, <= 512 chars.",
        },
        priceMinor: int({
          minimum: 0, maximum: MAX_SAFE,
          description: "Safe integer minor units, 0 = free; floats are refused, never rounded.",
        }),
        currency: str({
          minLength: 3, maxLength: 3,
          description:
            "Trimmed and uppercased server-side, then must be a " +
            "3-letter ISO code — lowercase is coerced here, unlike " +
            "the courses/books modules.",
        }),
        licenseStock: {
          type: ["integer", "null"], minimum: 0, maximum: MAX_SAFE,
          description: "Absent or null means unlimited; otherwise units available.",
        },
        saleStartsAt: shopSaleDate("saleStartsAt"),
        saleEndsAt: shopSaleDate("saleEndsAt"),
        ...shopPhysicalProps,
      },
    }, "Only the named fields are read; seller-naming fields and " +
       "unknowns are ignored, physical-goods fields are rejected."),
    responses: {
      "201": ok("The created draft product, including assetRef/stock (own view).", shopOwnProduct),
      "400": err("400 VALIDATION (title/kind/deliveryType/assetRef/price/currency/stock/sale-window bound) or PHYSICAL_GOODS_FORBIDDEN."),
      "403": err("403 FORBIDDEN — the caller does not own this shop."),
      "404": err("404 NOT_FOUND — unknown shop id."),
      "409": err("409 INVALID_STATE — the shop is not active and cannot take products."),
      "422": err("422 LIMIT_EXCEEDED — the shop already has the maximum non-archived products (default 1000)."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "PATCH /api/v1/shop/products/:id": {
    summary: "Update a product (shop owner only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        title: str({ minLength: 2, maxLength: 160, description: "Trimmed, 2-160 chars." }),
        description: {
          type: ["string", "null"], minLength: 1, maxLength: 5000,
          description: "Null clears it; otherwise trimmed non-empty <= 5000 chars.",
        },
        priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
        assetRef: str({
          minLength: 1, maxLength: 512,
          description: "Trimmed non-empty; cannot be nulled through PATCH (null is 400 VALIDATION).",
        }),
        licenseStock: {
          type: ["integer", "null"], minimum: 0, maximum: MAX_SAFE,
          description: "Null means unlimited.",
        },
        saleStartsAt: shopSaleDate("saleStartsAt"),
        saleEndsAt: shopSaleDate("saleEndsAt"),
        ...shopPhysicalProps,
      },
    }, "Partial: only named fields change. kind/currency/deliveryType " +
       "are immutable and not picked by the handler, so sending them " +
       "is silently ignored; physical-goods fields are rejected."),
    responses: {
      "200": ok("The updated product (own view).", shopOwnProduct),
      "400": err("400 VALIDATION (a sent field violates its bound, incl. sale window) or PHYSICAL_GOODS_FORBIDDEN."),
      "403": err("403 FORBIDDEN — the caller does not own the product's shop."),
      "404": err("404 NOT_FOUND — unknown product id."),
      "409": err("409 INVALID_STATE — an archived/suspended product cannot be edited."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/shop/products/:id/publish": {
    summary: "Publish a draft/paused product (shop owner only)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read. Unlike courses, re-publishing an " +
      "already-published product is 409 INVALID_STATE, not a replay."),
    responses: {
      "200": ok("The published product (own view).", shopOwnProduct),
      "403": err("403 FORBIDDEN — the caller does not own the product's shop."),
      "404": err("404 NOT_FOUND — unknown product id."),
      "409": err("409 INVALID_STATE — product not draft/paused, or its shop is not active."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },

  "POST /api/v1/shop/checkouts": {
    summary: "Create an unpaid checkout order (one shop, one currency)",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Alternative to the body's idempotencyKey (a string body " +
        "value wins); one of the two is required, 8-128 chars after trimming.",
      schema: { type: "string", minLength: 8, maxLength: 128 },
    }],
    requestBody: jsonBody({
      type: "object",
      required: ["items"],
      properties: {
        idempotencyKey: str({
          minLength: 8, maxLength: 128,
          description:
            "Required here or via the Idempotency-Key header. Same " +
            "key + same items replays the original order with " +
            "duplicateDelivery: true; same key + different items is " +
            "409 IDEMPOTENCY_CONFLICT.",
        }),
        items: {
          type: "array", minItems: 1, maxItems: 50,
          items: {
            type: "object", required: ["productId"],
            properties: {
              productId: str({ minLength: 1, maxLength: 128, description: "Trimmed, <= 128 chars." }),
              qty: {
                type: ["integer", "null"], minimum: 1, maximum: 100,
                description:
                  "Absent or null defaults to 1; duplicate productIds " +
                  "are merged (merged qty over the per-item cap is " +
                  "422 LIMIT_EXCEEDED). Caps are the default limits " +
                  "(50 items, qty 100) and are host-configurable.",
              },
              ...shopPhysicalProps,
            },
          },
          description: "All items must belong to one shop and share one currency; multi-shop carts must be split by the client.",
        },
        ...shopPhysicalProps,
      },
    }, "Only idempotencyKey/items (and forwarded physical-goods " +
       "fields, rejected below) are read; buyer-naming fields are " +
       "ignored. The order is pending_payment with price snapshots " +
       "and reserved stock — nothing is paid or delivered by this call."),
    responses: {
      "201": ok("The pending_payment order; item assetRefs are stripped from the buyer's pre-delivery view.", shopOrder),
      "400": err("400 VALIDATION (key/items/qty bound, mixed shop/currency, total overflow) or PHYSICAL_GOODS_FORBIDDEN."),
      "403": err("403 SELF_PURCHASE_FORBIDDEN — the seller cannot buy their own product."),
      "404": err("404 NOT_FOUND — an items[].productId does not exist."),
      "409": err("409 IDEMPOTENCY_CONFLICT (key reused with different items), INVALID_STATE (product/shop not purchasable or sale window closed) or OUT_OF_STOCK (license stock)."),
      "422": err("422 LIMIT_EXCEEDED — too many items or merged qty over the cap (default limits)."),
      "503": err("503 MODULE_DISABLED — checkout kill switch is off."),
    },
  },

  "GET /api/v1/shop/my-orders": {
    summary: "The caller's orders as buyer (or seller with ?as=seller)",
    parameters: [
      queryParam("as", { type: "string", enum: ["seller"] },
        "Only the exact value \"seller\" lists orders sold by the caller; absent or any other value lists orders bought by the caller, never an error."),
    ],
    responses: {
      "200": ok("Orders in the caller's view: buyer pre-delivery items carry no assetRef, the seller view carries no paymentRef. Unpaid checkouts past expiry read as cancelled.", obj(["orders"], {
        orders: { type: "array", items: shopOrder },
      })),
    },
  },

  "GET /api/v1/shop/orders/:id": {
    summary: "Get one order (buyer, seller or ops)",
    responses: {
      "200": ok("The order in the caller's view (assetRef/paymentRef redaction as on my-orders).", shopOrder),
      "403": err("403 FORBIDDEN — only the buyer, seller or ops can view this order."),
      "404": err("404 NOT_FOUND — unknown order id."),
    },
  },

});
