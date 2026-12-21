import { fail } from "./errors.js";
import { slugShapeError } from "../slug.js";

/**
 * Host parsing and tenant-context classification (steps 41-45).
 *
 * Trust rules:
 * - The Host header is attacker-controlled text. It is parsed strictly
 *   and only an EXACT active slug yields a tenant context; unknown,
 *   nested, malformed or lookalike hosts never receive tenant data.
 * - `system` is only an exact name from the configured panel allowlist.
 *   A reserved-lookalike (`official-school`, `admln`) is NOT a system
 *   panel — the previous resolveHost treated every reserved-check hit
 *   as system, which would have served impersonation names as panels.
 * - X-Forwarded-Host is ignored unless the Coordinator explicitly
 *   trusts the proxy in front; even then it must be a single value and
 *   passes the same strict parse. A forged forwarded host can never
 *   switch the tenant by default.
 * - Session cookies stay host-only (`__Host-`, no Domain): a session
 *   minted on one subdomain is never sent to another by the browser,
 *   and this layer never directs a Domain-scoped cookie. If a session
 *   arrives by another transport, assertSessionHost fails closed on a
 *   tenant mismatch.
 * - Cache directives: tenant/gone/unknown/invalid contexts are
 *   `private, no-store` with `Vary: Host`, so one tenant's page can
 *   never be served from a shared cache under another host.
 */

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SPECIAL_TLDS = new Set([
  "local", "localhost", "internal", "intranet", "home", "corp", "lan",
  "test", "example", "invalid", "onion", "alt",
]);

/**
 * Validate + normalize the platform root domain from server config.
 * Returns null when not configured (honest not_configured state).
 * Throws TypeError on a configured-but-invalid root: failing loud at
 * startup beats resolving tenants under a guessed root.
 */
export function normalizeRootDomain(raw, { allowLocalhostRoot = false } = {}) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") {
    throw new TypeError("rootDomain must be a string");
  }
  let root = raw.trim().toLowerCase();
  if (root.endsWith(".")) root = root.slice(0, -1);
  if (allowLocalhostRoot && root === "localhost") return root;
  if (!root || root.length > 253 || /[^\x00-\x7F]/.test(root) ||
      /[\s/:@?#[\]\\_*]/.test(root)) {
    throw new TypeError(`rootDomain is not a bare hostname: ${raw}`);
  }
  const labels = root.split(".");
  if (labels.length < 2) {
    throw new TypeError(`rootDomain must contain at least two labels: ${raw}`);
  }
  for (const label of labels) {
    if (!label || label.length > 63 || !LABEL_PATTERN.test(label) ||
        (label.includes("--") && !label.startsWith("xn--"))) {
      throw new TypeError(`rootDomain has an invalid label: ${raw}`);
    }
  }
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,}$/.test(tld) && !tld.startsWith("xn--")) {
    throw new TypeError(`rootDomain must end in a valid TLD: ${raw}`);
  }
  if (SPECIAL_TLDS.has(tld)) {
    throw new TypeError(`rootDomain uses a special-use TLD: ${raw}`);
  }
  if (labels.every((l) => /^\d+$/.test(l))) {
    throw new TypeError(`rootDomain must not be an IP address: ${raw}`);
  }
  return root;
}

/**
 * Strictly parse a Host header value. Returns the normalized hostname
 * (lowercase, port and one trailing dot removed) or null when invalid.
 * Rejected, never rewritten: userinfo, spaces, underscores, control
 * characters, backslash, IPv6 literals, empty labels, non-ASCII
 * (must arrive punycoded), multiple/non-numeric/out-of-range ports.
 */
export function parseHostHeader(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > 300) return null;
  if (/[^\x21-\x7E]/.test(value)) return null; // controls, space, non-ASCII
  if (/[/@_\\?#[\]]/.test(value)) return null;
  let host = value.toLowerCase();
  const colonParts = host.split(":");
  if (colonParts.length > 2) return null;
  if (colonParts.length === 2) {
    const [name, port] = colonParts;
    if (!/^\d{1,5}$/.test(port)) return null;
    const portNum = Number(port);
    if (portNum < 1 || portNum > 65535) return null;
    host = name;
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host || host.length > 253 || host.startsWith(".") ||
      host.endsWith(".") || host.includes("..")) return null;
  for (const label of host.split(".")) {
    if (!label || label.length > 63 || !LABEL_PATTERN.test(label)) return null;
    if (label.includes("--") && !label.startsWith("xn--")) return null;
  }
  return host;
}

const NO_STORE = Object.freeze({
  cacheControl: "private, no-store",
  vary: "Host",
  cookieScope: "host-only",
});
const ROOT_CACHE = Object.freeze({
  cacheControl: "private, no-store",
  vary: "Host",
  cookieScope: "host-only",
});

/**
 * Classify a request host into a context. `lookupSlug(slug)` returns
 * the slug record ({slug, tenantId, status}) or null; it is the only
 * data source and only an exact active record yields a tenant.
 *
 * headers: { host, forwardedHost } raw header values.
 * options: { rootDomain (normalized), systemPanels (exact names),
 *            trustForwardedHost, resolutionEnabled }
 */
export function classifyHost(headers = {}, lookupSlug, options = {}) {
  const {
    rootDomain = null,
    systemPanels = [],
    trustForwardedHost = false,
    resolutionEnabled = true,
  } = options;
  if (!resolutionEnabled) {
    return { kind: "disabled", servable: false, reason: "module_disabled",
      slug: null, tenantId: null, ...NO_STORE };
  }
  if (!rootDomain) {
    return { kind: "not_configured", servable: false,
      reason: "root_domain_not_configured", slug: null, tenantId: null,
      ...NO_STORE };
  }
  let rawHost = headers.host;
  if (trustForwardedHost && headers.forwardedHost !== undefined &&
      headers.forwardedHost !== null && headers.forwardedHost !== "") {
    // A comma list means a proxy chain we cannot attribute; refuse it
    // rather than picking a position an attacker may control.
    if (typeof headers.forwardedHost !== "string" ||
        headers.forwardedHost.includes(",")) {
      return { kind: "invalid_host", servable: false,
        reason: "malformed_forwarded_host", slug: null, tenantId: null,
        ...NO_STORE };
    }
    rawHost = headers.forwardedHost;
  }
  const host = parseHostHeader(rawHost);
  if (!host) {
    return { kind: "invalid_host", servable: false, reason: "malformed_host",
      slug: null, tenantId: null, ...NO_STORE };
  }
  if (host === rootDomain || host === `www.${rootDomain}`) {
    // www is the platform root, never a tenant (and www is reserved,
    // so no tenant can hold it).
    return { kind: "platform_root", servable: true, reason: null,
      slug: null, tenantId: null, ...ROOT_CACHE };
  }
  const suffix = `.${rootDomain}`;
  if (!host.endsWith(suffix)) {
    return { kind: "not_found", servable: false, reason: "foreign_host",
      slug: null, tenantId: null, ...NO_STORE };
  }
  const label = host.slice(0, -suffix.length);
  if (!label || label.includes(".") || slugShapeError(label)) {
    return { kind: "invalid_host", servable: false,
      reason: "malformed_subdomain", slug: null, tenantId: null, ...NO_STORE };
  }
  if (systemPanels.includes(label)) {
    return { kind: "system", servable: true, reason: null, slug: label,
      tenantId: null, ...ROOT_CACHE };
  }
  const rec = typeof lookupSlug === "function" ? lookupSlug(label) : null;
  if (!rec) {
    return { kind: "not_found", servable: false, reason: "unknown_slug",
      slug: label, tenantId: null, ...NO_STORE };
  }
  if (rec.status === "active" && rec.tenantId) {
    return { kind: "tenant", servable: true, reason: null, slug: label,
      tenantId: rec.tenantId, ...NO_STORE };
  }
  // Released/banned: gone, never a redirect, never the old tenant id.
  return { kind: "gone", servable: false,
    reason: rec.status === "banned" ? "slug_banned" : "slug_released",
    slug: label, tenantId: null, ...NO_STORE };
}

/**
 * Bind a session to the host context. On a tenant host the session's
 * tenant must be that tenant; anything else fails closed. On root /
 * system hosts a tenant session does not by itself create a tenant
 * context. Returns the effective tenantId (null outside tenant hosts).
 */
export function assertSessionHost(context, sessionTenantId) {
  if (!context || context.kind !== "tenant") return null;
  if (!sessionTenantId) return context.tenantId; // public tenant page
  if (sessionTenantId !== context.tenantId) {
    fail("TENANT_HOST_MISMATCH",
      "session tenant does not match the host tenant");
  }
  return context.tenantId;
}
