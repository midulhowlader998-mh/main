import { fail } from "./errors.js";

/**
 * Privacy gate for product analytics.
 *
 * Analytics here is pseudonymous by construction: events carry an opaque
 * subject/anonymous id and flat scalar properties only. Anything that looks
 * like direct personal data — by key name or by value shape — is REJECTED at
 * ingestion, never silently stored and never silently stripped (stripping
 * would hide a caller bug and could still leak through other fields).
 * Rejection is the honest signal to fix the instrumentation.
 */

// Normalized (lowercase, separators removed) key names that are never allowed
// in properties/context, at any depth. Keep in sync with the SQL migration.
export const PII_KEYS = Object.freeze([
  "email", "emailaddress", "mail", "phone", "phonenumber", "mobile", "msisdn",
  "name", "firstname", "lastname", "fullname", "username", "displayname",
  "address", "street", "streetaddress", "postalcode", "zipcode",
  "password", "passwd", "secret", "token", "accesstoken", "refreshtoken",
  "apikey", "authorization", "cookie", "sessiontoken",
  "ip", "ipaddress", "ipv4", "ipv6", "useragent", "deviceid", "deviceidentifier",
  "fingerprint", "advertisingid", "idfa", "gaid", "imei", "macaddress",
  "ssn", "socialsecuritynumber", "nid", "nationalid", "passport", "passportnumber",
  "dob", "dateofbirth", "birthdate", "ageyears",
  "creditcard", "cardnumber", "cardno", "cvv", "cvc", "iban", "bankaccount",
  "accountnumber", "routingnumber", "bkashnumber", "nagadnumber",
  "latitude", "longitude", "lat", "lng", "lon", "gps", "preciselocation",
  "photo", "avatarurl", "profilepicture",
]);
const PII_SET = new Set(PII_KEYS);

export const normalizeKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
export const isPiiKey = (k) => PII_SET.has(normalizeKey(k));

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
// 13–19 digit runs (spaces/dashes allowed) that pass Luhn look like payment cards.
function looksLikeCard(s) {
  const digits = s.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0, dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}
// Long opaque bearer/JWT-shaped strings must not ride along as property values.
const JWT_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const BEARER_RE = /^bearer\s+\S+/i;

/** Returns a short reason string if a scalar value looks like PII/secret, else null. */
export function piiValueReason(value) {
  if (typeof value !== "string") return null;
  if (EMAIL_RE.test(value)) return "value looks like an email address";
  if (looksLikeCard(value)) return "value looks like a payment card number";
  if (JWT_RE.test(value.trim())) return "value looks like a JWT";
  if (BEARER_RE.test(value.trim())) return "value looks like a bearer token";
  return null;
}

/**
 * Scan a (possibly nested) object for PII keys / PII-shaped values.
 * Returns the offending path (e.g. "properties.contact.email") or null.
 */
export function findPii(obj, path = "properties", depth = 0) {
  if (obj === null || typeof obj !== "object") {
    return piiValueReason(obj) ? path : null;
  }
  if (depth > 4) return `${path} (too deeply nested)`;
  const entries = Array.isArray(obj) ? obj.entries() : Object.entries(obj);
  for (const [k, v] of entries) {
    const here = `${path}.${k}`;
    if (!Array.isArray(obj) && isPiiKey(k)) return here;
    const hit = findPii(v, here, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export function assertNoPii(obj, path = "properties") {
  const hit = findPii(obj, path);
  if (hit) fail("PII_REJECTED", `PII is not allowed in analytics: ${hit}`);
}

/**
 * Subject/anonymous/session ids must be opaque pseudonyms: no email, no
 * phone-shaped digit string, no whitespace. The parent app owns the mapping
 * from a real user to this id; analytics never learns who it is.
 */
export function assertPseudonymousId(id, field) {
  if (typeof id !== "string" || id.length < 1 || id.length > 128 || /\s/.test(id))
    fail("INVALID_EVENT", `${field} must be a non-empty opaque id (<=128 chars, no whitespace)`);
  if (EMAIL_RE.test(id)) fail("PII_REJECTED", `${field} must not be an email address`);
  if (/^\+?\d[\d-]{6,}$/.test(id)) fail("PII_REJECTED", `${field} must not be a phone number`);
  return id;
}
