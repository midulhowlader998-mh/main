import { fail } from "./errors.js";

export function reqString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== "string") fail("VALIDATION", `${field} is required`);
  const s = value.trim();
  if (s.length < min || s.length > max) fail("VALIDATION", `${field} must be ${min}-${max} characters`);
  return s;
}
export function optString(value, field, { max = 500 } = {}) {
  if (value === undefined || value === null || value === "") return null;
  return reqString(value, field, { min: 1, max });
}
export function httpsUrl(value, field = "url") {
  const s = reqString(value, field, { max: 2048 });
  let u;
  try { u = new URL(s); } catch { fail("VALIDATION", `${field} must be a valid URL`); }
  if (u.protocol !== "https:") fail("VALIDATION", `${field} must use https`);
  if (u.username || u.password) fail("VALIDATION", `${field} must not embed credentials`);
  return u.toString();
}
export const optHttpsUrl = (v, f) => (v === undefined || v === null || v === "" ? null : httpsUrl(v, f));

/** Calendar date YYYY-MM-DD only; CV/project dates are not instants. */
export function dateOnly(value, field, { required = false } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) fail("VALIDATION", `${field} is required (YYYY-MM-DD)`);
    return null;
  }
  const s = reqString(value, field, { min: 10, max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) fail("VALIDATION", `${field} must be YYYY-MM-DD`);
  const d = new Date(`${s}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    fail("VALIDATION", `${field} is not a real calendar date`);
  }
  return s;
}
export function dateRange(startDate, endDate, { current = false } = {}) {
  if (current && endDate) fail("VALIDATION", "a current entry cannot also have an endDate");
  if (startDate && endDate && endDate < startDate) fail("VALIDATION", "endDate cannot be before startDate");
}
export function intInRange(value, field, { required = false, min = 0, max = 1_000_000, fallback = null } = {}) {
  if (value === undefined || value === null) {
    if (required) fail("VALIDATION", `${field} is required`);
    return fallback;
  }
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail("VALIDATION", `${field} must be an integer ${min}-${max}`);
  }
  return value;
}
export function bool(value, field, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") fail("VALIDATION", `${field} must be a boolean`);
  return value;
}
export function email(value, field = "email") {
  if (value === undefined || value === null || value === "") return null;
  const s = reqString(value, field, { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail("VALIDATION", `${field} must be a valid email address`);
  return s;
}
export function phone(value, field = "phone") {
  if (value === undefined || value === null || value === "") return null;
  const s = reqString(value, field, { min: 6, max: 24 });
  if (!/^\+?[0-9][0-9 ()-]*$/.test(s)) fail("VALIDATION", `${field} must be a phone number`);
  return s;
}
/** Normalised, de-duplicated, bounded slug list (skills/tags). */
export function slugList(value, field, { max = 20 } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail("VALIDATION", `${field} must be an array`);
  if (value.length > max) fail("VALIDATION", `${field} allows at most ${max} entries`);
  const out = [];
  for (const raw of value) {
    const s = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\s+/g, "-") : "";
    if (!/^[a-z0-9][a-z0-9+#.-]{0,39}$/.test(s)) fail("VALIDATION", `${field} entry is invalid: ${raw}`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}
export function enumValue(value, field, allowed, { fallback = null } = {}) {
  if (value === undefined || value === null) {
    if (fallback !== null) return fallback;
    fail("VALIDATION", `${field} is required (${allowed.join(", ")})`);
  }
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!allowed.includes(v)) fail("VALIDATION", `${field} must be one of: ${allowed.join(", ")}`);
  return v;
}
