/**
 * PII / secret redaction, applied BEFORE hashing and storage: the raw value
 * never reaches the store, the hash, an export, or a log line. Redaction
 * (not rejection, unlike analytics) is right for audit: the event happened
 * and must be recorded, but the secret/PII inside it must not be.
 *
 * Two layers, deep over nested objects/arrays:
 *  1. Key-based: normalised key names (email, phone_number, fullName,
 *     accessToken, bkash_number, …) have their whole value replaced.
 *  2. Value-based: email / JWT / bearer token / Luhn-valid card / phone
 *     shaped substrings are replaced in place under innocent keys, so
 *     "paid by a@b.com" keeps its meaning without keeping the address.
 *
 * Every redaction is reported as { path, reason } and the paths are stored
 * on the entry (field names only, never values), so a reader can tell
 * redacted-away from never-present.
 */
export const REDACTED = "[REDACTED]";

const PII_KEYS = new Set([
  "password", "passwd", "pwd", "secret", "clientsecret", "token", "accesstoken",
  "refreshtoken", "idtoken", "apikey", "authorization", "cookie", "sessionid",
  "otp", "pin", "cvv", "cvc", "privatekey", "seedphrase", "mnemonic",
  "email", "emailaddress", "phone", "phonenumber", "mobile", "mobilenumber",
  "msisdn", "whatsapp", "fullname", "firstname", "lastname", "dateofbirth",
  "dob", "nid", "nationalid", "passport", "passportnumber", "address",
  "homeaddress", "streetaddress", "bkash", "bkashnumber", "nagadnumber",
  "cardnumber", "creditcard", "debitcard", "bankaccount", "accountnumber",
  "iban", "ipaddress", "latitude", "longitude", "lat", "lng", "lon",
  "fingerprint", "biometric", "ssn", "taxid", "tin",
]);

const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
export const isPiiKey = (k) => PII_KEYS.has(normKey(k));

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
// BD mobile (01[3-9]… with optional +880/880) and generic +<country> numbers.
const PHONE_RE = /(?:\+?880|0)1[3-9]\d{8}\b|\+\d{1,3}[\s-]?\(?\d{2,4}\)?(?:[\s-]?\d{3,4}){2,3}\b/g;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]?){12,18}\d\b/g;

function luhnOk(digits) {
  let sum = 0, dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}

function redactString(text, path, out) {
  let s = text;
  const sub = (re, reason, check) => {
    s = s.replace(re, (m) => {
      if (check && !check(m)) return m;
      out.push({ path, reason });
      return `${REDACTED.slice(0, -1)}:${reason}]`;
    });
  };
  sub(JWT_RE, "jwt");
  sub(BEARER_RE, "bearer_token");
  sub(EMAIL_RE, "email");
  sub(CARD_CANDIDATE_RE, "card", (m) => {
    const d = m.replace(/[ -]/g, "");
    return d.length >= 13 && d.length <= 19 && luhnOk(d);
  });
  sub(PHONE_RE, "phone");
  return s;
}

/**
 * Deep-redact a JSON value. Returns { value, redactions: [{path, reason}] }.
 * Input is not mutated. Non-JSON values are the caller's validation problem;
 * they pass through untouched here.
 */
export function redact(value, path = "", out = []) {
  if (typeof value === "string") return { value: redactString(value, path || "$", out), redactions: out };
  if (typeof value === "number") {
    const d = String(value);
    if (/^\d{13,19}$/.test(d) && luhnOk(d)) {
      out.push({ path: path || "$", reason: "card" });
      return { value: REDACTED, redactions: out };
    }
    return { value, redactions: out };
  }
  if (Array.isArray(value)) {
    return { value: value.map((v, i) => redact(v, `${path}[${i}]`, out).value), redactions: out };
  }
  if (value && typeof value === "object") {
    const result = {};
    for (const [k, v] of Object.entries(value)) {
      const p = path ? `${path}.${k}` : k;
      if (isPiiKey(k)) { out.push({ path: p, reason: "pii_key" }); result[k] = REDACTED; }
      else result[k] = redact(v, p, out).value;
    }
    return { value: result, redactions: out };
  }
  return { value, redactions: out };
}

/** True if a bare identifier is itself email/phone shaped (must not be stored as an id). */
export function looksLikePiiId(id) {
  return typeof id === "string" && (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id) || /^\+?\d[\d\s-]{7,}\d$/.test(id));
}
