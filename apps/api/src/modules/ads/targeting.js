import { fail } from "./errors.js";

/**
 * Targeting is deliberately narrow: category, language and age-band only.
 * Any other key is rejected — sensitive attributes (gender, race/ethnicity,
 * religion, health, disability, political views, sexual orientation, income,
 * precise location, ...) can never enter the system, and neither can an
 * unreviewed new dimension under a different name.
 */
export const AGE_BANDS = Object.freeze(["18-24", "25-34", "35-44", "45-54", "55-60"]);

/** Digital-only ad categories. No physical goods, real estate, dating,
 *  gambling, restaurants/hotels or other non-digital fulfilment. */
export const AD_CATEGORIES = Object.freeze([
  "education", "software", "online-course", "ebook", "digital-service",
  "saas", "online-event", "podcast", "newsletter", "app", "game",
  "finance-education", "career", "language-learning", "design", "music-streaming",
]);

export const TARGETING_KEYS = Object.freeze(["categories", "languages", "ageBands"]);

export const FORBIDDEN_TARGETING_KEYS = Object.freeze([
  "gender", "sex", "race", "ethnicity", "religion", "health", "disability",
  "politicalViews", "politics", "sexualOrientation", "income", "wealth",
  "preciseLocation", "location", "gps", "deviceId", "fingerprint",
  "maritalStatus", "pregnancy", "unionMembership", "nationalOrigin",
]);

const LANGUAGE_RE = /^[a-z]{2,3}(-[a-z]{2})?$/;

function stringList(value, field, max) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) fail("INVALID_TARGETING", `${field} must be an array of at most ${max}`);
  const out = [];
  for (const v of value) {
    if (typeof v !== "string" || !v.trim()) fail("INVALID_TARGETING", `${field} entries must be non-empty strings`);
    const s = v.trim().toLowerCase();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** Validate + normalise targeting. Empty list = no restriction on that axis. */
export function validateTargeting(input = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    fail("INVALID_TARGETING", "targeting must be an object");
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_TARGETING_KEYS.includes(key)) {
      fail("SENSITIVE_TARGETING_FORBIDDEN", `targeting by ${key} is forbidden`);
    }
    if (!TARGETING_KEYS.includes(key)) {
      fail("INVALID_TARGETING", `unknown targeting key: ${key} (allowed: ${TARGETING_KEYS.join(", ")})`);
    }
  }
  const categories = stringList(input.categories, "categories", 20);
  for (const c of categories) {
    if (!AD_CATEGORIES.includes(c)) fail("INVALID_TARGETING", `unknown or non-digital category: ${c}`);
  }
  const languages = stringList(input.languages, "languages", 20);
  for (const l of languages) {
    if (!LANGUAGE_RE.test(l)) fail("INVALID_TARGETING", `invalid language code: ${l}`);
  }
  const ageBands = stringList(input.ageBands, "ageBands", AGE_BANDS.length);
  for (const a of ageBands) {
    if (!AGE_BANDS.includes(a)) fail("INVALID_TARGETING", `invalid age band: ${a} (allowed: ${AGE_BANDS.join(", ")})`);
  }
  return { categories, languages, ageBands };
}

/** Validate a serving/event context the same narrow way. */
export function validateContext(input = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    fail("INVALID_CONTEXT", "context must be an object");
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_TARGETING_KEYS.includes(key)) {
      fail("SENSITIVE_TARGETING_FORBIDDEN", `context attribute ${key} is forbidden`);
    }
    if (!["category", "language", "ageBand"].includes(key)) {
      fail("INVALID_CONTEXT", `unknown context key: ${key}`);
    }
  }
  const ctx = {
    category: input.category?.trim?.().toLowerCase() ?? null,
    language: input.language?.trim?.().toLowerCase() ?? null,
    ageBand: input.ageBand?.trim?.() ?? null,
  };
  if (ctx.category !== null && !AD_CATEGORIES.includes(ctx.category)) fail("INVALID_CONTEXT", `unknown category: ${ctx.category}`);
  if (ctx.language !== null && !LANGUAGE_RE.test(ctx.language)) fail("INVALID_CONTEXT", `invalid language code: ${ctx.language}`);
  if (ctx.ageBand !== null && !AGE_BANDS.includes(ctx.ageBand)) fail("INVALID_CONTEXT", `invalid age band: ${ctx.ageBand}`);
  return ctx;
}

/**
 * A restricted axis only matches when the context actually supplies a value
 * inside the restriction. Unknown context never counts as a match — an ad
 * targeted at 25-34 is not shown to a viewer of unknown age band.
 */
export function targetingMatches(targeting, context) {
  if (targeting.categories.length && !targeting.categories.includes(context.category)) return false;
  if (targeting.languages.length && !targeting.languages.includes(context.language)) return false;
  if (targeting.ageBands.length && !targeting.ageBands.includes(context.ageBand)) return false;
  return true;
}
