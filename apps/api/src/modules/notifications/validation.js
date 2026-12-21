import { NotificationError } from "./errors.js";

/**
 * Steps 71-75 input bounds. Everything a caller can put into a
 * notification is bounded here so one enqueue cannot store a
 * megabyte of template vars, forge a preference scope with
 * separator characters, jump the queue with a huge priority, or
 * attach a javascript:/external action link that a screen would
 * later follow. Violations are loud INVALID_REQUEST, never a
 * silent clamp or a raw TypeError.
 */
const bad = (msg) => new NotificationError("INVALID_REQUEST", msg);
const CONTROL = /[\u0000-\u001f\u007f]/;

export function requireId(value, field) {
  if (typeof value !== "string" || !value.trim() || value.length > 128
      || CONTROL.test(value))
    throw bad(`${field} must be a non-empty string of at most 128 characters`);
  return value;
}

export function optionalKey(value, field) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !value || value.length > 200
      || CONTROL.test(value))
    throw bad(`${field} must be a string of 1-200 characters or null`);
  return value;
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Template vars: flat scalars only, bounded count and length. */
export function validateVars(vars) {
  if (vars === undefined) return {};
  if (typeof vars !== "object" || vars === null || Array.isArray(vars))
    throw bad("vars must be an object of string/number/boolean values");
  const entries = Object.entries(vars);
  if (entries.length > 20) throw bad("vars may carry at most 20 values");
  for (const [key, value] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key) || UNSAFE_KEYS.has(key))
      throw bad(`bad vars key: ${key}`);
    if (!["string", "number", "boolean"].includes(typeof value))
      throw bad(`vars.${key} must be a string, number or boolean`);
    if (typeof value === "string" && value.length > 2000)
      throw bad(`vars.${key} is too long (max 2000 characters)`);
    if (typeof value === "number" && !Number.isFinite(value))
      throw bad(`vars.${key} must be a finite number`);
  }
  return vars;
}

export function validateDestinations(destinations) {
  if (destinations === undefined) return {};
  if (typeof destinations !== "object" || destinations === null
      || Array.isArray(destinations))
    throw bad("destinations must be an object keyed by channel");
  for (const [key, value] of Object.entries(destinations)) {
    if (!["email", "sms", "push"].includes(key))
      throw bad(`unknown destination channel: ${key}`);
    if (typeof value !== "string" || value.length > 512 || CONTROL.test(value))
      throw bad(`destinations.${key} must be a string of at most 512 characters`);
  }
  return destinations;
}

export function validatePriority(priority) {
  if (!Number.isInteger(priority) || priority < -100 || priority > 100)
    throw bad("priority must be an integer in [-100, 100]");
  return priority;
}

/* Percent-decode for inspection only (the stored path is never
 * rewritten). Byte-level and deliberately lenient: overlong UTF-8
 * forms a downstream router might fold to ASCII (%c0%ae -> ".",
 * %c0%af -> "/") decode to that ASCII, and invalid sequences
 * become U+FFFD instead of throwing the check open. */
const utf8 = new TextEncoder();
function percentDecodeLenient(value) {
  if (!/%[0-9a-f]{2}/i.test(value)) return value;
  const bytes = [];
  for (let i = 0; i < value.length;) {
    const hex = value[i] === "%" ? value.slice(i + 1, i + 3) : "";
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 3;
    } else {
      const ch = String.fromCodePoint(value.codePointAt(i));
      bytes.push(...utf8.encode(ch));
      i += ch.length;
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i];
    if (lead < 0x80) { out += String.fromCharCode(lead); i++; continue; }
    const len = lead >= 0xc0 && lead <= 0xdf ? 2
      : lead >= 0xe0 && lead <= 0xef ? 3
      : lead >= 0xf0 && lead <= 0xf7 ? 4 : 0;
    const cont = len ? bytes.slice(i + 1, i + len) : [];
    if (!len || cont.length < len - 1
        || cont.some((b) => b < 0x80 || b > 0xbf)) {
      out += "\ufffd";
      i++;
      continue;
    }
    let cp = lead & (len === 2 ? 0x1f : len === 3 ? 0x0f : 0x07);
    for (const b of cont) cp = (cp << 6) | (b & 0x3f);
    out += cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
      ? String.fromCodePoint(cp) : "\ufffd";
    i += len;
  }
  return out;
}

/* Decode repeatedly until stable, so double/triple encoding
 * (%252e%252e, %25252e...) and legacy %uXXXX forms are inspected
 * at the same depth a chain of routers/proxies might apply.
 * Dot/slash lookalikes fold to ASCII for the same reason. */
function decodeForInspection(value) {
  let current = value;
  for (let i = 0; i < 512; i++) {
    const next = percentDecodeLenient(current
      .replace(/%u([0-9a-f]{4})/gi,
        (_, hex) => String.fromCharCode(parseInt(hex, 16))))
      .replace(/[．․。]/g, ".")
      .replace(/／/g, "/")
      .replace(/＼/g, "\\");
    if (next === current) return current;
    current = next;
  }
  return current;
}

/**
 * Optional in-app action target. Only an internal absolute path is
 * ever stored: no scheme, no protocol-relative //host, no
 * backslash, no whitespace/control. The subject may later be
 * deleted; the screen resolves existence at open time and shows an
 * honest "no longer exists" state instead of following a dead or
 * forged link (presentation.js / service.openOwnNotification).
 */
export function validateAction(action) {
  if (action === null || action === undefined) return null;
  if (typeof action !== "object" || Array.isArray(action))
    throw bad("action must be an object { type, id?, path } or null");
  const { type, id = null, path } = action;
  if (typeof type !== "string" || !/^[a-z][a-z0-9_-]*$/.test(type)
      || type.length > 64)
    throw bad("action.type must be a lowercase slug");
  if (id !== null) requireId(id, "action.id");
  if (typeof path !== "string" || path.length > 512
      || !path.startsWith("/") || path.startsWith("//")
      || path.includes("\\") || /\s/.test(path) || CONTROL.test(path)
      || /^[a-z][a-z0-9+.-]*:/i.test(path))
    throw bad("action.path must be an internal absolute path");
  // Dot-segments are refused, never stored: the stored path must
  // mean exactly what it says, with no traversal for a router to
  // normalize away at open time (e.g. /courses/../admin). The check
  // runs on the fully decoded form, re-split on both separators,
  // so encoded separators (..%2fadmin, %2e%2e%5cadmin), double
  // encoding (%252e%252e/admin) and overlong forms (%c0%ae%c0%ae)
  // cannot smuggle a dot-segment past a per-segment comparison.
  // An encoded separator with no dot-segment (a%2fb) stays valid,
  // as do dotted names (v1.2, report%2Epdf).
  const hashAt = path.indexOf("#");
  const queryAt = path.indexOf("?");
  const pathEnd = [hashAt, queryAt].filter((i) => i !== -1)
    .reduce((min, i) => Math.min(min, i), path.length);
  const decodedPath = decodeForInspection(path.slice(0, pathEnd));
  // /%2fevil.example would decode to protocol-relative //evil.example.
  if (/^\/[/\\]/.test(decodedPath))
    throw bad("action.path must be an internal absolute path");
  for (const segment of decodedPath.split(/[/\\]/)) {
    // ";params" and encoded padding are stripped by some routers,
    // so "..;x" / " .. " count as the dot-segment they fold to.
    const core = segment.split(";")[0]
      .replace(/^[\s\u0000-\u001f\u007f]+|[\s\u0000-\u001f\u007f]+$/g, "");
    if (/^\.+$/.test(core))
      throw bad("action.path must not contain dot segments");
  }
  // Query/fragment values are followed by screens too (a next=
  // target, a hash route), so an embedded dot-segment there is
  // refused as well; ordinary values (?tab=lessons, ?q=a%2Fb,
  // ?version=1.2, #section-1) are untouched.
  const suffix = decodeForInspection(path.slice(pathEnd))
    .replace(/[\u0000-\u001f\u007f]/g, "");
  if (/(?:^|[/\\?#&=;])\.{3,}(?=[/\\;])/.test(suffix)
      || /(?:^|[/\\?#&=;])\.\.?(?=[/\\;]|$|[&#])/.test(suffix))
    throw bad("action.path must not contain dot segments");
  return { type, id, path };
}

export function validateLimit(limit, { def = 50, max = 100 } = {}) {
  if (limit === undefined) return def;
  if (!Number.isInteger(limit) || limit < 1 || limit > max)
    throw bad(`limit must be an integer in [1, ${max}]`);
  return limit;
}

/** Opaque inbox cursor: base64url of [createdAt, deliveryId]. */
export function encodeCursor(item) {
  return Buffer.from(JSON.stringify([item.createdAt, item.deliveryId]),
    "utf8").toString("base64url");
}
export function decodeCursor(cursor) {
  if (cursor === null || cursor === undefined) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(String(cursor), "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2
        || typeof parsed[0] !== "string" || typeof parsed[1] !== "string")
      throw new Error("shape");
    return { createdAt: parsed[0], deliveryId: parsed[1] };
  } catch {
    throw new NotificationError("INVALID_CURSOR", "inbox cursor is not valid");
  }
}

const SENSITIVE_VAR = /(code|otp|token|secret|password|passwd|link|pin)/i;

/** Mask a destination for any view that leaves the service. */
export function maskDestination(channel, destination) {
  if (!destination) return destination ?? null;
  if (channel === "in_app") return destination;
  if (channel === "push") return "[push token hidden]";
  if (channel === "email") {
    const [local, domain] = String(destination).split("@");
    return domain ? `${(local || "?").slice(0, 1)}***@${domain}` : "[email hidden]";
  }
  const digits = String(destination);
  return digits.length > 4 ? `***${digits.slice(-4)}` : "[hidden]";
}

/** Redact secret-bearing template vars (OTP codes, reset links). */
export function redactVars(vars = {}) {
  return Object.fromEntries(Object.entries(vars).map(([k, v]) =>
    [k, SENSITIVE_VAR.test(k) ? "[redacted]" : v]));
}
