import { fail } from "./errors.js";

/**
 * Digital publishing only. Content kinds and categories are fixed allowlists
 * of work delivered entirely online; physical goods, shipping, in-person
 * events and on-site services have no kind/category and are rejected, not
 * re-labelled.
 */
export const CONTENT_KINDS = Object.freeze([
  "article", "video", "audio", "podcast-episode", "ebook", "course-lesson",
  "digital-download", "template", "software", "image-set", "live-session-recording",
]);

export const CREATOR_CATEGORIES = Object.freeze([
  "education", "language-learning", "programming", "design", "writing",
  "music", "video", "photography-digital", "business", "finance-education",
  "health-education", "science", "history", "religion-and-culture",
  "comedy", "news-and-commentary", "technology", "art-digital",
  "cooking-education", "career", "exam-preparation", "children-education",
]);

export const ACCESS_KINDS = Object.freeze(["free", "paid", "members"]);
export const EARNING_SOURCES = Object.freeze([
  "content-sale", "membership", "tip", "live-session", "affiliate", "bonus",
]);
export const PAYOUT_METHOD_KINDS = Object.freeze(["bank", "mobile-banking", "wallet"]);

const PHYSICAL_KEYS = Object.freeze([
  "shippingAddress", "deliveryAddress", "postalAddress", "address",
  "location", "onSite", "inPerson", "physicalDelivery", "shipping",
  "meetInPerson", "siteVisit", "travelRequired", "inventory", "stockCount",
]);

/** Raw payout destinations / secrets must never reach this module: the parent
 *  payment system tokenises them and hands us an opaque destinationRef. */
const SECRET_KEYS = Object.freeze([
  "accountNumber", "cardNumber", "iban", "routingNumber", "pin", "password",
  "otp", "secret", "privateKey",
]);

export function assertDigitalOnly(input = {}, { deliveryMode } = {}) {
  if (deliveryMode !== undefined && deliveryMode !== null
      && !["digital", "remote-digital"].includes(String(deliveryMode).toLowerCase())) {
    fail("DIGITAL_ONLY", `deliveryMode must be digital (got ${deliveryMode}); physical/on-site work is not supported`);
  }
  for (const k of PHYSICAL_KEYS) {
    if (input[k] !== undefined && input[k] !== null && input[k] !== false) {
      fail("DIGITAL_ONLY", `${k} is not supported: digital publishing only, delivered online`);
    }
  }
}

export function assertNoRawSecrets(input = {}) {
  for (const k of SECRET_KEYS) {
    if (input[k] !== undefined && input[k] !== null) {
      fail("RAW_SECRET_REJECTED", `${k} must not be sent here; the parent payment system tokenises payout destinations (destinationRef)`);
    }
  }
}

/**
 * No income guarantees. Creator copy that promises guaranteed earnings is the
 * classic recruitment trap; it is rejected at write time (English + Bangla
 * phrases), not merely discouraged in policy text.
 */
const MISLEADING_PHRASES = Object.freeze([
  "guaranteed income", "guaranteed earnings", "guarantee income",
  "earn guaranteed", "100% guaranteed profit", "risk-free income",
  "নিশ্চিত আয়", "আয়ের গ্যারান্টি", "গ্যারান্টিযুক্ত আয়",
]);

export function assertNoIncomeGuarantee(...texts) {
  for (const t of texts) {
    if (typeof t !== "string") continue;
    const lower = t.toLowerCase();
    for (const phrase of MISLEADING_PHRASES) {
      if (lower.includes(phrase)) {
        fail("MISLEADING_CLAIM", `copy must not promise guaranteed income ("${phrase}"); earnings depend on real sales`);
      }
    }
  }
}

export function validateKind(value) {
  const k = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!CONTENT_KINDS.includes(k)) {
    fail("INVALID_KIND", `kind must be a digital content kind (${CONTENT_KINDS.join(", ")}); got ${value ?? "none"}`);
  }
  return k;
}

export function validateCategory(value) {
  const c = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!CREATOR_CATEGORIES.includes(c)) {
    fail("INVALID_CATEGORY", `category must be one of (${CREATOR_CATEGORIES.join(", ")}); got ${value ?? "none"}`);
  }
  return c;
}

export function validateCategories(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 5) fail("VALIDATION", "categories must be an array of at most 5");
  return [...new Set(value.map(validateCategory))];
}
