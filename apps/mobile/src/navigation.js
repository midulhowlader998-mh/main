/** Mobile navigation model (Wave 20 Dev2): tabs, routes, deep links.
 *
 * Pure data/functions — the native shell renders these; no navigation
 * library is bundled. Rules:
 *  - One account = one role: there is no workspace/role switcher here.
 *  - Auth-required routes never render for a signed-out user; the
 *    guard returns a login redirect carrying the intended route so
 *    the shell can continue after a real login (never before).
 *  - Deep links are an allowlist: main://<route>[/<slug>] only.
 *    Anything else (other schemes, credentials, unknown routes,
 *    raw ids where a slug belongs) parses to not-found, and a deep
 *    link can never set the API base, locale or session.
 */
import { APP_SCHEME } from "./config.js";
import { moduleBySlug } from "./modules.js";

export const TABS = Object.freeze([
  Object.freeze({ id: "home", route: "home", labelKey: "tab.home", authRequired: false }),
  Object.freeze({ id: "systems", route: "systems", labelKey: "tab.systems", authRequired: false }),
  Object.freeze({ id: "notifications", route: "notifications", labelKey: "tab.notifications", authRequired: true }),
  Object.freeze({ id: "profile", route: "profile", labelKey: "tab.profile", authRequired: true }),
  Object.freeze({ id: "settings", route: "settings", labelKey: "tab.settings", authRequired: false }),
]);

/** route -> { authRequired, tab (owning tab id or null) } */
export const ROUTES = Object.freeze({
  "home": Object.freeze({ authRequired: false, tab: "home" }),
  "systems": Object.freeze({ authRequired: false, tab: "systems" }),
  "module": Object.freeze({ authRequired: false, tab: "systems" }), // params: { slug }
  "login": Object.freeze({ authRequired: false, tab: null }),
  "register": Object.freeze({ authRequired: false, tab: null }),
  "recovery": Object.freeze({ authRequired: false, tab: null }),
  "reset": Object.freeze({ authRequired: false, tab: null }),
  "notifications": Object.freeze({ authRequired: true, tab: "notifications" }),
  "tenants": Object.freeze({ authRequired: true, tab: "profile" }),
  "tenant-create": Object.freeze({ authRequired: true, tab: "profile" }),
  "tenant-members": Object.freeze({ authRequired: true, tab: "profile" }),
  // Wave 27: notification -> my-invites path. Same screen as
  // tenant-members, focused on the my-invites section; owned by
  // the notifications tab because that is where the entry lives.
  // Account-scoped: no tenant context is needed to open it.
  "my-invites": Object.freeze({ authRequired: true, tab: "notifications" }),
  "learning": Object.freeze({ authRequired: true, tab: "systems" }),
  "security": Object.freeze({ authRequired: true, tab: "profile" }),
  "payout-destinations": Object.freeze({ authRequired: true, tab: "profile" }),
  // Platform kill-switch: signed-in only here; the screen/model
  // additionally require platform.audit.read before any state shows.
  "kill-switch": Object.freeze({ authRequired: true, tab: "profile" }),
  // POST-only kill-switch systems (Wave 29): same platform gate.
  "kill-switch-post-only": Object.freeze({ authRequired: true, tab: "profile" }),
  // Ops summary (Wave 28): signed-in only here; the screen/model
  // additionally require platform.audit.read before any state shows.
  "ops-summary": Object.freeze({ authRequired: true, tab: "profile" }),
  // Ops tenant actions (Wave 30): signed-in only here; the
  // screen/model additionally require a platform.tenant.* grant.
  "ops-tenants": Object.freeze({ authRequired: true, tab: "profile" }),
  "terms": Object.freeze({ authRequired: false, tab: "settings" }),
  // Second login step: no session exists yet, so it cannot be
  // auth-required; the screen itself shows an honest no-challenge
  // state unless a real server challenge is in state.
  "login-mfa": Object.freeze({ authRequired: false, tab: null }),
  "profile": Object.freeze({ authRequired: true, tab: "profile" }),
  "settings": Object.freeze({ authRequired: false, tab: "settings" }),
  "not-found": Object.freeze({ authRequired: false, tab: null }),
});

export const INITIAL_ROUTE = Object.freeze({ name: "home", params: Object.freeze({}) });

const SLUG_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/** Validate a route object; returns a normalized frozen route or
 * not-found. A module route needs a real catalog slug — readable
 * slugs only, never raw database ids. */
export function normalizeRoute(route) {
  const name = typeof route?.name === "string" ? route.name : "";
  if (!Object.hasOwn(ROUTES, name)) return { name: "not-found", params: {} };
  if (name === "module") {
    const slug = typeof route.params?.slug === "string" ? route.params.slug : "";
    if (!SLUG_PATTERN.test(slug) || moduleBySlug(slug) === null) {
      return { name: "not-found", params: {} };
    }
    return { name, params: { slug } };
  }
  return { name, params: {} };
}

/** Guard a route against session status ("signedIn" is the only
 * status that opens auth-required routes; unknown/checking/error
 * never do). Returns { route, redirectedFrom } — redirectedFrom is
 * the intended route when sent to login, else null. */
export function guardRoute(route, sessionStatus) {
  const normalized = normalizeRoute(route);
  if (ROUTES[normalized.name].authRequired && sessionStatus !== "signedIn") {
    return { route: { name: "login", params: {} }, redirectedFrom: normalized };
  }
  return { route: normalized, redirectedFrom: null };
}

/** Parse a deep link: main://home, main://systems,
 * main://module/<slug>, main://login … Query strings are ignored
 * except a recovery/reset token, which is passed through untouched
 * for the form (never stored, never logged by this layer). */
export function parseDeepLink(url) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ""));
  } catch {
    return { name: "not-found", params: {} };
  }
  if (parsed.protocol !== `${APP_SCHEME}:` || parsed.username || parsed.password) {
    return { name: "not-found", params: {} };
  }
  const host = parsed.hostname;
  const segments = parsed.pathname.split("/").filter(Boolean)
    .map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  if (host === "module" && segments.length === 1) {
    return normalizeRoute({ name: "module", params: { slug: segments[0] } });
  }
  if (segments.length === 0 && Object.hasOwn(ROUTES, host) && host !== "module") {
    const route = normalizeRoute({ name: host, params: {} });
    if (host === "reset") {
      const token = parsed.searchParams.get("token");
      if (token) return { name: "reset", params: { token } };
    }
    return route;
  }
  return { name: "not-found", params: {} };
}

/** Build a deep link for a route (inverse of parseDeepLink; reset
 * tokens are deliberately never put into a built link). */
export function buildDeepLink(route) {
  const normalized = normalizeRoute(route);
  if (normalized.name === "module") return `${APP_SCHEME}://module/${normalized.params.slug}`;
  return `${APP_SCHEME}://${normalized.name}`;
}

/** Route for tapping one inbox item (Wave 27). Only an item
 * whose server templateId names an invite maps anywhere — to
 * the my-invites route, where accept/decline run against the
 * server list (the notification itself carries no invite id
 * and proves nothing). Every other item maps to null: no
 * destination is invented for it. The server's Wave 27
 * tenant_invite template is exactly such an item; the
 * notifications screen's standing my-invites entry covers
 * invites whose notification was suppressed or already read. */
export function routeForNotification(item) {
  const templateId = typeof item?.templateId === "string"
    ? item.templateId : "";
  if (/(^|_)invite(_|$)/.test(templateId)) {
    return { name: "my-invites", params: {} };
  }
  return null;
}
