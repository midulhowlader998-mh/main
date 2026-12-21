// Order service (steps 396-400): order state, digital entitlement,
// receipt and refund rules, where an order is the record of a
// verified payment. Distinct from the shop core beside it
// (checkout/order/escrow, read-only): this submodule is the
// buyer/seller-scoped order record with bn/en views, an honest
// state machine and host ports for every money/access effect.
//
// Honest by construction:
// - Fulfilment only on a verified payment AND a successful
//   entitlement-port grant. Either port unbound means the order
//   stays pending (pending_payment / paid_pending_fulfilment);
//   there is no "delivered" state and nothing here invents one.
// - A refund approval is not money back: refunded only when the
//   refund port confirms the exact amount/currency. Entitlement
//   is suspended on approval and revoked locally on verified
//   refund, so access checks fail even if port revocation lags
//   (revocationPending is reported, never hidden).
// - Totals and refund amounts are computed server-side from item
//   snapshots; caller-sent status/verified/delivered/discount
//   fields are rejected, never stored.
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor, tenant and role come from the host
// session argument only.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const ORDER_STATUSES = Object.freeze([
  "pending_payment", "payment_failed", "paid_pending_fulfilment",
  "fulfilment_failed", "fulfilled", "refund_requested",
  "refund_pending", "partially_refunded", "refunded", "cancelled",
]);
/** Allowed transitions; anything else is INVALID_TRANSITION. */
export const ORDER_TRANSITIONS = Object.freeze({
  pending_payment: Object.freeze(
    ["paid_pending_fulfilment", "payment_failed", "cancelled"]),
  payment_failed: Object.freeze(["cancelled"]),
  paid_pending_fulfilment: Object.freeze(
    ["fulfilled", "fulfilment_failed", "refund_requested",
     "refund_pending"]),
  fulfilment_failed: Object.freeze(
    ["fulfilled", "paid_pending_fulfilment", "refund_requested",
     "refund_pending"]),
  fulfilled: Object.freeze(["refund_requested", "refund_pending"]),
  refund_requested: Object.freeze(
    ["refund_pending", "fulfilled", "paid_pending_fulfilment",
     "fulfilment_failed", "partially_refunded"]),
  refund_pending: Object.freeze(
    ["refunded", "partially_refunded", "fulfilled",
     "paid_pending_fulfilment", "fulfilment_failed"]),
  partially_refunded: Object.freeze(
    ["refund_requested", "refund_pending"]),
  refunded: Object.freeze([]),
  cancelled: Object.freeze([]),
});
export const REFUND_STATUSES = Object.freeze([
  "pending_decision", "approved_pending_refund", "refunded",
  "rejected",
]);
export const DELIVERY_TYPES = Object.freeze(
  ["download", "access_grant", "licence_key"]);
const AUDIENCES = Object.freeze(
  ["all_ages", "guardian_required", "adults_only"]);
const CREATORS = new Set(["checkout", "system"]);
const ADMINS = new Set(["institution_admin", "owner"]);
const FORBIDDEN_FIELDS = [
  "status", "paymentVerified", "verified", "paid", "delivered",
  "fulfilled", "entitlementRef", "entitlementId", "refundedMinor",
  "discountMinor", "discountPercent", "compareAtMinor", "compareAt",
  "assetRef", "downloadUrl", "licenceKey", "licenseKey",
  "shippingAddress", "shipping", "weightGrams", "trackingNumber",
  "deliveryAddress", "salesCount", "rating",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function rejectForbidden(input) {
  if (!input || typeof input !== "object") return;
  for (const f of FORBIDDEN_FIELDS) {
    if (input[f] !== undefined) {
      if (["shippingAddress", "shipping", "weightGrams",
           "trackingNumber", "deliveryAddress"].includes(f))
        fail("PHYSICAL_GOODS_FORBIDDEN");
      fail("VALIDATION");
    }
  }
}
function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optString(v, max) {
  if (v === undefined || v === null) return null;
  return reqString(v, max);
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqEnum(v, allowed) {
  if (typeof v !== "string" || !allowed.includes(v)) fail("VALIDATION");
  return v;
}
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}
function reqMinor(v) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    fail("VALIDATION");
  return v;
}
const maskRef = (ref) =>
  !ref ? null : ref.length > 4 ? `•••${ref.slice(-4)}` : "•••";

/**
 * EntitlementGranter: the only path from a paid order to access.
 * Wraps the host entitlement port ({grant, revoke} or a grant
 * function). Unbound means bound=false and the order stays
 * pending — this class never fabricates a grant.
 */
export class EntitlementGranter {
  constructor(port = null) { this.port = port; }
  get bound() {
    return typeof this.port === "function" ||
      typeof this.port?.grant === "function";
  }
  async grant(args) {
    if (!this.bound) return null;
    return typeof this.port === "function"
      ? this.port(args) : this.port.grant(args);
  }
  async revoke(args) {
    if (typeof this.port?.revoke !== "function") return null;
    return this.port.revoke(args);
  }
}

export class OrderService {
  constructor({ auditSink = null, paymentVerifier = null,
    entitlementPort = null, entitlements = null,
    refundProcessor = null, receiptExporter = null,
    now = () => Date.now(), maxItemsPerOrder = 50 } = {}) {
    if (!Number.isSafeInteger(maxItemsPerOrder) || maxItemsPerOrder < 1)
      fail("VALIDATION", "maxItemsPerOrder");
    this.auditSink = auditSink;
    this.paymentVerifier = paymentVerifier;
    this.granter = new EntitlementGranter(entitlementPort ?? entitlements);
    this.refundProcessor = refundProcessor;
    this.receiptExporter = receiptExporter;
    this.now = now;
    this.maxItemsPerOrder = maxItemsPerOrder;
    this.state = {
      orders: [], items: [], entitlements: [], receipts: [],
      refundRequests: [], audit: [], idempotency: [],
      counters: { order: {}, receipt: {} },
    };
    this.rate = new Map();
    this.locks = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
    };
  }
  isAdmin(a) { return a.isOps || ADMINS.has(a.role); }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? [])
      .filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Sync mutations run against a snapshot: any failure restores
  // the whole prior state — no partial writes. Async port flows
  // cannot roll back an external effect, so they validate first,
  // record each outcome, and every retry is idempotent.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  async withLock(key, fn) {
    const prior = this.locks.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise((r) => { release = r; });
    this.locks.set(key, prior.then(() => gate));
    await prior;
    try { return await fn(); }
    finally {
      release();
      if (this.locks.get(key) === prior) this.locks.delete(key);
    }
  }
  audit(a, orderId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, orderId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  touch(order) {
    order.version += 1;
    order.updatedAt = new Date(this.now()).toISOString();
  }
  transition(a, order, to, action, detail = {}) {
    if (order.status !== to &&
        !ORDER_TRANSITIONS[order.status].includes(to))
      fail("INVALID_TRANSITION");
    const from = order.status;
    order.status = to;
    this.touch(order);
    this.audit(a, order.id, action, { from, to, ...detail });
  }
  checkVersion(order, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) ||
        expectedVersion !== order.version) fail("VERSION_CONFLICT");
  }
  nextSeq(kind, tenantId) {
    const bucket = this.state.counters[kind];
    bucket[tenantId] = (bucket[tenantId] ?? 0) + 1;
    return bucket[tenantId];
  }

  // ---- lookups / scope --------------------------------------------------
  orderRow(a, orderId) {
    const id = reqId(orderId);
    const o = this.state.orders.find(
      (x) => x.tenantId === a.tenantId && x.id === id);
    if (!o) fail("NOT_FOUND");
    return o;
  }
  isParty(a, o) { return o.buyerId === a.userId || o.sellerId === a.userId; }
  visibleOrder(a, orderId) {
    const o = this.orderRow(a, orderId);
    if (!this.isParty(a, o) && !this.isAdmin(a) &&
        !CREATORS.has(a.role)) fail("NOT_FOUND");
    return o;
  }
  itemsOf(o) {
    return this.state.items.filter(
      (x) => x.tenantId === o.tenantId && x.orderId === o.id);
  }
  entitlementOf(o, itemId) {
    return this.state.entitlements.find((x) =>
      x.tenantId === o.tenantId && x.orderId === o.id &&
      x.itemId === itemId) ?? null;
  }
  refundsOf(o) {
    return this.state.refundRequests.filter(
      (x) => x.tenantId === o.tenantId && x.orderId === o.id);
  }
  openRefund(o) {
    return this.refundsOf(o).find((r) =>
      r.status === "pending_decision" ||
      r.status === "approved_pending_refund") ?? null;
  }
  // The status the order returns to when a refund request ends
  // without (full) refund, recomputed from item/entitlement truth.
  baseStatus(o) {
    const items = this.itemsOf(o);
    const remaining = items.filter((i) => !i.refunded);
    if (remaining.length === 0) return "refunded";
    const allEntitled = remaining.every((i) =>
      this.entitlementOf(o, i.id)?.status === "active");
    if (allEntitled)
      return items.some((i) => i.refunded)
        ? "partially_refunded" : "fulfilled";
    if (o.fulfilmentFailed) return "fulfilment_failed";
    if (o.paymentStatus === "verified" ||
        o.paymentStatus === "not_required")
      return "paid_pending_fulfilment";
    return o.status;
  }

  // ---- views (secret refs never leave) ----------------------------------
  itemView(o, item) {
    const ent = this.entitlementOf(o, item.id);
    return {
      id: item.id, productId: item.productId,
      productVersion: item.productVersion,
      titleBn: item.titleBn, titleEn: item.titleEn,
      deliveryType: item.deliveryType, quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor: item.lineTotalMinor,
      entitlementStatus: item.refunded ? "revoked"
        : ent ? ent.status : "pending",
      revocationPending: ent?.revocationPending === true,
      refunded: item.refunded,
    };
  }
  refundView(r) {
    return {
      id: r.id, orderId: r.orderId, itemIds: [...r.itemIds],
      amountMinor: r.amountMinor, currency: r.currency,
      reason: r.reason, status: r.status,
      decisionReason: r.decisionReason,
      processingError: r.processingError,
      attempts: r.attempts,
    };
  }
  view(a, o) {
    const receipt = this.state.receipts.find((r) =>
      r.tenantId === o.tenantId && r.orderId === o.id);
    return {
      id: o.id, orderNumber: o.orderNumber, status: o.status,
      paymentStatus: o.paymentStatus,
      buyerId: o.buyerId, sellerId: o.sellerId,
      currency: o.currency, totalMinor: o.totalMinor,
      refundedMinor: o.refundedMinor,
      netMinor: o.totalMinor - o.refundedMinor,
      isFree: o.isFree,
      items: this.itemsOf(o).map((i) => this.itemView(o, i)),
      refundRequests: this.refundsOf(o).map((r) => this.refundView(r)),
      dispute: o.dispute
        ? { status: o.dispute.status, reason: o.dispute.reason,
            resolution: o.dispute.resolution }
        : { status: "none", reason: null, resolution: null },
      receiptNumber: receipt?.receiptNumber ?? null,
      version: o.version, createdAt: o.createdAt,
      updatedAt: o.updatedAt,
    };
  }

  // ---- create (host checkout only) --------------------------------------
  validateCreate(a, input) {
    rejectForbidden(input);
    if (!input || typeof input !== "object") fail("VALIDATION");
    const buyerId = reqId(input.buyerId);
    const sellerId = reqId(input.sellerId);
    if (buyerId === sellerId) fail("SELF_PURCHASE_FORBIDDEN");
    const checkoutRef = reqString(input.checkoutRef, 200);
    const currency = input.currency ?? "BDT";
    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency))
      fail("VALIDATION");
    const isFree = optBool(input.isFree, false);
    if (!Array.isArray(input.items) || input.items.length < 1)
      fail("VALIDATION");
    if (input.items.length > this.maxItemsPerOrder)
      fail("LIMIT_EXCEEDED");
    const buyerClaims = {
      isChild: optBool(input.buyerIsChild, false),
      guardianConsent: optBool(input.buyerGuardianConsent, false),
      ageYears: input.buyerAgeYears === undefined ||
          input.buyerAgeYears === null ? null
        : Number.isSafeInteger(input.buyerAgeYears) &&
            input.buyerAgeYears >= 0 && input.buyerAgeYears <= 120
          ? input.buyerAgeYears : fail("VALIDATION"),
    };
    const seen = new Set();
    let totalMinor = 0;
    const items = input.items.map((raw) => {
      rejectForbidden(raw);
      if (!raw || typeof raw !== "object") fail("VALIDATION");
      const productId = reqId(raw.productId);
      if (seen.has(productId)) fail("VALIDATION");
      seen.add(productId);
      const quantity = raw.quantity ?? 1;
      if (!Number.isSafeInteger(quantity) || quantity < 1 ||
          quantity > 100) fail("VALIDATION");
      const unitPriceMinor = reqMinor(raw.unitPriceMinor);
      const lineTotalMinor = quantity * unitPriceMinor;
      if (!Number.isSafeInteger(lineTotalMinor)) fail("VALIDATION");
      if (raw.lineTotalMinor !== undefined &&
          raw.lineTotalMinor !== lineTotalMinor) fail("VALIDATION");
      totalMinor += lineTotalMinor;
      if (!Number.isSafeInteger(totalMinor)) fail("VALIDATION");
      const audience = raw.audience === undefined
        ? "all_ages" : reqEnum(raw.audience, AUDIENCES);
      const minAge = raw.minAge === undefined ? 0 : raw.minAge;
      if (!Number.isSafeInteger(minAge) || minAge < 0 || minAge > 25)
        fail("VALIDATION");
      // Child safety re-checked server-side from host claims.
      if (audience === "adults_only" &&
          (buyerClaims.isChild ||
           (buyerClaims.ageYears !== null && buyerClaims.ageYears < 18)))
        fail("AUDIENCE_NOT_SUITABLE");
      if (audience === "guardian_required" && buyerClaims.isChild &&
          !buyerClaims.guardianConsent) fail("AUDIENCE_NOT_SUITABLE");
      if (minAge > 0 && buyerClaims.ageYears !== null &&
          buyerClaims.ageYears < minAge) fail("AUDIENCE_NOT_SUITABLE");
      return {
        productId,
        productVersion: reqString(String(raw.productVersion ?? "1"), 64),
        titleBn: reqString(raw.titleBn, 200),
        titleEn: reqString(raw.titleEn, 200),
        deliveryType: raw.deliveryType === undefined
          ? "download" : reqEnum(raw.deliveryType, DELIVERY_TYPES),
        quantity, unitPriceMinor, lineTotalMinor, audience, minAge,
      };
    });
    if (input.totalMinor !== undefined && input.totalMinor !== totalMinor)
      fail("VALIDATION"); // caller total must match server arithmetic
    if (totalMinor === 0 && !isFree) fail("VALIDATION");
    if (totalMinor > 0 && isFree) fail("VALIDATION");
    const paymentRef = isFree ? null : reqString(input.paymentRef, 200);
    if (isFree && input.paymentRef !== undefined &&
        input.paymentRef !== null) fail("VALIDATION");
    const idempotencyKey = input.idempotencyKey === undefined
      ? checkoutRef : reqString(input.idempotencyKey, 200);
    return { buyerId, sellerId, checkoutRef, currency, isFree, items,
      totalMinor, paymentRef, idempotencyKey, buyerClaims };
  }

  async createOrder(actor, input = {}) {
    const a = this.actor(actor);
    if (!CREATORS.has(a.role) && !a.isOps) fail("FORBIDDEN");
    this.checkRate(a);
    const v = this.validateCreate(a, input);
    const fp = fingerprint({
      buyerId: v.buyerId, sellerId: v.sellerId,
      checkoutRef: v.checkoutRef, paymentRef: v.paymentRef,
      currency: v.currency, isFree: v.isFree, items: v.items,
    });
    return this.withLock(
      `create:${a.tenantId}:${v.buyerId}:${v.idempotencyKey}`,
      async () => {
        const prior = this.state.idempotency.find((r) =>
          r.tenantId === a.tenantId && r.buyerId === v.buyerId &&
          r.operation === "create" && r.key === v.idempotencyKey);
        if (prior) {
          if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
          const existing = this.orderRow(a, prior.orderId);
          // A replayed checkout resumes an unfinished order; it
          // never creates a second one or re-grants access.
          if (existing.status === "pending_payment")
            await this.attemptPaymentAndFulfil(a, existing);
          else if (existing.status === "paid_pending_fulfilment" ||
                   existing.status === "fulfilment_failed")
            await this.attemptFulfil(a, existing);
          return { ...this.view(a, existing), duplicate: true };
        }
        if (v.paymentRef && this.state.orders.some((o) =>
            o.tenantId === a.tenantId && o.paymentRef === v.paymentRef))
          fail("PAYMENT_REF_CONFLICT");
        const at = new Date(this.now()).toISOString();
        const order = {
          id: randomUUID(), tenantId: a.tenantId,
          orderNumber: `ORD-${String(
            this.nextSeq("order", a.tenantId)).padStart(6, "0")}`,
          buyerId: v.buyerId, sellerId: v.sellerId,
          checkoutRef: v.checkoutRef, paymentRef: v.paymentRef,
          currency: v.currency, totalMinor: v.totalMinor,
          refundedMinor: 0, isFree: v.isFree,
          status: "pending_payment", paymentStatus: "unverified",
          paymentCheckError: null, fulfilmentFailed: false,
          dispute: null, version: 1, createdAt: at, updatedAt: at,
        };
        this.state.orders.push(order);
        for (const item of v.items)
          this.state.items.push({
            id: randomUUID(), tenantId: a.tenantId,
            orderId: order.id, ...item, refunded: false,
          });
        this.state.idempotency.push({
          tenantId: a.tenantId, buyerId: v.buyerId,
          operation: "create", key: v.idempotencyKey,
          fingerprint: fp, orderId: order.id,
        });
        this.audit(a, order.id, "order.created",
          { totalMinor: order.totalMinor, currency: order.currency,
            itemCount: v.items.length });
        await this.attemptPaymentAndFulfil(a, order);
        return { ...this.view(a, order), duplicate: false };
      });
  }

  // ---- payment verification + fulfilment --------------------------------
  verifierBound() {
    return typeof this.paymentVerifier === "function" ||
      typeof this.paymentVerifier?.verify === "function";
  }
  async attemptPaymentAndFulfil(a, order) {
    if (order.status !== "pending_payment") return;
    if (order.isFree) {
      order.paymentStatus = "not_required";
      this.transition(a, order, "paid_pending_fulfilment",
        "order.payment_not_required", {});
      this.issueReceipt(a, order);
      await this.attemptFulfil(a, order);
      return;
    }
    if (!this.verifierBound()) {
      // Unbound verifier: pending, honestly. No access, no receipt.
      order.paymentCheckError = "verifier_unbound";
      this.audit(a, order.id, "order.payment_pending",
        { reason: "verifier_unbound" });
      return;
    }
    let result;
    try {
      const args = {
        tenantId: order.tenantId, buyerId: order.buyerId,
        sellerId: order.sellerId, paymentRef: order.paymentRef,
        amountMinor: order.totalMinor, currency: order.currency,
        checkoutRef: order.checkoutRef, orderId: order.id,
      };
      result = typeof this.paymentVerifier === "function"
        ? await this.paymentVerifier(args)
        : await this.paymentVerifier.verify(args);
    } catch {
      order.paymentCheckError = "verifier_error";
      this.audit(a, order.id, "order.payment_pending",
        { reason: "verifier_error" });
      return; // indeterminate: stays pending, retryable
    }
    if (result?.verified !== true) {
      order.paymentStatus = "failed";
      order.paymentCheckError = "not_verified";
      this.transition(a, order, "payment_failed",
        "order.payment_failed", { reason: "not_verified" });
      return;
    }
    if (result.amountMinor === undefined ||
        result.currency === undefined) {
      order.paymentCheckError = "verifier_incomplete";
      this.audit(a, order.id, "order.payment_pending",
        { reason: "verifier_incomplete" });
      return; // a bare "yes" without amount/currency proves nothing
    }
    if (result.amountMinor !== order.totalMinor ||
        result.currency !== order.currency) {
      order.paymentStatus = "failed";
      order.paymentCheckError = "amount_mismatch";
      this.transition(a, order, "payment_failed",
        "order.payment_failed", { reason: "amount_mismatch" });
      return;
    }
    order.paymentStatus = "verified";
    order.paymentCheckError = null;
    this.transition(a, order, "paid_pending_fulfilment",
      "order.payment_verified",
      { amountMinor: order.totalMinor, currency: order.currency });
    this.issueReceipt(a, order);
    await this.attemptFulfil(a, order);
  }

  async attemptFulfil(a, order) {
    if (order.status !== "paid_pending_fulfilment" &&
        order.status !== "fulfilment_failed") return;
    const remaining = this.itemsOf(order).filter((i) => !i.refunded);
    const lacking = remaining.filter((i) =>
      this.entitlementOf(order, i.id)?.status !== "active");
    if (lacking.length === 0) {
      order.fulfilmentFailed = false;
      this.transition(a, order, "fulfilled", "order.fulfilled", {});
      return;
    }
    if (!this.granter.bound) {
      // Unbound entitlement port: paid, pending access — not done.
      order.fulfilmentFailed = false;
      if (order.status !== "paid_pending_fulfilment")
        this.transition(a, order, "paid_pending_fulfilment",
          "order.fulfilment_pending", { reason: "port_unbound" });
      else
        this.audit(a, order.id, "order.fulfilment_pending",
          { reason: "port_unbound" });
      return;
    }
    let anyFailed = false;
    for (const item of lacking) {
      let result = null;
      try {
        result = await this.granter.grant({
          tenantId: order.tenantId, orderId: order.id,
          buyerId: order.buyerId, sellerId: order.sellerId,
          itemId: item.id, productId: item.productId,
          productVersion: item.productVersion,
          deliveryType: item.deliveryType, quantity: item.quantity,
          idempotencyKey: `${order.id}:${item.id}`,
        });
      } catch { result = null; }
      if (result?.granted === true &&
          typeof result.entitlementRef === "string" &&
          result.entitlementRef) {
        const existing = this.entitlementOf(order, item.id);
        if (existing) {
          existing.status = "active";
          existing.entitlementRef = result.entitlementRef;
          existing.revocationPending = false;
        } else {
          this.state.entitlements.push({
            id: randomUUID(), tenantId: order.tenantId,
            orderId: order.id, itemId: item.id,
            buyerId: order.buyerId, productId: item.productId,
            status: "active", entitlementRef: result.entitlementRef,
            revocationPending: false,
            grantedAt: new Date(this.now()).toISOString(),
          });
        }
        this.audit(a, order.id, "order.entitlement_granted",
          { itemId: item.id, productId: item.productId });
      } else {
        anyFailed = true;
        this.audit(a, order.id, "order.entitlement_failed",
          { itemId: item.id, productId: item.productId });
      }
    }
    const stillLacking = remaining.some((i) =>
      this.entitlementOf(order, i.id)?.status !== "active");
    if (!stillLacking) {
      order.fulfilmentFailed = false;
      this.transition(a, order, "fulfilled", "order.fulfilled", {});
    } else if (anyFailed) {
      order.fulfilmentFailed = true;
      if (order.status !== "fulfilment_failed")
        this.transition(a, order, "fulfilment_failed",
          "order.fulfilment_failed", {});
      else this.touch(order);
    }
  }

  async verifyPayment(actor, orderId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    rejectForbidden(input);
    const order = this.visibleOrder(a, orderId);
    // The payment reference is fixed at checkout; a retry cannot
    // swap in a different payment.
    if (input.paymentRef !== undefined &&
        input.paymentRef !== order.paymentRef) fail("VALIDATION");
    return this.withLock(`order:${order.id}`, async () => {
      if (order.status === "pending_payment")
        await this.attemptPaymentAndFulfil(a, order);
      else if (!["paid_pending_fulfilment", "fulfilment_failed",
                  "fulfilled", "partially_refunded",
                  "refund_requested", "refund_pending"]
                  .includes(order.status))
        fail("INVALID_TRANSITION");
      return this.view(a, order);
    });
  }

  async fulfil(actor, orderId) {
    const a = this.actor(actor);
    this.checkRate(a);
    const order = this.visibleOrder(a, orderId);
    return this.withLock(`order:${order.id}`, async () => {
      if (order.status === "paid_pending_fulfilment" ||
          order.status === "fulfilment_failed")
        await this.attemptFulfil(a, order);
      // pending_payment / fulfilled / refunded: returned as-is,
      // honestly — fulfilment never runs ahead of verified payment.
      return this.view(a, order);
    });
  }

  cancel(actor, orderId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectForbidden(input);
      const order = this.visibleOrder(a, orderId);
      if (order.sellerId === a.userId)
        fail("NOT_FOUND"); // seller cannot cancel a buyer's order
      this.checkVersion(order, input.expectedVersion);
      this.transition(a, order, "cancelled", "order.cancelled",
        { reason: optString(input.reason, 1000) });
      return this.view(a, order);
    });
  }

  // ---- reads --------------------------------------------------------------
  listMine(actor, query = {}) {
    const a = this.actor(actor);
    return this.state.orders
      .filter((o) => o.tenantId === a.tenantId && o.buyerId === a.userId)
      .filter((o) => !query.status || o.status === query.status)
      .map((o) => this.view(a, o));
  }
  listSold(actor, query = {}) {
    const a = this.actor(actor);
    return this.state.orders
      .filter((o) => o.tenantId === a.tenantId && o.sellerId === a.userId)
      .filter((o) => !query.status || o.status === query.status)
      .map((o) => this.view(a, o));
  }
  listOrders(actor, query = {}) {
    const a = this.actor(actor);
    if (!this.isAdmin(a)) fail("FORBIDDEN");
    return this.state.orders
      .filter((o) => o.tenantId === a.tenantId)
      .filter((o) => !query.status || o.status === query.status)
      .map((o) => this.view(a, o));
  }
  getOrder(actor, orderId) {
    const a = this.actor(actor);
    return this.view(a, this.visibleOrder(a, orderId));
  }
  /** Access truth for one item/product, or all items. */
  checkAccess(actor, orderId, query = {}) {
    const a = this.actor(actor);
    const order = this.visibleOrder(a, orderId);
    if (order.buyerId !== a.userId && !this.isAdmin(a))
      fail("NOT_FOUND"); // seller cannot probe buyer access state
    const items = this.itemsOf(order).filter((i) =>
      (!query.itemId || i.id === query.itemId) &&
      (!query.productId || i.productId === query.productId));
    if ((query.itemId || query.productId) && items.length === 0)
      fail("NOT_FOUND");
    const access = items.map((item) => {
      const ent = this.entitlementOf(order, item.id);
      let reason = "active";
      if (item.refunded) reason = "refunded";
      else if (!ent) reason = "pending";
      else if (ent.status !== "active") reason = ent.status;
      else if (order.paymentStatus !== "verified" &&
               order.paymentStatus !== "not_required")
        reason = order.status;
      // An active entitlement is real access even while another
      // item is still pending, and a mere refund request (not yet
      // approved) does not suspend it: approval suspends, a
      // verified refund revokes.
      return {
        itemId: item.id, productId: item.productId,
        allowed: reason === "active", reason,
      };
    });
    return { orderId: order.id, status: order.status, access };
  }
  listAudit(actor, orderId) {
    const a = this.actor(actor);
    const order = this.visibleOrder(a, orderId);
    return this.state.audit
      .filter((r) => r.tenantId === a.tenantId && r.orderId === order.id)
      .map((r) => ({
        id: r.id, orderId: r.orderId, actorId: r.actorId,
        role: r.role, action: r.action, detail: structuredClone(r.detail),
        at: r.at,
      }));
  }

  // ---- receipt --------------------------------------------------------------
  issueReceipt(a, order) {
    if (this.state.receipts.some((r) =>
        r.tenantId === order.tenantId && r.orderId === order.id)) return;
    const items = this.itemsOf(order).map((i) => ({
      productId: i.productId, productVersion: i.productVersion,
      titleBn: i.titleBn, titleEn: i.titleEn, quantity: i.quantity,
      unitPriceMinor: i.unitPriceMinor, lineTotalMinor: i.lineTotalMinor,
    }));
    const snapshot = {
      receiptNumber: `RCP-${String(
        this.nextSeq("receipt", order.tenantId)).padStart(6, "0")}`,
      orderId: order.id, orderNumber: order.orderNumber,
      buyerId: order.buyerId, sellerId: order.sellerId,
      currency: order.currency, totalMinor: order.totalMinor,
      isFree: order.isFree, items,
      paymentRefMasked: maskRef(order.paymentRef),
      issuedAt: new Date(this.now()).toISOString(),
    };
    const receipt = {
      id: randomUUID(), tenantId: order.tenantId, ...snapshot,
      integrityHash: fingerprint(snapshot),
    };
    this.state.receipts.push(receipt);
    this.audit(a, order.id, "order.receipt_issued",
      { receiptNumber: receipt.receiptNumber,
        totalMinor: receipt.totalMinor });
  }
  getReceipt(actor, orderId) {
    const a = this.actor(actor);
    const order = this.visibleOrder(a, orderId);
    const receipt = this.state.receipts.find((r) =>
      r.tenantId === order.tenantId && r.orderId === order.id);
    if (!receipt) fail("RECEIPT_NOT_AVAILABLE");
    const { id, tenantId, integrityHash, ...snapshot } = receipt;
    if (fingerprint(snapshot) !== integrityHash)
      fail("RECEIPT_INTEGRITY_FAILED");
    const adjustments = this.refundsOf(order)
      .filter((r) => r.status === "refunded")
      .map((r) => ({
        refundRequestId: r.id, amountMinor: r.amountMinor,
        currency: r.currency,
      }));
    return {
      ...structuredClone(snapshot), integrityHash,
      refundedMinor: order.refundedMinor,
      netMinor: order.totalMinor - order.refundedMinor,
      adjustments,
    };
  }
  async exportReceipt(actor, orderId) {
    const a = this.actor(actor);
    this.checkRate(a);
    const receipt = this.getReceipt(a, orderId);
    const exporter = this.receiptExporter;
    const bound = typeof exporter === "function" ||
      typeof exporter?.exportReceipt === "function";
    if (!bound) fail("RECEIPT_EXPORT_UNAVAILABLE");
    let result;
    try {
      result = typeof exporter === "function"
        ? await exporter(receipt) : await exporter.exportReceipt(receipt);
    } catch { fail("RECEIPT_EXPORT_UNAVAILABLE"); }
    const url = result?.url;
    if (typeof url !== "string" || !url.startsWith("https://"))
      fail("RECEIPT_EXPORT_UNAVAILABLE"); // never invent an export link
    this.audit(a, receipt.orderId, "order.receipt_exported",
      { receiptNumber: receipt.receiptNumber });
    return { receiptNumber: receipt.receiptNumber, url };
  }

  // ---- refund ---------------------------------------------------------------
  requestRefund(actor, orderId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectForbidden(input);
      const order = this.orderRow(a, orderId);
      if (order.buyerId !== a.userId) fail("NOT_FOUND");
      const reason = input.reason === undefined
        ? fail("REASON_REQUIRED") : reqString(input.reason, 1000);
      if (input.amountMinor !== undefined) fail("VALIDATION");
      // Amount is computed here from item snapshots, never taken
      // from the caller.
      const items = this.itemsOf(order);
      let selected;
      if (input.itemIds === undefined) {
        selected = items.filter((i) => !i.refunded);
      } else {
        if (!Array.isArray(input.itemIds) || input.itemIds.length < 1)
          fail("VALIDATION");
        const ids = [...new Set(input.itemIds.map((x) => reqId(x)))];
        selected = ids.map((id) => {
          const item = items.find((i) => i.id === id);
          if (!item) fail("NOT_FOUND");
          return item;
        });
        if (selected.some((i) => i.refunded)) fail("VALIDATION");
      }
      if (selected.length === 0) fail("VALIDATION");
      const amountMinor = selected.reduce(
        (sum, i) => sum + i.lineTotalMinor, 0);
      // Idempotent replay is answered before the open-request
      // guard: replaying the same request is not a second one.
      let idemKey = null;
      let idemFp = null;
      if (input.idempotencyKey !== undefined) {
        idemKey = reqString(input.idempotencyKey, 200);
        idemFp = fingerprint({
          orderId: order.id, itemIds: selected.map((i) => i.id), reason,
        });
        const prior = this.state.idempotency.find((r) =>
          r.tenantId === a.tenantId && r.buyerId === a.userId &&
          r.operation === "refund-request" && r.key === idemKey);
        if (prior) {
          if (prior.fingerprint !== idemFp)
            fail("IDEMPOTENCY_CONFLICT");
          const existing = this.state.refundRequests.find(
            (r) => r.id === prior.orderId);
          return { order: this.view(a, order),
            refundRequest: this.refundView(existing), duplicate: true };
        }
      }
      const open = this.openRefund(order);
      if (open && open.itemIds.some((id) =>
          selected.some((i) => i.id === id)))
        fail("REFUND_ALREADY_OPEN");
      const create = () => {
        const request = {
          id: randomUUID(), tenantId: a.tenantId, orderId: order.id,
          buyerId: order.buyerId, sellerId: order.sellerId,
          itemIds: selected.map((i) => i.id), amountMinor,
          currency: order.currency, reason,
          status: "pending_decision", decisionReason: null,
          decidedBy: null, refundRef: null, processingError: null,
          attempts: 0, at: new Date(this.now()).toISOString(),
        };
        this.state.refundRequests.push(request);
        this.transition(a, order, "refund_requested",
          "order.refund_requested",
          { refundRequestId: request.id, amountMinor });
        return request;
      };
      const request = create();
      if (idemKey !== null)
        this.state.idempotency.push({
          tenantId: a.tenantId, buyerId: a.userId,
          operation: "refund-request", key: idemKey,
          fingerprint: idemFp, orderId: request.id,
        });
      return { order: this.view(a, order),
        refundRequest: this.refundView(request), duplicate: false };
    });
  }

  async decideRefund(actor, orderId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    rejectForbidden(input);
    const order = this.orderRow(a, orderId);
    if (!this.isAdmin(a)) fail("NOT_FOUND");
    if (order.buyerId === a.userId || order.sellerId === a.userId)
      fail("SELF_DECISION_FORBIDDEN");
    const decision = reqEnum(input.decision, ["approve", "reject"]);
    const reason = optString(input.reason, 1000);
    if (decision === "reject" && !reason) fail("REASON_REQUIRED");
    this.checkVersion(order, input.expectedVersion);
    return this.withLock(`order:${order.id}`, async () => {
      const request = this.openRefund(order);
      if (!request || request.status !== "pending_decision" ||
          order.status !== "refund_requested")
        fail("INVALID_TRANSITION");
      request.decidedBy = a.userId;
      request.decisionReason = reason;
      if (decision === "reject") {
        request.status = "rejected";
        const back = this.baseStatus(order);
        this.transition(a, order, back, "order.refund_rejected",
          { refundRequestId: request.id, reason });
        return { order: this.view(a, order),
          refundRequest: this.refundView(request),
          processing: "rejected" };
      }
      request.status = "approved_pending_refund";
      // Access is suspended on approval, before money moves, so a
      // refunded buyer cannot keep using the product meanwhile.
      for (const itemId of request.itemIds) {
        const ent = this.entitlementOf(order, itemId);
        if (ent && ent.status === "active") ent.status = "suspended";
      }
      this.transition(a, order, "refund_pending",
        "order.refund_approved",
        { refundRequestId: request.id, amountMinor: request.amountMinor });
      const processing = await this.attemptRefundProcess(a, order, request);
      return { order: this.view(a, order),
        refundRequest: this.refundView(request), processing };
    });
  }

  async processRefund(actor, orderId) {
    const a = this.actor(actor);
    this.checkRate(a);
    const order = this.orderRow(a, orderId);
    if (!this.isAdmin(a) && !CREATORS.has(a.role)) fail("NOT_FOUND");
    if (order.buyerId === a.userId || order.sellerId === a.userId)
      fail("SELF_DECISION_FORBIDDEN");
    return this.withLock(`order:${order.id}`, async () => {
      const request = this.openRefund(order);
      if (!request || request.status !== "approved_pending_refund" ||
          order.status !== "refund_pending") {
        if (order.status === "refunded" ||
            order.status === "partially_refunded") {
          const done = this.refundsOf(order)
            .filter((r) => r.status === "refunded").at(-1);
          return { order: this.view(a, order),
            refundRequest: done ? this.refundView(done) : null,
            processing: "refunded" };
        }
        fail("INVALID_TRANSITION");
      }
      const processing = await this.attemptRefundProcess(a, order, request);
      return { order: this.view(a, order),
        refundRequest: this.refundView(request), processing };
    });
  }

  async attemptRefundProcess(a, order, request) {
    const processor = this.refundProcessor;
    const bound = typeof processor === "function" ||
      typeof processor?.process === "function" ||
      typeof processor?.processRefund === "function";
    if (!bound) {
      // Approved but not refunded: pending, honestly.
      request.processingError = "refund_port_unbound";
      this.audit(a, order.id, "order.refund_pending",
        { refundRequestId: request.id, reason: "refund_port_unbound" });
      return "pending";
    }
    request.attempts += 1;
    let result = null;
    try {
      const args = {
        tenantId: order.tenantId, orderId: order.id,
        refundRequestId: request.id, buyerId: order.buyerId,
        sellerId: order.sellerId, paymentRef: order.paymentRef,
        amountMinor: request.amountMinor, currency: request.currency,
        idempotencyKey: request.id,
      };
      result = typeof processor === "function"
        ? await processor(args)
        : typeof processor.process === "function"
          ? await processor.process(args)
          : await processor.processRefund(args);
    } catch { result = null; }
    if (result?.refunded !== true ||
        result.amountMinor !== request.amountMinor ||
        result.currency !== request.currency ||
        typeof result.refundRef !== "string" || !result.refundRef) {
      request.processingError = result?.refunded === true
        ? "refund_mismatch" : "refund_not_confirmed";
      this.audit(a, order.id, "order.refund_pending",
        { refundRequestId: request.id, reason: request.processingError });
      return "pending"; // unknown money state is never called refunded
    }
    request.status = "refunded";
    request.refundRef = result.refundRef;
    request.processingError = null;
    order.refundedMinor += request.amountMinor;
    for (const itemId of request.itemIds) {
      const item = this.itemsOf(order).find((i) => i.id === itemId);
      if (item) item.refunded = true;
      const ent = this.entitlementOf(order, itemId);
      if (ent) {
        // Local revocation is immediate and authoritative for
        // access checks; port revocation may lag, reported openly.
        ent.status = "revoked";
        let revoked = false;
        try {
          const r = await this.granter.revoke({
            tenantId: order.tenantId, orderId: order.id,
            buyerId: order.buyerId, itemId,
            productId: ent.productId,
            entitlementRef: ent.entitlementRef,
            idempotencyKey: `${request.id}:${itemId}`,
          });
          revoked = r?.revoked === true;
        } catch { revoked = false; }
        ent.revocationPending = !revoked;
      }
    }
    const to = this.baseStatus(order);
    this.transition(a, order, to, "order.refunded",
      { refundRequestId: request.id, amountMinor: request.amountMinor });
    return "refunded";
  }

  // ---- dispute ----------------------------------------------------------------
  openDispute(actor, orderId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectForbidden(input);
      const order = this.orderRow(a, orderId);
      if (order.buyerId !== a.userId) fail("NOT_FOUND");
      const reason = input.reason === undefined
        ? fail("REASON_REQUIRED") : reqString(input.reason, 1000);
      if (!["fulfilled", "partially_refunded",
            "paid_pending_fulfilment", "fulfilment_failed"]
            .includes(order.status)) fail("INVALID_TRANSITION");
      if (order.dispute?.status === "open") fail("INVALID_TRANSITION");
      order.dispute = { status: "open", reason, resolution: null,
        openedBy: a.userId };
      this.touch(order);
      this.audit(a, order.id, "order.dispute_opened", { reason });
      return this.view(a, order);
    });
  }

  async resolveDispute(actor, orderId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    rejectForbidden(input);
    const order = this.orderRow(a, orderId);
    if (!this.isAdmin(a)) fail("NOT_FOUND");
    if (order.buyerId === a.userId || order.sellerId === a.userId)
      fail("SELF_DECISION_FORBIDDEN");
    const outcome = reqEnum(input.outcome, ["restore", "refund"]);
    const reason = optString(input.reason, 1000);
    return this.withLock(`order:${order.id}`, async () => {
      if (order.dispute?.status !== "open") fail("INVALID_TRANSITION");
      if (outcome === "restore") {
        order.dispute = { ...order.dispute, status: "resolved",
          resolution: "restore" };
        this.touch(order);
        this.audit(a, order.id, "order.dispute_resolved",
          { outcome, reason });
        return { order: this.view(a, order), processing: "restored" };
      }
      if (this.openRefund(order)) fail("REFUND_ALREADY_OPEN");
      const selected = this.itemsOf(order).filter((i) => !i.refunded);
      if (selected.length === 0) fail("VALIDATION");
      const request = {
        id: randomUUID(), tenantId: a.tenantId, orderId: order.id,
        buyerId: order.buyerId, sellerId: order.sellerId,
        itemIds: selected.map((i) => i.id),
        amountMinor: selected.reduce((s, i) => s + i.lineTotalMinor, 0),
        currency: order.currency,
        reason: order.dispute.reason,
        status: "approved_pending_refund", decisionReason: reason,
        decidedBy: a.userId, refundRef: null, processingError: null,
        attempts: 0, at: new Date(this.now()).toISOString(),
      };
      this.state.refundRequests.push(request);
      for (const itemId of request.itemIds) {
        const ent = this.entitlementOf(order, itemId);
        if (ent && ent.status === "active") ent.status = "suspended";
      }
      order.dispute = { ...order.dispute, status: "resolved",
        resolution: "refund" };
      // Dispute refund enters the same honest refund_pending path:
      // approval here is not money back either.
      this.transition(a, order, "refund_pending",
        "order.dispute_resolved",
        { outcome, reason, refundRequestId: request.id });
      const processing = await this.attemptRefundProcess(a, order, request);
      return { order: this.view(a, order),
        refundRequest: this.refundView(request), processing };
    });
  }
}
