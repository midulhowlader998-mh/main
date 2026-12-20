/** Mobile session state + preference storage rules (Wave 20 Dev2).
 *
 * The session itself lives only in the server-set httpOnly cookie in
 * the platform cookie jar (see api-client.js). This module holds the
 * UI's *view* of it as a pure reducer: unknown -> checking ->
 * signedIn | signedOut | error. Only a real GET /auth/me (or login)
 * answer can produce signedIn; a network/config failure is "error",
 * never silently signedOut and never signedIn. emailVerified is kept
 * exactly as the server sent it (only literal true counts).
 *
 * Device storage: the shell may persist ONLY locale + theme through
 * the allowlist below. Passwords, tokens (session/CSRF/recovery),
 * emails and profile data are refused by construction — there is no
 * code path here that writes them.
 */
import { normalizeTheme } from "./config.js";
import { normalizeLocale } from "./i18n.js";
import { ApiError } from "./api-client.js";

export const SESSION_UNKNOWN = Object.freeze(
  { status: "unknown", accountId: null, emailVerified: null, tenantId: null, error: null });

function accountView(data) {
  return {
    accountId: typeof data?.accountId === "string" ? data.accountId : null,
    emailVerified: data?.emailVerified === true,
    // Server-bound tenant context (GET /auth/me tenantId); null is
    // the honest "no tenant picked yet", never a guessed tenant.
    tenantId: typeof data?.tenantId === "string" && data.tenantId ? data.tenantId : null,
  };
}

/** Pure reducer. Events:
 *  { type: "check-started" }
 *  { type: "me-ok", data }        — GET /auth/me 200 body
 *  { type: "me-error", error }    — ApiError from GET /auth/me
 *  { type: "login-ok", data }     — POST /auth/login 200 body
 *  { type: "logout-done" }        — server confirmed logout
 *  { type: "logout-failed", error } — session view unchanged + error
 * Unknown events return the state untouched. */
export function sessionReducer(state, event) {
  switch (event?.type) {
    case "check-started":
      return { ...state, status: "checking", error: null };
    case "me-ok":
    case "login-ok": {
      const view = accountView(event.data);
      if (view.accountId === null) {
        // A 200 without an account id is not a session we can trust.
        return { status: "error", accountId: null, emailVerified: null, tenantId: null,
          error: new ApiError({ kind: "bad_response", status: 200 }) };
      }
      return { status: "signedIn", ...view, error: null };
    }
    case "me-error": {
      const err = event.error;
      // 401 is the server's honest "signed out". Anything else
      // (501 not configured, network, config) is an error state the
      // UI must show — not a signed-out screen pretending all is well.
      if (err instanceof ApiError && err.kind === "http" && err.status === 401) {
        return { status: "signedOut", accountId: null, emailVerified: null, tenantId: null, error: null };
      }
      return { status: "error", accountId: null, emailVerified: null, tenantId: null, error: err ?? null };
    }
    case "tenant-confirmed":
      // Only from a /auth/me answer naming this tenant (tenant.js);
      // signed-out/error views never gain a tenant this way.
      if (state.status !== "signedIn") return state;
      return { ...state,
        tenantId: typeof event.tenantId === "string" && event.tenantId
          ? event.tenantId : null };
    case "logout-done":
      return { status: "signedOut", accountId: null, emailVerified: null, tenantId: null, error: null };
    case "logout-failed":
      // Server did not confirm: keep the previous view, surface error.
      return { ...state, error: event.error ?? null };
    default:
      return state;
  }
}

/** Drive one session check through the API client and fold the real
 * answer into state. Returns the next state; never throws. */
export async function checkSession(api, state = SESSION_UNKNOWN) {
  const checking = sessionReducer(state, { type: "check-started" });
  try {
    const data = await api.me();
    return sessionReducer(checking, { type: "me-ok", data });
  } catch (error) {
    return sessionReducer(checking, { type: "me-error", error });
  }
}

/* ---- Preference storage allowlist ---- */

export const PREFERENCE_KEYS = Object.freeze(["locale", "theme"]);
const STORAGE_PREFIX = "main-mobile:";

/** Wrap a shell-provided async key/value store ({get,set,remove})
 * so only locale/theme can ever be persisted, always normalized.
 * Asking for any other key throws — a future feature must extend
 * the allowlist deliberately, in review, not by accident. */
export function createPreferenceStore(store) {
  if (!store || typeof store.get !== "function" || typeof store.set !== "function") {
    throw new TypeError("preference store needs { get, set }");
  }
  const keyFor = (key) => {
    if (!PREFERENCE_KEYS.includes(key)) {
      throw new Error(`refusing to persist non-preference key: ${String(key)}`);
    }
    return STORAGE_PREFIX + key;
  };
  return Object.freeze({
    async load() {
      const [locale, theme] = await Promise.all([
        store.get(keyFor("locale")), store.get(keyFor("theme")),
      ]);
      return { locale: normalizeLocale(locale), theme: normalizeTheme(theme) };
    },
    async saveLocale(locale) {
      const value = normalizeLocale(locale);
      await store.set(keyFor("locale"), value);
      return value;
    },
    async saveTheme(theme) {
      const value = normalizeTheme(theme);
      await store.set(keyFor("theme"), value);
      return value;
    },
  });
}
