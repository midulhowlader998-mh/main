import { MiniAppError } from "./errors.js";
import { SCOPE_NAMES } from "./manifest.js";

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

export function buildSandboxPolicy(manifest, grantedScopes = []) {
  const origin = new URL(manifest.entryUrl).origin;
  for (const s of grantedScopes)
    if (!SCOPE_NAMES.includes(s)) throw new MiniAppError("UNKNOWN_SCOPE", `unknown scope: ${s}`);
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
    grantedScopes: Object.freeze([...grantedScopes]),
    allowedBridgeMethods: Object.freeze(
      Object.entries(BRIDGE_METHODS)
        .filter(([, scope]) => scope === null || grantedScopes.includes(scope))
        .map(([method]) => method)),
    deniedCapabilities: DENIED_CAPABILITIES,
    storageNamespace: `miniapp:${manifest.slug}`, // per tenant+user, bridge-enforced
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

/** Host bridge: only granted, existing methods are callable at all. */
export function createBridge({ grantedScopes = [], handlers = {} }) {
  const api = {};
  for (const [method, fn] of Object.entries(handlers)) {
    api[method] = async (...args) => { assertBridgeCall(grantedScopes, method); return fn(...args); };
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
  constructor({ limit, windowMs, now = () => Date.now() }) {
    if (!Number.isInteger(limit) || limit <= 0) throw new MiniAppError("INVALID_QUOTA", "limit must be a positive integer");
    this.limit = limit; this.windowMs = windowMs; this.now = now; this.hits = new Map();
  }
  tryConsume(key) {
    const t = this.now();
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); return false; }
    arr.push(t); this.hits.set(key, arr); return true;
  }
}
