// Product catalog service (steps 386-390): digital products only —
// bn+en description, server-side price with append-only history,
// rights/licence declaration, a reviewer who is never the owner,
// frozen published content with version snapshots, and file delivery
// only through host ports. Distinct from the shop core beside it
// (checkout/order/escrow), which has no rights declaration, separate
// reviewer, bn/en fields, price history or asset metadata — those
// gaps are this submodule. In-memory reference store; migrations/
// mirrors it in PostgreSQL (not yet run live). Actor, tenant, role
// and child/age claims come from the host session argument only.
// No fake discount, sales count or rating exists here: such fields
// are rejected, never stored or shown. Unbound entitlement/file
// ports mean honest 503, never a fake delivery or invented URL.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const PRODUCT_STATUSES = Object.freeze(
  ["draft", "in_review", "published", "paused", "suspended", "archived"]);
/** Digital only. There is deliberately no "physical" kind. */
export const PRODUCT_KINDS = Object.freeze([
  "file", "course_access", "service_access", "software", "template",
  "audio", "video", "document", "dataset", "licence",
]);
export const DELIVERY_TYPES = Object.freeze(["download", "access_grant", "licence_key"]);
export const RIGHTS_BASES = Object.freeze(["own_work", "licensed", "public_domain"]);
export const AUDIENCES = Object.freeze(["all_ages", "guardian_required", "adults_only"]);
const CREATORS = new Set(["seller", "institution_admin", "owner"]);
const ADMINS = new Set(["institution_admin", "owner"]);
const REVIEWERS = new Set(["product_reviewer", "institution_admin", "owner"]);
const MIME_ALLOW = new Set([
  "application/pdf", "application/zip", "application/epub+zip",
  "application/json", "text/plain", "image/png", "image/jpeg",
  "image/webp", "audio/mpeg", "audio/wav", "video/mp4", "video/webm",
  "application/octet-stream",
]);
const PHYSICAL_FIELDS = [
  "shippingAddress", "shipping", "weightGrams", "weight", "dimensions",
  "trackingNumber", "inventoryLocation", "stockLocation", "deliveryAddress",
];
const FAKE_FIELDS = [
  "compareAtMinor", "compareAt", "discountPercent", "discount",
  "salesCount", "buyerCount", "soldCount", "rating", "ratingCount",
  "reviewCount", "bestSeller",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const normTitle = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

function rejectForbiddenFields(input) {
  if (!input || typeof input !== "object") return;
  for (const f of PHYSICAL_FIELDS)
    if (input[f] !== undefined) fail("PHYSICAL_GOODS_FORBIDDEN");
  for (const f of FAKE_FIELDS)
    if (input[f] !== undefined) fail("VALIDATION");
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
function optEnum(v, allowed, fallback) {
  if (v === undefined || v === null) return fallback;
  return reqEnum(v, allowed);
}
// Opaque host reference (files/course/service module id). URLs are
// rejected: a raw link must never become the stored asset address.
function reqOpaqueRef(v) {
  const t = reqString(v, 500);
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("//") ||
      t.includes("..") || t.includes("\\") || /\s/.test(t)) fail("VALIDATION");
  return t;
}
function reqPrice(v, isFree) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) fail("VALIDATION");
  if (v === 0 && isFree !== true) fail("VALIDATION"); // free must be declared
  if (v > 0 && isFree === true) fail("VALIDATION");
  return v;
}
function reqCurrency(v) {
  if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) fail("VALIDATION");
  return v;
}
function optBool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}
function optMinAge(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (!Number.isSafeInteger(v) || v < 0 || v > 25) fail("VALIDATION");
  return v;
}

export class ProductCatalogService {
  constructor({ auditSink = null, entitlements = null, fileDelivery = null,
    now = () => Date.now(), maxAssetBytes = 512 * 1024 * 1024,
    maxAssetsPerProduct = 50, maxProductsPerOwner = 1000 } = {}) {
    for (const [k, v] of Object.entries({ maxAssetBytes, maxAssetsPerProduct, maxProductsPerOwner }))
      if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", k);
    this.auditSink = auditSink;
    this.entitlements = entitlements;
    this.fileDelivery = fileDelivery;
    this.now = now;
    this.maxAssetBytes = maxAssetBytes;
    this.maxAssetsPerProduct = maxAssetsPerProduct;
    this.maxProductsPerOwner = maxProductsPerOwner;
    this.state = {
      products: [], assets: [], prices: [], versions: [],
      reviews: [], audit: [], idempotency: [],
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
      ageYears: Number.isSafeInteger(actor.ageYears) && actor.ageYears >= 0 && actor.ageYears <= 120
        ? actor.ageYears : null,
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
  // Every mutation runs against a snapshot: any failure restores the
  // whole prior state — no partial writes, no half-published product.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return await fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, productId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, productId, actorId: a.userId,
      role: a.role, action, detail, at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  idempotent(a, operation, key, payload, fn) {
    if (key === undefined || key === null) return { value: fn(), duplicate: false };
    const k = reqString(key, 200);
    const fp = fingerprint(payload);
    const prior = this.state.idempotency.find(
      (r) => r.tenantId === a.tenantId && r.actorId === a.userId &&
             r.operation === operation && r.key === k);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { value: structuredClone(prior.result), duplicate: true };
    }
    const value = fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, operation, key: k,
      fingerprint: fp, result: structuredClone(value),
    });
    return { value, duplicate: false };
  }
  checkVersion(p, expectedVersion) {
    if (expectedVersion === undefined || expectedVersion === null) return;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== p.version)
      fail("VERSION_CONFLICT");
  }
  touch(p) {
    p.version += 1;
    p.updatedAt = new Date(this.now()).toISOString();
  }

  // ---- lookups / visibility -------------------------------------------
  productRow(a, productId) {
    const id = reqId(productId);
    const p = this.state.products.find((x) => x.tenantId === a.tenantId && x.id === id);
    if (!p) fail("NOT_FOUND");
    return p;
  }
  assetsOf(p) {
    return this.state.assets.filter(
      (x) => x.tenantId === p.tenantId && x.productId === p.id);
  }
  isManager(a, p) { return p.ownerId === a.userId || ADMINS.has(a.role); }
  canSee(a, p) {
    if (a.isOps || this.isManager(a, p)) return true;
    // Reviewers see a product only once it is submitted for review.
    if (REVIEWERS.has(a.role) && p.status === "in_review") return true;
    return p.status === "published";
  }
  visibleProduct(a, productId) {
    const p = this.productRow(a, productId);
    if (!this.canSee(a, p)) fail("NOT_FOUND");
    return p;
  }
  managerProduct(a, productId) {
    const p = this.productRow(a, productId);
    if (!this.isManager(a, p)) fail("NOT_FOUND"); // existence not leaked
    return p;
  }
  audienceOk(a, p) {
    if (p.audience === "adults_only")
      return !a.isChild && (a.ageYears === null || a.ageYears >= 18);
    if (p.audience === "guardian_required" && a.isChild && !a.guardianConsent)
      return false;
    if (p.minAge > 0 && a.ageYears !== null && a.ageYears < p.minAge)
      return false;
    return true;
  }

  // ---- views (assetRef and internal fields never leave) ---------------
  view(a, p) {
    const base = {
      id: p.id, slug: p.slug, titleBn: p.titleBn, titleEn: p.titleEn,
      descriptionBn: p.descriptionBn, descriptionEn: p.descriptionEn,
      kind: p.kind, deliveryType: p.deliveryType, category: p.category,
      coverRef: p.coverRef, status: p.status,
      priceMinor: p.priceMinor, currency: p.currency, isFree: p.isFree,
      licenceTermsBn: p.licenceTermsBn, licenceTermsEn: p.licenceTermsEn,
      audience: p.audience, minAge: p.minAge, editionNo: p.editionNo,
      assetCount: this.assetsOf(p).length,
    };
    const manager = this.isManager(a, p);
    const reviewer = REVIEWERS.has(a.role) && p.status === "in_review";
    if (manager || reviewer) {
      return {
        ...base, ownerId: p.ownerId, rightsBasis: p.rightsBasis,
        rightsStatement: p.rightsStatement, licenceRef: p.licenceRef,
        version: p.version, supersedesId: p.supersedesId,
        assets: this.assetsOf(p).map((x) => ({
          id: x.id, fileName: x.fileName, mimeType: x.mimeType,
          sizeBytes: x.sizeBytes, checksumSha256: x.checksumSha256,
          assetRefPresent: true,
        })),
      };
    }
    if (a.isOps) return { ...base, ownerId: p.ownerId, rightsBasis: p.rightsBasis, version: p.version };
    return base;
  }

  // ---- create / update --------------------------------------------------
  validateProductFields(input, { partial = false } = {}) {
    rejectForbiddenFields(input);
    const out = {};
    const put = (field, value) => { if (value !== undefined) out[field] = value; };
    if (!partial || input.titleBn !== undefined) put("titleBn", reqString(input.titleBn, 200));
    if (!partial || input.titleEn !== undefined) put("titleEn", reqString(input.titleEn, 200));
    if (input.descriptionBn !== undefined) out.descriptionBn = optString(input.descriptionBn, 5000);
    if (input.descriptionEn !== undefined) out.descriptionEn = optString(input.descriptionEn, 5000);
    if (input.category !== undefined) out.category = optString(input.category, 120);
    if (input.coverRef !== undefined)
      out.coverRef = input.coverRef === null ? null : reqOpaqueRef(input.coverRef);
    if (input.licenceTermsBn !== undefined) out.licenceTermsBn = optString(input.licenceTermsBn, 2000);
    if (input.licenceTermsEn !== undefined) out.licenceTermsEn = optString(input.licenceTermsEn, 2000);
    if (input.rightsBasis !== undefined)
      out.rightsBasis = input.rightsBasis === null ? null : reqEnum(input.rightsBasis, RIGHTS_BASES);
    if (input.rightsStatement !== undefined) out.rightsStatement = optString(input.rightsStatement, 2000);
    if (input.licenceRef !== undefined)
      out.licenceRef = input.licenceRef === null ? null : reqOpaqueRef(input.licenceRef);
    if (input.audience !== undefined)
      out.audience = input.audience === null ? null : reqEnum(input.audience, AUDIENCES);
    if (input.minAge !== undefined) out.minAge = optMinAge(input.minAge, 0);
    return out;
  }
  assertSlugFree(a, slug, exceptId = null) {
    const clash = this.state.products.some((p) =>
      p.tenantId === a.tenantId && p.slug === slug &&
      p.status !== "archived" && p.id !== exceptId);
    if (clash) fail("DUPLICATE_SLUG");
  }
  assertTitleFree(a, ownerId, titleBn, titleEn, exceptId = null) {
    const self = exceptId
      ? this.state.products.find((x) => x.id === exceptId) : null;
    const clash = this.state.products.some((p) =>
      p.tenantId === a.tenantId && p.ownerId === ownerId &&
      p.status !== "archived" && p.id !== exceptId &&
      // Editions of the same product line share the title by design.
      !(self && (p.id === self.supersedesId || p.supersedesId === self.id)) &&
      (normTitle(p.titleBn) === normTitle(titleBn) ||
       normTitle(p.titleEn) === normTitle(titleEn)));
    if (clash) fail("DUPLICATE_TITLE");
  }

  createProduct(actor, input = {}) {
    const a = this.actor(actor);
    if (!CREATORS.has(a.role)) fail("FORBIDDEN");
    return this.mutate(a, () => {
      rejectForbiddenFields(input);
      const fields = this.validateProductFields(input);
      if (typeof input.slug !== "string" || !SLUG_RE.test(input.slug)) fail("VALIDATION");
      const kind = reqEnum(input.kind, PRODUCT_KINDS);
      const deliveryType = optEnum(input.deliveryType, DELIVERY_TYPES,
        kind === "licence" ? "licence_key"
        : (kind === "course_access" || kind === "service_access") ? "access_grant"
        : "download");
      const isFree = optBool(input.isFree, false);
      const priceMinor = reqPrice(input.priceMinor ?? 0, isFree);
      const currency = reqCurrency(input.currency ?? "BDT");
      const payload = { ...fields, slug: input.slug, kind, deliveryType, priceMinor, currency, isFree };
      const { value, duplicate } = this.idempotent(a, "create", input.idempotencyKey, payload, () => {
        this.assertSlugFree(a, input.slug);
        this.assertTitleFree(a, a.userId, fields.titleBn, fields.titleEn);
        const mine = this.state.products.filter((p) =>
          p.tenantId === a.tenantId && p.ownerId === a.userId && p.status !== "archived").length;
        if (mine >= this.maxProductsPerOwner) fail("LIMIT_EXCEEDED");
        const at = new Date(this.now()).toISOString();
        const p = {
          id: randomUUID(), tenantId: a.tenantId, ownerId: a.userId,
          slug: input.slug, kind, deliveryType, priceMinor, currency, isFree,
          descriptionBn: null, descriptionEn: null, category: null, coverRef: null,
          licenceTermsBn: null, licenceTermsEn: null, rightsBasis: null,
          rightsStatement: null, licenceRef: null, audience: null, minAge: 0,
          ...fields,
          status: "draft", editionNo: 1, supersedesId: null,
          archiveReason: null, suspendReason: null, version: 1,
          createdAt: at, updatedAt: at,
        };
        this.state.products.push(p);
        this.state.prices.push({
          id: randomUUID(), tenantId: a.tenantId, productId: p.id,
          priceMinor, currency, isFree, setBy: a.userId, at,
        });
        this.audit(a, p.id, "product.created", { kind });
        return this.view(a, p);
      });
      return { ...value, duplicate };
    });
  }

  updateProduct(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.managerProduct(a, productId);
      if (p.status !== "draft") fail("PRODUCT_LOCKED");
      this.checkVersion(p, input.expectedVersion);
      const fields = this.validateProductFields(input, { partial: true });
      const titleBn = fields.titleBn ?? p.titleBn;
      const titleEn = fields.titleEn ?? p.titleEn;
      this.assertTitleFree(a, p.ownerId, titleBn, titleEn, p.id);
      Object.assign(p, fields);
      this.touch(p);
      this.audit(a, p.id, "product.updated", { fields: Object.keys(fields) });
      return this.view(a, p);
    });
  }

  // ---- assets -----------------------------------------------------------
  addAsset(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectForbiddenFields(input);
      const p = this.managerProduct(a, productId);
      if (p.status !== "draft") fail("PRODUCT_LOCKED");
      if (this.assetsOf(p).length >= this.maxAssetsPerProduct) fail("LIMIT_EXCEEDED");
      const assetRef = reqOpaqueRef(input.assetRef);
      // Copying another product's asset (own or someone else's) is
      // rejected tenant-wide: one asset belongs to one product.
      const clash = this.state.assets.some((x) =>
        x.tenantId === a.tenantId && x.assetRef === assetRef);
      if (clash) fail("DUPLICATE_ASSET");
      let fileName = null, mimeType = null, sizeBytes = null, checksumSha256 = null;
      if (p.deliveryType === "download") {
        fileName = reqString(input.fileName, 255);
        if (/[/\\]/.test(fileName)) fail("VALIDATION");
        mimeType = reqEnum(input.mimeType, [...MIME_ALLOW]);
        if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1) fail("VALIDATION");
        if (input.sizeBytes > this.maxAssetBytes) fail("ASSET_TOO_LARGE");
        sizeBytes = input.sizeBytes;
        if (typeof input.checksumSha256 !== "string" ||
            !SHA256_RE.test(input.checksumSha256)) fail("VALIDATION");
        checksumSha256 = input.checksumSha256;
      } else {
        if (input.fileName !== undefined) fileName = optString(input.fileName, 255);
        if (input.sizeBytes !== undefined && input.sizeBytes !== null) {
          if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 0) fail("VALIDATION");
          if (input.sizeBytes > this.maxAssetBytes) fail("ASSET_TOO_LARGE");
          sizeBytes = input.sizeBytes;
        }
      }
      const asset = {
        id: randomUUID(), tenantId: a.tenantId, productId: p.id, assetRef,
        fileName, mimeType, sizeBytes, checksumSha256,
        at: new Date(this.now()).toISOString(),
      };
      this.state.assets.push(asset);
      this.touch(p);
      this.audit(a, p.id, "product.asset_added", { assetId: asset.id, sizeBytes });
      return {
        id: asset.id, productId: p.id, fileName, mimeType, sizeBytes,
        checksumSha256, assetRefPresent: true,
      };
    });
  }

  removeAsset(actor, productId, assetId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.managerProduct(a, productId);
      if (p.status !== "draft") fail("PRODUCT_LOCKED");
      const id = reqId(assetId);
      const idx = this.state.assets.findIndex((x) =>
        x.tenantId === a.tenantId && x.productId === p.id && x.id === id);
      if (idx < 0) fail("NOT_FOUND");
      this.state.assets.splice(idx, 1);
      this.touch(p);
      this.audit(a, p.id, "product.asset_removed", { assetId: id });
      return { removed: true, assetCount: this.assetsOf(p).length };
    });
  }

  // ---- publish gate / review ---------------------------------------------
  publishGate(p) {
    const missing = [];
    if (!p.descriptionBn) missing.push("descriptionBn");
    if (!p.descriptionEn) missing.push("descriptionEn");
    if (this.assetsOf(p).length < 1) missing.push("asset");
    if (!p.rightsBasis) missing.push("rightsBasis");
    if (!p.rightsStatement) missing.push("rightsStatement");
    if (p.rightsBasis === "licensed" && !p.licenceRef) missing.push("licenceRef");
    if (!p.licenceTermsBn) missing.push("licenceTermsBn");
    if (!p.licenceTermsEn) missing.push("licenceTermsEn");
    if (!p.audience) missing.push("audience");
    if (missing.length) fail("PUBLISH_GATE_FAILED", { missing });
  }

  submitForReview(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.managerProduct(a, productId);
      if (p.status !== "draft" && p.status !== "suspended")
        fail("INVALID_TRANSITION");
      this.checkVersion(p, input.expectedVersion);
      this.publishGate(p);
      p.status = "in_review";
      p.suspendReason = null;
      this.touch(p);
      this.audit(a, p.id, "product.submitted", {});
      return this.view(a, p);
    });
  }

  withdrawReview(actor, productId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.managerProduct(a, productId);
      if (p.status !== "in_review") fail("INVALID_TRANSITION");
      p.status = "draft";
      this.touch(p);
      this.audit(a, p.id, "product.review_withdrawn", {});
      return this.view(a, p);
    });
  }

  reviewProduct(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.productRow(a, productId);
      if (!REVIEWERS.has(a.role)) fail("FORBIDDEN");
      if (p.ownerId === a.userId) fail("SELF_REVIEW_FORBIDDEN");
      if (p.status !== "in_review") fail("INVALID_TRANSITION");
      this.checkVersion(p, input.expectedVersion);
      const decision = reqEnum(input.decision, ["approve", "reject"]);
      const reason = optString(input.reason, 1000);
      if (decision === "reject" && !reason) fail("REASON_REQUIRED");
      if (decision === "approve") this.publishGate(p); // re-checked at approve
      const at = new Date(this.now()).toISOString();
      this.state.reviews.push({
        id: randomUUID(), tenantId: a.tenantId, productId: p.id,
        reviewerId: a.userId, decision, reason, at,
      });
      if (decision === "approve") {
        p.status = "published";
        this.state.versions.push({
          id: randomUUID(), tenantId: a.tenantId, productId: p.id,
          editionNo: p.editionNo, titleBn: p.titleBn, titleEn: p.titleEn,
          priceMinor: p.priceMinor, currency: p.currency, isFree: p.isFree,
          rightsBasis: p.rightsBasis, audience: p.audience,
          assetCount: this.assetsOf(p).length,
          licenceTermsHash: fingerprint([p.licenceTermsBn, p.licenceTermsEn]),
          publishedBy: a.userId, at,
        });
      } else {
        p.status = "draft";
      }
      this.touch(p);
      this.audit(a, p.id, `product.review_${decision}`, { reason });
      return this.view(a, p);
    });
  }

  // ---- price (server-side, history append-only) ---------------------------
  setPrice(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectForbiddenFields(input);
      const p = this.managerProduct(a, productId);
      if (["in_review", "suspended", "archived"].includes(p.status))
        fail("PRODUCT_LOCKED");
      this.checkVersion(p, input.expectedVersion);
      const isFree = optBool(input.isFree, false);
      const priceMinor = reqPrice(input.priceMinor, isFree);
      const currency = reqCurrency(input.currency ?? p.currency);
      p.priceMinor = priceMinor;
      p.currency = currency;
      p.isFree = isFree;
      this.state.prices.push({
        id: randomUUID(), tenantId: a.tenantId, productId: p.id,
        priceMinor, currency, isFree, setBy: a.userId,
        at: new Date(this.now()).toISOString(),
      });
      this.touch(p);
      this.audit(a, p.id, "product.price_set", { priceMinor, currency, isFree });
      return this.view(a, p);
    });
  }

  // Quote always returns the stored server price. Any price the
  // caller sends is not even a parameter here.
  quote(actor, productId) {
    const a = this.actor(actor);
    const p = this.visibleProduct(a, productId);
    if (p.status !== "published") {
      if (this.isManager(a, p) || REVIEWERS.has(a.role) || a.isOps)
        fail("NOT_AVAILABLE");
      fail("NOT_FOUND");
    }
    if (!this.audienceOk(a, p)) fail("AUDIENCE_NOT_SUITABLE");
    return {
      productId: p.id, slug: p.slug, priceMinor: p.priceMinor,
      currency: p.currency, isFree: p.isFree, editionNo: p.editionNo,
    };
  }

  // ---- lifecycle ----------------------------------------------------------
  pauseProduct(actor, productId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.managerProduct(a, productId);
      if (p.status !== "published") fail("INVALID_TRANSITION");
      p.status = "paused";
      this.touch(p);
      this.audit(a, p.id, "product.paused", {});
      return this.view(a, p);
    });
  }
  resumeProduct(actor, productId) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.managerProduct(a, productId);
      if (p.status !== "paused") fail("INVALID_TRANSITION");
      this.publishGate(p);
      p.status = "published";
      this.touch(p);
      this.audit(a, p.id, "product.resumed", {});
      return this.view(a, p);
    });
  }
  archiveProduct(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const p = this.managerProduct(a, productId);
      if (p.status === "archived") fail("INVALID_TRANSITION");
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      p.status = "archived";
      p.archiveReason = reason;
      this.touch(p);
      this.audit(a, p.id, "product.archived", { reason });
      return this.view(a, p);
    });
  }
  suspendProduct(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (!a.isOps) fail("FORBIDDEN");
      const p = this.productRow(a, productId);
      if (!["published", "paused", "in_review"].includes(p.status))
        fail("INVALID_TRANSITION");
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      p.status = "suspended";
      p.suspendReason = reason;
      this.touch(p);
      this.audit(a, p.id, "product.suspended", { reason });
      return this.view(a, p);
    });
  }
  createEdition(actor, productId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      const src = this.managerProduct(a, productId);
      if (!["published", "paused"].includes(src.status)) fail("INVALID_TRANSITION");
      if (typeof input.slug !== "string" || !SLUG_RE.test(input.slug)) fail("VALIDATION");
      this.assertSlugFree(a, input.slug);
      const at = new Date(this.now()).toISOString();
      // New edition starts as a fresh draft without assets: the seller
      // attaches the new edition's own assets and it is reviewed again.
      // Title is copied, so the duplicate-title guard exempts editions
      // of the same product line via supersedesId chain check below.
      const p = {
        ...structuredClone(src),
        id: randomUUID(), slug: input.slug, status: "draft",
        editionNo: src.editionNo + 1, supersedesId: src.id,
        archiveReason: null, suspendReason: null, version: 1,
        createdAt: at, updatedAt: at,
      };
      this.state.products.push(p);
      this.state.prices.push({
        id: randomUUID(), tenantId: a.tenantId, productId: p.id,
        priceMinor: p.priceMinor, currency: p.currency, isFree: p.isFree,
        setBy: a.userId, at,
      });
      this.audit(a, p.id, "product.edition_created", { supersedesId: src.id });
      return this.view(a, p);
    });
  }

  // ---- reads ----------------------------------------------------------------
  getProduct(actor, productId) {
    const a = this.actor(actor);
    const p = this.visibleProduct(a, productId);
    if (p.status === "published" && !this.isManager(a, p) &&
        !REVIEWERS.has(a.role) && !a.isOps && !this.audienceOk(a, p))
      fail("AUDIENCE_NOT_SUITABLE");
    return this.view(a, p);
  }
  getBySlug(actor, slug) {
    const a = this.actor(actor);
    if (typeof slug !== "string" || !SLUG_RE.test(slug)) fail("NOT_FOUND");
    const p = this.state.products.find((x) =>
      x.tenantId === a.tenantId && x.slug === slug && x.status !== "archived");
    if (!p || !this.canSee(a, p)) fail("NOT_FOUND");
    if (p.status === "published" && !this.isManager(a, p) &&
        !REVIEWERS.has(a.role) && !a.isOps && !this.audienceOk(a, p))
      fail("AUDIENCE_NOT_SUITABLE");
    return this.view(a, p);
  }
  listProducts(actor, query = {}) {
    const a = this.actor(actor);
    const mine = query.mine === true || query.mine === "true";
    return this.state.products
      .filter((p) => p.tenantId === a.tenantId)
      .filter((p) => mine ? this.isManager(a, p) : this.canSee(a, p))
      .filter((p) => !query.status || p.status === query.status)
      .filter((p) => !query.kind || p.kind === query.kind)
      .filter((p) => !query.category || p.category === query.category)
      // Buyers never see audience-unsuitable published products listed.
      .filter((p) => p.status !== "published" || this.isManager(a, p) ||
        REVIEWERS.has(a.role) || a.isOps || this.audienceOk(a, p))
      .map((p) => this.view(a, p));
  }
  listReviews(actor, productId) {
    const a = this.actor(actor);
    const p = this.productRow(a, productId);
    if (!this.isManager(a, p) && !REVIEWERS.has(a.role) && !a.isOps)
      fail("NOT_FOUND");
    return structuredClone(this.state.reviews.filter((r) =>
      r.tenantId === a.tenantId && r.productId === p.id));
  }
  listVersions(actor, productId) {
    const a = this.actor(actor);
    const p = this.productRow(a, productId);
    if (!this.isManager(a, p) && !REVIEWERS.has(a.role) && !a.isOps)
      fail("NOT_FOUND");
    return structuredClone(this.state.versions.filter((v) =>
      v.tenantId === a.tenantId && v.productId === p.id));
  }
  listPrices(actor, productId) {
    const a = this.actor(actor);
    const p = this.productRow(a, productId);
    if (!this.isManager(a, p) && !REVIEWERS.has(a.role) && !a.isOps)
      fail("NOT_FOUND");
    return structuredClone(this.state.prices.filter((v) =>
      v.tenantId === a.tenantId && v.productId === p.id));
  }
  listAudit(actor, productId) {
    const a = this.actor(actor);
    const p = this.productRow(a, productId);
    if (!this.isManager(a, p) && !a.isOps) fail("NOT_FOUND");
    return structuredClone(this.state.audit.filter((v) =>
      v.tenantId === a.tenantId && v.productId === p.id));
  }

  // ---- delivery (host ports only) -------------------------------------------
  async requestAssetDelivery(actor, productId, assetId) {
    const a = this.actor(actor);
    return this.mutateAsync(a, async () => {
      const p = this.productRow(a, productId);
      const id = reqId(assetId);
      const asset = this.state.assets.find((x) =>
        x.tenantId === a.tenantId && x.productId === p.id && x.id === id);
      if (!asset) fail("NOT_FOUND");
      const preview = this.isManager(a, p) ||
        (REVIEWERS.has(a.role) && p.status === "in_review");
      if (!preview) {
        // Buyers: only ever-published products, audience-checked, and
        // only with a host-confirmed entitlement. Draft/in-review/
        // suspended products are indistinguishable from missing.
        if (!["published", "paused", "archived"].includes(p.status))
          fail("NOT_FOUND");
        if (!this.audienceOk(a, p)) fail("AUDIENCE_NOT_SUITABLE");
        if (!this.entitlements ||
            typeof this.entitlements.hasAccess !== "function")
          fail("ENTITLEMENT_UNAVAILABLE");
        let entitled = false;
        try {
          entitled = await this.entitlements.hasAccess({
            tenantId: a.tenantId, userId: a.userId, productId: p.id,
          }) === true;
        } catch { fail("ENTITLEMENT_UNAVAILABLE"); }
        if (!entitled) fail("NO_ACCESS");
      }
      if (!this.fileDelivery ||
          typeof this.fileDelivery.deliver !== "function")
        fail("FILE_DELIVERY_BLOCKED");
      let delivered;
      try {
        delivered = await this.fileDelivery.deliver({
          tenantId: a.tenantId, userId: a.userId, productId: p.id,
          assetId: asset.id, assetRef: asset.assetRef,
        });
      } catch { fail("FILE_DELIVERY_BLOCKED"); }
      if (!delivered || typeof delivered.url !== "string" ||
          !delivered.url.startsWith("https://"))
        fail("FILE_DELIVERY_BLOCKED");
      this.audit(a, p.id, "product.asset_delivered", { assetId: asset.id });
      return { url: delivered.url, fileName: asset.fileName };
    });
  }
}
