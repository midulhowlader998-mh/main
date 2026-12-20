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
/** Salary is integer minor units (paisa/cents). Floats are rejected, never
 *  rounded — a rounded salary range is a wrong salary range. */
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
export function email(value, field = "email") {
  const s = reqString(value, field, { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) fail("VALIDATION", `${field} must be a valid email address`);
  return s;
}
/** Opaque reference to a file held by the parent app (resume, verification
 *  evidence). Never a path the module reads, never document numbers. */
export function fileRef(value, field) {
  const s = reqString(value, field, { min: 3, max: 512 });
  if (/[\s]/.test(s) || s.includes("..")) fail("VALIDATION", `${field} must be an opaque file reference`);
  return s;
}
