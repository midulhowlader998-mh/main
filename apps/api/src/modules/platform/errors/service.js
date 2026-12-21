// Error-message service (steps 161-165): resolves a code to honest
// bn+en messages, builds the one uniform error envelope, attaches
// field-level errors and a retry path only where retrying can help.
// Unknown codes collapse to a generic message plus the request ID;
// internals (stack, SQL, paths, secrets, another tenant's data) never
// reach the user. Registration is host-only: there is no write route,
// so nobody can plant a fake message.
import { randomUUID } from "node:crypto";
import {
  CORE_ERROR_CATALOG, CODE_RE, ALLOWED_PARAMS,
  validateCatalogEntry, validateCatalog,
} from "./catalog.js";

export class PlatformError extends Error {
  constructor(code, details) {
    super(code);
    this.name = "PlatformError";
    this.code = code;
    if (details) this.details = details;
  }
}
export const fail = (code, details) => { throw new PlatformError(code, details); };

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const SENSITIVE_KEY =
  /(password|passwd|secret|token|apikey|api_key|authorization|cookie|session|otp|pin|cvv|privatekey|credential|hash|signature|email|phone|nid|passport|card|iban|accountnumber|tenant|owner)/i;
const SECRET_VALUE =
  /(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}|Bearer\s+\S{8,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b[0-9a-f]{40,}\b|\/home\/|node:internal)/;

function scrubDetails(value, depth = 0) {
  if (depth > 3) return undefined;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string")
    return value.length > 200 || SECRET_VALUE.test(value) ? undefined : value;
  if (Array.isArray(value)) {
    const out = value.slice(0, 20).map((v) => scrubDetails(v, depth + 1))
      .filter((v) => v !== undefined);
    return out.length ? out : undefined;
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 30)) {
      if (SENSITIVE_KEY.test(k)) continue;
      const s = scrubDetails(v, depth + 1);
      if (s !== undefined) out[k] = s;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

// Only allowlisted numeric params are interpolated. User-supplied
// strings are never echoed back into a message (PII / injection).
function interpolate(text, params, keepPlaceholders = false) {
  return text.replace(/\{([a-zA-Z]+)\}/g, (whole, name) => {
    if (!ALLOWED_PARAMS.includes(name)) return keepPlaceholders ? whole : "";
    const v = params?.[name];
    if (Number.isFinite(v) && v >= 0) return String(Math.floor(v));
    return keepPlaceholders ? whole : "";
  }).replace(/\s{2,}/g, " ").replace(/\s+([।.,])/g, "$1").trim();
}

export function createErrorService({ extraEntries = [], legacyEntries = [] } = {}) {
  const byCode = new Map();
  for (const entry of CORE_ERROR_CATALOG) byCode.set(entry.code, entry);
  // Legacy entries may be missing one language (pre-catalog rows).
  // They are served with an honest localeFallback flag, never blank.
  for (const entry of legacyEntries)
    if (CODE_RE.test(entry?.code ?? "")) byCode.set(entry.code, entry);

  function register(entry) {
    const problems = validateCatalogEntry(entry);
    if (problems.length) fail("VALIDATION_FAILED", { problems });
    if (byCode.has(entry.code)) fail("DUPLICATE", { code: entry.code });
    for (const locale of ["bn", "en"]) Object.freeze(entry.messages[locale]);
    Object.freeze(entry.messages);
    byCode.set(entry.code, Object.freeze(entry));
    return entry.code;
  }
  for (const entry of extraEntries) register(entry);

  // Resolve one locale with fallback; both locales always non-empty.
  function resolve(entry, params, keepPlaceholders) {
    const out = {};
    let fallback = false;
    for (const locale of ["bn", "en"]) {
      const other = locale === "bn" ? "en" : "bn";
      const m = entry.messages?.[locale]?.message
        ? entry.messages[locale] : entry.messages?.[other];
      if (!entry.messages?.[locale]?.message) fallback = true;
      out[locale] = {
        title: interpolate(m?.title ?? "", params, keepPlaceholders),
        message: interpolate(m?.message ?? "", params, keepPlaceholders),
        guidance: interpolate(m?.guidance ?? "", params, keepPlaceholders),
      };
    }
    return { ...out, localeFallback: fallback };
  }

  function lookup(code, params, { keepPlaceholders = false } = {}) {
    const known = typeof code === "string" && byCode.has(code);
    const entry = known ? byCode.get(code) : byCode.get("UNKNOWN_ERROR");
    const resolved = resolve(entry, params, keepPlaceholders);
    return {
      code: entry.code, // unknown input code is never echoed back
      known,
      httpStatus: entry.httpStatus ?? 500,
      category: entry.category ?? "internal",
      retryable: entry.retryable === true,
      title: { bn: resolved.bn.title, en: resolved.en.title },
      message: { bn: resolved.bn.message, en: resolved.en.message },
      guidance: { bn: resolved.bn.guidance, en: resolved.en.guidance },
      ...(resolved.localeFallback ? { localeFallback: true } : {}),
    };
  }

  // Field-level errors: every bad field listed once, capped, each with
  // its own bn+en message; unknown field codes fall back honestly.
  function fieldErrors(list = []) {
    const seen = new Set();
    const out = [];
    for (const item of Array.isArray(list) ? list : []) {
      const field = FIELD_RE.test(item?.field ?? "") ? item.field : "_form";
      const code = byCode.has(item?.code) ? item.code : "FIELD_INVALID";
      const key = `${field}:${code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const resolved = lookup(code, item?.params);
      out.push({ field, code, message: resolved.message,
        guidance: resolved.guidance });
      if (out.length >= 20) break;
    }
    return out;
  }

  // The uniform envelope for every API error. No success flag, ever.
  function envelope({ code, fields, params, requestId,
                      retryAfterSeconds, details } = {}) {
    const resolved = lookup(code, params);
    const error = {
      code: resolved.code,
      title: resolved.title,
      message: resolved.message,
      guidance: resolved.guidance,
      retryable: resolved.retryable,
    };
    if (resolved.localeFallback) error.localeFallback = true;
    const cleanFields = fieldErrors(fields);
    if (cleanFields.length) error.fields = cleanFields;
    if (resolved.retryable && Number.isFinite(retryAfterSeconds)
        && retryAfterSeconds > 0)
      error.retryAfterSeconds = Math.min(86400, Math.ceil(retryAfterSeconds));
    const cleanDetails = scrubDetails(details);
    if (cleanDetails !== undefined) error.details = cleanDetails;
    return {
      status: resolved.httpStatus,
      body: {
        error,
        requestId: REQUEST_ID_RE.test(requestId ?? "")
          ? requestId : randomUUID(),
      },
    };
  }

  // Turn anything thrown into the envelope without trusting it: a
  // driver/gateway error's message, stack and details stay server-side.
  function envelopeFromError(err, { requestId } = {}) {
    const code = err && typeof err === "object" && CODE_RE.test(err.code ?? "")
      && byCode.has(err.code) ? err.code : "UNKNOWN_ERROR";
    return envelope({ code, requestId,
      fields: err?.fields, params: err?.params,
      retryAfterSeconds: err?.retryAfterSeconds, details: err?.details });
  }

  function catalogForAdmin(actor) {
    if (!actor || !(actor.accountId ?? actor.userId)) fail("UNAUTHENTICATED");
    if (actor.role !== "platform_admin") fail("PERMISSION_DENIED");
    const entries = [...byCode.values()]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((entry) => {
        const resolved = lookup(entry.code, undefined, { keepPlaceholders: true });
        return { code: entry.code, httpStatus: entry.httpStatus,
          category: entry.category, retryable: entry.retryable === true,
          title: resolved.title, message: resolved.message,
          guidance: resolved.guidance,
          ...(resolved.localeFallback ? { localeFallback: true } : {}) };
      });
    // Legacy incomplete entries count against completeness: the admin
    // sees the gap instead of a clean bill over a missing language.
    const validation = validateCatalog([...byCode.values()]);
    return { entries, count: entries.length,
      complete: validation.ok, problems: validation.problems };
  }

  return { register, lookup, fieldErrors, envelope, envelopeFromError,
    catalogForAdmin,
    validate: () => validateCatalog([...byCode.values()]),
    codes: () => [...byCode.keys()].sort() };
}

export const errorService = createErrorService();
