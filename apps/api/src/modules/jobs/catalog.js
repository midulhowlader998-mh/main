import { fail } from "./errors.js";

/**
 * Remote jobs only. The category list is a fixed allowlist of roles that can
 * be done entirely online; on-site trades, delivery, physical services and
 * in-person roles have no category and are rejected, not re-labelled.
 * Work mode is likewise fixed to `remote`: hybrid/on-site postings and
 * office-address / relocation / in-person fields fail with REMOTE_ONLY.
 * What a remote job may legitimately constrain is kept: eligible countries
 * (work-authorisation), timezone overlap, languages and skills.
 */
export const JOB_CATEGORIES = Object.freeze([
  "software-development", "web-development", "mobile-app-development",
  "devops-and-cloud", "qa-and-testing", "data-and-ai",
  "cybersecurity-remote", "product-management", "ui-ux-design",
  "graphic-design", "video-and-animation", "writing-and-translation",
  "copywriting", "digital-marketing", "seo-and-content-strategy",
  "social-media-management", "customer-support-remote", "sales-remote",
  "operations-remote", "virtual-assistance", "accounting-and-finance-remote",
  "human-resources-remote", "online-tutoring", "course-creation",
  "ecommerce-remote", "legal-documents-remote",
]);
export const EMPLOYMENT_TYPES = Object.freeze([
  "full-time", "part-time", "contract", "internship", "temporary",
]);
export const EXPERIENCE_LEVELS = Object.freeze([
  "entry", "junior", "mid", "senior", "lead", "executive",
]);
export const SALARY_PERIODS = Object.freeze(["hourly", "monthly", "yearly"]);

const ON_SITE_KEYS = Object.freeze([
  "officeAddress", "workAddress", "postalAddress", "address", "location",
  "onSite", "inPerson", "hybrid", "relocationRequired", "travelRequired",
  "siteVisit", "meetInPerson", "physicalPresence",
]);

export function assertRemoteOnly(input = {}, { workMode } = {}) {
  if (workMode !== undefined && workMode !== null
      && !["remote", "fully-remote", "work-from-home"].includes(String(workMode).toLowerCase())) {
    fail("REMOTE_ONLY", `workMode must be remote (got ${workMode}); hybrid/on-site jobs are not supported`);
  }
  for (const k of ON_SITE_KEYS) {
    if (input[k] !== undefined && input[k] !== null && input[k] !== false) {
      fail("REMOTE_ONLY", `${k} is not supported: remote jobs only`);
    }
  }
}

export function validateCategory(value) {
  const c = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!JOB_CATEGORIES.includes(c)) {
    fail("INVALID_CATEGORY", `category must be a remote-job category (${JOB_CATEGORIES.join(", ")}); got ${value ?? "none"}`);
  }
  return c;
}
export function validateEnum(value, allowed, field, code = "VALIDATION") {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!allowed.includes(v)) fail(code, `${field} must be one of ${allowed.join(", ")}; got ${value ?? "none"}`);
  return v;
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

/** ISO 3166-1 alpha-2 codes an applicant must be authorised to work from.
 *  Empty list = worldwide. */
export function countryList(value, field = "eligibleCountries") {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail("VALIDATION", `${field} must be an array`);
  if (value.length > 50) fail("VALIDATION", `${field} allows at most 50 entries`);
  const out = [];
  for (const raw of value) {
    const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
    if (!/^[A-Z]{2}$/.test(s)) fail("VALIDATION", `${field} entry must be an ISO country code: ${raw}`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}
