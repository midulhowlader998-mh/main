import { fail } from "./errors.js";

/**
 * Fixed catalogs. Provenance is the core honesty rule of this module:
 * everything an owner writes is `self_reported`; `platform_verified` and
 * `institution_confirmed` can only be stamped by a non-owner verifier with
 * an evidence reference — an owner can never mark their own claim verified.
 */
export const PROVENANCE = Object.freeze(["self_reported", "platform_verified", "institution_confirmed"]);
export const VERIFIED_PROVENANCE = Object.freeze(["platform_verified", "institution_confirmed"]);

export const CV_ENTRY_TYPES = Object.freeze([
  "experience", "education", "certification", "award",
  "publication", "language", "volunteering", "course",
]);
export const SKILL_LEVELS = Object.freeze(["beginner", "intermediate", "advanced", "expert"]);
export const VISIBILITY = Object.freeze(["public", "private"]);
export const SITE_THEMES = Object.freeze(["minimal", "classic", "modern", "academic", "creative"]);
export const SITE_SECTIONS = Object.freeze(["about", "projects", "cv", "skills", "contact"]);
export const LINK_KINDS = Object.freeze([
  "website", "github", "gitlab", "linkedin", "behance", "dribbble",
  "youtube", "blog", "other",
]);
export const REPORT_REASONS = Object.freeze([
  "false_claim", "impersonation", "copyright", "spam", "harassment", "other",
]);

export const RESERVED_SLUGS = Object.freeze([
  "admin", "api", "www", "app", "login", "signup", "register", "settings",
  "dashboard", "portfolio", "portfolios", "cv", "site", "sites", "help",
  "support", "about", "terms", "privacy", "ops", "super-admin", "root",
  "null", "undefined", "me", "profile", "search", "explore",
]);

export function validateSlug(value, field = "slug") {
  const s = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(s) || s.includes("--")) {
    fail("VALIDATION", `${field} must be 3-50 chars of a-z, 0-9 and single hyphens, not starting/ending with a hyphen`);
  }
  if (RESERVED_SLUGS.includes(s)) fail("RESERVED_SLUG", `${field} '${s}' is reserved`);
  return s;
}
/** Derive a slug candidate from a title; uniqueness is the service's job. */
export function slugify(title) {
  const s = String(title ?? "").toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
  return s.length >= 3 ? s : null;
}
export function assertNotSelfVerified(input = {}) {
  if (input.provenance !== undefined && input.provenance !== null
      && input.provenance !== "self_reported") {
    fail("PROVENANCE_FORBIDDEN",
      "owners cannot set verified provenance; verification requires a non-owner verifier with evidence");
  }
  for (const k of ["verifiedBy", "verifiedAt", "evidenceRef", "verificationStatus"]) {
    if (input[k] !== undefined && input[k] !== null) {
      fail("PROVENANCE_FORBIDDEN", `${k} cannot be set by the owner`);
    }
  }
}
