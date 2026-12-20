/**
 * HTTP route table for the shop module (Wave 12 Dev3).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. The actor is built only from
 * the verified session (ctx.accountId); body fields naming a user
 * (ownerId, buyerId, actorId, sellerId, isOps, …) are never read —
 * handlers allowlist what they forward. Physical-goods fields are
 * forwarded on purpose so the service rejects them with
 * PHYSICAL_GOODS_FORBIDDEN instead of the route silently dropping
 * them (digital-only is a rule, not a filter).
 *
 * Permissions: public catalog reads are published/active only and
 * redacted (no assetRef, no license stock, no owner account id, no
 * suspension reason — the asset is the paid goods). Personal/owner
 * flows are "authenticated" and the service re-checks ownership.
 * Ops powers are dotted platform gates: moderation
 * (platform.content.moderate — platform_ops holds it), dispute/refund
 * execution (platform.billing.refund — super-admin only today),
 * ledger read (platform.billing.read), audit (platform.audit.read).
 * `can(accountId, code)` is injected by the wiring layer from RBAC;
 * it defaults to deny, so mounting these routes without wiring can
 * never mint an ops actor.
 *
 * Paid gate: confirm-payment never trusts a client claim. A free
 * order (total 0) may be confirmed by its buyer; a paid order needs
 * the host-injected verifyPayment({ accountId, order, paymentRef,
 * amountMinor, currency }) to return true — with none configured it
 * answers 503 PAYMENT_VERIFIER_NOT_CONFIGURED and grants nothing.
 * NOT exposed: kill-switch toggles, the expireCheckouts sweep (lazy
 * expiry on order reads covers it), other buyers' entitlements.
 */
import { ShopError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, PHYSICAL_GOODS_FORBIDDEN: 400, REASON_REQUIRED: 400,
  UNKNOWN_FLAG: 400,
  ACTOR_REQUIRED: 401,
  FORBIDDEN: 403, SELF_PURCHASE_FORBIDDEN: 403,
  NOT_FOUND: 404,
  SLUG_TAKEN: 409, IDEMPOTENCY_CONFLICT: 409, PAYMENT_REF_CONFLICT: 409,
  REFUND_REF_CONFLICT: 409, INVALID_STATE: 409, OUT_OF_STOCK: 409,
  AMOUNT_MISMATCH: 422, LIMIT_EXCEEDED: 422, PAYMENT_NOT_VERIFIED: 422,
  MODULE_DISABLED: 503, PAYMENT_VERIFIER_NOT_CONFIGURED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a ShopError into the server error shape (status+code+bn). */
export function shopHttpError(err) {
  if (err instanceof ShopError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

// Forwarded so the service rejects them loudly (see header).
const PHYSICAL_FIELDS = [
  "shippingAddress", "shippingMethod", "shippingMinor", "weightGrams",
  "dimensions", "inventoryLocation", "deliveryAddress", "courier",
  "trackingNumber",
];
const SHOP_FIELDS = ["name", "slug", "description", ...PHYSICAL_FIELDS];
const PRODUCT_FIELDS = [
  "title", "description", "kind", "deliveryType", "assetRef",
  "priceMinor", "currency", "licenseStock", "saleStartsAt", "saleEndsAt",
  ...PHYSICAL_FIELDS,
];
const PRODUCT_PATCH_FIELDS = [
  "title", "description", "priceMinor", "assetRef", "licenseStock",
  "saleStartsAt", "saleEndsAt", ...PHYSICAL_FIELDS,
];

const MODERATE = "platform.content.moderate";
const REFUND = "platform.billing.refund";
const BILLING_READ = "platform.billing.read";
const AUDIT_READ = "platform.audit.read";

function routeError(status, code, message) {
  const err = new ShopError(code, message);
  err.status = status;
  return err;
}

export function createShopRoutes(svc, { can = () => false, verifyPayment = null } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw shopHttpError(err);
    }
  };
  const actor = (ctx) => ctx.accountId;
  const ops = (ctx, code) => Boolean(ctx.accountId) && can(ctx.accountId, code) === true;

  // Public views: the asset reference IS the goods; stock/owner/reason
  // are seller internals. None of them leave on a public read.
  const publicShop = (shop) => {
    const { ownerId, suspendedReason, ...pub } = shop;
    return pub;
  };
  const publicProduct = (product) => {
    const { assetRef, licenseStock, reservedStock, sellerId, ...pub } = product;
    return pub;
  };
  const activeShopOr404 = (id) => {
    const shop = svc.getShop(id);
    if (shop.status !== "active") throw routeError(404, "NOT_FOUND", `shop not found: ${id}`);
    return shop;
  };
  // Order view per viewer: buyer sees asset refs only after delivery;
  // seller never sees the buyer's payment reference.
  const orderView = (order, ctx) => {
    const isBuyer = order.buyerId === actor(ctx);
    const isSeller = order.sellerId === actor(ctx);
    if (!isBuyer && !isSeller && !ops(ctx, BILLING_READ) && !ops(ctx, REFUND)) {
      throw routeError(403, "FORBIDDEN", "only the buyer, seller or ops can view this order");
    }
    const view = structuredClone(order);
    const delivered = ["delivered", "completed", "partially_refunded", "disputed"]
      .includes(order.status);
    if (isBuyer && !delivered) {
      view.items = view.items.map(({ assetRef, ...item }) => item);
    }
    if (isSeller && !isBuyer) delete view.paymentRef;
    return view;
  };
  const refundView = (refund, ctx) => {
    if (refund.buyerId !== actor(ctx) && refund.sellerId !== actor(ctx)
        && !ops(ctx, BILLING_READ) && !ops(ctx, REFUND)) {
      throw routeError(403, "FORBIDDEN", "only the buyer, seller or ops can view this refund");
    }
    return refund;
  };

  return [
    // ---- public catalog (active shops, published products, redacted) ----
    { method: "GET", path: "/api/v1/shop/shops", permission: "public",
      handler: wrap(200, () => ({
        shops: svc.listShops({ status: "active" }).map(publicShop),
      })) },
    { method: "GET", path: "/api/v1/shop/shops/:id", permission: "public",
      handler: wrap(200, (ctx) => publicShop(activeShopOr404(ctx.params.id))) },
    { method: "GET", path: "/api/v1/shop/products", permission: "public",
      handler: wrap(200, (ctx) => ({
        products: svc.listProducts({
          shopId: typeof ctx.query?.shopId === "string" ? ctx.query.shopId : null,
          status: "published",
          kind: typeof ctx.query?.kind === "string" ? ctx.query.kind : null,
        }).filter((p) => svc.getShop(p.shopId).status === "active").map(publicProduct),
      })) },
    { method: "GET", path: "/api/v1/shop/products/:id", permission: "public",
      handler: wrap(200, (ctx) => {
        const product = svc.getProduct(ctx.params.id);
        if (product.status !== "published"
            || svc.getShop(product.shopId).status !== "active") {
          throw routeError(404, "NOT_FOUND", `product not found: ${ctx.params.id}`);
        }
        return publicProduct(product);
      }) },

    // ---- seller: shops + products ----
    { method: "POST", path: "/api/v1/shop/shops", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createShop({
        ...pick(ctx.body, SHOP_FIELDS), ownerId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/shop/my-shops", permission: "authenticated",
      handler: wrap(200, (ctx) => ({ shops: svc.listShops({ ownerId: actor(ctx) }) })) },
    { method: "POST", path: "/api/v1/shop/shops/:id/close", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.closeShop({ shopId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/shop/shops/:id/products", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createProduct({
        ...pick(ctx.body, PRODUCT_FIELDS),
        shopId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/shop/shops/:id/products", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const shop = svc.getShop(ctx.params.id);
        const products = svc.listProducts({ shopId: shop.id });
        if (shop.ownerId === actor(ctx) || ops(ctx, MODERATE)) return { products };
        return {
          products: products.filter((p) => p.status === "published").map(publicProduct),
        };
      }) },
    { method: "PATCH", path: "/api/v1/shop/products/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateProduct({
        ...pick(ctx.body, PRODUCT_PATCH_FIELDS),
        productId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/shop/products/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishProduct({ productId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/shop/products/:id/pause", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.pauseProduct({ productId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/shop/products/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveProduct({ productId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "GET", path: "/api/v1/shop/seller-report", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.sellerReport({
        sellerId: actor(ctx), actorId: actor(ctx), isOps: false,
      })) },

    // ---- buyer: checkout, orders, delivery, disputes, refunds ----
    { method: "POST", path: "/api/v1/shop/checkouts", permission: "authenticated",
      handler: wrap(201, async (ctx) => orderView(await svc.createCheckout({
        ...pick(ctx.body, PHYSICAL_FIELDS),
        buyerId: actor(ctx),
        idempotencyKey: typeof ctx.body?.idempotencyKey === "string"
          ? ctx.body.idempotencyKey
          : ctx.headers?.["idempotency-key"],
        items: Array.isArray(ctx.body?.items)
          ? ctx.body.items.map((item) => pick(item, ["productId", "qty", ...PHYSICAL_FIELDS]))
          : ctx.body?.items,
      }), ctx)) },
    { method: "GET", path: "/api/v1/shop/my-orders", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const asSeller = ctx.query?.as === "seller";
        const orders = svc.listOrders(asSeller
          ? { sellerId: actor(ctx) } : { buyerId: actor(ctx) });
        return { orders: orders.map((o) => orderView(o, ctx)) };
      }) },
    { method: "GET", path: "/api/v1/shop/orders/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => orderView(svc.getOrder(ctx.params.id), ctx)) },
    { method: "POST", path: "/api/v1/shop/orders/:id/cancel", permission: "authenticated",
      handler: wrap(200, async (ctx) => orderView(await svc.cancelCheckout({
        orderId: ctx.params.id, actorId: actor(ctx),
      }), ctx)) },
    { method: "POST", path: "/api/v1/shop/orders/:id/confirm-payment",
      permission: "authenticated",
      handler: wrap(200, async (ctx) => {
        const order = svc.getOrder(ctx.params.id);
        if (order.buyerId !== actor(ctx)) {
          throw routeError(403, "FORBIDDEN", "only the buyer can confirm this order's payment");
        }
        const paymentRef = ctx.body?.paymentRef;
        const amountMinor = ctx.body?.amountMinor;
        const currency = ctx.body?.currency;
        if (order.totalMinor > 0 && order.status === "pending_payment") {
          // A paid order confirms only on host verification of a real
          // gateway payment — never on the buyer's say-so.
          if (typeof verifyPayment !== "function") {
            throw routeError(503, "PAYMENT_VERIFIER_NOT_CONFIGURED",
              "no payment verifier is configured; the order stays pending_payment");
          }
          const verified = await verifyPayment({
            accountId: actor(ctx), order, paymentRef, amountMinor, currency,
          });
          if (verified !== true) {
            throw routeError(422, "PAYMENT_NOT_VERIFIED",
              "payment could not be verified for this order");
          }
        }
        const result = await svc.confirmPayment({
          orderId: order.id, paymentRef, amountMinor, currency,
        });
        return { ...result, order: orderView(result.order, ctx) };
      }) },
    { method: "POST", path: "/api/v1/shop/orders/:id/confirm-delivery",
      permission: "authenticated",
      handler: wrap(200, async (ctx) => orderView(await svc.buyerConfirmDelivery({
        orderId: ctx.params.id, actorId: actor(ctx),
      }), ctx)) },
    { method: "POST", path: "/api/v1/shop/orders/:id/release-escrow",
      permission: "authenticated",
      handler: wrap(200, async (ctx) => orderView(await svc.releaseEscrow({
        orderId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, REFUND),
      }), ctx)) },
    { method: "POST", path: "/api/v1/shop/orders/:id/dispute", permission: "authenticated",
      handler: wrap(200, async (ctx) => orderView(await svc.openDispute({
        orderId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["reason"]),
      }), ctx)) },
    { method: "POST", path: "/api/v1/shop/orders/:id/refunds", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.requestRefund({
        orderId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["amountMinor", "reason"]),
      })) },
    { method: "GET", path: "/api/v1/shop/orders/:id/refunds", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        orderView(svc.getOrder(ctx.params.id), ctx); // party/ops gate
        return { refunds: svc.listRefunds({ orderId: ctx.params.id }) };
      }) },
    { method: "GET", path: "/api/v1/shop/refunds/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => refundView(svc.getRefund(ctx.params.id), ctx)) },
    { method: "POST", path: "/api/v1/shop/refunds/:id/decide", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.decideRefund({
        refundId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, REFUND),
        ...pick(ctx.body, ["decision", "reason"]),
      })) },
    { method: "GET", path: "/api/v1/shop/my-entitlements", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        entitlements: svc.listEntitlements({ buyerId: actor(ctx) })
          .map((e) => (e.status === "active" ? e : { ...e, assetRef: null })),
      })) },
    { method: "POST", path: "/api/v1/shop/license/verify", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        const mine = svc.listEntitlements({ buyerId: actor(ctx) })
          .some((e) => e.id === ctx.body?.entitlementId);
        if (!mine) {
          throw routeError(404, "NOT_FOUND", "license entitlement not found");
        }
        return svc.verifyLicenseKey(pick(ctx.body, ["entitlementId", "licenseKey"]));
      }) },

    // ---- ops (dotted platform gates; can() re-derives isOps) ----
    { method: "POST", path: "/api/v1/shop/shops/:id/suspend", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.suspendShop({
        shopId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/shop/shops/:id/reinstate", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.reinstateShop({
        shopId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },
    { method: "POST", path: "/api/v1/shop/products/:id/suspend", permission: MODERATE,
      handler: wrap(200, (ctx) => {
        if (!ops(ctx, MODERATE)) throw routeError(403, "FORBIDDEN", "only ops can suspend a product");
        return svc.suspendProduct({
          productId: ctx.params.id, actorId: actor(ctx), ...pick(ctx.body, ["reason"]),
        });
      }) },
    { method: "POST", path: "/api/v1/shop/products/:id/reinstate", permission: MODERATE,
      handler: wrap(200, (ctx) => {
        if (!ops(ctx, MODERATE)) throw routeError(403, "FORBIDDEN", "only ops can reinstate a product");
        return svc.reinstateProduct({ productId: ctx.params.id, actorId: actor(ctx) });
      }) },
    { method: "POST", path: "/api/v1/shop/orders/:id/resolve-dispute", permission: REFUND,
      handler: wrap(200, async (ctx) => {
        const result = await svc.resolveDispute({
          orderId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, REFUND),
          ...pick(ctx.body, ["resolution", "amountMinor", "refundRef", "note"]),
        });
        return { ...result, order: orderView(result.order, ctx) };
      }) },
    { method: "POST", path: "/api/v1/shop/refunds/:id/process", permission: REFUND,
      handler: wrap(200, (ctx) => svc.processRefund({
        refundId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, REFUND),
        ...pick(ctx.body, ["refundRef"]),
      })) },
    { method: "POST", path: "/api/v1/shop/refunds/:id/fail", permission: REFUND,
      handler: wrap(200, (ctx) => svc.failRefund({
        refundId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, REFUND),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "GET", path: "/api/v1/shop/admin/ledger", permission: BILLING_READ,
      handler: wrap(200, (ctx) => ({
        entries: svc.listLedger({
          orderId: typeof ctx.query?.orderId === "string" ? ctx.query.orderId : null,
          account: typeof ctx.query?.account === "string" ? ctx.query.account : null,
        }),
      })) },
    { method: "GET", path: "/api/v1/shop/admin/audit", permission: AUDIT_READ,
      handler: wrap(200, (ctx) => ({
        entries: svc.listAudit({
          entityId: typeof ctx.query?.entityId === "string" ? ctx.query.entityId : null,
        }),
      })) },
  ];
}
