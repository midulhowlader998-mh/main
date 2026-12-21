// Checkout service (steps 391-395): cart, server-side totals from the
// host catalog port, discount codes, checkout sessions and payment
// attempts. Distinct from the shop core / digital-shop / product-catalog
// beside it (read-only): those own orders/escrow, storefronts and the
// catalog itself; this submodule owns the buyer's cart-to-payment flow
// and never stores a price of its own — every amount is read from the
// catalog port at cart view, snapshotted at session creation, and
// re-checked before payment.
//
// Honesty: money is never collected here and access is never granted
// here. `paid` requires the host payment port to verify the exact
// server total AND the host entitlement port to grant every item.
// Either port unbound means the session stays `pending_payment` and
// the answer is an honest 503 — never a fake success. A verified
// payment whose grant fails stays `payment_verified`; retrying pay
// then retries only the grant, never a second verification.
// Customers 0, revenue 0, pilot 0: nothing here claims a sale.
//
// Tenant isolation: every lookup is tenant-scoped and cart/session
// lookups are owner-scoped; another buyer or tenant answers NOT_FOUND
// (existence is not leaked). Actor, tenant, role and child/age claims
// come from the host session argument only. In-memory reference store;
// migrations/ mirrors it in PostgreSQL (not yet run live).
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const SESSION_STATUSES = Object.freeze(
  ["pending_payment", "payment_verified", "paid", "cancelled", "expired"]);
export const ATTEMPT_STATUSES = Object.freeze([
  "port_unbound", "verified", "amount_mismatch", "not_verified",
  "grant_failed", "price_changed", "coupon_invalid",
]);
const COUPON_CREATORS = new Set(["seller", "institution_admin", "owner"]);
const PHYSICAL_FIELDS = [
  "shippingAddress", "shipping", "weightGrams", "weight", "dimensions",
  "trackingNumber", "inventoryLocation", "stockLocation", "deliveryAddress",
];
// Amounts are server-computed. A caller-sent amount is rejected loudly,
// never silently ignored, so a tampered client cannot believe it worked.
const AMOUNT_FIELDS = [
  "priceMinor", "unitPriceMinor", "totalMinor", "subtotalMinor",
  "amountMinor", "discountMinor", "discountPercent", "price", "total",
  "amount", "discount",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const COUPON_RE = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function rejectForbiddenFields(input, { allowCouponAmount = false } = {}) {
  if (!input || typeof input !== "object") return;
  for (const f of PHYSICAL_FIELDS)
    if (input[f] !== undefined) fail("PHYSICAL_GOODS_FORBIDDEN");
  for (const f of AMOUNT_FIELDS) {
    // A coupon creator legitimately declares the coupon's own amount;
    // that is not a buyer-sent checkout amount.
    if (allowCouponAmount && f === "amountMinor")
      continue;
    if (input[f] !== undefined) fail("CLIENT_AMOUNT_FORBIDDEN");
  }
}
function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqCurrency(v) {
  if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) fail("VALIDATION");
  return v;
}
function optMinor(v, fallback = null) {
  if (v === undefined || v === null) return fallback;
  if (!Number.isSafeInteger(v) || v < 0) fail("VALIDATION");
  return v;
}

export class CheckoutService {
  constructor({
    catalog = null,       // { getProduct({tenantId, productId}) -> product|null }
    payment = null,       // { verify({tenantId, sessionId, paymentRef, amountMinor, currency}) }
    entitlements = null,  // { grant({tenantId, buyerId, productId, sessionId}) -> {entitlementId} }
    auditSink = null,
    now = () => Date.now(),
    sessionTtlMs = 30 * 60_000,
    maxCartItems = 50,
    maxQtyPerItem = 100,
    maxCouponsPerCreator = 200,
  } = {}) {
    for (const [k, v] of Object.entries(
      { sessionTtlMs, maxCartItems, maxQtyPerItem, maxCouponsPerCreator }))
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", k);
    this.catalog = catalog;
    this.payment = payment;
    this.entitlements = entitlements;
    this.auditSink = auditSink;
    this.now = now;
    this.sessionTtlMs = sessionTtlMs;
    this.maxCartItems = maxCartItems;
    this.maxQtyPerItem = maxQtyPerItem;
    this.maxCouponsPerCreator = maxCouponsPerCreator;
    this.state = {
      carts: [], sessions: [], attempts: [], coupons: [],
      redemptions: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
      isChild: actor.isChild === true,
      guardianConsent: actor.guardianConsent === true,
      ageYears: Number.isSafeInteger(actor.ageYears) &&
        actor.ageYears >= 0 && actor.ageYears <= 120 ? actor.ageYears : null,
    };
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Cart/coupon/session mutations run against a snapshot: any failure
  // restores the prior state — no partial writes. Pay deliberately
  // does NOT roll back: a failed attempt is a fact and stays recorded.
  async mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return await fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, sessionId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, sessionId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  async idempotent(a, operation, key, payload, fn) {
    const k = reqString(key, 200);
    const fp = fingerprint(payload);
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.userId &&
      r.operation === operation && r.key === k);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { value: structuredClone(prior.result), duplicate: true };
    }
    const value = await fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, operation, key: k,
      fingerprint: fp, result: structuredClone(value),
    });
    return { value, duplicate: false };
  }

  // ---- catalog port (the only source of prices) -------------------------
  async catalogProduct(a, productId) {
    if (!this.catalog || typeof this.catalog.getProduct !== "function")
      fail("CATALOG_UNAVAILABLE");
    let p;
    try {
      p = await this.catalog.getProduct({ tenantId: a.tenantId, productId });
    } catch { fail("CATALOG_UNAVAILABLE"); }
    if (p === null || p === undefined) fail("NOT_FOUND");
    // A malformed catalog answer is never trusted as a price.
    if (typeof p !== "object" || p.id !== productId ||
        typeof p.sellerId !== "string" || !p.sellerId ||
        typeof p.titleBn !== "string" || !p.titleBn ||
        typeof p.titleEn !== "string" || !p.titleEn ||
        !Number.isSafeInteger(p.priceMinor) || p.priceMinor < 0 ||
        typeof p.currency !== "string" || !/^[A-Z]{3}$/.test(p.currency) ||
        typeof p.status !== "string")
      fail("CATALOG_UNAVAILABLE");
    return p;
  }
  audienceOk(a, p) {
    if (p.audience === "adults_only")
      return !a.isChild && (a.ageYears === null || a.ageYears >= 18);
    if (p.audience === "guardian_required" && a.isChild && !a.guardianConsent)
      return false;
    if (Number.isSafeInteger(p.minAge) && p.minAge > 0 &&
        a.ageYears !== null && a.ageYears < p.minAge)
      return false;
    return true;
  }
  assertBuyable(a, p) {
    if (p.status !== "published") fail("NOT_AVAILABLE");
    if (p.sellerId === a.userId) fail("SELF_PURCHASE_FORBIDDEN");
    if (!this.audienceOk(a, p)) fail("AUDIENCE_NOT_SUITABLE");
  }

  // ---- cart -------------------------------------------------------------
  cartRow(a, create = false) {
    let cart = this.state.carts.find((c) =>
      c.tenantId === a.tenantId && c.buyerId === a.userId);
    if (!cart && create) {
      cart = {
        id: randomUUID(), tenantId: a.tenantId, buyerId: a.userId, items: [],
      };
      this.state.carts.push(cart);
    }
    return cart ?? null;
  }
  async cartView(a, cart) {
    const items = [];
    let subtotalMinor = 0;
    let currency = null;
    for (const item of cart?.items ?? []) {
      let p = null;
      try { p = await this.catalogProduct(a, item.productId); }
      catch (e) {
        if (e.code === "CATALOG_UNAVAILABLE") throw e;
        p = null; // gone/unpublished: shown honestly as unavailable
      }
      const available = p !== null && p.status === "published";
      const unitPriceMinor = available ? p.priceMinor : null;
      if (available) {
        currency = p.currency;
        subtotalMinor += unitPriceMinor * item.quantity;
        if (!Number.isSafeInteger(subtotalMinor)) fail("VALIDATION");
      }
      items.push({
        productId: item.productId,
        titleBn: p?.titleBn ?? item.titleBn,
        titleEn: p?.titleEn ?? item.titleEn,
        quantity: item.quantity,
        available,
        unitPriceMinor,
        currency: available ? p.currency : item.currency,
        priceAtAddMinor: item.priceAtAddMinor,
        priceChanged: available && p.priceMinor !== item.priceAtAddMinor,
        lineTotalMinor: available ? unitPriceMinor * item.quantity : null,
      });
    }
    return { items, itemCount: items.length, subtotalMinor, currency };
  }
  async getCart(actor) {
    const a = this.actor(actor);
    return this.cartView(a, this.cartRow(a));
  }
  async addToCart(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      rejectForbiddenFields(input);
      const productId = reqId(input.productId);
      const quantity = input.quantity ?? 1;
      if (!Number.isSafeInteger(quantity) || quantity < 1 ||
          quantity > this.maxQtyPerItem) fail("VALIDATION");
      const p = await this.catalogProduct(a, productId);
      this.assertBuyable(a, p);
      const cart = this.cartRow(a, true);
      const existing = cart.items.find((i) => i.productId === productId);
      if (!existing && cart.items.length >= this.maxCartItems)
        fail("LIMIT_EXCEEDED");
      // One currency per cart, checked against the stored add-time
      // currency of the other lines (their live price is re-read in
      // the view and again at session creation).
      if (cart.items.some((i) => i.currency !== p.currency))
        fail("MIXED_CURRENCY");
      if (existing) {
        if (existing.quantity + quantity > this.maxQtyPerItem)
          fail("LIMIT_EXCEEDED");
        existing.quantity += quantity;
      } else {
        cart.items.push({
          productId, quantity, sellerId: p.sellerId,
          titleBn: p.titleBn, titleEn: p.titleEn,
          priceAtAddMinor: p.priceMinor, currency: p.currency,
        });
      }
      this.audit(a, null, "cart.item_added", { productId, quantity });
      return this.cartView(a, cart);
    });
  }
  async removeFromCart(actor, productId) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      const id = reqId(productId);
      const cart = this.cartRow(a);
      const idx = cart?.items.findIndex((i) => i.productId === id) ?? -1;
      if (idx < 0) fail("NOT_FOUND");
      cart.items.splice(idx, 1);
      this.audit(a, null, "cart.item_removed", { productId: id });
      return this.cartView(a, cart);
    });
  }
  async clearCart(actor) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      const cart = this.cartRow(a, true);
      cart.items = [];
      this.audit(a, null, "cart.cleared", {});
      return this.cartView(a, cart);
    });
  }

  // ---- coupons ------------------------------------------------------------
  couponRow(a, code) {
    return this.state.coupons.find((c) =>
      c.tenantId === a.tenantId && c.code === code) ?? null;
  }
  redeemedCount(coupon) {
    return this.state.redemptions.filter((r) =>
      r.tenantId === coupon.tenantId && r.couponId === coupon.id).length;
  }
  couponView(c) {
    return {
      id: c.id, code: c.code, kind: c.kind, percent: c.percent,
      amountMinor: c.amountMinor, currency: c.currency,
      minSubtotalMinor: c.minSubtotalMinor,
      maxRedemptions: c.maxRedemptions,
      redeemedCount: this.redeemedCount(c),
      active: c.active, expiresAt: c.expiresAt,
    };
  }
  async createCoupon(actor, input = {}) {
    const a = this.actor(actor);
    if (!COUPON_CREATORS.has(a.role)) fail("FORBIDDEN");
    return this.mutate(a, async () => {
      rejectForbiddenFields(input, { allowCouponAmount: true });
      if (typeof input.code !== "string") fail("VALIDATION");
      const code = input.code.trim().toUpperCase();
      if (!COUPON_RE.test(code)) fail("VALIDATION");
      const hasPercent = input.percent !== undefined && input.percent !== null;
      const hasAmount = input.amountMinor !== undefined && input.amountMinor !== null;
      if (hasPercent === hasAmount) fail("VALIDATION"); // exactly one kind
      let percent = null, amountMinor = null;
      if (hasPercent) {
        if (!Number.isSafeInteger(input.percent) ||
            input.percent < 1 || input.percent > 100) fail("VALIDATION");
        percent = input.percent;
      } else {
        amountMinor = optMinor(input.amountMinor);
        if (!amountMinor) fail("VALIDATION");
      }
      const currency = reqCurrency(input.currency ?? "BDT");
      const minSubtotalMinor = optMinor(input.minSubtotalMinor, 0);
      if (!Number.isSafeInteger(input.maxRedemptions) ||
          input.maxRedemptions < 1) fail("VALIDATION");
      let expiresAt = null;
      if (input.expiresAt !== undefined && input.expiresAt !== null) {
        const t = Date.parse(input.expiresAt);
        if (!Number.isFinite(t)) fail("VALIDATION");
        expiresAt = new Date(t).toISOString();
      }
      if (this.couponRow(a, code)) fail("COUPON_TAKEN");
      const mine = this.state.coupons.filter((c) =>
        c.tenantId === a.tenantId && c.creatorId === a.userId).length;
      if (mine >= this.maxCouponsPerCreator) fail("LIMIT_EXCEEDED");
      const coupon = {
        id: randomUUID(), tenantId: a.tenantId, creatorId: a.userId,
        code, kind: hasPercent ? "percent" : "fixed",
        percent, amountMinor, currency, minSubtotalMinor,
        maxRedemptions: input.maxRedemptions, active: true, expiresAt,
      };
      this.state.coupons.push(coupon);
      this.audit(a, null, "coupon.created", { couponId: coupon.id });
      return this.couponView(coupon);
    });
  }
  async deactivateCoupon(actor, couponId) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      const id = reqId(couponId);
      const c = this.state.coupons.find((x) =>
        x.tenantId === a.tenantId && x.id === id &&
        (x.creatorId === a.userId || a.role === "institution_admin" ||
         a.role === "owner"));
      if (!c) fail("NOT_FOUND");
      c.active = false;
      this.audit(a, null, "coupon.deactivated", { couponId: c.id });
      return this.couponView(c);
    });
  }
  // Returns the server-computed discount, or fails COUPON_INVALID.
  // Checked at session creation and again before payment; redemption
  // is counted only when a session reaches `paid`.
  couponDiscount(a, code, subtotalMinor, currency) {
    const c = this.couponRow(a, code);
    const invalid = () => fail("COUPON_INVALID");
    if (!c || !c.active) invalid();
    if (c.currency !== currency) invalid();
    if (c.expiresAt && Date.parse(c.expiresAt) <= this.now()) invalid();
    if (subtotalMinor < c.minSubtotalMinor) invalid();
    if (this.redeemedCount(c) >= c.maxRedemptions) invalid();
    const already = this.state.redemptions.some((r) =>
      r.tenantId === a.tenantId && r.couponId === c.id &&
      r.buyerId === a.userId);
    if (already) invalid(); // one redemption per buyer
    const discount = c.kind === "percent"
      ? Math.floor(subtotalMinor * c.percent / 100)
      : Math.min(c.amountMinor, subtotalMinor);
    return { coupon: c, discountMinor: discount };
  }

  // ---- sessions -------------------------------------------------------------
  sessionRow(a, sessionId) {
    const id = reqId(sessionId);
    const s = this.state.sessions.find((x) =>
      x.tenantId === a.tenantId && x.id === id && x.buyerId === a.userId);
    if (!s) fail("NOT_FOUND"); // other buyer/tenant: existence not leaked
    return s;
  }
  expireIfNeeded(s) {
    if (s.status === "pending_payment" &&
        Date.parse(s.expiresAt) <= this.now())
      s.status = "expired";
    return s;
  }
  attemptsOf(s) {
    return this.state.attempts.filter((t) =>
      t.tenantId === s.tenantId && t.sessionId === s.id);
  }
  sessionView(s, { ops = false } = {}) {
    const view = {
      id: s.id, status: s.status, currency: s.currency,
      items: s.items.map((i) => ({
        productId: i.productId, titleBn: i.titleBn, titleEn: i.titleEn,
        quantity: i.quantity, unitPriceMinor: i.unitPriceMinor,
        lineTotalMinor: i.unitPriceMinor * i.quantity,
        entitlementGranted: i.entitlementId !== null,
      })),
      subtotalMinor: s.subtotalMinor, discountMinor: s.discountMinor,
      totalMinor: s.totalMinor, couponCode: s.couponCode,
      accessGranted: s.status === "paid",
      attempts: this.attemptsOf(s).map((t) => ({
        status: t.status, amountMinor: t.amountMinor,
        currency: t.currency, at: t.at,
        ...(ops ? { paymentRef: t.paymentRef } : {}),
      })),
      expiresAt: s.expiresAt, createdAt: s.createdAt, paidAt: s.paidAt,
    };
    if (ops) view.buyerId = s.buyerId;
    return view;
  }
  async createSession(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      rejectForbiddenFields(input);
      let couponCode = null;
      if (input.couponCode !== undefined && input.couponCode !== null) {
        if (typeof input.couponCode !== "string") fail("VALIDATION");
        couponCode = input.couponCode.trim().toUpperCase();
        if (!COUPON_RE.test(couponCode)) fail("COUPON_INVALID");
      }
      const cart = this.cartRow(a);
      const fingerprintItems = (cart?.items ?? [])
        .map((i) => [i.productId, i.quantity])
        .sort((x, y) => x[0].localeCompare(y[0]));
      const { value, duplicate } = await this.idempotent(
        a, "create_session", input.idempotencyKey,
        { items: fingerprintItems, couponCode }, async () => {
          if (!cart || cart.items.length === 0) fail("EMPTY_CART");
          const items = [];
          let subtotalMinor = 0;
          let currency = null;
          for (const line of cart.items) {
            const p = await this.catalogProduct(a, line.productId);
            this.assertBuyable(a, p);
            if (currency === null) currency = p.currency;
            else if (p.currency !== currency) fail("MIXED_CURRENCY");
            subtotalMinor += p.priceMinor * line.quantity;
            if (!Number.isSafeInteger(subtotalMinor)) fail("VALIDATION");
            items.push({
              productId: p.id, sellerId: p.sellerId,
              titleBn: p.titleBn, titleEn: p.titleEn,
              quantity: line.quantity, unitPriceMinor: p.priceMinor,
              entitlementId: null,
            });
          }
          let discountMinor = 0;
          let couponId = null;
          if (couponCode) {
            const r = this.couponDiscount(a, couponCode, subtotalMinor, currency);
            discountMinor = r.discountMinor;
            couponId = r.coupon.id;
          }
          const at = new Date(this.now()).toISOString();
          const s = {
            id: randomUUID(), tenantId: a.tenantId, buyerId: a.userId,
            status: "pending_payment", currency, items,
            subtotalMinor, discountMinor,
            totalMinor: subtotalMinor - discountMinor,
            couponId, couponCode,
            verifiedAmountMinor: null, verifiedCurrency: null,
            createdAt: at,
            expiresAt: new Date(this.now() + this.sessionTtlMs).toISOString(),
            paidAt: null,
          };
          this.state.sessions.push(s);
          this.audit(a, s.id, "checkout.session_created",
            { totalMinor: s.totalMinor, currency, itemCount: items.length });
          return this.sessionView(s);
        });
      return { ...value, duplicate };
    });
  }
  getSession(actor, sessionId) {
    const a = this.actor(actor);
    const s = this.expireIfNeeded(this.sessionRow(a, sessionId));
    return this.sessionView(s);
  }
  async cancelSession(actor, sessionId) {
    const a = this.actor(actor);
    return this.mutate(a, async () => {
      const s = this.expireIfNeeded(this.sessionRow(a, sessionId));
      if (s.status !== "pending_payment") fail("INVALID_TRANSITION");
      s.status = "cancelled";
      this.audit(a, s.id, "checkout.session_cancelled", {});
      return this.sessionView(s);
    });
  }

  // ---- payment ---------------------------------------------------------------
  recordAttempt(a, s, status, paymentRef = null) {
    const attempt = {
      id: randomUUID(), tenantId: a.tenantId, sessionId: s.id,
      status, amountMinor: s.totalMinor, currency: s.currency,
      paymentRef, at: new Date(this.now()).toISOString(),
    };
    this.state.attempts.push(attempt);
    return attempt;
  }
  async grantAll(a, s) {
    for (const item of s.items) {
      if (item.entitlementId !== null) continue;
      let granted;
      try {
        granted = await this.entitlements.grant({
          tenantId: a.tenantId, buyerId: a.userId,
          productId: item.productId, sessionId: s.id,
          quantity: item.quantity,
        });
      } catch { return false; }
      if (!granted || typeof granted.entitlementId !== "string" ||
          !granted.entitlementId) return false;
      item.entitlementId = granted.entitlementId;
    }
    return true;
  }
  finishPaid(a, s) {
    s.status = "paid";
    s.paidAt = new Date(this.now()).toISOString();
    if (s.couponId) {
      this.state.redemptions.push({
        id: randomUUID(), tenantId: a.tenantId, couponId: s.couponId,
        sessionId: s.id, buyerId: a.userId, at: s.paidAt,
      });
    }
    const cart = this.cartRow(a);
    if (cart) {
      const bought = new Set(s.items.map((i) => i.productId));
      cart.items = cart.items.filter((i) => !bought.has(i.productId));
    }
    this.audit(a, s.id, "checkout.paid",
      { totalMinor: s.totalMinor, currency: s.currency });
    return this.sessionView(s);
  }
  async pay(actor, sessionId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    rejectForbiddenFields(input);
    const key = reqString(input.idempotencyKey, 200);
    const s = this.expireIfNeeded(this.sessionRow(a, sessionId));
    // Already paid: same answer again, no new attempt, no second charge.
    if (s.status === "paid") return { ...this.sessionView(s), duplicate: true };
    if (s.status === "expired") fail("SESSION_EXPIRED");
    if (s.status === "cancelled") fail("INVALID_TRANSITION");
    const paymentRef = s.totalMinor > 0 && s.status === "pending_payment"
      ? reqString(input.paymentRef, 256) : null;
    const fp = fingerprint({ sessionId: s.id, paymentRef });
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.userId &&
      r.operation === "pay" && r.key === key);
    if (prior && prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
    if (prior) return { ...structuredClone(prior.result), duplicate: true };

    if (s.status === "pending_payment") {
      // Re-read the catalog: a price that moved since the snapshot is
      // never charged at either the old or the new amount silently.
      for (const item of s.items) {
        let p;
        try { p = await this.catalogProduct(a, item.productId); }
        catch (e) {
          if (e.code === "CATALOG_UNAVAILABLE") throw e;
          this.recordAttempt(a, s, "price_changed", paymentRef);
          this.audit(a, s.id, "checkout.price_changed", { productId: item.productId });
          fail("PRICE_CHANGED");
        }
        if (p.status !== "published" || p.priceMinor !== item.unitPriceMinor ||
            p.currency !== s.currency) {
          this.recordAttempt(a, s, "price_changed", paymentRef);
          this.audit(a, s.id, "checkout.price_changed", { productId: item.productId });
          fail("PRICE_CHANGED");
        }
        if (!this.audienceOk(a, p)) fail("AUDIENCE_NOT_SUITABLE");
      }
      if (s.couponCode) {
        try {
          const r = this.couponDiscount(a, s.couponCode, s.subtotalMinor, s.currency);
          if (r.discountMinor !== s.discountMinor) fail("COUPON_INVALID");
        } catch (e) {
          if (e.code !== "COUPON_INVALID") throw e;
          this.recordAttempt(a, s, "coupon_invalid", paymentRef);
          this.audit(a, s.id, "checkout.coupon_invalid", {});
          throw e;
        }
      }
      // Both ports must be bound before any verification, so money is
      // never verified into a checkout that cannot deliver access.
      if (!this.entitlements || typeof this.entitlements.grant !== "function") {
        this.recordAttempt(a, s, "port_unbound", paymentRef);
        this.audit(a, s.id, "checkout.port_unbound", { port: "entitlements" });
        fail("ENTITLEMENT_PORT_UNBOUND");
      }
      if (s.totalMinor > 0) {
        if (!this.payment || typeof this.payment.verify !== "function") {
          this.recordAttempt(a, s, "port_unbound", paymentRef);
          this.audit(a, s.id, "checkout.port_unbound", { port: "payment" });
          fail("PAYMENT_PORT_UNBOUND");
        }
        let verdict;
        try {
          verdict = await this.payment.verify({
            tenantId: a.tenantId, sessionId: s.id, paymentRef,
            amountMinor: s.totalMinor, currency: s.currency,
          });
        } catch {
          this.recordAttempt(a, s, "not_verified", paymentRef);
          this.audit(a, s.id, "checkout.payment_not_verified", {});
          fail("PAYMENT_NOT_VERIFIED");
        }
        if (!verdict || verdict.verified !== true) {
          this.recordAttempt(a, s, "not_verified", paymentRef);
          this.audit(a, s.id, "checkout.payment_not_verified", {});
          fail("PAYMENT_NOT_VERIFIED");
        }
        if (verdict.amountMinor !== s.totalMinor ||
            verdict.currency !== s.currency) {
          this.recordAttempt(a, s, "amount_mismatch", paymentRef);
          this.audit(a, s.id, "checkout.amount_mismatch", {});
          fail("AMOUNT_MISMATCH");
        }
        s.status = "payment_verified";
        s.verifiedAmountMinor = verdict.amountMinor;
        s.verifiedCurrency = verdict.currency;
        this.recordAttempt(a, s, "verified", paymentRef);
        this.audit(a, s.id, "checkout.payment_verified",
          { totalMinor: s.totalMinor, currency: s.currency });
      }
    }
    // payment_verified (just now or from an earlier attempt), or a
    // zero-total checkout: only the grant remains. Retrying pay here
    // never re-verifies payment.
    if (!this.entitlements || typeof this.entitlements.grant !== "function") {
      this.recordAttempt(a, s, "port_unbound", paymentRef);
      this.audit(a, s.id, "checkout.port_unbound", { port: "entitlements" });
      fail("ENTITLEMENT_PORT_UNBOUND", { sessionStatus: s.status });
    }
    const granted = await this.grantAll(a, s);
    if (!granted) {
      this.recordAttempt(a, s, "grant_failed", paymentRef);
      this.audit(a, s.id, "checkout.grant_failed", {});
      fail("ENTITLEMENT_PORT_UNBOUND", { sessionStatus: s.status });
    }
    const result = this.finishPaid(a, s);
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, operation: "pay",
      key, fingerprint: fp, result: structuredClone(result),
    });
    return { ...result, duplicate: false };
  }

  // ---- seller summary / ops dispute record / audit ---------------------------
  sellerSummary(actor) {
    const a = this.actor(actor);
    const byCurrency = {};
    let paidSessions = 0;
    let itemCount = 0;
    for (const s of this.state.sessions) {
      if (s.tenantId !== a.tenantId || s.status !== "paid") continue;
      const mine = s.items.filter((i) => i.sellerId === a.userId);
      if (mine.length === 0) continue;
      paidSessions += 1;
      for (const i of mine) {
        itemCount += i.quantity;
        byCurrency[s.currency] = (byCurrency[s.currency] ?? 0) +
          i.unitPriceMinor * i.quantity;
      }
    }
    return { paidSessions, itemCount, grossByCurrency: byCurrency };
  }
  opsSession(actor, sessionId) {
    const a = this.actor(actor);
    if (!a.isOps) fail("FORBIDDEN");
    const id = reqId(sessionId);
    const s = this.state.sessions.find((x) =>
      x.tenantId === a.tenantId && x.id === id);
    if (!s) fail("NOT_FOUND");
    return this.sessionView(this.expireIfNeeded(s), { ops: true });
  }
  listAudit(actor, sessionId) {
    const a = this.actor(actor);
    const id = reqId(sessionId);
    if (!a.isOps) this.sessionRow(a, id); // owner only, else NOT_FOUND
    return structuredClone(this.state.audit.filter((r) =>
      r.tenantId === a.tenantId && r.sessionId === id));
  }
}
