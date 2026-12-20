import { fail } from "./errors.js";

/**
 * Digital services only. The category list is a fixed allowlist of work that
 * is delivered entirely online; anything physical (real estate, delivery,
 * on-site labour, physical goods, in-person events, …) has no category and
 * is rejected, not re-labelled. Delivery mode is likewise fixed to digital:
 * a gig/proposal/deliverable that asks for shipping, an address, on-site or
 * in-person work fails with DIGITAL_ONLY.
 */
export const GIG_CATEGORIES = Object.freeze([
  "software-development", "web-design", "mobile-app-development",
  "graphic-design", "logo-and-branding", "ui-ux-design",
  "writing-and-translation", "copywriting", "digital-marketing",
  "seo-and-content-strategy", "social-media-management",
  "video-and-animation", "audio-and-music", "voice-over-remote",
  "data-and-ai", "data-entry-and-research", "cybersecurity-remote",
  "ecommerce-setup", "online-tutoring", "course-creation",
  "business-consulting-remote", "virtual-assistance",
  "accounting-and-finance-remote", "legal-documents-remote",
]);

const PHYSICAL_KEYS = Object.freeze([
  "shippingAddress", "deliveryAddress", "postalAddress", "address",
  "location", "onSite", "inPerson", "physicalDelivery", "shipping",
  "meetInPerson", "siteVisit", "travelRequired",
]);

export function assertDigitalOnly(input = {}, { deliveryMode } = {}) {
  if (deliveryMode !== undefined && deliveryMode !== null
      && !["digital", "remote-digital"].includes(String(deliveryMode).toLowerCase())) {
    fail("DIGITAL_ONLY", `deliveryMode must be digital (got ${deliveryMode}); physical/on-site work is not supported`);
  }
  for (const k of PHYSICAL_KEYS) {
    if (input[k] !== undefined && input[k] !== null && input[k] !== false) {
      fail("DIGITAL_ONLY", `${k} is not supported: digital services only, delivered online`);
    }
  }
}

export function validateCategory(value) {
  const c = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!GIG_CATEGORIES.includes(c)) {
    fail("INVALID_CATEGORY", `category must be a digital-service category (${GIG_CATEGORIES.join(", ")}); got ${value ?? "none"}`);
  }
  return c;
}

/** Skills/languages: normalised, de-duplicated, bounded slug/code lists. */
export function slugList(value, field, { max = 15, pattern = /^[a-z0-9][a-z0-9+#.-]{0,39}$/ } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail("VALIDATION", `${field} must be an array`);
  if (value.length > max) fail("VALIDATION", `${field} allows at most ${max} entries`);
  const out = [];
  for (const raw of value) {
    const s = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\s+/g, "-") : "";
    if (!pattern.test(s)) fail("VALIDATION", `${field} entry is invalid: ${raw}`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}
export const languageList = (value) =>
  slugList(value, "languages", { max: 10, pattern: /^[a-z]{2,3}(-[a-z]{2})?$/ });
