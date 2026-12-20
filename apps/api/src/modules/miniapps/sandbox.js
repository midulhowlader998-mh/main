import { MiniAppError } from "./errors.js";
import { SCOPE_NAMES } from "./manifest.js";
import { isSafeHttpsUrl } from "../../shared/url-safety.js";

/**
 * Sandbox policy for a mini-app frame.
 *
 * Honest scope: this module produces the policy (CSP, iframe sandbox tokens,
 * Permissions-Policy, bridge method gate) and enforces it at the host-bridge
 * boundary. It is NOT process/OS isolation — the parent app must render the
 * app in a cross-origin sandboxed iframe (or WebView equivalent) applying
 * exactly this policy, and all data access goes through the bridge methods
 * below. There is no filesystem, no direct network, and no secret access:
 * those bridge methods do not exist, so no grant can enable them.
 *
 * Direct network is denied (connect-src 'none'): the app's own origin may
 * serve its static assets, but runtime data flows only via the host bridge,
 * which is scope-checked per call. Payments likewise happen in platform UI.
 */
export const BRIDGE_METHODS = Object.freeze({
  "user.getProfile": "user.profile.read",
  "user.getEmail": "user.email.read",
  "user.getPhone": "user.phone.read",
  "storage.get": "storage.read",
  "storage.set": "storage.write",
  "storage.delete": "storage.write",
  "notifications.send": "notifications.send",
  "payments.request": "payments.request",
  "location.getCoarse": "location.coarse",
  "contacts.pick": "contacts.read",
  "analytics.getOwn": "analytics.read",
  // No scope needed: identity of the frame itself, no user data.
  "app.getLaunchContext": null,
});
export const DENIED_CAPABILITIES = Object.freeze([
  "filesystem", "direct-network", "secrets", "environment", "shell",
  "same-origin-dom", "top-navigation", "popups", "downloads", "camera",
  "microphone", "precise-location", "clipboard-read",
]);

// Shared SSRF guard (SEC-21/27): the sandbox re-checks entryUrl with
// the same full private-range list as manifest validation because it
// must not trust its caller (it previously accepted http://).
const SLUG = /^[a-z][a-z0-9-]{2,39}$/;

function assertEntryUrl(entryUrl) {
  if (!isSafeHttpsUrl(entryUrl))
    throw new MiniAppError("INVALID_ENTRY_URL",
      "entryUrl must be a public https URL without credentials");
  return new URL(entryUrl);
}
function freezeScopes(grantedScopes) {
  if (!Array.isArray(grantedScopes))
    throw new MiniAppError("UNKNOWN_SCOPE", "grantedScopes must be an array");
  for (const s of grantedScopes)
    if (!SCOPE_NAMES.includes(s)) throw new MiniAppError("UNKNOWN_SCOPE", `unknown scope: ${s}`);
  // Snapshot + freeze (SEC-27): later mutation of the caller's array
  // must never widen what this policy/bridge allows.
  return Object.freeze([...new Set(grantedScopes)]);
}

export function buildSandboxPolicy(manifest, grantedScopes = [], { tenantId = null, userId = null } = {}) {
  const origin = assertEntryUrl(manifest?.entryUrl).origin;
  if (typeof manifest?.slug !== "string" || !SLUG.test(manifest.slug))
    throw new MiniAppError("INVALID_MANIFEST", "manifest.slug is required for the sandbox namespace");
  // Storage namespace is per tenant+user+app (SEC-27): slug-only collided
  // across tenants/users. Fail closed when the caller cannot scope it.
  if (!tenantId || !userId)
    throw new MiniAppError("NAMESPACE_UNSCOPED",
      "sandbox policy requires tenantId and userId for the storage namespace");
  const scopes = freezeScopes(grantedScopes);
  const csp = [
    "default-src 'none'",
    `script-src ${origin}`,
    `style-src ${origin} 'unsafe-inline'`,
    `img-src ${origin} data:`,
    `font-src ${origin} data:`,
    "connect-src 'none'", // no direct network; bridge only
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "worker-src 'none'",
  ].join("; ");
  return Object.freeze({
    entryOrigin: origin,
    // allow-scripts only: no allow-same-origin (opaque origin), no top
    // navigation, no popups, no downloads, no modals, no forms.
    iframeSandbox: "allow-scripts",
    contentSecurityPolicy: csp,
    permissionsPolicy: "camera=(), microphone=(), geolocation=(), payment=(), clipboard-read=(), usb=(), serial=()",
    referrerPolicy: "no-referrer",
    grantedScopes: scopes,
    allowedBridgeMethods: Object.freeze(
      Object.entries(BRIDGE_METHODS)
        .filter(([, scope]) => scope === null || scopes.includes(scope))
        .map(([method]) => method)),
    deniedCapabilities: DENIED_CAPABILITIES,
    storageNamespace: `miniapp:${encodeURIComponent(tenantId)}:${encodeURIComponent(userId)}:${manifest.slug}`,
    secretsExposed: false,
    filesystemAccess: false,
    directNetworkAccess: false,
  });
}

/** Gate one bridge call. Throws MiniAppError; returns the required scope. */
export function assertBridgeCall(grantedScopes, method) {
  if (!(method in BRIDGE_METHODS))
    throw new MiniAppError("BRIDGE_METHOD_DENIED",
      `bridge method does not exist (no fs/net/secrets surface): ${method}`);
  const required = BRIDGE_METHODS[method];
  if (required !== null && !(grantedScopes ?? []).includes(required))
    throw new MiniAppError("PERMISSION_DENIED", `missing scope ${required} for ${method}`);
  return required;
}

/** Host bridge: only granted, existing methods are callable at all.
 *  Scopes are snapshotted+frozen at creation (SEC-27): pushing a scope
 *  into the caller's array afterwards does not grant it here. */
export function createBridge({ grantedScopes = [], handlers = {} }) {
  const scopes = freezeScopes(grantedScopes);
  const api = {};
  for (const [method, fn] of Object.entries(handlers)) {
    api[method] = async (...args) => { assertBridgeCall(scopes, method); return fn(...args); };
  }
  return Object.freeze(api);
}

export async function runWithTimeout(fn, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new MiniAppError("INVALID_TIMEOUT", "timeoutMs must be positive");
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new MiniAppError("SANDBOX_TIMEOUT", `exceeded ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

export class WindowQuota {
  // Bounded (SEC-27): the hits Map previously grew per key forever.
  // Expired keys are evicted first; at maxKeys the oldest key goes.
  constructor({ limit, windowMs, maxKeys = 10000, now = () => Date.now() }) {
    if (!Number.isInteger(limit) || limit <= 0) throw new MiniAppError("INVALID_QUOTA", "limit must be a positive integer");
    if (!Number.isFinite(windowMs) || windowMs <= 0) throw new MiniAppError("INVALID_QUOTA", "windowMs must be positive");
    if (!Number.isInteger(maxKeys) || maxKeys <= 0) throw new MiniAppError("INVALID_QUOTA", "maxKeys must be a positive integer");
    this.limit = limit; this.windowMs = windowMs; this.maxKeys = maxKeys;
    this.now = now; this.hits = new Map();
  }
  #prune(t) {
    for (const [k, arr] of this.hits) {
      const live = arr.filter((x) => t - x < this.windowMs);
      if (live.length === 0) this.hits.delete(k);
      else if (live.length !== arr.length) this.hits.set(k, live);
    }
  }
  tryConsume(key) {
    const t = this.now();
    const existing = this.hits.get(key);
    const arr = (existing ?? []).filter((x) => t - x < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); return false; }
    if (existing === undefined && this.hits.size >= this.maxKeys) {
      this.#prune(t);
      while (this.hits.size >= this.maxKeys) {
        const oldest = this.hits.keys().next().value;
        if (oldest === undefined) break;
        this.hits.delete(oldest);
      }
    }
    arr.push(t);
    this.hits.delete(key); // refresh recency for oldest-first eviction
    this.hits.set(key, arr);
    return true;
  }
}
