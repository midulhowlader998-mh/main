// Digital shop storefront (steps 381-385): stores, settings, categories,
// listings with a review gate, and purchase intents. Digital only —
// course/book/template/plugin/service; there is no physical kind and
// physical fields (weight, shipping, stock, address…) are rejected, never
// silently dropped. Existing shop/ (orders/escrow/refunds) is untouched.
//
// Honesty: no sales/revenue/rating/customer-count field exists anywhere in
// this model, so no such claim can be shown (customers 0, revenue 0,
// pilot 0). Money is never collected here: paymentPort and
// entitlementPort are host-bound; while either is unbound a purchase
// intent stays `pending_payment` and confirm fails 503 — nothing is
// granted and nothing is called bought. Seller verification and listing
// review are separate gates; publishing needs approved + verified + open.
//
// Tenant isolation: every lookup is tenant-scoped; another tenant's id,
// or another seller's private record, answers NOT_FOUND (existence is not
// leaked). Actor/tenant come from the host session argument only.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const LISTING_KINDS = Object.freeze(["course", "book", "template", "plugin", "service"]);
export const DELIVERY_TYPES = Object.freeze(["download", "access_grant", "license_key"]);
export const STORE_STATUSES = Object.freeze(["draft", "open", "closed", "suspended"]);
export const LISTING_STATUSES = Object.freeze([
  "draft", "pending_review", "approved", "published", "rejected", "paused", "archived",
]);
export const SELLER_VERIFICATIONS = Object.freeze(["unverified", "pending", "verified", "rejected"]);

const PHYSICAL_FIELDS = [
  "weightGrams", "weight", "dimensions", "shippingAddress", "shippingMethod",
  "shippingMinor", "deliveryAddress", "inventoryLocation", "stock", "inventory",
  "courier", "trackingNumber", "warehouseId",
];
export function rejectPhysical(input, where) {
  if (!input || typeof input !== "object") return;
  for (const k of PHYSICAL_FIELDS) {
    if (input[k] !== undefined && input[k] !== null)
      fail("PHYSICAL_GOODS_FORBIDDEN", `${where}: ${k}`);
  }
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
function slugOf(v, f = "slug") {
  const s = reqStr(v, f, { min: 3, max: 60 }).toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) fail("VALIDATION", `${f} must be lowercase letters/digits/hyphens`);
  return s;
}
function currencyOf(v) {
  const c = reqStr(v, "currency", { min: 3, max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) fail("VALIDATION", "currency must be an ISO 4217 code");
  return c;
}
function priceMinorOf(v) {
  if (!Number.isSafeInteger(v) || v < 0)
    fail("VALIDATION", "priceMinor must be a safe integer >= 0 (minor units, no floats)");
  return v;
}
function actorOf(actor) {
  if (!actor || typeof actor.tenantId !== "string" || !actor.tenantId ||
      typeof actor.accountId !== "string" || !actor.accountId)
    fail("ACTOR_REQUIRED", "tenantId and accountId from the host session are required");
  return actor;
}

export class DigitalShopService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = (p) => `${p}_${randomUUID()}`,
    can = () => false,           // host RBAC; default deny
    paymentPort = null,          // { verify({intent, paymentRef}) -> {verified, amountMinor, currency} }
    entitlementPort = null,      // { grant({intent}) -> {entitlementId} }
    limits = {},
  } = {}) {
    this.now = now; this.idGen = idGen; this.can = can;
    this.paymentPort = paymentPort; this.entitlementPort = entitlementPort;
    this.limits = {
      maxStoresPerSeller: limits.maxStoresPerSeller ?? 5,
      maxCategoriesPerStore: limits.maxCategoriesPerStore ?? 100,
      maxListingsPerStore: limits.maxListingsPerStore ?? 1000,
    };
    for (const [k, v] of Object.entries(this.limits))
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `limit ${k} must be a positive integer`);
    this.stores = new Map(); this.settings = new Map();
    this.categories = new Map(); this.listings = new Map();
    this.intents = new Map(); this.audit = [];
    this.intentKeys = new Map(); // `${tenant}:${buyer}:${key}` -> {fingerprint, intentId}
  }

  #audit(actor, action, entityId, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), tenantId: actor.tenantId,
      actorId: actor.accountId, action, entityId, detail, at: this.now() });
  }
  listAudit(actor) {
    actorOf(actor);
    if (!this.can(actor.accountId, "shop.audit.read")) fail("FORBIDDEN", "shop.audit.read");
    return clone(this.audit.filter((a) => a.tenantId === actor.tenantId));
  }

  // Tenant-scoped lookups; cross-tenant reads as NOT_FOUND.
  #store(tenantId, id) {
    const s = this.stores.get(id);
    if (!s || s.tenantId !== tenantId) fail("NOT_FOUND", "store");
    return s;
  }
  #storeBySlug(tenantId, slug) {
    // A closed shop still answers with its honest closed state (step 384);
    // a live shop with the same slug wins over an older closed one.
    let closed = null;
    for (const s of this.stores.values()) {
      if (s.tenantId !== tenantId || s.slug !== slug) continue;
      if (s.status !== "closed") return s;
      closed = s;
    }
    if (closed) return closed;
    fail("NOT_FOUND", "store");
  }
  #ownStore(actor, id) {
    const s = this.#store(actor.tenantId, id);
    if (s.ownerId !== actor.accountId) fail("NOT_FOUND", "store");
    return s;
  }
  #listing(tenantId, id) {
    const l = this.listings.get(id);
    if (!l || l.tenantId !== tenantId) fail("NOT_FOUND", "listing");
    return l;
  }
  #ownListing(actor, id) {
    const l = this.#listing(actor.tenantId, id);
    if (l.sellerId !== actor.accountId) fail("NOT_FOUND", "listing");
    return l;
  }
  #requireReviewer(actor, code, sellerId) {
    if (!this.can(actor.accountId, code)) fail("FORBIDDEN", code);
    if (actor.accountId === sellerId) fail("SELF_REVIEW_FORBIDDEN");
  }

  // ---------- stores & settings ----------
  createStore(actor, input = {}) {
    actorOf(actor); rejectPhysical(input, "createStore");
    const slug = slugOf(input.slug);
    const mine = [...this.stores.values()].filter(
      (s) => s.tenantId === actor.tenantId && s.ownerId === actor.accountId && s.status !== "closed");
    if (mine.length >= this.limits.maxStoresPerSeller) fail("LIMIT_EXCEEDED", "stores per seller");
    for (const s of this.stores.values())
      if (s.tenantId === actor.tenantId && s.slug === slug && s.status !== "closed")
        fail("SLUG_TAKEN", slug);
    const store = {
      id: this.idGen("store"), tenantId: actor.tenantId, ownerId: actor.accountId,
      slug, nameBn: reqStr(input.nameBn, "nameBn", { min: 2, max: 100 }),
      nameEn: reqStr(input.nameEn, "nameEn", { min: 2, max: 100 }),
      descriptionBn: optStr(input.descriptionBn, "descriptionBn"),
      descriptionEn: optStr(input.descriptionEn, "descriptionEn"),
      currency: currencyOf(input.currency ?? "BDT"),
      status: "draft", sellerVerification: "unverified", verificationReason: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.stores.set(store.id, store);
    this.settings.set(store.id, {
      storeId: store.id, tenantId: actor.tenantId, defaultLocale: "bn",
      supportEmail: null, refundPolicyBn: null, refundPolicyEn: null,
      updatedAt: this.now(),
    });
    this.#audit(actor, "store.created", store.id);
    return clone(store);
  }

  /** Reviewer decision on seller verification; never the seller themself. */
  decideSellerVerification(actor, { storeId, decision, reason } = {}) {
    actorOf(actor);
    const store = this.#store(actor.tenantId, storeId);
    this.#requireReviewer(actor, "shop.seller.verify", store.ownerId);
    if (!["pending", "verified", "rejected"].includes(decision))
      fail("VALIDATION", "decision must be pending|verified|rejected");
    if (decision === "rejected" && !optStr(reason, "reason", { max: 500 }))
      fail("REASON_REQUIRED", "rejection reason");
    store.sellerVerification = decision;
    store.verificationReason = decision === "rejected" ? reason.trim() : null;
    store.updatedAt = this.now();
    this.#audit(actor, "store.seller_verification", store.id, { decision });
    return clone(store);
  }

  openStore(actor, { storeId } = {}) {
    actorOf(actor);
    const store = this.#ownStore(actor, storeId);
    if (store.sellerVerification !== "verified") fail("SELLER_NOT_VERIFIED");
    if (!["draft", "closed"].includes(store.status)) fail("INVALID_STATE", store.status);
    store.status = "open"; store.updatedAt = this.now();
    this.#audit(actor, "store.opened", store.id);
    return clone(store);
  }
  closeStore(actor, { storeId } = {}) {
    actorOf(actor);
    const store = this.#ownStore(actor, storeId);
    if (store.status === "closed") fail("INVALID_STATE", "already closed");
    store.status = "closed"; store.updatedAt = this.now();
    this.#audit(actor, "store.closed", store.id);
    return clone(store);
  }
  suspendStore(actor, { storeId, reason } = {}) {
    actorOf(actor);
    const store = this.#store(actor.tenantId, storeId);
    this.#requireReviewer(actor, "shop.store.suspend", store.ownerId);
    if (!optStr(reason, "reason", { max: 500 })) fail("REASON_REQUIRED", "suspension reason");
    if (store.status === "suspended" || store.status === "closed") fail("INVALID_STATE", store.status);
    store.status = "suspended"; store.updatedAt = this.now();
    this.#audit(actor, "store.suspended", store.id, { reason: reason.trim() });
    return clone(store);
  }

  getSettings(actor, { storeId } = {}) {
    actorOf(actor);
    const store = this.#ownStore(actor, storeId);
    return clone(this.settings.get(store.id));
  }
  updateSettings(actor, { storeId, ...input } = {}) {
    actorOf(actor); rejectPhysical(input, "updateSettings");
    const store = this.#ownStore(actor, storeId);
    const s = this.settings.get(store.id);
    if (input.defaultLocale !== undefined) {
      if (!["bn", "en"].includes(input.defaultLocale)) fail("VALIDATION", "defaultLocale must be bn|en");
      s.defaultLocale = input.defaultLocale;
    }
    if (input.supportEmail !== undefined) {
      const email = optStr(input.supportEmail, "supportEmail", { max: 254 });
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("VALIDATION", "supportEmail");
      s.supportEmail = email;
    }
    if (input.refundPolicyBn !== undefined) s.refundPolicyBn = optStr(input.refundPolicyBn, "refundPolicyBn", { max: 2000 });
    if (input.refundPolicyEn !== undefined) s.refundPolicyEn = optStr(input.refundPolicyEn, "refundPolicyEn", { max: 2000 });
    if (input.nameBn !== undefined) store.nameBn = reqStr(input.nameBn, "nameBn", { min: 2, max: 100 });
    if (input.nameEn !== undefined) store.nameEn = reqStr(input.nameEn, "nameEn", { min: 2, max: 100 });
    if (input.descriptionBn !== undefined) store.descriptionBn = optStr(input.descriptionBn, "descriptionBn");
    if (input.descriptionEn !== undefined) store.descriptionEn = optStr(input.descriptionEn, "descriptionEn");
    s.updatedAt = this.now(); store.updatedAt = this.now();
    this.#audit(actor, "store.settings_updated", store.id);
    return { store: clone(store), settings: clone(s) };
  }

  // ---------- categories ----------
  createCategory(actor, { storeId, ...input } = {}) {
    actorOf(actor); rejectPhysical(input, "createCategory");
    const store = this.#ownStore(actor, storeId);
    const existing = [...this.categories.values()].filter((c) => c.storeId === store.id);
    if (existing.length >= this.limits.maxCategoriesPerStore) fail("LIMIT_EXCEEDED", "categories per store");
    const slug = slugOf(input.slug);
    if (existing.some((c) => c.slug === slug)) fail("SLUG_TAKEN", slug);
    const sortOrder = input.sortOrder ?? existing.length;
    if (!Number.isSafeInteger(sortOrder) || sortOrder < 0) fail("VALIDATION", "sortOrder");
    const cat = {
      id: this.idGen("cat"), tenantId: actor.tenantId, storeId: store.id, slug,
      nameBn: reqStr(input.nameBn, "nameBn", { max: 80 }),
      nameEn: reqStr(input.nameEn, "nameEn", { max: 80 }),
      sortOrder, active: true, createdAt: this.now(),
    };
    this.categories.set(cat.id, cat);
    this.#audit(actor, "category.created", cat.id, { storeId: store.id });
    return clone(cat);
  }
  listCategories(actor, { storeSlug } = {}) {
    actorOf(actor);
    const store = this.#storeBySlug(actor.tenantId, slugOf(storeSlug, "storeSlug"));
    const isOwner = store.ownerId === actor.accountId;
    if (store.status !== "open" && !isOwner) return { storeStatus: store.status, categories: [] };
    const categories = [...this.categories.values()]
      .filter((c) => c.storeId === store.id && (isOwner || c.active))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.slug.localeCompare(b.slug))
      .map((c) => ({ ...clone(c), listingCount: this.#publishedCount(store.id, c.id) }));
    return { storeStatus: store.status, categories };
  }
  #publishedCount(storeId, categoryId = null) {
    return [...this.listings.values()].filter((l) =>
      l.storeId === storeId && l.status === "published" &&
      (categoryId === null || l.categoryId === categoryId)).length;
  }

  // ---------- listings & review gate ----------
  createListing(actor, { storeId, ...input } = {}) {
    actorOf(actor); rejectPhysical(input, "createListing");
    const store = this.#ownStore(actor, storeId);
    if (store.status === "closed" || store.status === "suspended") fail("STORE_NOT_OPEN", store.status);
    const count = [...this.listings.values()].filter((l) => l.storeId === store.id).length;
    if (count >= this.limits.maxListingsPerStore) fail("LIMIT_EXCEEDED", "listings per store");
    if (!LISTING_KINDS.includes(input.kind))
      fail("VALIDATION", `kind must be one of ${LISTING_KINDS.join("|")} (digital only)`);
    const deliveryType = input.deliveryType ?? "access_grant";
    if (!DELIVERY_TYPES.includes(deliveryType)) fail("VALIDATION", "deliveryType");
    let categoryId = null;
    if (input.categoryId !== undefined && input.categoryId !== null) {
      const cat = this.categories.get(input.categoryId);
      if (!cat || cat.tenantId !== actor.tenantId || cat.storeId !== store.id)
        fail("NOT_FOUND", "category");
      categoryId = cat.id;
    }
    const currency = input.currency === undefined ? store.currency : currencyOf(input.currency);
    if (currency !== store.currency) fail("VALIDATION", "listing currency must match store currency");
    const listing = {
      id: this.idGen("listing"), tenantId: actor.tenantId, storeId: store.id,
      sellerId: actor.accountId, categoryId, kind: input.kind, deliveryType,
      titleBn: reqStr(input.titleBn, "titleBn", { min: 2, max: 160 }),
      titleEn: reqStr(input.titleEn, "titleEn", { min: 2, max: 160 }),
      descriptionBn: optStr(input.descriptionBn, "descriptionBn", { max: 4000 }),
      descriptionEn: optStr(input.descriptionEn, "descriptionEn", { max: 4000 }),
      priceMinor: priceMinorOf(input.priceMinor), currency,
      assetRef: optStr(input.assetRef, "assetRef", { max: 512 }),
      status: "draft", reviewReason: null, reviewedBy: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    if (deliveryType !== "license_key" && listing.kind !== "service" && !listing.assetRef)
      fail("VALIDATION", "assetRef is required for download/access_grant listings");
    this.listings.set(listing.id, listing);
    this.#audit(actor, "listing.created", listing.id, { storeId: store.id, kind: listing.kind });
    return clone(listing);
  }

  submitForReview(actor, { listingId } = {}) {
    actorOf(actor);
    const l = this.#ownListing(actor, listingId);
    if (!["draft", "rejected"].includes(l.status)) fail("INVALID_STATE", l.status);
    l.status = "pending_review"; l.reviewReason = null; l.updatedAt = this.now();
    this.#audit(actor, "listing.submitted", l.id);
    return clone(l);
  }
  reviewListing(actor, { listingId, decision, reason } = {}) {
    actorOf(actor);
    const l = this.#listing(actor.tenantId, listingId);
    this.#requireReviewer(actor, "shop.listing.review", l.sellerId);
    if (l.status !== "pending_review") fail("INVALID_STATE", l.status);
    if (!["approved", "rejected"].includes(decision)) fail("VALIDATION", "decision must be approved|rejected");
    if (decision === "rejected" && !optStr(reason, "reason", { max: 500 }))
      fail("REASON_REQUIRED", "rejection reason");
    l.status = decision;
    l.reviewReason = decision === "rejected" ? reason.trim() : null;
    l.reviewedBy = actor.accountId; l.updatedAt = this.now();
    this.#audit(actor, "listing.reviewed", l.id, { decision });
    return clone(l);
  }
  publishListing(actor, { listingId } = {}) {
    actorOf(actor);
    const l = this.#ownListing(actor, listingId);
    const store = this.#store(actor.tenantId, l.storeId);
    if (store.sellerVerification !== "verified") fail("SELLER_NOT_VERIFIED");
    if (store.status !== "open") fail("STORE_NOT_OPEN", store.status);
    if (!["approved", "paused"].includes(l.status)) fail("INVALID_STATE", l.status);
    l.status = "published"; l.updatedAt = this.now();
    this.#audit(actor, "listing.published", l.id);
    return clone(l);
  }
  pauseListing(actor, { listingId } = {}) {
    actorOf(actor);
    const l = this.#ownListing(actor, listingId);
    if (l.status !== "published") fail("INVALID_STATE", l.status);
    l.status = "paused"; l.updatedAt = this.now();
    this.#audit(actor, "listing.paused", l.id);
    return clone(l);
  }
  archiveListing(actor, { listingId } = {}) {
    actorOf(actor);
    const l = this.#ownListing(actor, listingId);
    if (l.status === "archived") fail("INVALID_STATE", "already archived");
    l.status = "archived"; l.updatedAt = this.now();
    this.#audit(actor, "listing.archived", l.id);
    return clone(l);
  }

  // ---------- public storefront reads ----------
  #publicStore(store) {
    return {
      id: store.id, slug: store.slug, nameBn: store.nameBn, nameEn: store.nameEn,
      descriptionBn: store.descriptionBn, descriptionEn: store.descriptionEn,
      currency: store.currency, status: store.status,
      publishedListingCount: store.status === "open" ? this.#publishedCount(store.id) : 0,
    };
  }
  #publicListing(l) {
    const { assetRef, sellerId, reviewedBy, reviewReason, tenantId, ...pub } = l;
    return clone(pub);
  }
  getStorefront(actor, { storeSlug } = {}) {
    actorOf(actor);
    const store = this.#storeBySlug(actor.tenantId, slugOf(storeSlug, "storeSlug"));
    const isOwner = store.ownerId === actor.accountId;
    const base = this.#publicStore(store);
    if (isOwner) return { ...base, sellerVerification: store.sellerVerification,
      verificationReason: store.verificationReason, isOwner: true };
    return { ...base, isOwner: false };
  }
  listListings(actor, { storeSlug, categorySlug = null, kind = null, query = null,
    sort = "title", limit = 50, offset = 0 } = {}) {
    actorOf(actor);
    const store = this.#storeBySlug(actor.tenantId, slugOf(storeSlug, "storeSlug"));
    if (kind !== null && !LISTING_KINDS.includes(kind)) fail("VALIDATION", "kind");
    if (!["title", "price_asc", "price_desc"].includes(sort)) fail("VALIDATION", "sort");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("VALIDATION", "limit 1-100");
    if (!Number.isSafeInteger(offset) || offset < 0) fail("VALIDATION", "offset");
    if (store.status !== "open")
      return { storeStatus: store.status, total: 0, listings: [] };
    let categoryId = null;
    if (categorySlug !== null) {
      const cat = [...this.categories.values()].find(
        (c) => c.storeId === store.id && c.slug === categorySlug && c.active);
      if (!cat) return { storeStatus: store.status, total: 0, listings: [] };
      categoryId = cat.id;
    }
    const q = query ? String(query).trim().toLowerCase() : null;
    let rows = [...this.listings.values()].filter((l) =>
      l.storeId === store.id && l.status === "published" &&
      (categoryId === null || l.categoryId === categoryId) &&
      (kind === null || l.kind === kind) &&
      (!q || l.titleBn.toLowerCase().includes(q) || l.titleEn.toLowerCase().includes(q)));
    rows.sort(sort === "price_asc" ? (a, b) => a.priceMinor - b.priceMinor
      : sort === "price_desc" ? (a, b) => b.priceMinor - a.priceMinor
      : (a, b) => a.titleEn.localeCompare(b.titleEn));
    const total = rows.length;
    return { storeStatus: store.status, total,
      listings: rows.slice(offset, offset + limit).map((l) => this.#publicListing(l)) };
  }
  /** Seller's own listings in every state (private view, assetRef kept). */
  listOwnListings(actor, { storeId } = {}) {
    actorOf(actor);
    const store = this.#ownStore(actor, storeId);
    return clone([...this.listings.values()].filter((l) => l.storeId === store.id));
  }

  // ---------- purchase intents (honest pending_payment) ----------
  createPurchaseIntent(actor, { listingId, idempotencyKey, ...rest } = {}) {
    actorOf(actor); rejectPhysical(rest, "createPurchaseIntent");
    const key = reqStr(idempotencyKey, "idempotencyKey", { min: 8, max: 128 });
    const scope = `${actor.tenantId}:${actor.accountId}:${key}`;
    const prior = this.intentKeys.get(scope);
    if (prior) {
      if (prior.fingerprint !== String(listingId)) fail("IDEMPOTENCY_CONFLICT", key);
      return clone(this.intents.get(prior.intentId));
    }
    const l = this.#listing(actor.tenantId, listingId);
    const store = this.#store(actor.tenantId, l.storeId);
    if (l.sellerId === actor.accountId) fail("SELF_PURCHASE_FORBIDDEN");
    if (store.status !== "open") fail("STORE_NOT_OPEN", store.status);
    if (l.status !== "published") fail("INVALID_STATE", `listing ${l.status}`);
    const intent = {
      id: this.idGen("intent"), tenantId: actor.tenantId, storeId: store.id,
      listingId: l.id, buyerId: actor.accountId, sellerId: l.sellerId,
      amountMinor: l.priceMinor, currency: l.currency,
      status: "pending_payment", paymentRef: null, entitlementId: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.intents.set(intent.id, intent);
    this.intentKeys.set(scope, { fingerprint: String(listingId), intentId: intent.id });
    this.#audit(actor, "intent.created", intent.id, { listingId: l.id });
    return clone(intent);
  }

  async confirmPurchaseIntent(actor, { intentId, paymentRef } = {}) {
    actorOf(actor);
    const intent = this.intents.get(intentId);
    if (!intent || intent.tenantId !== actor.tenantId || intent.buyerId !== actor.accountId)
      fail("NOT_FOUND", "purchase intent");
    if (intent.status === "completed") return clone(intent);
    if (intent.status !== "pending_payment") fail("INVALID_STATE", intent.status);
    // Unbound ports: stay pending_payment, grant nothing, claim nothing.
    if (!this.paymentPort) fail("PAYMENT_PORT_UNBOUND");
    if (!this.entitlementPort) fail("ENTITLEMENT_PORT_UNBOUND");
    const ref = reqStr(paymentRef, "paymentRef", { max: 256 });
    const verdict = await this.paymentPort.verify({ intent: clone(intent), paymentRef: ref });
    if (!verdict || verdict.verified !== true) fail("PAYMENT_NOT_VERIFIED");
    if (verdict.amountMinor !== intent.amountMinor || verdict.currency !== intent.currency)
      fail("AMOUNT_MISMATCH");
    const granted = await this.entitlementPort.grant({ intent: clone(intent) });
    if (!granted || !granted.entitlementId) fail("ENTITLEMENT_PORT_UNBOUND", "grant returned no entitlement");
    intent.status = "completed"; intent.paymentRef = ref;
    intent.entitlementId = granted.entitlementId; intent.updatedAt = this.now();
    this.#audit(actor, "intent.completed", intent.id);
    return clone(intent);
  }
  cancelPurchaseIntent(actor, { intentId } = {}) {
    actorOf(actor);
    const intent = this.intents.get(intentId);
    if (!intent || intent.tenantId !== actor.tenantId || intent.buyerId !== actor.accountId)
      fail("NOT_FOUND", "purchase intent");
    if (intent.status !== "pending_payment") fail("INVALID_STATE", intent.status);
    intent.status = "cancelled"; intent.updatedAt = this.now();
    this.#audit(actor, "intent.cancelled", intent.id);
    return clone(intent);
  }
}
