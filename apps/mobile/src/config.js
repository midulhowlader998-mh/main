/** Mobile app configuration (Wave 20 Dev2).
 *
 * A phone has no same-origin default, so the API base must be an
 * absolute URL supplied by the native shell's build config — never a
 * value typed by a user, pasted from a message, or read from a deep
 * link. Production requires https; plain http is accepted only for
 * loopback / emulator-host development when the caller explicitly
 * passes { dev: true }. Credentials, query strings and fragments in
 * the base are refused so a tampered config cannot smuggle them into
 * every request.
 */
export const APP_ID = "main-mobile";
export const APP_SCHEME = "main";
export const SUPPORTED_LOCALES = Object.freeze(["bn", "en"]);
export const DEFAULT_LOCALE = "bn";
export const THEMES = Object.freeze(["light", "dark", "paper"]);
export const DEFAULT_THEME = "light";

const DEV_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "10.0.2.2", "[::1]"]);

/** Resolve/validate an API base.
 * Returns { ok: true, base } or { ok: false, error } where error is a
 * stable code the shell maps to an i18n key (config.*). */
export function resolveApiBase(value, { dev = false } = {}) {
  const raw = String(value ?? "").trim();
  if (raw === "") return { ok: false, error: "config.apiBaseMissing" };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "config.apiBaseInvalid" };
  }
  if (url.username || url.password) return { ok: false, error: "config.apiBaseInvalid" };
  if (url.search || url.hash) return { ok: false, error: "config.apiBaseInvalid" };
  const isHttps = url.protocol === "https:";
  const isDevHttp = dev === true && url.protocol === "http:" && DEV_HTTP_HOSTS.has(url.hostname);
  if (!isHttps && !isDevHttp) return { ok: false, error: "config.apiBaseInsecure" };
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return { ok: true, base: url.origin + path };
}

export function normalizeTheme(value) {
  return THEMES.includes(value) ? value : DEFAULT_THEME;
}
