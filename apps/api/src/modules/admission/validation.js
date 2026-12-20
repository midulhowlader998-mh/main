import { fail } from "./errors.js";
export function assertId(v, field) {
  if (typeof v !== "string" || !v.trim() || v.length > 200) fail("VALIDATION_FAILED", `${field} is required (string, <=200 chars)`, { field });
  return v;
}
export function assertText(v, field, max = 500) {
  if (typeof v !== "string" || !v.trim() || v.length > max) fail("VALIDATION_FAILED", `${field} is required (string, <=${max} chars)`, { field });
  return v.trim();
}
export function optText(v, field, max = 5000) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > max) fail("VALIDATION_FAILED", `${field} must be a string <=${max} chars`, { field });
  return v;
}
export function assertEnum(v, allowed, field) {
  if (!allowed.includes(v)) fail("VALIDATION_FAILED", `${field} must be one of: ${allowed.join(", ")}`, { field });
  return v;
}
export function assertCapacity(v) {
  if (!Number.isSafeInteger(v) || v < 1 || v > 1000000)
    fail("VALIDATION_FAILED", "capacity must be a positive integer (seats)", { field: "capacity" });
  return v;
}
export function optPositiveInt(v, field, max = Number.MAX_SAFE_INTEGER) {
  if (v === undefined || v === null) return null;
  if (!Number.isSafeInteger(v) || v <= 0 || v > max) fail("VALIDATION_FAILED", `${field} must be a positive integer`, { field });
  return v;
}
export function optIsoDate(v, field) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) fail("VALIDATION_FAILED", `${field} must be an ISO date-time`, { field });
  return new Date(v).toISOString();
}
export function optEmail(v, field = "contactEmail") {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))
    fail("VALIDATION_FAILED", `${field} must be a valid email address`, { field });
  return v.toLowerCase();
}
export function optScore(v, field = "score") {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)
    fail("VALIDATION_FAILED", `${field} must be a number 0-100`, { field });
  return v;
}
/** Document keys are stable machine names, e.g. "birth_certificate", "transcript". */
export function assertDocumentKey(v) {
  if (typeof v !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(v))
    fail("VALIDATION_FAILED", "document key must be snake_case, starting with a letter, <=64 chars", { field: "key" });
  return v;
}
/** Normalise requiredDocuments: ["transcript"] or [{key,label,required}]. */
export function normalizeDocumentSpecs(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 50)
    fail("VALIDATION_FAILED", "requiredDocuments must be an array of at most 50 items", { field: "requiredDocuments" });
  const seen = new Set();
  return v.map((item) => {
    const spec = typeof item === "string" ? { key: item } : item;
    if (!spec || typeof spec !== "object") fail("VALIDATION_FAILED", "each document spec must be a string or {key,label,required}");
    const key = assertDocumentKey(spec.key);
    if (seen.has(key)) fail("VALIDATION_FAILED", `duplicate document key: ${key}`, { field: "requiredDocuments" });
    seen.add(key);
    return {
      key,
      label: spec.label === undefined ? key : assertText(spec.label, "label", 200),
      required: spec.required === undefined ? true : Boolean(spec.required),
    };
  });
}
export function normalizeIdList(v, field) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 200) fail("VALIDATION_FAILED", `${field} must be an array of ids`, { field });
  return [...new Set(v.map((x) => assertId(x, field)))];
}
/** Free-form application answers: flat string map, bounded. Never executed. */
export function normalizeAnswers(v) {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) fail("VALIDATION_FAILED", "answers must be an object", { field: "answers" });
  const entries = Object.entries(v);
  if (entries.length > 100) fail("VALIDATION_FAILED", "answers may have at most 100 fields", { field: "answers" });
  const out = {};
  for (const [k, val] of entries) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)) fail("VALIDATION_FAILED", `invalid answer field: ${k}`, { field: "answers" });
    if (typeof val !== "string" || val.length > 5000) fail("VALIDATION_FAILED", `answer ${k} must be a string <=5000 chars`, { field: "answers" });
    out[k] = val;
  }
  return out;
}
export function optChecksum(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v))
    fail("VALIDATION_FAILED", "checksumSha256 must be 64 lowercase hex chars", { field: "checksumSha256" });
  return v;
}
