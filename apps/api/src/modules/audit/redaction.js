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
// SEC-23: compound keys must not slip past exact matching —
// passwordHash, webhookSecret, userEmail, contactPhone, apiKeyId…
// A key is PII when its normalized form CONTAINS a sensitive stem.
// Stems are chosen to be unambiguous inside compounds; short stems
// (pin, dob, tin, lat, lng) only match as a whole word segment so
// "shipping"/"latency" stay clean. Aggregate counters that merely
// mention a stem (tokenCount, emailSentCount) are exempt — they
// carry a number about the thing, not the thing itself.
const PII_STEMS = [
  "password", "passwd", "secret", "token", "apikey", "authorization",
  "cookie", "sessionid", "privatekey", "seedphrase", "mnemonic",
  "email", "phone", "mobile", "msisdn", "whatsapp", "fullname",
  "firstname", "lastname", "dateofbirth", "birthdate", "nationalid",
  "passport", "homeaddress", "streetaddress", "bkash", "nagad",
  "cardnumber", "creditcard", "debitcard", "bankaccount",
  "accountnumber", "iban", "ipaddress", "fingerprint", "biometric",
  "credential", "otp", "cvv", "cvc", "nid", "ssn",
  // Steps 66-70 probe: one-time-code / magic-link / passphrase keys and
  // a bare session key slipped past exact+stem matching.
  "verificationcode", "resetcode", "recoverycode", "backupcode",
  "magiclink", "passphrase", "session",
];
// "key" as a whole segment catches signingKey/sshKey/masterKey without
// touching "monkey"; "auth"/"bearer" catch authToken/bearerValue
// without touching "author".
const PII_SEGMENTS = new Set(["pin", "dob", "tin", "lat", "lng", "lon", "ip", "address", "name", "key", "auth", "bearer"]);
const AGGREGATE_SUFFIX = /(count|total|limit|used|remaining|quota|sent|verified|enabled|status)$/;
export function isPiiKey(k) {
  const norm = normKey(k);
  if (PII_KEYS.has(norm)) return true;
  if (AGGREGATE_SUFFIX.test(norm) &&
      !/(password|secret|apikey|privatekey|credential)/.test(norm)) return false;
  if (PII_STEMS.some((stem) => norm.includes(stem))) return true;
  const segments = String(k)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return segments.some((s) => PII_SEGMENTS.has(s));
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
// BD mobile (01[3-9]… with optional +880/880) and generic +<country> numbers.
const PHONE_RE = /(?:\+?880|0)1[3-9]\d{8}\b|\+\d{1,3}[\s-]?\(?\d{2,4}\)?(?:[\s-]?\d{3,4}){2,3}\b/g;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]?){12,18}\d\b/g;
// SEC-23 value layer: provider keys, key=value secret assignments and
// BD NID-shaped numbers (10/13/17 digits) under innocent keys or in
// free text.
const API_KEY_RE = /\b(?:sk|rk|whsec|ghp|gho|github_pat|xox[baprs]|AKIA|AIza)[-_A-Za-z0-9]{8,}\b/g;
const SECRET_ASSIGN_RE =
  /\b(api[_-]?key|secret|password|passwd|token|authorization)\s*[:=]\s*[^\s,;\"']{4,}/gi;
const NID_RE = /\b(?:\d{17}|\d{13}|\d{10})\b/g;
// Steps 66-70 probe value gaps: PEM blocks, credentials embedded in a
// URL, IBAN-shaped values, and a spoken/written one-time code.
const PEM_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const URL_CREDENTIAL_RE = /([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+(@)/gi;
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g;
const CODE_PHRASE_RE = /\b(verification code|reset code|recovery code|one[- ]time code|otp)\b([^0-9]{0,24})\d{4,8}\b/gi;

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
  s = s.replace(PEM_RE, () => { out.push({ path, reason: "private_key" }); return `${REDACTED.slice(0, -1)}:private_key]`; });
  s = s.replace(URL_CREDENTIAL_RE, (m, pre, at) => { out.push({ path, reason: "url_credential" }); return `${pre}${REDACTED.slice(0, -1)}:url_credential]${at}`; });
  s = s.replace(CODE_PHRASE_RE, (m, phrase, between) => { out.push({ path, reason: "verification_code" }); return `${phrase}${between}${REDACTED.slice(0, -1)}:verification_code]`; });
  sub(JWT_RE, "jwt");
  sub(BEARER_RE, "bearer_token");
  sub(API_KEY_RE, "api_key");
  sub(SECRET_ASSIGN_RE, "secret_assignment");
  sub(EMAIL_RE, "email");
  sub(NID_RE, "nid", (m) => !luhnOk(m));
  sub(CARD_CANDIDATE_RE, "card", (m) => {
    const d = m.replace(/[ -]/g, "");
    return d.length >= 13 && d.length <= 19 && luhnOk(d);
  });
  sub(IBAN_RE, "iban");
  sub(PHONE_RE, "phone");
  return s;
}

/**
 * Deep-redact a JSON value. Returns { value, redactions: [{path, reason}] }.
 * Input is not mutated. Non-JSON values are the caller's validation problem;
 * they pass through untouched here.
 */
export const MAX_REDACT_DEPTH = 32;

export function redact(value, path = "", out = [], depth = 0) {
  // SEC-22: beyond the cap the whole subtree is redacted (fail-safe:
  // never store it, never stack-overflow on a hostile nested payload).
  if (depth > MAX_REDACT_DEPTH) {
    out.push({ path: path || "$", reason: "too_deep" });
    return { value: REDACTED, redactions: out };
  }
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
    return { value: value.map((v, i) => redact(v, `${path}[${i}]`, out, depth + 1).value), redactions: out };
  }
  if (value && typeof value === "object") {
    const result = {};
    for (const [k, v] of Object.entries(value)) {
      // Steps 66-70: the KEY itself can be the PII/secret
      // ({"victim@example.com": "x"}). Replace the key name too, and
      // keep the original out of the stored redactedPaths.
      if (looksLikePiiId(k) || looksLikeSecretId(k) ||
          /[^\s@]+@[^\s@]+\.[^\s@]+/.test(k)) {
        let safe = "[REDACTED:key]";
        let n = 2;
        while (safe in result) safe = `[REDACTED:key:${n++}]`;
        const p = path ? `${path}.${safe}` : safe;
        out.push({ path: p, reason: "pii_key_name" });
        result[safe] = redact(v, p, out, depth + 1).value;
        continue;
      }
      const p = path ? `${path}.${k}` : k;
      if (isPiiKey(k)) { out.push({ path: p, reason: "pii_key" }); result[k] = REDACTED; }
      else result[k] = redact(v, p, out, depth + 1).value;
    }
    return { value: result, redactions: out };
  }
  return { value, redactions: out };
}

/** True if a bare identifier is itself email/phone shaped (must not be stored as an id). */
export function looksLikePiiId(id) {
  return typeof id === "string" && (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id) || /^\+?\d[\d\s-]{7,}\d$/.test(id));
}

/**
 * True if a bare identifier is itself a credential (JWT, provider API
 * key, bearer token, PEM marker) and must never be stored as an
 * actor/resource/request id (steps 66-70 probe: both were accepted).
 */
export function looksLikeSecretId(id) {
  return typeof id === "string" && (
    /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}$/.test(id) ||
    /^(?:sk|rk|whsec|ghp|gho|github_pat|xox[baprs]|AKIA|AIza)[-_A-Za-z0-9]{8,}$/.test(id) ||
    /^Bearer\s/i.test(id) ||
    id.includes("PRIVATE KEY-----"));
}
