// Bundle (steps 476-480): several digital products / courses / ebooks
// sold as one package. Prices are server-side and honest: component
// prices, ownership and published state come only from the host-bound
// catalogPort; the seller proposes only the bundle total; savings is
// sum(components) - bundle price, computed here, never accepted from
// the client (price-claim fields are rejected loudly). Allocations are
// derived here in proportion to real component prices (largest
// remainder, exact sum), so a seller cannot shift a co-seller's income
// by editing splits. Bundle price above the component sum is rejected
// — negative "savings" can never be displayed.
//
// Honesty: no sales/revenue/rating/customer-count field exists in this
// model (customers 0, revenue 0, pilot 0). catalog/consent/payment/
// entitlement/refund/notify ports are host-bound; while a port is
// unbound the affected action stays pending or fails 503 — nothing is
// granted, refunded or called bought. Entitlements are per-component
// records: one component's refund, suspension or dispute never closes
// or holds the others. Already-owned components are neither
// double-granted nor double-charged (their allocation leaves the
// total). Published versions snapshot items/prices/allocations;
// later component price changes do not rewrite a published version.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const COMPONENT_KINDS = Object.freeze(["course", "book", "digital_product"]);
export const BUNDLE_STATUSES = Object.freeze(["draft", "published", "paused", "archived"]);
export const INTENT_STATUSES = Object.freeze([
  "pending_payment", "partially_entitled", "entitled", "cancelled",
]);
export const ENTITLEMENT_STATUSES = Object.freeze([
  "active", "already_owned", "grant_failed", "suspended",
  "refund_pending", "refunded",
]);
export const COUPON_ORDER_POLICY = "bundle_savings_first_then_coupon_on_bundle_price";

const PHYSICAL_FIELDS = [
  "weightGrams", "weight", "dimensions", "shippingAddress", "shippingMethod",
  "shippingMinor", "deliveryAddress", "inventoryLocation", "stock", "inventory",
  "courier", "trackingNumber", "warehouseId",
];
const PRICE_CLAIM_FIELDS = [
  "savingsMinor", "savings", "componentPrices", "componentPriceMinor",
  "allocations", "allocationMinor", "totalMinor", "sumMinor", "discountMinor",
  "compareAtMinor", "wasPriceMinor",
];
export function rejectPhysical(input, where) {
  if (!input || typeof input !== "object") return;
  for (const k of PHYSICAL_FIELDS)
    if (input[k] !== undefined && input[k] !== null)
      fail("PHYSICAL_GOODS_FORBIDDEN", `${where}: ${k}`);
}
export function rejectPriceClaims(input, where) {
  if (!input || typeof input !== "object") return;
  for (const k of PRICE_CLAIM_FIELDS)
    if (input[k] !== undefined && input[k] !== null)
      fail("PRICE_CLAIM_FORBIDDEN", `${where}: ${k}`);
}

const clone = (v) => structuredClone(v);
function reqStr(v, f, { min = 1, max = 200 } = {}) {
  if (typeof v !== "string") fail("VALIDATION", `${f} is required`);
  const s = v.trim();
  if (s.length < min || s.length > max) fail("VALIDATION", `${f} must be ${min}-${max} characters`);
  return s;
}
function optStr(v, f, { max = 1000 } = {}) {
  if (v === undefined || v === null || v === "") return null;
  return reqStr(v, f, { max });
}
function slugOf(v) {
  const s = reqStr(v, "slug", { min: 3, max: 60 }).toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) fail("VALIDATION", "slug must be lowercase letters/digits/hyphens");
  return s;
}
function currencyOf(v) {
  const c = reqStr(v, "currency", { min: 3, max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) fail("VALIDATION", "currency must be an ISO 4217 code");
  return c;
}
function minorOf(v, f) {
  if (!Number.isSafeInteger(v) || v < 0)
    fail("VALIDATION", `${f} must be a safe integer >= 0 (minor units, no floats)`);
  return v;
}
function actorOf(actor) {
  if (!actor || typeof actor.tenantId !== "string" || !actor.tenantId ||
      typeof actor.accountId !== "string" || !actor.accountId)
    fail("ACTOR_REQUIRED", "tenantId and accountId from the host session are required");
  return actor;
}

/** Proportional allocation, largest remainder, exact sum. BigInt-safe. */
export function allocate(bundlePriceMinor, componentPrices) {
  const sum = componentPrices.reduce((a, p) => a + p, 0);
  if (sum === 0 || bundlePriceMinor === 0) return componentPrices.map(() => 0);
  const total = BigInt(bundlePriceMinor), denom = BigInt(sum);
  const parts = componentPrices.map((p, i) => {
    const num = total * BigInt(p);
    return { i, floor: Number(num / denom), rem: num % denom };
  });
  let left = bundlePriceMinor - parts.reduce((a, x) => a + x.floor, 0);
  const order = [...parts].sort((a, b) =>
    a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1);
  for (const x of order) { if (left <= 0) break; x.floor += 1; left -= 1; }
  return parts.map((x) => x.floor);
}

export class BundleService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (p) => `${p}_${randomUUID()}`,
    can = () => false,            // host RBAC; default deny
    catalogPort = null,           // { getComponent({tenantId, componentId}) -> component|null }
    consentPort = null,           // { hasConsent({tenantId, componentId, componentOwnerId, bundleOwnerId}) -> bool }
    paymentPort = null,           // { verify({intent, paymentRef}) -> {verified, amountMinor, currency} }
    entitlementPort = null,       // { hasEntitlement({tenantId, buyerId, componentId}), grant({tenantId, buyerId, componentId, intentId}) -> {entitlementRef} }
    refundPort = null,            // { refund({tenantId, intentId, componentId, amountMinor, currency}) -> {refunded, refundRef} }
    notifyPort = null,            // { notify({tenantId, accountId, kind, bundleId, componentId}) }
    limits = {},
  } = {}) {
    this.now = now; this.idGen = idGen; this.can = can;
    this.catalogPort = catalogPort; this.consentPort = consentPort;
    this.paymentPort = paymentPort; this.entitlementPort = entitlementPort;
    this.refundPort = refundPort; this.notifyPort = notifyPort;
    this.limits = {
      maxBundlesPerSeller: limits.maxBundlesPerSeller ?? 100,
      minItems: limits.minItems ?? 2,
      maxItems: limits.maxItems ?? 50,
    };
    for (const [k, v] of Object.entries(this.limits))
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `limit ${k} must be a positive integer`);
    if (this.limits.minItems < 2) fail("VALIDATION", "a bundle needs at least 2 components");
    this.bundles = new Map(); this.intents = new Map();
    this.entitlements = new Map(); this.ledger = []; this.audit = [];
    this.outbox = [];
    this.intentKeys = new Map(); // `${tenant}:${buyer}:${key}` -> {fingerprint, intentId}
  }

  #audit(actor, action, entityId, messageBn, messageEn, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), tenantId: actor.tenantId,
      actorId: actor.accountId, action, entityId, messageBn, messageEn,
      detail, at: this.now() });
  }
  listAudit(actor) {
    actorOf(actor);
    if (!this.can(actor.accountId, "shop.audit.read")) fail("FORBIDDEN", "shop.audit.read");
    return clone(this.audit.filter((a) => a.tenantId === actor.tenantId));
  }
  listOutbox(actor) {
    actorOf(actor);
    if (!this.can(actor.accountId, "shop.audit.read")) fail("FORBIDDEN", "shop.audit.read");
    return clone(this.outbox.filter((o) => o.tenantId === actor.tenantId));
  }

  // Tenant-scoped lookups; cross-tenant reads as NOT_FOUND.
  #bundle(tenantId, id) {
    const b = this.bundles.get(id);
    if (!b || b.tenantId !== tenantId) fail("NOT_FOUND", "bundle");
    return b;
  }
  #ownBundle(actor, id) {
    const b = this.#bundle(actor.tenantId, id);
    if (b.ownerId !== actor.accountId) fail("NOT_FOUND", "bundle");
    return b;
  }
  #bundleBySlug(tenantId, slug) {
    let archived = null;
    for (const b of this.bundles.values()) {
      if (b.tenantId !== tenantId || b.slug !== slug) continue;
      if (b.status !== "archived") return b;
      archived = b;
    }
    if (archived) return archived;
    fail("NOT_FOUND", "bundle");
  }
  #intent(actor, id) {
    const i = this.intents.get(id);
    if (!i || i.tenantId !== actor.tenantId || i.buyerId !== actor.accountId)
      fail("NOT_FOUND", "purchase intent");
    return i;
  }

  /** Resolve + validate components from the real catalog. Server prices only. */
  async #resolveItems(actor, { componentIds, bundlePriceMinor, currency }) {
    if (!this.catalogPort?.getComponent) fail("CATALOG_PORT_UNBOUND");
    if (!Array.isArray(componentIds)) fail("VALIDATION", "componentIds must be an array");
    if (componentIds.length < this.limits.minItems)
      fail("VALIDATION", `a bundle needs at least ${this.limits.minItems} components`);
    if (componentIds.length > this.limits.maxItems) fail("LIMIT_EXCEEDED", "components per bundle");
    const seen = new Set();
    for (const id of componentIds) {
      if (typeof id !== "string" || !id) fail("VALIDATION", "componentIds must be non-empty strings");
      if (seen.has(id)) fail("DUPLICATE_COMPONENT", id);
      seen.add(id);
    }
    const items = [];
    for (const componentId of componentIds) {
      const c = await this.catalogPort.getComponent(
        { tenantId: actor.tenantId, componentId });
      // Another tenant's component is indistinguishable from missing.
      if (!c || (c.tenantId !== undefined && c.tenantId !== actor.tenantId))
        fail("COMPONENT_NOT_FOUND", componentId);
      if (!COMPONENT_KINDS.includes(c.kind)) {
        if (c.kind === "physical" || c.kind === "physical_product")
          fail("PHYSICAL_GOODS_FORBIDDEN", componentId);
        fail("VALIDATION", `component kind not allowed in a bundle: ${c.kind}`);
      }
      if (c.status !== "published") fail("COMPONENT_NOT_PUBLISHED", componentId);
      if (currencyOf(c.currency) !== currency) fail("CURRENCY_MISMATCH", componentId);
      if (c.ownerId !== actor.accountId) {
        const ok = this.consentPort?.hasConsent
          ? await this.consentPort.hasConsent({ tenantId: actor.tenantId,
              componentId, componentOwnerId: c.ownerId, bundleOwnerId: actor.accountId })
          : false;
        if (!ok) fail("CO_SELLER_CONSENT_REQUIRED", componentId);
      }
      items.push({
        componentId, ownerId: c.ownerId, kind: c.kind,
        titleBn: reqStr(c.titleBn, "component titleBn", { max: 200 }),
        titleEn: reqStr(c.titleEn, "component titleEn", { max: 200 }),
        priceMinor: minorOf(c.priceMinor, "component priceMinor"),
        allocationMinor: 0,
      });
    }
    const sumMinor = items.reduce((a, x) => a + x.priceMinor, 0);
    if (bundlePriceMinor > sumMinor) fail("BUNDLE_PRICE_EXCEEDS_COMPONENTS",
      `${bundlePriceMinor} > ${sumMinor}`);
    const allocations = allocate(bundlePriceMinor, items.map((x) => x.priceMinor));
    items.forEach((x, i) => { x.allocationMinor = allocations[i]; });
    return { items, sumMinor, savingsMinor: sumMinor - bundlePriceMinor };
  }

  #view(bundle, actor) {
    const snap = bundle.published ?? bundle.draft;
    const isOwner = actor && bundle.ownerId === actor.accountId;
    return clone({
      id: bundle.id, slug: bundle.slug, status: bundle.status,
      titleBn: bundle.titleBn, titleEn: bundle.titleEn,
      descriptionBn: bundle.descriptionBn, descriptionEn: bundle.descriptionEn,
      currency: bundle.currency, version: bundle.version,
      hasPendingRevision: Boolean(bundle.published && bundle.draft),
      isOwner: Boolean(isOwner),
      bundlePriceMinor: snap?.bundlePriceMinor ?? null,
      componentSumMinor: snap?.sumMinor ?? null,
      savingsMinor: snap?.savingsMinor ?? null,
      couponOrderPolicy: COUPON_ORDER_POLICY,
      unavailableComponentIds: bundle.unavailableComponentIds,
      items: (snap?.items ?? []).map((x) => ({
        componentId: x.componentId, kind: x.kind,
        titleBn: x.titleBn, titleEn: x.titleEn,
        priceMinor: x.priceMinor, allocationMinor: x.allocationMinor,
        ...(isOwner ? { ownerId: x.ownerId } : {}),
        isOwnComponent: Boolean(actor && x.ownerId === actor.accountId),
      })),
      createdAt: bundle.createdAt, updatedAt: bundle.updatedAt,
    });
  }

  // ---------- bundle lifecycle ----------
  async createBundle(actor, input = {}) {
    actorOf(actor); rejectPhysical(input, "createBundle"); rejectPriceClaims(input, "createBundle");
    const slug = slugOf(input.slug);
    const currency = currencyOf(input.currency ?? "BDT");
    const bundlePriceMinor = minorOf(input.bundlePriceMinor, "bundlePriceMinor");
    const mine = [...this.bundles.values()].filter((b) =>
      b.tenantId === actor.tenantId && b.ownerId === actor.accountId && b.status !== "archived");
    if (mine.length >= this.limits.maxBundlesPerSeller) fail("LIMIT_EXCEEDED", "bundles per seller");
    for (const b of this.bundles.values())
      if (b.tenantId === actor.tenantId && b.slug === slug && b.status !== "archived")
        fail("SLUG_TAKEN", slug);
    const resolved = await this.#resolveItems(actor,
      { componentIds: input.componentIds, bundlePriceMinor, currency });
    const bundle = {
      id: this.idGen("bundle"), tenantId: actor.tenantId, ownerId: actor.accountId,
      slug, currency, status: "draft", version: 0,
      titleBn: reqStr(input.titleBn, "titleBn", { min: 2, max: 160 }),
      titleEn: reqStr(input.titleEn, "titleEn", { min: 2, max: 160 }),
      descriptionBn: optStr(input.descriptionBn, "descriptionBn"),
      descriptionEn: optStr(input.descriptionEn, "descriptionEn"),
      draft: { bundlePriceMinor, ...resolved },
      published: null, unavailableComponentIds: [],
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.bundles.set(bundle.id, bundle);
    this.#audit(actor, "bundle.created", bundle.id,
      "বান্ডলের খসড়া তৈরি হয়েছে", "Bundle draft created",
      { componentCount: resolved.items.length, bundlePriceMinor,
        componentSumMinor: resolved.sumMinor, savingsMinor: resolved.savingsMinor });
    return this.#view(bundle, actor);
  }

  /** Replace draft items; on a published bundle this stages a revision. */
  async reviseBundle(actor, { bundleId, ...input } = {}) {
    actorOf(actor); rejectPhysical(input, "reviseBundle"); rejectPriceClaims(input, "reviseBundle");
    const bundle = this.#ownBundle(actor, bundleId);
    if (bundle.status === "archived") fail("INVALID_STATE", "archived");
    const bundlePriceMinor = minorOf(input.bundlePriceMinor, "bundlePriceMinor");
    const resolved = await this.#resolveItems(actor,
      { componentIds: input.componentIds, bundlePriceMinor, currency: bundle.currency });
    bundle.draft = { bundlePriceMinor, ...resolved };
    bundle.updatedAt = this.now();
    this.#audit(actor, "bundle.revised", bundle.id,
      "বান্ডলের সংশোধনী খসড়া তৈরি হয়েছে", "Bundle revision draft created",
      { componentCount: resolved.items.length });
    return this.#view(bundle, actor);
  }

  /** Publish (or publish a staged revision) at current real prices. */
  async publishBundle(actor, { bundleId } = {}) {
    actorOf(actor);
    const bundle = this.#ownBundle(actor, bundleId);
    if (bundle.status === "archived") fail("INVALID_STATE", "archived");
    if (!bundle.draft) fail("INVALID_STATE", "no draft or revision to publish");
    // Re-resolve against the catalog now: component prices, published
    // state and consent are re-checked; savings is recomputed honestly.
    const resolved = await this.#resolveItems(actor, {
      componentIds: bundle.draft.items.map((x) => x.componentId),
      bundlePriceMinor: bundle.draft.bundlePriceMinor, currency: bundle.currency });
    bundle.published = { bundlePriceMinor: bundle.draft.bundlePriceMinor, ...resolved };
    bundle.draft = null;
    bundle.version += 1;
    bundle.status = "published";
    bundle.unavailableComponentIds = [];
    bundle.updatedAt = this.now();
    this.#audit(actor, "bundle.published", bundle.id,
      "বান্ডল প্রকাশিত হয়েছে", "Bundle published",
      { version: bundle.version, savingsMinor: resolved.savingsMinor });
    return this.#view(bundle, actor);
  }

  pauseBundle(actor, { bundleId } = {}) {
    actorOf(actor);
    const bundle = this.#ownBundle(actor, bundleId);
    if (bundle.status !== "published") fail("INVALID_STATE", bundle.status);
    bundle.status = "paused"; bundle.updatedAt = this.now();
    this.#audit(actor, "bundle.paused", bundle.id, "বান্ডল বিরতিতে আছে", "Bundle paused");
    return this.#view(bundle, actor);
  }
  archiveBundle(actor, { bundleId } = {}) {
    actorOf(actor);
    const bundle = this.#ownBundle(actor, bundleId);
    if (bundle.status === "archived") fail("INVALID_STATE", "already archived");
    bundle.status = "archived"; bundle.updatedAt = this.now();
    this.#audit(actor, "bundle.archived", bundle.id, "বান্ডল সংরক্ষিত হয়েছে", "Bundle archived");
    return this.#view(bundle, actor);
  }

  getBundleBySlug(actor, { slug } = {}) {
    actorOf(actor);
    const bundle = this.#bundleBySlug(actor.tenantId, slugOf(slug));
    const isOwner = bundle.ownerId === actor.accountId;
    // Draft and archived bundles never leak to anyone but the owner.
    if (!isOwner && !["published", "paused"].includes(bundle.status))
      fail("NOT_FOUND", "bundle");
    return this.#view(bundle, actor);
  }
  listPublishedBundles(actor) {
    actorOf(actor);
    return [...this.bundles.values()]
      .filter((b) => b.tenantId === actor.tenantId && b.status === "published")
      .map((b) => this.#view(b, actor));
  }
  listMyBundles(actor) {
    actorOf(actor);
    return [...this.bundles.values()]
      .filter((b) => b.tenantId === actor.tenantId && b.ownerId === actor.accountId)
      .map((b) => this.#view(b, actor));
  }

  /** Coupon applies after bundle savings, on the bundle price only. */
  quoteWithCoupon(actor, { slug, couponDiscountMinor } = {}) {
    actorOf(actor);
    const bundle = this.#bundleBySlug(actor.tenantId, slugOf(slug));
    if (bundle.status !== "published") fail("NOT_FOUND", "bundle");
    const discount = minorOf(couponDiscountMinor, "couponDiscountMinor");
    const price = bundle.published.bundlePriceMinor;
    if (discount > price) fail("VALIDATION", "coupon discount exceeds the bundle price");
    return {
      slug: bundle.slug, currency: bundle.currency,
      componentSumMinor: bundle.published.sumMinor,
      bundleSavingsMinor: bundle.published.savingsMinor,
      bundlePriceMinor: price, couponDiscountMinor: discount,
      payableMinor: price - discount,
      couponOrderPolicy: COUPON_ORDER_POLICY,
      couponValidated: false, // coupon validity is the coupon module's word
    };
  }

  // ---------- purchase ----------
  async createPurchaseIntent(actor, input = {}) {
    actorOf(actor); rejectPhysical(input, "createPurchaseIntent");
    rejectPriceClaims(input, "createPurchaseIntent");
    const bundle = input.bundleId
      ? this.#bundle(actor.tenantId, input.bundleId)
      : this.#bundleBySlug(actor.tenantId, slugOf(input.slug));
    if (bundle.status !== "published") fail("INVALID_STATE", `bundle is ${bundle.status}`);
    if (bundle.ownerId === actor.accountId) fail("SELF_PURCHASE_FORBIDDEN");
    const key = reqStr(input.idempotencyKey, "idempotencyKey", { max: 128 });
    const fingerprint = JSON.stringify({ bundleId: bundle.id, version: bundle.version });
    const keyId = `${actor.tenantId}:${actor.accountId}:${key}`;
    const prior = this.intentKeys.get(keyId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT", key);
      return this.#intentView(this.intents.get(prior.intentId));
    }
    // Components must still be published at purchase time.
    if (this.catalogPort?.getComponent) {
      for (const item of bundle.published.items) {
        const c = await this.catalogPort.getComponent(
          { tenantId: actor.tenantId, componentId: item.componentId });
        if (!c || c.status !== "published") {
          if (!bundle.unavailableComponentIds.includes(item.componentId))
            bundle.unavailableComponentIds.push(item.componentId);
          fail("COMPONENT_UNAVAILABLE", item.componentId);
        }
      }
    }
    // Already-owned policy: no double grant, no double charge.
    let ownedCheck = "pending";
    const items = [];
    for (const item of bundle.published.items) {
      let alreadyOwned = false;
      if (this.entitlementPort?.hasEntitlement) {
        ownedCheck = "checked";
        alreadyOwned = Boolean(await this.entitlementPort.hasEntitlement(
          { tenantId: actor.tenantId, buyerId: actor.accountId,
            componentId: item.componentId }));
      }
      items.push({ ...clone(item), alreadyOwned,
        chargedMinor: alreadyOwned ? 0 : item.allocationMinor });
    }
    if (ownedCheck === "checked" && items.every((x) => x.alreadyOwned))
      fail("ALREADY_OWNED_ALL");
    const totalMinor = items.reduce((a, x) => a + x.chargedMinor, 0);
    const intent = {
      id: this.idGen("bundle_intent"), tenantId: actor.tenantId,
      buyerId: actor.accountId, bundleId: bundle.id, bundleSlug: bundle.slug,
      bundleVersion: bundle.version, currency: bundle.currency,
      bundlePriceMinor: bundle.published.bundlePriceMinor,
      componentSumMinor: bundle.published.sumMinor,
      savingsMinor: bundle.published.savingsMinor,
      ownedCheck, totalMinor, items, status: "pending_payment",
      paymentRef: null, createdAt: this.now(), updatedAt: this.now(),
    };
    this.intents.set(intent.id, intent);
    this.intentKeys.set(keyId, { fingerprint, intentId: intent.id });
    this.#audit(actor, "bundle.purchase_intent_created", intent.id,
      "বান্ডল ক্রয়ের ইচ্ছা তৈরি হয়েছে; পরিশোধ অপেক্ষমাণ",
      "Bundle purchase intent created; payment pending",
      { bundleId: bundle.id, totalMinor, ownedCheck });
    return this.#intentView(intent);
  }

  #intentView(intent) {
    return clone({
      ...intent,
      entitlements: [...this.entitlements.values()]
        .filter((e) => e.intentId === intent.id)
        .map((e) => ({ id: e.id, componentId: e.componentId, status: e.status })),
    });
  }
  getPurchaseIntent(actor, { intentId } = {}) {
    actorOf(actor);
    return this.#intentView(this.#intent(actor, intentId));
  }
  cancelPurchaseIntent(actor, { intentId } = {}) {
    actorOf(actor);
    const intent = this.#intent(actor, intentId);
    if (intent.status !== "pending_payment") fail("INVALID_STATE", intent.status);
    intent.status = "cancelled"; intent.updatedAt = this.now();
    this.#audit(actor, "bundle.purchase_intent_cancelled", intent.id,
      "বান্ডল ক্রয়ের ইচ্ছা বাতিল হয়েছে", "Bundle purchase intent cancelled");
    return this.#intentView(intent);
  }

  async confirmPurchaseIntent(actor, { intentId, paymentRef } = {}) {
    actorOf(actor);
    const intent = this.#intent(actor, intentId);
    if (intent.status === "entitled") return this.#intentView(intent); // idempotent
    if (!["pending_payment", "partially_entitled"].includes(intent.status))
      fail("INVALID_STATE", intent.status);
    // Both ports checked before any money moves: payment without
    // entitlement delivery must never be taken.
    if (!this.entitlementPort?.grant) fail("ENTITLEMENT_PORT_UNBOUND");
    if (intent.status === "pending_payment") {
      if (!this.paymentPort?.verify) fail("PAYMENT_PORT_UNBOUND");
      const ref = reqStr(paymentRef, "paymentRef", { max: 200 });
      const result = await this.paymentPort.verify(
        { intent: clone(intent), paymentRef: ref });
      if (!result?.verified) fail("PAYMENT_NOT_VERIFIED");
      if (result.amountMinor !== intent.totalMinor || result.currency !== intent.currency)
        fail("AMOUNT_MISMATCH", `${result.amountMinor} ${result.currency}`);
      intent.paymentRef = ref;
    }
    let allGranted = true;
    for (const item of intent.items) {
      let record = [...this.entitlements.values()].find(
        (e) => e.intentId === intent.id && e.componentId === item.componentId);
      if (record && ["active", "already_owned"].includes(record.status)) continue;
      if (!record) {
        record = {
          id: this.idGen("bundle_entitlement"), tenantId: intent.tenantId,
          buyerId: intent.buyerId, bundleId: intent.bundleId,
          intentId: intent.id, componentId: item.componentId,
          componentOwnerId: item.ownerId, titleBn: item.titleBn, titleEn: item.titleEn,
          chargedMinor: item.chargedMinor, currency: intent.currency,
          status: "grant_failed", entitlementRef: null, reason: null,
          createdAt: this.now(), updatedAt: this.now(),
        };
        this.entitlements.set(record.id, record);
      }
      if (item.alreadyOwned) {
        record.status = "already_owned"; record.updatedAt = this.now();
        continue;
      }
      try {
        const granted = await this.entitlementPort.grant({
          tenantId: intent.tenantId, buyerId: intent.buyerId,
          componentId: item.componentId, intentId: intent.id,
          idempotencyKey: `${intent.id}:${item.componentId}` });
        record.status = "active";
        record.entitlementRef = granted?.entitlementRef ?? null;
        record.updatedAt = this.now();
        // One ledger line per charged component, to that component's
        // seller; written once, on first successful grant.
        if (!this.ledger.some((l) => l.intentId === intent.id &&
            l.componentId === item.componentId && l.kind === "component_credit")) {
          this.ledger.push({
            id: this.idGen("bundle_ledger"), tenantId: intent.tenantId,
            intentId: intent.id, bundleId: intent.bundleId,
            componentId: item.componentId, sellerId: item.ownerId,
            kind: "component_credit", amountMinor: item.chargedMinor,
            currency: intent.currency, state: "releasable", at: this.now(),
          });
        }
      } catch {
        record.status = "grant_failed"; record.updatedAt = this.now();
        allGranted = false;
      }
    }
    intent.status = allGranted ? "entitled" : "partially_entitled";
    intent.updatedAt = this.now();
    this.#audit(actor, "bundle.purchase_confirmed", intent.id,
      allGranted ? "বান্ডলের সব অংশের প্রবেশাধিকার দেওয়া হয়েছে"
        : "বান্ডলের কিছু অংশের প্রবেশাধিকার বাকি আছে",
      allGranted ? "All bundle components entitled"
        : "Some bundle components are still pending entitlement",
      { status: intent.status, totalMinor: intent.totalMinor });
    return this.#intentView(intent);
  }

  getLibrary(actor) {
    actorOf(actor);
    return clone([...this.entitlements.values()]
      .filter((e) => e.tenantId === actor.tenantId && e.buyerId === actor.accountId)
      .map((e) => ({
        id: e.id, bundleId: e.bundleId, componentId: e.componentId,
        titleBn: e.titleBn, titleEn: e.titleEn, status: e.status,
        accessActive: e.status === "active" || e.status === "already_owned",
      })));
  }

  // ---------- per-component refund / dispute / suspension ----------
  async refundComponent(actor, { intentId, componentId, reason } = {}) {
    actorOf(actor);
    const intent = this.#intent(actor, intentId);
    const record = [...this.entitlements.values()].find(
      (e) => e.intentId === intent.id && e.componentId === componentId);
    if (!record) fail("NOT_FOUND", "component entitlement");
    if (record.status === "already_owned" || record.chargedMinor === 0)
      fail("NOT_CHARGED", componentId);
    if (!["active", "refund_pending"].includes(record.status))
      fail("INVALID_STATE", record.status);
    if (!optStr(reason, "reason", { max: 500 })) fail("REASON_REQUIRED", "refund reason");
    if (!this.refundPort?.refund) {
      record.status = "refund_pending"; record.reason = reason.trim();
      record.updatedAt = this.now();
      this.#audit(actor, "bundle.component_refund_pending", record.id,
        "অংশের ফেরত অপেক্ষমাণ; ওই অংশের প্রবেশ স্থগিত, বাকি অংশ সক্রিয়",
        "Component refund pending; that component is suspended, the rest stay active",
        { componentId, amountMinor: record.chargedMinor });
      return { entitlement: clone(record), refundState: "pending",
        amountMinor: record.chargedMinor, currency: record.currency };
    }
    const result = await this.refundPort.refund({
      tenantId: intent.tenantId, intentId: intent.id, componentId,
      amountMinor: record.chargedMinor, currency: record.currency });
    if (!result?.refunded) fail("REFUND_FAILED", componentId);
    record.status = "refunded"; record.reason = reason.trim();
    record.updatedAt = this.now();
    this.ledger.push({
      id: this.idGen("bundle_ledger"), tenantId: intent.tenantId,
      intentId: intent.id, bundleId: intent.bundleId, componentId,
      sellerId: record.componentOwnerId, kind: "component_refund_reversal",
      amountMinor: -record.chargedMinor, currency: record.currency,
      state: "releasable", at: this.now(),
    });
    this.#audit(actor, "bundle.component_refunded", record.id,
      "অংশের মূল্য ফেরত ও প্রবেশাধিকার প্রত্যাহার হয়েছে",
      "Component refunded and its entitlement revoked",
      { componentId, amountMinor: record.chargedMinor });
    return { entitlement: clone(record), refundState: "refunded",
      amountMinor: record.chargedMinor, currency: record.currency };
  }

  /** A dispute holds only that component's ledger line. */
  raiseComponentDispute(actor, { intentId, componentId, reason } = {}) {
    actorOf(actor);
    const intent = this.#intent(actor, intentId);
    if (!optStr(reason, "reason", { max: 500 })) fail("REASON_REQUIRED", "dispute reason");
    const line = this.ledger.find((l) => l.intentId === intent.id &&
      l.componentId === componentId && l.kind === "component_credit");
    if (!line) fail("NOT_FOUND", "component ledger line");
    if (line.state === "held") fail("INVALID_STATE", "already held");
    line.state = "held";
    this.#audit(actor, "bundle.component_dispute_raised", intent.id,
      "একটি অংশে বিরোধ; শুধু ওই অংশের আয় আটকানো হয়েছে",
      "Dispute on one component; only that component's earnings are held",
      { componentId });
    return clone(line);
  }
  resolveComponentDispute(actor, { intentId, componentId } = {}) {
    actorOf(actor);
    if (!this.can(actor.accountId, "shop.bundle.dispute.resolve"))
      fail("FORBIDDEN", "shop.bundle.dispute.resolve");
    const line = this.ledger.find((l) => l.tenantId === actor.tenantId &&
      l.intentId === intentId && l.componentId === componentId &&
      l.kind === "component_credit");
    if (!line) fail("NOT_FOUND", "component ledger line");
    if (line.state !== "held") fail("INVALID_STATE", line.state);
    line.state = "releasable";
    this.#audit(actor, "bundle.component_dispute_resolved", intentId,
      "অংশের বিরোধ মিটেছে; আয় ছাড় হয়েছে",
      "Component dispute resolved; earnings released", { componentId });
    return clone(line);
  }
  listLedger(actor, { sellerId = null } = {}) {
    actorOf(actor);
    const canReadAll = this.can(actor.accountId, "shop.audit.read");
    if (sellerId && sellerId !== actor.accountId && !canReadAll) fail("FORBIDDEN");
    return clone(this.ledger.filter((l) => l.tenantId === actor.tenantId &&
      l.sellerId === (sellerId ?? actor.accountId)));
  }

  suspendEntitlement(actor, { entitlementId, reason } = {}) {
    actorOf(actor);
    if (!this.can(actor.accountId, "shop.bundle.entitlement.moderate"))
      fail("FORBIDDEN", "shop.bundle.entitlement.moderate");
    const record = this.entitlements.get(entitlementId);
    if (!record || record.tenantId !== actor.tenantId)
      fail("NOT_FOUND", "entitlement");
    if (!optStr(reason, "reason", { max: 500 })) fail("REASON_REQUIRED", "suspension reason");
    if (record.status !== "active") fail("INVALID_STATE", record.status);
    record.status = "suspended"; record.reason = reason.trim();
    record.updatedAt = this.now();
    this.#audit(actor, "bundle.entitlement_suspended", record.id,
      "একটি অংশের প্রবেশাধিকার স্থগিত হয়েছে; বাকি অংশ সক্রিয়",
      "One component entitlement suspended; the rest stay active",
      { componentId: record.componentId });
    return clone(record);
  }
  reinstateEntitlement(actor, { entitlementId } = {}) {
    actorOf(actor);
    if (!this.can(actor.accountId, "shop.bundle.entitlement.moderate"))
      fail("FORBIDDEN", "shop.bundle.entitlement.moderate");
    const record = this.entitlements.get(entitlementId);
    if (!record || record.tenantId !== actor.tenantId)
      fail("NOT_FOUND", "entitlement");
    if (record.status !== "suspended") fail("INVALID_STATE", record.status);
    record.status = "active"; record.reason = null; record.updatedAt = this.now();
    this.#audit(actor, "bundle.entitlement_reinstated", record.id,
      "অংশের প্রবেশাধিকার ফিরিয়ে দেওয়া হয়েছে", "Component entitlement reinstated",
      { componentId: record.componentId });
    return clone(record);
  }

  /** Component withdrawn: block new sales, notify, keep bought access. */
  async refreshAvailability(actor, { bundleId } = {}) {
    actorOf(actor);
    const bundle = this.#ownBundle(actor, bundleId);
    if (!this.catalogPort?.getComponent) fail("CATALOG_PORT_UNBOUND");
    const snap = bundle.published ?? bundle.draft;
    const unavailable = [];
    for (const item of snap?.items ?? []) {
      const c = await this.catalogPort.getComponent(
        { tenantId: actor.tenantId, componentId: item.componentId });
      if (!c || c.status !== "published") unavailable.push(item.componentId);
    }
    const newly = unavailable.filter(
      (id) => !bundle.unavailableComponentIds.includes(id));
    bundle.unavailableComponentIds = unavailable;
    bundle.updatedAt = this.now();
    for (const componentId of newly) {
      const recipients = new Set([bundle.ownerId]);
      for (const e of this.entitlements.values())
        if (e.bundleId === bundle.id && e.componentId === componentId &&
            e.status === "active") recipients.add(e.buyerId);
      for (const accountId of recipients) {
        const note = { id: this.idGen("bundle_notice"), tenantId: actor.tenantId,
          accountId, kind: "bundle_component_unavailable",
          bundleId: bundle.id, componentId,
          state: this.notifyPort?.notify ? "sent" : "pending", at: this.now() };
        if (this.notifyPort?.notify) {
          try { await this.notifyPort.notify(clone(note)); }
          catch { note.state = "pending"; }
        }
        this.outbox.push(note);
      }
    }
    this.#audit(actor, "bundle.availability_refreshed", bundle.id,
      "বান্ডলের অংশের প্রাপ্যতা যাচাই হয়েছে",
      "Bundle component availability refreshed", { unavailable });
    return this.#view(bundle, actor);
  }
}
