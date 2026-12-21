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

/** Institution types (steps 246-250): each cycle carries its own rules;
 *  the type is recorded, never used to impose another type's template. */
export const INSTITUTION_TYPES = Object.freeze([
  "school", "college", "madrasa", "university", "polytechnic", "coaching",
]);
export function optInstitutionType(v) {
  if (v === undefined || v === null) return null;
  return assertEnum(v, INSTITUTION_TYPES, "institutionType");
}
/** Sections of a cycle: [{sectionId, label, capacity}]. Ids unique,
 *  capacities positive; the service checks the sum against capacity. */
export function normalizeSections(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 100)
    fail("VALIDATION_FAILED", "sections must be an array of at most 100 items", { field: "sections" });
  const seen = new Set();
  return v.map((item) => {
    if (!item || typeof item !== "object")
      fail("VALIDATION_FAILED", "each section must be {sectionId,label,capacity}", { field: "sections" });
    const sectionId = assertId(item.sectionId, "sectionId");
    if (seen.has(sectionId))
      fail("VALIDATION_FAILED", `duplicate sectionId: ${sectionId}`, { field: "sections" });
    seen.add(sectionId);
    return {
      sectionId,
      label: item.label === undefined ? sectionId : assertText(item.label, "label", 120),
      capacity: assertCapacity(item.capacity),
    };
  });
}
/** Eligibility age bounds: {minAgeYears, maxAgeYears}, either optional. */
export function normalizeEligibility(v) {
  if (v === undefined || v === null) return { minAgeYears: null, maxAgeYears: null };
  if (typeof v !== "object" || Array.isArray(v))
    fail("VALIDATION_FAILED", "eligibility must be an object", { field: "eligibility" });
  const minAgeYears = optPositiveInt(v.minAgeYears, "minAgeYears", 100);
  const maxAgeYears = optPositiveInt(v.maxAgeYears, "maxAgeYears", 100);
  if (minAgeYears !== null && maxAgeYears !== null && maxAgeYears < minAgeYears)
    fail("VALIDATION_FAILED", "maxAgeYears must be >= minAgeYears", { field: "eligibility" });
  return { minAgeYears, maxAgeYears };
}
/** Date of birth: ISO date, not in the future, age 3-100 at `nowIso`. */
export function optDateOfBirth(v, nowIso) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
      Number.isNaN(Date.parse(`${v}T00:00:00.000Z`)))
    fail("VALIDATION_FAILED", "dateOfBirth must be YYYY-MM-DD", { field: "dateOfBirth" });
  const age = ageYears(v, nowIso);
  if (age < 3 || age > 100)
    fail("VALIDATION_FAILED", "dateOfBirth gives an implausible age (3-100)", { field: "dateOfBirth" });
  return v;
}
export function ageYears(dateOfBirth, nowIso) {
  const dob = new Date(`${dateOfBirth}T00:00:00.000Z`);
  const now = new Date(nowIso);
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age -= 1;
  return age;
}
/** Guardian declaration. Consent is NOT part of this shape: it is recorded
 *  only by the guardian's own authenticated call, never declared here. */
export function normalizeGuardian(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object" || Array.isArray(v))
    fail("VALIDATION_FAILED", "guardian must be an object", { field: "guardian" });
  return {
    guardianId: assertId(v.guardianId, "guardianId"),
    name: assertText(v.name, "guardian.name", 200),
    relation: assertText(v.relation, "guardian.relation", 100),
    phone: optText(v.phone, "guardian.phone", 50),
    email: optEmail(v.email, "guardian.email"),
  };
}
