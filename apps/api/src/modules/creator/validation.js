import { fail } from "./errors.js";

export function reqString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== "string") fail("VALIDATION", `${field} is required`);
  const s = value.trim();
  if (s.length < min || s.length > max) fail("VALIDATION", `${field} must be ${min}-${max} characters`);
  return s;
}
export function optString(value, field, { max = 500 } = {}) {
  if (value === undefined || value === null) return null;
  return reqString(value, field, { min: 1, max });
}
/** Money is always integer minor units (poisha/cents). Floats are rejected,
 *  never rounded — rounding money silently is how balances leak. */
export function minorUnits(value, field, { required = true, min = 1 } = {}) {
  if (value === undefined || value === null) {
    if (required) fail("VALIDATION", `${field} is required (integer minor units)`);
    return null;
  }
  if (!Number.isSafeInteger(value) || value < min) {
    fail("VALIDATION", `${field} must be a safe integer >= ${min} minor units`);
  }
  return value;
}
export function currency(value) {
  const c = reqString(value, "currency", { min: 3, max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) fail("VALIDATION", "currency must be an ISO 4217 code");
  return c;
}
export function httpsUrl(value, field = "url") {
  const s = reqString(value, field, { max: 2048 });
  let u;
  try { u = new URL(s); } catch { fail("VALIDATION", `${field} must be a valid URL`); }
  if (u.protocol !== "https:") fail("VALIDATION", `${field} must use https`);
  if (u.username || u.password) fail("VALIDATION", `${field} must not embed credentials`);
  return u.toString();
}
export function isoDate(value, field, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) fail("VALIDATION", `${field} is required`);
    return null;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) fail("VALIDATION", `${field} must be a valid date/time`);
  return d.toISOString();
}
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

export function pageParams({ limit = 50, offset = 0 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail("VALIDATION", "limit must be an integer 1-200");
  if (!Number.isSafeInteger(offset) || offset < 0) fail("VALIDATION", "offset must be an integer >= 0");
  return { limit, offset };
}
