/**
 * HTTP-layer errors and the response envelope (architecture 04:
 * every response carries a request id; errors carry a machine code
 * plus a human message in Bangla and English).
 *
 * Steps 161-165: the error catalog (modules/platform/errors) is the
 * source of truth for title/message/guidance/retryable. errorBody()
 * enriches every catalog-known code with those fields (bn+en, safe
 * numeric params only) plus field errors and retryAfterSeconds where
 * they apply — a superset of the previous shape. Codes outside the
 * catalog keep their own code/message/status exactly: collapsing a
 * module-specific code to UNKNOWN_ERROR would break the API
 * contract, so coverage grows by host registration, not rewriting.
 */
import { errorService } from "../modules/platform/errors/service.js";

// The wired app binds its catalog service here (steps 161-165) so
// host-registered codes enrich the envelope too; bare createApp
// keeps the core catalog. One wired app per process is the norm.
let activeCatalog = errorService;
export function setActiveErrorCatalog(service) {
  if (typeof service?.lookup !== "function" ||
      typeof service?.fieldErrors !== "function") {
    throw new TypeError("error catalog service needs lookup() and fieldErrors()");
  }
  activeCatalog = service;
}
export class HttpError extends Error {
  constructor(status, code, messageEn, messageBn, details = undefined) {
    super(messageEn);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.messageBn = messageBn;
    this.details = details;
  }
}

export const httpError = {
  badRequest: (en = "invalid request", bn = "অনুরোধটি সঠিক নয়", details) =>
    new HttpError(400, "BAD_REQUEST", en, bn, details),
  invalidJson: () =>
    new HttpError(400, "INVALID_JSON", "request body is not valid JSON", "অনুরোধের বডি বৈধ JSON নয়"),
  payloadTooLarge: (limit) =>
    new HttpError(413, "PAYLOAD_TOO_LARGE", `request body exceeds ${limit} bytes`, "অনুরোধের বডি অনুমোদিত সীমার চেয়ে বড়", { limitBytes: limit }),
  unsupportedMediaType: () =>
    new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "expected application/json", "application/json আশা করা হয়েছিল"),
  notFound: (path) =>
    new HttpError(404, "NOT_FOUND", `no route for ${path}`, "এই ঠিকানায় কোনো রুট নেই"),
  methodNotAllowed: (method, allowed) =>
    new HttpError(405, "METHOD_NOT_ALLOWED", `${method} is not allowed here`, "এই পদ্ধতি এখানে অনুমোদিত নয়", { allowed }),
  unauthenticated: () =>
    new HttpError(401, "UNAUTHENTICATED", "authentication required", "প্রথমে লগইন করতে হবে"),
  forbidden: (permission, reason) =>
    new HttpError(
      403,
      "PERMISSION_DENIED",
      `permission denied: ${permission}`,
      "এই কাজের অনুমতি আপনার নেই",
      { permission, reason },
    ),
  csrfForbidden: (reason) =>
    new HttpError(
      403,
      "CSRF_FORBIDDEN",
      "CSRF verification failed; reload the page and try again",
      "নিরাপত্তা যাচাই ব্যর্থ হয়েছে; পেজটি আবার লোড করে চেষ্টা করুন",
      { reason },
    ),
  rateLimited: (retryAfterSeconds) =>
    new HttpError(
      429,
      "RATE_LIMITED",
      "too many requests; try again later",
      "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
      { retryAfterSeconds },
    ),
  authNotConfigured: () =>
    new HttpError(
      501,
      "AUTH_NOT_CONFIGURED",
      "authentication is not configured on this server yet; no session can be issued or verified",
      "এই সার্ভারে এখনো লগইন ব্যবস্থা চালু হয়নি; কোনো সেশন দেওয়া বা যাচাই করা যাচ্ছে না",
    ),
  internal: () =>
    new HttpError(500, "INTERNAL", "internal server error", "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে"),
};

/** Success envelope: { data, requestId } */
export function okBody(data, requestId) {
  return { data, requestId };
}

/**
 * Error envelope: { error: { code, message: { en, bn }, details? },
 * requestId }, enriched for catalog-known codes (steps 161-165) with
 * title/guidance/retryable (bn+en) and, where they apply, fields and
 * retryAfterSeconds. No success flag ever appears on an error.
 */
export function errorBody(err, requestId) {
  const code = err.code ?? "INTERNAL";
  const details = err.details && typeof err.details === "object"
    ? err.details : {};
  const retryAfterSeconds = Number.isFinite(err.retryAfterSeconds)
    ? err.retryAfterSeconds
    : Number.isFinite(details.retryAfterSeconds)
      ? details.retryAfterSeconds
      : Number.isFinite(details.retryAfterSec)
        ? details.retryAfterSec : null;
  // Only allowlisted numeric params interpolate into catalog text;
  // user-supplied strings are never echoed into a message.
  const params = { ...(err.params && typeof err.params === "object"
    ? err.params : {}) };
  for (const k of ["min", "max", "limit"])
    if (params[k] === undefined && Number.isFinite(details[k]))
      params[k] = details[k];
  if (params.seconds === undefined && retryAfterSeconds !== null)
    params.seconds = retryAfterSeconds;
  const resolved = activeCatalog.lookup(code, params);
  const error = resolved.known
    ? {
        code,
        title: resolved.title,
        message: resolved.message,
        guidance: resolved.guidance,
        retryable: resolved.retryable,
        ...(resolved.localeFallback ? { localeFallback: true } : {}),
      }
    : {
        code,
        message: { en: err.message ?? "internal server error", bn: err.messageBn ?? "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে" },
      };
  const fields = Array.isArray(err.fields)
    ? activeCatalog.fieldErrors(err.fields) : [];
  if (fields.length) error.fields = fields;
  if (resolved.known && resolved.retryable &&
      retryAfterSeconds !== null && retryAfterSeconds > 0)
    error.retryAfterSeconds =
      Math.min(86400, Math.ceil(retryAfterSeconds));
  if (err.details !== undefined) error.details = err.details;
  return { error, requestId };
}

/**
 * Normalize anything a module handler throws into an HttpError
 * (SEC-28). A thrown object is NOT trusted just because it carries
 * status/code/message/details: a DB driver error, a gateway error or
 * a bug can put SQL, file paths, secrets or another tenant's data in
 * those fields, and echoing them hands that to the client.
 *
 * Rules:
 *  - code must be a machine code (^[A-Z][A-Z0-9_]{1,63}$);
 *  - 5xx (except the deliberate 501/503 "not configured" family,
 *    whose code is kept with a generic message) collapses to a
 *    plain 500 INTERNAL — internals belong in the server log;
 *  - messages are capped and replaced when they look like SQL, a
 *    stack trace, a filesystem path, or carry secret/PII shapes;
 *  - details are deep-scrubbed: sensitive keys (compound names
 *    included: passwordHash, webhookSecret, expectedMinor, …) and
 *    secret/PII-shaped string values are dropped, depth/size capped.
 *    Safe validation detail (field names, limits, ids the caller
 *    already supplied) survives.
 */
const CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const SENSITIVE_KEY =
  /(password|passwd|secret|token|apikey|api_key|authorization|cookie|session|otp|pin|cvv|cvc|privatekey|credential|hash|signature|expected|received|amount|currency|balance|email|phone|nid|passport|bkash|nagad|card|iban|accountnumber)/i;
const SECRET_VALUE =
  /(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}|Bearer\s+\S{8,}|\b(?:sk|rk|pk|whsec|ghp|gho|xox[baprs]|AKIA)[-_A-Za-z0-9]{8,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b[0-9a-f]{40,}\b)/;
const LEAKY_MESSAGE =
  /(\bSELECT\b|\bINSERT\s+INTO\b|\bUPDATE\s+\w+\s+SET\b|\bDELETE\s+FROM\b|\bat\s+\S+\s+\(|node:internal|\/home\/|\/usr\/|ECONNREFUSED|password|secret|api[_-]?key)/i;

function scrubDetails(value, depth = 0) {
  if (depth > 4) return undefined;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    if (value.length > 200 || SECRET_VALUE.test(value)) return undefined;
    return value;
  }
  if (Array.isArray(value)) {
    const out = value.slice(0, 20).map((v) => scrubDetails(v, depth + 1))
      .filter((v) => v !== undefined);
    return out.length ? out : undefined;
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 30)) {
      if (SENSITIVE_KEY.test(k)) continue;
      const scrubbed = scrubDetails(v, depth + 1);
      if (scrubbed !== undefined) out[k] = scrubbed;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

function safeMessage(raw, fallback) {
  if (typeof raw !== "string" || raw.trim() === "") return fallback;
  if (raw.length > 300 || LEAKY_MESSAGE.test(raw) || SECRET_VALUE.test(raw)) return fallback;
  return raw;
}

export function toHttpError(err) {
  // Field errors / interpolation params / retry hint survive
  // normalization (steps 161-165): errorBody scrubs and allowlists
  // them again before anything reaches the client.
  const carry = (httpErr) => {
    if (Array.isArray(err?.fields)) httpErr.fields = err.fields;
    if (err?.params && typeof err.params === "object")
      httpErr.params = err.params;
    if (Number.isFinite(err?.retryAfterSeconds))
      httpErr.retryAfterSeconds = err.retryAfterSeconds;
    return httpErr;
  };
  if (err instanceof HttpError) {
    // Even our own HttpError details pass the scrubber: a handler may
    // have attached module detail verbatim.
    const details = scrubDetails(err.details);
    return carry(details === err.details ? err
      : new HttpError(err.status, err.code, err.message, err.messageBn, details));
  }
  if (
    err && typeof err === "object" &&
    Number.isInteger(err.status) && err.status >= 400 && err.status <= 599 &&
    typeof err.code === "string" && CODE_RE.test(err.code)
  ) {
    if (err.status >= 500 && err.status !== 501 && err.status !== 503) {
      return carry(httpError.internal());
    }
    const fallbackEn = err.status >= 500
      ? "this service is not configured or is temporarily unavailable"
      : "request could not be completed";
    const messageEn = err.status >= 500 ? fallbackEn : safeMessage(err.message, fallbackEn);
    const messageBn = safeMessage(err.messageBn, "অনুরোধটি সম্পন্ন করা যায়নি");
    return carry(new HttpError(err.status, err.code, messageEn, messageBn, scrubDetails(err.details)));
  }
  return carry(httpError.internal());
}
