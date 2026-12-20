import { fail } from "./errors.js";

export const CEFR_LEVELS = Object.freeze(["A1", "A2", "B1", "B2", "C1", "C2"]);
export const CARD_SKILLS = Object.freeze(["vocabulary", "grammar", "phrase"]);
export const CONTENT_STATUSES = Object.freeze(["draft", "published", "archived"]);

export function requireId(value, field) {
  if (typeof value !== "string" || !value.trim() || value.length > 200) {
    fail("VALIDATION", `${field} is required`, { field, statusCode: 400 });
  }
  return value;
}

export function requireText(value, field, { min = 1, max = 500 } = {}) {
  if (typeof value !== "string" || value.trim().length < min || value.trim().length > max) {
    fail("VALIDATION", `${field} must be ${min}-${max} characters`, { field, statusCode: 400 });
  }
  return value.trim();
}

export function optionalText(value, field, { max = 1000 } = {}) {
  if (value === undefined || value === null || value === "") return null;
  return requireText(value, field, { max });
}

/** BCP-47-ish language tag: "en", "bn", "en-GB", "zh-Hans", "pt-BR". */
const LANGUAGE_CODE = /^[a-z]{2,3}(-[A-Za-z]{2,4}){0,2}$/;
export function requireLanguageCode(value, field = "languageCode") {
  if (typeof value !== "string" || !LANGUAGE_CODE.test(value)) {
    fail("VALIDATION", `${field} must be a language tag like "en" or "en-GB"`, { field, statusCode: 400 });
  }
  // Normalise: primary subtag lower-case, region upper-case, script title-case.
  const [primary, ...rest] = value.split("-");
  const norm = rest.map((s) => (s.length === 2 ? s.toUpperCase()
    : s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()));
  return [primary.toLowerCase(), ...norm].join("-");
}

export function requireCefr(value, field = "cefr") {
  if (!CEFR_LEVELS.includes(value)) {
    fail("VALIDATION", `${field} must be one of ${CEFR_LEVELS.join(", ")}`, { field, statusCode: 400 });
  }
  return value;
}

/** Learner-local calendar date, YYYY-MM-DD. Returns the same string. */
export function requireDate(value, field = "today") {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    fail("VALIDATION", `${field} must be YYYY-MM-DD`, { field, statusCode: 400 });
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    fail("VALIDATION", `${field} is not a real calendar date`, { field, statusCode: 400 });
  }
  return value;
}

export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). */
export function diffDays(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function requireIntInRange(value, field, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail("VALIDATION", `${field} must be an integer ${min}-${max}`, { field, statusCode: 400 });
  }
  return value;
}
