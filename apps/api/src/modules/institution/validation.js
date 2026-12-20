import { fail } from "./errors.js";
import { INSTITUTION_TYPES } from "./templates.js";

export const CODE_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export function reqString(v, field, { min = 1, max = 200 } = {}) {
  if (typeof v !== "string" || v.trim().length < min || v.trim().length > max)
    fail("VALIDATION", `${field} must be a string of ${min}-${max} characters`);
  return v.trim();
}
export function optString(v, field, max = 200) {
  if (v === undefined || v === null || v === "") return null;
  return reqString(v, field, { max });
}
export function reqCode(v, field) {
  const s = reqString(v, field, { max: 64 }).toLowerCase();
  if (!CODE_RE.test(s)) fail("VALIDATION", `${field} must match ${CODE_RE}`);
  return s;
}
export function reqType(v) {
  if (!INSTITUTION_TYPES.includes(v))
    fail("INVALID_TYPE", `type must be one of ${INSTITUTION_TYPES.join(", ")} (non-education tenants do not onboard here)`);
  return v;
}
/** Actor is an input from the parent app's auth, not proof of identity.
 *  { accountId, tenantId, role: owner|admin|manager|member|viewer, isOps? } */
export const ROLES = Object.freeze(["owner", "admin", "manager", "member", "viewer"]);
export function reqActor(actor) {
  if (!actor || typeof actor !== "object") fail("ACTOR_REQUIRED", "actor is required");
  reqString(actor.accountId, "actor.accountId", { max: 128 });
  reqString(actor.tenantId, "actor.tenantId", { max: 128 });
  if (!actor.isOps && !ROLES.includes(actor.role)) fail("VALIDATION", `actor.role must be one of ${ROLES.join(", ")}`);
  return actor;
}
export function reqYear(v) {
  if (!Number.isInteger(v) || v < 2000 || v > 2100) fail("VALIDATION", "academicYear must be an integer 2000-2100");
  return v;
}
export function codeList(v, field, { max = 200 } = {}) {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length === 0 || v.length > max)
    fail("VALIDATION", `${field} must be a non-empty array of at most ${max} codes`);
  const codes = v.map((c) => reqCode(c, field));
  if (new Set(codes).size !== codes.length) fail("VALIDATION", `${field} contains duplicates`);
  return codes;
}
export function nameList(v, field, { max = 20 } = {}) {
  if (!Array.isArray(v) || v.length === 0 || v.length > max)
    fail("VALIDATION", `${field} must be a non-empty array of at most ${max} names`);
  const names = v.map((n) => reqString(n, field, { max: 60 }));
  const folded = names.map((n) => n.toLowerCase());
  if (new Set(folded).size !== folded.length) fail("VALIDATION", `${field} contains duplicates`);
  return names;
}
export function isoDate(v, field) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))
    fail("VALIDATION", `${field} must be a YYYY-MM-DD date`);
  return v;
}
