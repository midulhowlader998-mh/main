import { randomUUID, randomBytes, createHash } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { splitEscrow, ORDER_STATUSES, ESCROW_STATUSES, REFUND_STATUSES } from "./escrow.js";
import { reqString, optString, minorUnits, currency as validateCurrency, positiveInt, isoDate, slug, rejectPhysical } from "./validation.js";

export { ORDER_STATUSES, ESCROW_STATUSES, REFUND_STATUSES };
export const SHOP_STATUSES = Object.freeze(["active", "suspended", "closed"]);
export const PRODUCT_STATUSES = Object.freeze(["draft", "published", "paused", "archived", "suspended"]);
/** Digital only. There is deliberately no "physical" kind, no shipping,
 * no inventory location; physical fields are rejected (validation.js). */
export const PRODUCT_KINDS = Object.freeze([
  "ebook", "course", "software", "template", "audio", "video",
  "document", "dataset", "license", "other_digital",
]);
export const DELIVERY_TYPES = Object.freeze(["download", "access_grant", "license_key"]);

const clone = (v) => structuredClone(v);
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

/**
 * Digital shop: shops, digital products, checkout, orders, escrow, refunds.
 * In-memory reference implementation; migrations/ mirrors it in PostgreSQL.
 *
 * Money honesty: this module never collects money. `confirmPayment` records
 * a payment the PARENT app already verified with a real gateway (exact
 * amount/currency/paymentRef match required); escrow/ledger rows are the
 * accounting record of held/released/refunded amounts, and the parent must
 * execute real payouts/refunds and pass back their references. A checkout
 * or "paid" state here is never proof money moved at a gateway.
 * Auth likewise: actorId/buyerId/isOps are inputs, not proof of identity.
 */
export class ShopService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (prefix) => `${prefix}_${randomUUID()}`,
    killSwitch = new KillSwitch({ now }),
    feeBps = 1000,               // 10% platform fee, integer basis points
    escrowHoldDays = 7,          // auto-release eligible after this
    checkoutTtlMinutes = 30,
    disputeWindowDays = 30,
    limits = {},
  } = {}) {
    this.now = now; this.idGen = idGen; this.killSwitch = killSwitch;
    if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 10000) fail("VALIDATION", "feeBps must be an integer 0-10000");
    for (const [k, v] of Object.entries({ escrowHoldDays, checkoutTtlMinutes, disputeWindowDays })) {
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `${k} must be a positive integer`);
    }
    this.feeBps = feeBps; this.escrowHoldDays = escrowHoldDays;
    this.checkoutTtlMinutes = checkoutTtlMinutes; this.disputeWindowDays = disputeWindowDays;
    this.limits = {
      maxProductsPerShop: limits.maxProductsPerShop ?? 1000,
      maxItemsPerCheckout: limits.maxItemsPerCheckout ?? 50,
      maxQtyPerItem: limits.maxQtyPerItem ?? 100,
    };
    for (const [k, v] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `limit ${k} must be a positive integer`);
    }
    this.shops = new Map(); this.products = new Map(); this.orders = new Map();
    this.refunds = new Map(); this.entitlements = new Map();
    this.ledger = []; this.audit = [];
    this.checkoutKeys = new Map();   // `${buyerId}:${key}` -> {fingerprint, orderId}
    this.paymentRefs = new Map();    // paymentRef -> orderId
    this.refundRefs = new Map();     // refundRef -> refundId
  }

  // ---------- helpers ----------
  #audit(actorId, action, entityKind, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), actorId, action, entityKind, entityId, detail, at: this.now() });
  }
  listAudit({ entityId = null } = {}) {
    return clone(entityId ? this.audit.filter((a) => a.entityId === entityId) : this.audit);
  }
  #shop(id) { const s = this.shops.get(id); if (!s) fail("NOT_FOUND", `shop not found: ${id}`); return s; }
  #product(id) { const p = this.products.get(id); if (!p) fail("NOT_FOUND", `product not found: ${id}`); return p; }
  #order(id) { const o = this.orders.get(id); if (!o) fail("NOT_FOUND", `order not found: ${id}`); return o; }
  #refund(id) { const r = this.refunds.get(id); if (!r) fail("NOT_FOUND", `refund not found: ${id}`); return r; }
  #assertShopOwner(shop, actorId) {
    if (!actorId) fail("ACTOR_REQUIRED", "actorId is required");
    if (shop.ownerId !== actorId) fail("FORBIDDEN", "actor does not own this shop");
  }
  #ledger(account, type, amountMinor, currency, orderId, ref = null) {
    this.ledger.push({ id: this.idGen("led"), account, type, amountMinor, currency, orderId, ref, at: this.now() });
  }
  listLedger({ orderId = null, account = null } = {}) {
    return clone(this.ledger.filter((e) => (!orderId || e.orderId === orderId) && (!account || e.account === account)));
  }
  #orderView(o) { return clone(o); }

  // ---------- shops ----------
  createShop(input = {}) {
    this.killSwitch.assertEnabled("shopCreation");
    rejectPhysical(input, "createShop");
    const shopSlug = slug(input.slug);
    for (const s of this.shops.values()) {
      if (s.slug === shopSlug && s.status !== "closed") fail("SLUG_TAKEN", `slug already in use: ${shopSlug}`);
    }
    const shop = {
      id: this.idGen("shop"),
      ownerId: reqString(input.ownerId, "ownerId", { max: 128 }),
      name: reqString(input.name, "name", { min: 2, max: 100 }),
      slug: shopSlug,
      description: optString(input.description, "description", { max: 1000 }),
      status: "active", suspendedReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.shops.set(shop.id, shop);
    this.#audit(shop.ownerId, "shop.created", "shop", shop.id);
    return clone(shop);
  }
  getShop(id) { return clone(this.#shop(id)); }
  listShops({ ownerId = null, status = null } = {}) {
    return clone([...this.shops.values()].filter((s) =>
      (!ownerId || s.ownerId === ownerId) && (!status || s.status === status)));
  }
  suspendShop({ shopId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!isOps) fail("FORBIDDEN", "only ops can suspend a shop");
    const shop = this.#shop(shopId);
    if (shop.status !== "active") fail("INVALID_STATE", `shop in status ${shop.status} cannot be suspended`);
    shop.status = "suspended"; shop.suspendedReason = reqString(reason, "reason", { max: 500 });
    shop.updatedAt = this.now();
    this.#audit(actorId, "shop.suspended", "shop", shop.id, { reason: shop.suspendedReason });
    return clone(shop);
  }
  reinstateShop({ shopId, actorId, isOps = false } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!isOps) fail("FORBIDDEN", "only ops can reinstate a shop");
    const shop = this.#shop(shopId);
    if (shop.status !== "suspended") fail("INVALID_STATE", `shop in status ${shop.status} cannot be reinstated`);
    shop.status = "active"; shop.suspendedReason = null; shop.updatedAt = this.now();
    this.#audit(actorId, "shop.reinstated", "shop", shop.id);
    return clone(shop);
  }
  closeShop({ shopId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const shop = this.#shop(shopId); this.#assertShopOwner(shop, actorId);
    if (shop.status === "closed") fail("INVALID_STATE", "shop already closed");
    // Held escrow must not be stranded by closing: block while money is held.
    for (const o of this.orders.values()) {
      if (o.shopId === shopId && o.escrow.heldMinor > 0) {
        fail("INVALID_STATE", `shop has held escrow on order ${o.id}; resolve it before closing`);
      }
    }
    shop.status = "closed"; shop.updatedAt = this.now();
    for (const p of this.products.values()) {
      if (p.shopId === shopId && p.status === "published") { p.status = "paused"; p.updatedAt = this.now(); }
    }
    this.#audit(actorId, "shop.closed", "shop", shop.id);
    return clone(shop);
  }

  // ---------- products (digital only) ----------
  createProduct(input = {}) {
    this.killSwitch.assertEnabled("publishing");
    rejectPhysical(input, "createProduct");
    const shop = this.#shop(input.shopId);
    this.#assertShopOwner(shop, input.actorId);
    if (shop.status !== "active") fail("INVALID_STATE", `shop is ${shop.status}; cannot add products`);
    const count = [...this.products.values()].filter((p) => p.shopId === shop.id && p.status !== "archived").length;
    if (count >= this.limits.maxProductsPerShop) fail("LIMIT_EXCEEDED", "maxProductsPerShop reached");
    if (!PRODUCT_KINDS.includes(input.kind)) {
      fail("VALIDATION", `kind must be a digital kind (${PRODUCT_KINDS.join(", ")}); physical goods are not supported`);
    }
    const deliveryType = input.deliveryType ?? (input.kind === "license" ? "license_key" : "download");
    if (!DELIVERY_TYPES.includes(deliveryType)) fail("VALIDATION", `deliveryType must be one of ${DELIVERY_TYPES.join(", ")}`);
    // download/access need an opaque asset reference (files-module id etc.);
    // raw secret URLs are not stored here. license_key generates keys.
    const assetRef = deliveryType === "license_key"
      ? optString(input.assetRef, "assetRef", { max: 512 })
      : reqString(input.assetRef, "assetRef", { max: 512 });
    const licenseStock = input.licenseStock === undefined || input.licenseStock === null
      ? null : minorUnits(input.licenseStock, "licenseStock", { min: 0 });
    const product = {
      id: this.idGen("prod"), shopId: shop.id, sellerId: shop.ownerId,
      title: reqString(input.title, "title", { min: 2, max: 160 }),
      description: optString(input.description, "description", { max: 5000 }),
      kind: input.kind, deliveryType, assetRef,
      priceMinor: minorUnits(input.priceMinor, "priceMinor", { min: 0 }),
      currency: validateCurrency(input.currency),
      licenseStock,            // null = unlimited; otherwise units remaining
      reservedStock: 0,        // held by unpaid checkouts
      status: "draft",
      saleStartsAt: isoDate(input.saleStartsAt, "saleStartsAt"),
      saleEndsAt: isoDate(input.saleEndsAt, "saleEndsAt"),
      createdAt: this.now(), updatedAt: this.now(),
    };
    if (product.saleStartsAt && product.saleEndsAt && product.saleStartsAt >= product.saleEndsAt) {
      fail("VALIDATION", "saleStartsAt must be before saleEndsAt");
    }
    this.products.set(product.id, product);
    this.#audit(input.actorId, "product.created", "product", product.id);
    return clone(product);
  }
  getProduct(id) { return clone(this.#product(id)); }
  listProducts({ shopId = null, status = null, kind = null } = {}) {
    return clone([...this.products.values()].filter((p) =>
      (!shopId || p.shopId === shopId) && (!status || p.status === status) && (!kind || p.kind === kind)));
  }
  updateProduct({ productId, actorId, ...patch } = {}) {
    this.killSwitch.assertEnabled("publishing");
    rejectPhysical(patch, "updateProduct");
    const p = this.#product(productId);
    this.#assertShopOwner(this.#shop(p.shopId), actorId);
    if (p.status === "archived" || p.status === "suspended") fail("INVALID_STATE", `product is ${p.status}; cannot edit`);
    const allowed = ["title", "description", "priceMinor", "assetRef", "licenseStock", "saleStartsAt", "saleEndsAt"];
    for (const k of Object.keys(patch)) {
      if (!allowed.includes(k)) fail("VALIDATION", `field not editable: ${k} (kind/currency/deliveryType are immutable)`);
    }
    if (patch.title !== undefined) p.title = reqString(patch.title, "title", { min: 2, max: 160 });
    if (patch.description !== undefined) p.description = optString(patch.description, "description", { max: 5000 });
    if (patch.priceMinor !== undefined) p.priceMinor = minorUnits(patch.priceMinor, "priceMinor", { min: 0 });
    if (patch.assetRef !== undefined) p.assetRef = reqString(patch.assetRef, "assetRef", { max: 512 });
    if (patch.licenseStock !== undefined) {
      p.licenseStock = patch.licenseStock === null ? null : minorUnits(patch.licenseStock, "licenseStock", { min: 0 });
    }
    if (patch.saleStartsAt !== undefined) p.saleStartsAt = isoDate(patch.saleStartsAt, "saleStartsAt");
    if (patch.saleEndsAt !== undefined) p.saleEndsAt = isoDate(patch.saleEndsAt, "saleEndsAt");
    if (p.saleStartsAt && p.saleEndsAt && p.saleStartsAt >= p.saleEndsAt) fail("VALIDATION", "saleStartsAt must be before saleEndsAt");
    p.updatedAt = this.now();
    this.#audit(actorId, "product.updated", "product", p.id, { fields: Object.keys(patch) });
    return clone(p);
  }
  #productTransition(productId, actorId, { from, to, isOps = false, reason = null }) {
    this.killSwitch.assertEnabled(to === "published" ? "publishing" : "module");
    const p = this.#product(productId);
    if (isOps) { /* ops may suspend/reinstate */ }
    else this.#assertShopOwner(this.#shop(p.shopId), actorId);
    if (!from.includes(p.status)) fail("INVALID_STATE", `product in status ${p.status} cannot become ${to}`);
    if (to === "published" && this.#shop(p.shopId).status !== "active") {
      fail("INVALID_STATE", "shop is not active; cannot publish");
    }
    p.status = to; p.updatedAt = this.now();
    this.#audit(actorId, `product.${to}`, "product", p.id, reason ? { reason } : {});
    return clone(p);
  }
  publishProduct(a = {}) { return this.#productTransition(a.productId, a.actorId, { from: ["draft", "paused"], to: "published" }); }
  pauseProduct(a = {}) { return this.#productTransition(a.productId, a.actorId, { from: ["published"], to: "paused" }); }
  archiveProduct(a = {}) { return this.#productTransition(a.productId, a.actorId, { from: ["draft", "published", "paused"], to: "archived" }); }
  suspendProduct({ productId, actorId, reason } = {}) {
    return this.#productTransition(productId, actorId, { from: ["draft", "published", "paused"], to: "suspended", isOps: true, reason: reqString(reason, "reason", { max: 500 }) });
  }
  reinstateProduct({ productId, actorId } = {}) {
    return this.#productTransition(productId, actorId, { from: ["suspended"], to: "paused", isOps: true });
  }
  #purchasable(p, qty) {
    const shop = this.#shop(p.shopId);
    if (shop.status !== "active") fail("INVALID_STATE", `shop is ${shop.status}; product not purchasable`);
    if (p.status !== "published") fail("INVALID_STATE", `product is ${p.status}; not purchasable`);
    const t = this.now();
    if (p.saleStartsAt && t < p.saleStartsAt) fail("INVALID_STATE", "sale has not started");
    if (p.saleEndsAt && t >= p.saleEndsAt) fail("INVALID_STATE", "sale has ended");
    if (p.licenseStock !== null && p.licenseStock - p.reservedStock < qty) {
      fail("OUT_OF_STOCK", `only ${Math.max(0, p.licenseStock - p.reservedStock)} license(s) available`);
    }
  }

  // ---------- checkout / orders ----------
  /**
   * Creates an unpaid order with price snapshots and reserved license stock.
   * One shop + one currency per checkout (escrow is per seller; multi-shop
   * carts must split in the parent app rather than mixing held funds).
   * Idempotent on (buyerId, idempotencyKey): same payload replays the same
   * order, different payload is a conflict.
   */
  createCheckout(input = {}) {
    this.killSwitch.assertEnabled("checkout");
    rejectPhysical(input, "createCheckout");
    const buyerId = reqString(input.buyerId, "buyerId", { max: 128 });
    const idempotencyKey = reqString(input.idempotencyKey, "idempotencyKey", { min: 8, max: 128 });
    if (!Array.isArray(input.items) || input.items.length < 1) fail("VALIDATION", "items must be a non-empty array");
    if (input.items.length > this.limits.maxItemsPerCheckout) fail("LIMIT_EXCEEDED", "too many items in checkout");
    const merged = new Map();
    for (const it of input.items) {
      rejectPhysical(it, "checkout item");
      const productId = reqString(it?.productId, "items[].productId", { max: 128 });
      const qty = positiveInt(it?.qty ?? 1, "items[].qty", { required: true, max: this.limits.maxQtyPerItem });
      merged.set(productId, (merged.get(productId) ?? 0) + qty);
      if (merged.get(productId) > this.limits.maxQtyPerItem) fail("LIMIT_EXCEEDED", "qty exceeds maxQtyPerItem");
    }
    const fingerprint = sha256(JSON.stringify([...merged.entries()].sort()));
    const key = `${buyerId}:${idempotencyKey}`;
    const prior = this.checkoutKeys.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with different items");
      return { ...this.#orderView(this.#order(prior.orderId)), duplicateDelivery: true };
    }
    const items = []; let shopId = null, currency = null, totalMinor = 0;
    for (const [productId, qty] of merged) {
      const p = this.#product(productId);
      this.#purchasable(p, qty);
      if (p.sellerId === buyerId) fail("SELF_PURCHASE_FORBIDDEN", "seller cannot buy their own product");
      if (shopId === null) { shopId = p.shopId; currency = p.currency; }
      else {
        if (p.shopId !== shopId) fail("VALIDATION", "checkout items must belong to one shop; split multi-shop carts");
        if (p.currency !== currency) fail("VALIDATION", "checkout items must share one currency");
      }
      const lineMinor = p.priceMinor * qty;
      if (!Number.isSafeInteger(lineMinor)) fail("VALIDATION", "order total overflow");
      totalMinor += lineMinor;
      items.push({
        productId: p.id, title: p.title, kind: p.kind, deliveryType: p.deliveryType,
        assetRef: p.assetRef, qty, unitPriceMinor: p.priceMinor, lineMinor,
      });
    }
    if (!Number.isSafeInteger(totalMinor)) fail("VALIDATION", "order total overflow");
    for (const it of items) this.#product(it.productId).reservedStock += it.qty;
    const shop = this.#shop(shopId);
    const order = {
      id: this.idGen("ord"), shopId, sellerId: shop.ownerId, buyerId,
      items, currency, totalMinor, refundedMinor: 0,
      status: "pending_payment",
      escrow: { status: "none", grossMinor: 0, feeMinor: 0, sellerNetMinor: 0,
        heldMinor: 0, releasedMinor: 0, refundedMinor: 0, releaseDueAt: null, releasedAt: null },
      paymentRef: null, paidAt: null, deliveredAt: null, buyerConfirmedAt: null,
      dispute: null,
      expiresAt: new Date(Date.parse(this.now()) + this.checkoutTtlMinutes * 60000).toISOString(),
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.orders.set(order.id, order);
    this.checkoutKeys.set(key, { fingerprint, orderId: order.id });
    this.#audit(buyerId, "order.checkout_created", "order", order.id, { totalMinor, currency });
    return this.#orderView(order);
  }
  getOrder(id) { const o = this.#order(id); this.#expireIfDue(o); return this.#orderView(o); }
  listOrders({ buyerId = null, sellerId = null, shopId = null, status = null } = {}) {
    const out = [];
    for (const o of this.orders.values()) {
      this.#expireIfDue(o);
      if ((!buyerId || o.buyerId === buyerId) && (!sellerId || o.sellerId === sellerId) &&
          (!shopId || o.shopId === shopId) && (!status || o.status === status)) out.push(this.#orderView(o));
    }
    return out;
  }
  #releaseReservation(o) {
    for (const it of o.items) {
      const p = this.products.get(it.productId);
      if (p) p.reservedStock = Math.max(0, p.reservedStock - it.qty);
    }
  }
  #expireIfDue(o) {
    if (o.status === "pending_payment" && this.now() >= o.expiresAt) {
      o.status = "cancelled"; o.updatedAt = this.now();
      this.#releaseReservation(o);
      this.#audit("system", "order.expired", "order", o.id);
      return true;
    }
    return false;
  }
  expireCheckouts() {
    let n = 0;
    for (const o of this.orders.values()) if (this.#expireIfDue(o)) n++;
    return { expired: n };
  }
  cancelCheckout({ orderId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const o = this.#order(orderId); this.#expireIfDue(o);
    if (actorId !== o.buyerId && actorId !== o.sellerId) fail("FORBIDDEN", "only buyer or seller can cancel");
    if (o.status !== "pending_payment") fail("INVALID_STATE", `order in status ${o.status} cannot be cancelled; use refund flow`);
    o.status = "cancelled"; o.updatedAt = this.now();
    this.#releaseReservation(o);
    this.#audit(actorId, "order.cancelled", "order", o.id);
    return this.#orderView(o);
  }

  /**
   * Records a gateway-verified payment: exact total + currency, unique
   * paymentRef. Funds enter escrow (held), license stock is consumed,
   * entitlements are granted immediately (digital delivery). License keys
   * are returned in plaintext exactly once here; only hashes are stored.
   * Replaying the same paymentRef for the same order returns the order
   * with keys redacted; reusing it for another order/amount conflicts.
   */
  confirmPayment({ orderId, paymentRef, amountMinor, currency } = {}) {
    this.killSwitch.assertEnabled("payments");
    const o = this.#order(orderId); this.#expireIfDue(o);
    const ref = o.totalMinor === 0 && (paymentRef === undefined || paymentRef === null)
      ? `free:${o.id}` : reqString(paymentRef, "paymentRef", { min: 4, max: 256 });
    const amount = minorUnits(amountMinor, "amountMinor", { min: 0 });
    const cur = validateCurrency(currency);
    if (o.status !== "pending_payment") {
      if (o.paymentRef === ref && amount === o.totalMinor && cur === o.currency) {
        return { order: this.#orderView(o), deliveries: this.#deliveries(o, { revealKeys: false }), duplicateDelivery: true };
      }
      fail("INVALID_STATE", `order in status ${o.status} cannot accept payment`);
    }
    if (amount !== o.totalMinor) fail("AMOUNT_MISMATCH", `expected exactly ${o.totalMinor} minor units, got ${amount}`);
    if (cur !== o.currency) fail("AMOUNT_MISMATCH", `expected currency ${o.currency}, got ${cur}`);
    const priorOrder = this.paymentRefs.get(ref);
    if (priorOrder && priorOrder !== o.id) fail("PAYMENT_REF_CONFLICT", "paymentRef already used for another order");
    // Consume stock (reservation becomes consumption).
    for (const it of o.items) {
      const p = this.#product(it.productId);
      p.reservedStock = Math.max(0, p.reservedStock - it.qty);
      if (p.licenseStock !== null) p.licenseStock -= it.qty;
    }
    const split = splitEscrow(o.totalMinor, this.feeBps);
    o.paymentRef = ref; o.paidAt = this.now();
    o.escrow = { status: "held", grossMinor: o.totalMinor, feeMinor: split.feeMinor,
      sellerNetMinor: split.sellerNetMinor, heldMinor: o.totalMinor, releasedMinor: 0,
      refundedMinor: 0,
      releaseDueAt: new Date(Date.parse(this.now()) + this.escrowHoldDays * 86400000).toISOString(),
      releasedAt: null };
    o.status = "paid_escrow";
    this.paymentRefs.set(ref, o.id);
    if (o.totalMinor > 0) this.#ledger("escrow", "escrow_held", o.totalMinor, o.currency, o.id, ref);
    const deliveries = [];
    for (const it of o.items) {
      for (let i = 0; i < it.qty; i++) {
        let licenseKey = null;
        if (it.deliveryType === "license_key") {
          licenseKey = randomBytes(16).toString("hex").toUpperCase().replace(/(.{8})(?=.)/g, "$1-");
        }
        const ent = {
          id: this.idGen("ent"), orderId: o.id, productId: it.productId, buyerId: o.buyerId,
          deliveryType: it.deliveryType, assetRef: it.assetRef,
          licenseKeyHash: licenseKey ? sha256(licenseKey) : null,
          status: "active", grantedAt: this.now(), revokedAt: null,
        };
        this.entitlements.set(ent.id, ent);
        deliveries.push({ entitlementId: ent.id, productId: it.productId, deliveryType: it.deliveryType,
          assetRef: it.assetRef, licenseKey });
      }
    }
    o.status = "delivered"; o.deliveredAt = this.now(); o.updatedAt = this.now();
    this.#audit(o.buyerId, "order.paid_delivered", "order", o.id, { totalMinor: o.totalMinor, currency: o.currency, paymentRef: ref });
    return { order: this.#orderView(o), deliveries };
  }
  #deliveries(o, { revealKeys }) {
    return [...this.entitlements.values()].filter((e) => e.orderId === o.id).map((e) => ({
      entitlementId: e.id, productId: e.productId, deliveryType: e.deliveryType,
      assetRef: e.assetRef, licenseKey: null, licenseKeyRedacted: e.deliveryType === "license_key",
      status: e.status,
    }));
  }
  listEntitlements({ buyerId, orderId = null } = {}) {
    reqString(buyerId, "buyerId", { max: 128 });
    return clone([...this.entitlements.values()]
      .filter((e) => e.buyerId === buyerId && (!orderId || e.orderId === orderId))
      .map(({ licenseKeyHash, ...pub }) => pub));
  }
  /** Verify a presented license key against its stored hash (parent app
   * calls this on activation; the key itself is never stored/returned). */
  verifyLicenseKey({ entitlementId, licenseKey } = {}) {
    const e = this.entitlements.get(entitlementId);
    if (!e || e.deliveryType !== "license_key") fail("NOT_FOUND", `license entitlement not found: ${entitlementId}`);
    if (e.status !== "active") return { valid: false, reason: `entitlement_${e.status}` };
    return { valid: sha256(reqString(licenseKey, "licenseKey", { max: 128 })) === e.licenseKeyHash };
  }

  // ---------- escrow release / dispute ----------
  buyerConfirmDelivery({ orderId, actorId } = {}) {
    this.killSwitch.assertEnabled("module");
    const o = this.#order(orderId);
    if (actorId !== o.buyerId) fail("FORBIDDEN", "only the buyer can confirm delivery");
    if (!["delivered", "partially_refunded"].includes(o.status)) {
      fail("INVALID_STATE", `order in status ${o.status} cannot be confirmed`);
    }
    o.buyerConfirmedAt = this.now(); o.updatedAt = this.now();
    this.#audit(actorId, "order.buyer_confirmed", "order", o.id);
    return this.#releaseEscrow(o, actorId, "buyer_confirmed");
  }
  /** Release held escrow to seller (ledger record; parent pays out).
   * Allowed when buyer confirmed, or hold period elapsed (system/ops),
   * never by the seller, never while disputed/refund-pending in full. */
  releaseEscrow({ orderId, actorId, isOps = false } = {}) {
    this.killSwitch.assertEnabled("module");
    const o = this.#order(orderId);
    if (actorId === o.sellerId) fail("FORBIDDEN", "seller cannot release their own escrow");
    if (!isOps && actorId !== "system" && actorId !== o.buyerId) fail("FORBIDDEN", "only buyer, ops or system can release escrow");
    return this.#releaseEscrow(o, actorId, isOps ? "ops" : actorId === "system" ? "auto_hold_elapsed" : "buyer");
  }
  #releaseEscrow(o, actorId, via) {
    if (o.status === "disputed" || o.escrow.status === "frozen_dispute") {
      fail("INVALID_STATE", "escrow is frozen by a dispute");
    }
    if (!["delivered", "partially_refunded"].includes(o.status) || o.escrow.heldMinor <= 0 && o.totalMinor > 0) {
      // Free orders: heldMinor is 0 but completion is still meaningful.
      if (!(o.totalMinor === 0 && o.status === "delivered")) {
        fail("INVALID_STATE", `order in status ${o.status} has no held escrow to release`);
      }
    }
    const due = o.escrow.releaseDueAt && this.now() >= o.escrow.releaseDueAt;
    if (!o.buyerConfirmedAt && !due && via !== "ops") {
      fail("INVALID_STATE", `escrow held until ${o.escrow.releaseDueAt} unless buyer confirms`);
    }
    const releasable = o.totalMinor - o.refundedMinor; // fee applies to what seller actually keeps
    const split = splitEscrow(releasable, this.feeBps);
    const held = o.escrow.heldMinor;
    o.escrow.feeMinor = split.feeMinor; o.escrow.sellerNetMinor = split.sellerNetMinor;
    o.escrow.heldMinor = 0; o.escrow.releasedMinor += held;
    o.escrow.status = o.refundedMinor > 0 ? "partially_refunded" : "released";
    o.escrow.releasedAt = this.now();
    o.status = o.refundedMinor > 0 ? "partially_refunded" : "completed";
    o.updatedAt = this.now();
    if (held > 0) {
      this.#ledger("escrow", "escrow_release", -held, o.currency, o.id);
      this.#ledger(`seller:${o.sellerId}`, "seller_payout", split.sellerNetMinor, o.currency, o.id);
      if (split.feeMinor > 0) this.#ledger("platform", "platform_fee", split.feeMinor, o.currency, o.id);
    }
    this.#audit(actorId, "escrow.released", "order", o.id, { via, sellerNetMinor: split.sellerNetMinor, feeMinor: split.feeMinor });
    return this.#orderView(o);
  }
  openDispute({ orderId, actorId, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    const o = this.#order(orderId);
    if (actorId !== o.buyerId) fail("FORBIDDEN", "only the buyer can open a dispute");
    if (!["delivered", "partially_refunded"].includes(o.status) || o.escrow.heldMinor <= 0) {
      fail("INVALID_STATE", `order in status ${o.status} cannot be disputed (escrow not held)`);
    }
    const deadline = Date.parse(o.deliveredAt) + this.disputeWindowDays * 86400000;
    if (Date.parse(this.now()) > deadline) fail("INVALID_STATE", "dispute window has closed");
    o.dispute = { reason: reqString(reason, "reason", { max: 1000 }), openedAt: this.now(),
      openedBy: actorId, resolution: null, resolvedAt: null, resolvedBy: null };
    o.status = "disputed"; o.escrow.status = "frozen_dispute"; o.updatedAt = this.now();
    this.#audit(actorId, "order.dispute_opened", "order", o.id, { reason: o.dispute.reason });
    return this.#orderView(o);
  }
  /** Ops resolution: release_to_seller | refund_buyer (full remaining) |
   * partial_refund (amountMinor). Refund resolutions require the parent's
   * executed gateway refundRef and are recorded as processed refunds. */
  resolveDispute({ orderId, actorId, isOps = false, resolution, amountMinor = null, refundRef = null, note = null } = {}) {
    this.killSwitch.assertEnabled("module");
    if (!isOps) fail("FORBIDDEN", "only ops can resolve a dispute");
    const o = this.#order(orderId);
    if (o.status !== "disputed") fail("INVALID_STATE", `order in status ${o.status} has no open dispute`);
    if (!["release_to_seller", "refund_buyer", "partial_refund"].includes(resolution)) {
      fail("VALIDATION", "resolution must be release_to_seller, refund_buyer or partial_refund");
    }
    o.dispute.resolution = resolution; o.dispute.resolvedAt = this.now();
    o.dispute.resolvedBy = actorId; o.dispute.note = optString(note, "note", { max: 1000 });
    o.escrow.status = "held";
    o.status = o.refundedMinor > 0 ? "partially_refunded" : "delivered";
    o.updatedAt = this.now();
    this.#audit(actorId, "order.dispute_resolved", "order", o.id, { resolution });
    if (resolution === "release_to_seller") {
      o.buyerConfirmedAt = o.buyerConfirmedAt ?? this.now(); // ops decision ends the hold
      return { order: this.#releaseEscrow(o, actorId, "ops") };
    }
    const remaining = o.totalMinor - o.refundedMinor - this.#reservedRefundMinor(o.id);
    const amount = resolution === "refund_buyer" ? remaining : minorUnits(amountMinor, "amountMinor", { min: 1 });
    if (amount <= 0 || amount > remaining) fail("VALIDATION", `refund amount must be 1-${remaining}`);
    const refund = this.#createRefund(o, { requestedBy: o.buyerId, amountMinor: amount,
      reason: `dispute: ${o.dispute.reason}`, autoApprove: true, approvedBy: actorId });
    const processed = this.#processRefund(refund, { actorId, refundRef });
    return { order: this.#orderView(o), refund: processed };
  }

  // ---------- refunds ----------
  #reservedRefundMinor(orderId) {
    let n = 0;
    for (const r of this.refunds.values()) {
      if (r.orderId === orderId && ["requested", "approved"].includes(r.status)) n += r.amountMinor;
    }
    return n;
  }
  refundableMinor(orderId) {
    const o = this.#order(orderId);
    return Math.max(0, o.totalMinor - o.refundedMinor - this.#reservedRefundMinor(o.id));
  }
  #createRefund(o, { requestedBy, amountMinor, reason, autoApprove = false, approvedBy = null }) {
    const refund = {
      id: this.idGen("ref"), orderId: o.id, buyerId: o.buyerId, sellerId: o.sellerId,
      amountMinor, currency: o.currency, reason,
      status: autoApprove ? "approved" : "requested",
      requestedBy, approvedBy, decidedAt: autoApprove ? this.now() : null,
      refundRef: null, processedAt: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.refunds.set(refund.id, refund);
    this.#audit(requestedBy, "refund.requested", "refund", refund.id, { orderId: o.id, amountMinor });
    return refund;
  }
  /** Buyer requests; seller-initiated refunds are auto-approved (seller is
   * giving their own money back). Amount is capped by refundableMinor,
   * which reserves pending requests so parallel requests cannot over-refund. */
  requestRefund({ orderId, actorId, amountMinor = null, reason } = {}) {
    this.killSwitch.assertEnabled("refunds");
    const o = this.#order(orderId);
    if (actorId !== o.buyerId && actorId !== o.sellerId) fail("FORBIDDEN", "only buyer or seller can request a refund");
    if (!["delivered", "completed", "partially_refunded"].includes(o.status)) {
      fail("INVALID_STATE", `order in status ${o.status} cannot be refunded`);
    }
    if (o.totalMinor === 0) fail("INVALID_STATE", "free order has nothing to refund");
    const cap = this.refundableMinor(o.id);
    const amount = amountMinor === null || amountMinor === undefined ? cap : minorUnits(amountMinor, "amountMinor", { min: 1 });
    if (amount <= 0 || amount > cap) fail("VALIDATION", `amountMinor must be 1-${cap} (refundable)`);
    const refund = this.#createRefund(o, { requestedBy: actorId, amountMinor: amount,
      reason: reqString(reason, "reason", { max: 1000 }),
      autoApprove: actorId === o.sellerId, approvedBy: actorId === o.sellerId ? actorId : null });
    return clone(refund);
  }
  decideRefund({ refundId, actorId, isOps = false, decision, reason = null } = {}) {
    this.killSwitch.assertEnabled("refunds");
    const r = this.#refund(refundId);
    if (r.status !== "requested") fail("INVALID_STATE", `refund in status ${r.status} cannot be decided`);
    if (!isOps && actorId !== r.sellerId) fail("FORBIDDEN", "only seller or ops can decide a refund");
    if (actorId === r.buyerId && !isOps) fail("FORBIDDEN", "buyer cannot approve their own refund");
    if (!["approve", "reject"].includes(decision)) fail("VALIDATION", "decision must be approve or reject");
    if (decision === "reject" && !reason) fail("VALIDATION", "rejection requires a reason");
    r.status = decision === "approve" ? "approved" : "rejected";
    r.approvedBy = decision === "approve" ? actorId : null;
    r.decisionReason = optString(reason, "reason", { max: 1000 });
    r.decidedAt = this.now(); r.updatedAt = this.now();
    this.#audit(actorId, `refund.${r.status}`, "refund", r.id, { orderId: r.orderId });
    return clone(r);
  }
  getRefund(id) { return clone(this.#refund(id)); }
  listRefunds({ orderId = null, status = null } = {}) {
    return clone([...this.refunds.values()].filter((r) =>
      (!orderId || r.orderId === orderId) && (!status || r.status === status)));
  }
  /** Records the parent's executed gateway refund (unique refundRef).
   * From held escrow: held amount drops. After release: seller clawback +
   * platform-fee reversal ledger entries (parent must collect/settle).
   * Full refund revokes entitlements and restores license stock. */
  processRefund({ refundId, actorId, isOps = false, refundRef } = {}) {
    this.killSwitch.assertEnabled("refunds");
    if (!isOps && actorId !== "system") fail("FORBIDDEN", "only ops/system can process a refund");
    const r = this.#refund(refundId);
    if (r.status === "processed" && r.refundRef === refundRef) return { ...clone(r), duplicateDelivery: true };
    if (r.status !== "approved") fail("INVALID_STATE", `refund in status ${r.status} cannot be processed`);
    return this.#processRefund(r, { actorId, refundRef });
  }
  #processRefund(r, { actorId, refundRef }) {
    const ref = reqString(refundRef, "refundRef", { min: 4, max: 256 });
    const prior = this.refundRefs.get(ref);
    if (prior && prior !== r.id) fail("REFUND_REF_CONFLICT", "refundRef already used for another refund");
    const o = this.#order(r.orderId);
    const wasReleased = o.escrow.releasedMinor > 0 && o.escrow.heldMinor === 0;
    r.status = "processed"; r.refundRef = ref; r.processedAt = this.now(); r.updatedAt = this.now();
    this.refundRefs.set(ref, r.id);
    o.refundedMinor += r.amountMinor;
    o.escrow.refundedMinor += r.amountMinor;
    if (wasReleased) {
      const feePart = splitEscrow(r.amountMinor, this.feeBps).feeMinor;
      this.#ledger(`seller:${o.sellerId}`, "refund_clawback", -(r.amountMinor - feePart), o.currency, o.id, ref);
      if (feePart > 0) this.#ledger("platform", "platform_fee_reversal", -feePart, o.currency, o.id, ref);
    } else {
      o.escrow.heldMinor = Math.max(0, o.escrow.heldMinor - r.amountMinor);
      this.#ledger("escrow", "escrow_refund", -r.amountMinor, o.currency, o.id, ref);
    }
    this.#ledger(`buyer:${o.buyerId}`, "buyer_refund", r.amountMinor, o.currency, o.id, ref);
    const fully = o.refundedMinor >= o.totalMinor;
    if (fully) {
      o.status = "refunded"; o.escrow.status = "refunded"; o.escrow.heldMinor = 0;
      for (const e of this.entitlements.values()) {
        if (e.orderId === o.id && e.status === "active") { e.status = "revoked"; e.revokedAt = this.now(); }
      }
      for (const it of o.items) {
        const p = this.products.get(it.productId);
        if (p && p.licenseStock !== null) p.licenseStock += it.qty;
      }
    } else {
      o.status = "partially_refunded";
      o.escrow.status = wasReleased ? "partially_refunded" : "held";
    }
    o.updatedAt = this.now();
    this.#audit(actorId, "refund.processed", "refund", r.id, { orderId: o.id, amountMinor: r.amountMinor, refundRef: ref });
    return clone(r);
  }
  failRefund({ refundId, actorId, isOps = false, reason } = {}) {
    this.killSwitch.assertEnabled("refunds");
    if (!isOps && actorId !== "system") fail("FORBIDDEN", "only ops/system can fail a refund");
    const r = this.#refund(refundId);
    if (r.status !== "approved") fail("INVALID_STATE", `refund in status ${r.status} cannot fail`);
    r.status = "failed"; r.failureReason = reqString(reason, "reason", { max: 1000 });
    r.updatedAt = this.now();
    this.#audit(actorId, "refund.failed", "refund", r.id, { orderId: r.orderId });
    return clone(r);
  }

  // ---------- reporting (recorded orders only) ----------
  sellerReport({ sellerId, actorId, isOps = false } = {}) {
    reqString(sellerId, "sellerId", { max: 128 });
    if (!isOps && actorId !== sellerId) fail("FORBIDDEN", "report requires the seller or ops");
    const orders = [...this.orders.values()].filter((o) => o.sellerId === sellerId);
    const byStatus = {}; const byCurrency = {};
    for (const o of orders) {
      byStatus[o.status] = (byStatus[o.status] ?? 0) + 1;
      const c = byCurrency[o.currency] ??= { currency: o.currency, orders: 0, grossMinor: 0,
        refundedMinor: 0, heldMinor: 0, releasedMinor: 0, sellerNetReleasedMinor: 0, feeMinor: 0 };
      c.orders++;
      if (o.paidAt) { c.grossMinor += o.totalMinor; c.refundedMinor += o.refundedMinor; }
      c.heldMinor += o.escrow.heldMinor; c.releasedMinor += o.escrow.releasedMinor;
      if (o.escrow.releasedAt) { c.sellerNetReleasedMinor += o.escrow.sellerNetMinor; c.feeMinor += o.escrow.feeMinor; }
    }
    // Never sum money across currencies into a fake total.
    return { sellerId, source: "recorded_orders_only", totalOrders: orders.length,
      byStatus, byCurrency: Object.values(byCurrency) };
  }
}
