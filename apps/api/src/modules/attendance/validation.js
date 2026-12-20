import { fail } from "./errors.js";
export function assertId(v, field) {
  if (typeof v !== "string" || !v.trim() || v.length > 200) fail("VALIDATION_FAILED", `${field} is required (string, <=200 chars)`, { field });
  return v;
}
export function assertText(v, field, max = 500) {
  if (typeof v !== "string" || !v.trim() || v.length > max) fail("VALIDATION_FAILED", `${field} is required (string, <=${max} chars)`, { field });
  return v.trim();
}
export function optText(v, field, max = 2000) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > max) fail("VALIDATION_FAILED", `${field} must be a string <=${max} chars`, { field });
  return v;
}
export function assertEnum(v, allowed, field) {
  if (!allowed.includes(v)) fail("VALIDATION_FAILED", `${field} must be one of: ${allowed.join(", ")}`, { field });
  return v;
}
/** A real calendar date as YYYY-MM-DD. "2026-02-30" is rejected, not rolled over. */
export function assertDate(v, field) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v))
    fail("VALIDATION_FAILED", `${field} must be a date YYYY-MM-DD`, { field });
  const d = new Date(`${v}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v)
    fail("VALIDATION_FAILED", `${field} is not a real calendar date: ${v}`, { field });
  return v;
}
export const weekdayOf = (date) => new Date(`${date}T00:00:00.000Z`).getUTCDay(); // 0=Sun..6=Sat
export const addDays = (date, n) => {
  const d = new Date(`${date}T00:00:00.000Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const daysBetween = (a, b) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
/** Minutes from midnight, 0..1440. Overnight slots are rejected by the
 *  service (start < end), never silently wrapped past midnight. */
export function assertMinutes(v, field) {
  if (!Number.isSafeInteger(v) || v < 0 || v > 1440)
    fail("VALIDATION_FAILED", `${field} must be an integer 0..1440 (minutes from midnight)`, { field });
  return v;
}
export function assertWeekday(v) {
  if (!Number.isSafeInteger(v) || v < 0 || v > 6)
    fail("VALIDATION_FAILED", "weekday must be an integer 0..6 (0=Sunday)", { field: "weekday" });
  return v;
}
