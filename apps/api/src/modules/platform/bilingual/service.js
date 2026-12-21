// Bilingual service (steps 366-370): TranslationCatalog +
// LocaleResolver. Honesty rules enforced here, server-side:
//  - a missing translation is served as the other locale's real text
//    with localeFallback + a bilingual notice -- never the key name,
//    never blank, never silently;
//  - machine output is always marked machine_unreviewed; it is never
//    presented as reviewed (registration rejects that claim too);
//  - user-written content is never auto-translated;
//  - a tenant override is visible only to that tenant; another
//    tenant gets the platform entry exactly as if the override did
//    not exist;
//  - a locale preference belongs to the session actor only, keyed by
//    (tenant, account); no caller can read or write another's.
import {
  CORE_ENTRIES, DEFAULT_LOCALE, FALLBACK_NOTICE, KEY_RE, LOCALES,
  MACHINE_NOTICE, UNAVAILABLE_TEXT, validateEntry, validateValue,
} from "./catalog.js";

export class BilingualError extends Error {
  constructor(code, details) {
    super(code);
    this.name = "BilingualError";
    this.code = code;
    if (details) this.details = details;
  }
}
const fail = (code, details) => { throw new BilingualError(code, details); };

// Preference store interface: get(scopeKey) / set(scopeKey, record).
// The default is in-memory (process-lifetime only, honestly labelled
// in the README); the host binds the user_locale_preferences table
// (migration 0001) for durable persistence. This module never claims
// durability it does not have.
export function createMemoryPreferenceStore() {
  const rows = new Map();
  return {
    durable: false,
    get: (k) => rows.get(k) ?? null,
    set: (k, v) => { rows.set(k, v); },
  };
}

export function parseAcceptLanguage(header) {
  if (typeof header !== "string") return null;
  const ranked = header.split(",").map((part) => {
    const [tag, ...params] = part.trim().split(";");
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const quality = q ? Number(q.slice(2)) : 1;
    return { tag: tag.toLowerCase(), quality: Number.isFinite(quality) ? quality : 0 };
  }).filter((r) => r.tag && r.quality > 0)
    .sort((a, b) => b.quality - a.quality);
  for (const { tag } of ranked) {
    const base = tag.split("-")[0];
    if (LOCALES.includes(base)) return base;
  }
  return null;
}

export function createBilingualService({
  extraEntries = [], legacyEntries = [],
  preferenceStore = createMemoryPreferenceStore(),
} = {}) {
  const byScope = new Map(); // `${tenantId ?? ""}|${key}` -> entry
  const scopeOf = (tenantId, key) => `${tenantId ?? ""}|${key}`;
  for (const entry of CORE_ENTRIES)
    byScope.set(scopeOf(null, entry.key), entry);
  // Legacy rows may lack a locale or carry unreviewed machine text;
  // they are served only with honest marks. Structurally invalid
  // legacy values (markup, bidi, wrong script) are dropped, not
  // served -- a bad row must not become a rendered string.
  for (const entry of legacyEntries) {
    if (!entry || typeof entry.key !== "string" || !KEY_RE.test(entry.key))
      continue;
    const values = {};
    for (const locale of LOCALES) {
      const v = entry.values?.[locale];
      if (v && validateValue(locale, v).length === 0) values[locale] = v;
    }
    if (Object.keys(values).length)
      byScope.set(scopeOf(entry.tenantId ?? null, entry.key),
        { key: entry.key, tenantId: entry.tenantId ?? null, values });
  }

  function register(entry) {
    const problems = validateEntry(entry);
    if (problems.length) fail("VALIDATION_FAILED", { problems });
    const scope = scopeOf(entry.tenantId ?? null, entry.key);
    if (byScope.has(scope)) fail("DUPLICATE", { key: entry.key });
    const frozen = Object.freeze({
      key: entry.key, tenantId: entry.tenantId ?? null,
      values: Object.freeze({
        bn: Object.freeze({ ...entry.values.bn }),
        en: Object.freeze({ ...entry.values.en }),
      }),
    });
    byScope.set(scope, frozen);
    return { key: entry.key, tenantScoped: Boolean(entry.tenantId) };
  }
  for (const entry of extraEntries) register(entry);

  function findEntry(actor, key) {
    if (actor?.tenantId) {
      const own = byScope.get(scopeOf(actor.tenantId, key));
      if (own) return own;
    }
    return byScope.get(scopeOf(null, key)) ?? null;
  }

  function requireActor(actor) {
    if (!actor?.accountId || typeof actor.accountId !== "string")
      fail("UNAUTHENTICATED");
  }
  function requireLocale(locale) {
    if (!LOCALES.includes(locale)) fail("VALIDATION_FAILED", { field: "locale" });
    return locale;
  }

  // Resolve one key for one locale. The result always states what
  // the text actually is: its real locale, its origin, whether a
  // human reviewed it, and whether it is a fallback.
  function resolveMessage({ actor, key, locale, params = {} } = {}) {
    requireActor(actor);
    requireLocale(locale);
    const entry = typeof key === "string" && KEY_RE.test(key)
      ? findEntry(actor, key) : null;
    if (!entry || (!entry.values.bn && !entry.values.en)) {
      // Unknown/untranslated key: honest unavailable text in the
      // requested locale. The key name is never shown as the text,
      // and unknown input is never echoed back.
      return {
        key: entry ? entry.key : null, locale, textLocale: locale,
        text: UNAVAILABLE_TEXT[locale], missing: true,
        localeFallback: false, machineTranslated: false,
        reviewStatus: "missing", origin: null,
      };
    }
    const other = locale === "bn" ? "en" : "bn";
    const fallback = !entry.values[locale];
    const value = entry.values[locale] ?? entry.values[other];
    const textLocale = fallback ? other : locale;
    const missingParams = [];
    const text = value.text.replace(/\{([a-z][a-z0-9_]*)\}/g, (whole, name) => {
      if (params && Object.prototype.hasOwnProperty.call(params, name) &&
          params[name] !== null && params[name] !== undefined)
        return String(params[name]);
      missingParams.push(name);
      return whole; // never invent a parameter value
    });
    const machine = value.origin === "machine";
    return {
      key: entry.key, locale, textLocale, text,
      missing: false,
      localeFallback: fallback,
      ...(fallback ? {
        missingLocale: locale, fallbackFrom: other,
        notice: { bn: FALLBACK_NOTICE.bn, en: FALLBACK_NOTICE.en },
      } : {}),
      machineTranslated: machine,
      reviewStatus: value.reviewed ? "reviewed" : "machine_unreviewed",
      origin: value.origin,
      ...(machine && !value.reviewed
        ? { machineNotice: { bn: MACHINE_NOTICE.bn, en: MACHINE_NOTICE.en } }
        : {}),
      ...(missingParams.length ? { missingParams } : {}),
    };
  }

  // Whole catalog for a locale: every key visible to this actor
  // (platform + own-tenant overrides), each resolved with the same
  // honesty marks. Admins additionally get the gap count; the count
  // is computed from the catalog, never asserted.
  function catalogFor({ actor, locale } = {}) {
    requireActor(actor);
    requireLocale(locale);
    const keys = new Set();
    for (const entry of byScope.values()) {
      if (!entry.tenantId || entry.tenantId === actor.tenantId)
        keys.add(entry.key);
    }
    const entries = [...keys].sort()
      .map((key) => resolveMessage({ actor, key, locale }));
    const result = {
      locale, count: entries.length, entries,
      preference: getPreference(actor),
    };
    if (actor.role === "platform_admin") {
      result.gaps = {
        missing: entries.filter((e) => e.localeFallback || e.missing).length,
        machineUnreviewed:
          entries.filter((e) => e.reviewStatus === "machine_unreviewed").length,
        total: entries.length,
      };
    }
    return result;
  }

  const prefScope = (actor) => `${actor.tenantId ?? ""}|${actor.accountId}`;

  function getPreference(actor) {
    requireActor(actor);
    const row = preferenceStore.get(prefScope(actor));
    return row
      ? { locale: row.locale, source: "saved", version: row.version }
      : { locale: null, source: "none", version: 0 };
  }

  // Writes only the session actor's own preference. Any account or
  // tenant named by the caller is not an input to this function.
  function setPreference(actor, locale) {
    requireActor(actor);
    requireLocale(locale);
    const scope = prefScope(actor);
    const current = preferenceStore.get(scope);
    if (current?.locale === locale)
      return { locale, source: "saved", version: current.version, changed: false };
    const record = { locale, version: (current?.version ?? 0) + 1 };
    preferenceStore.set(scope, record);
    return { locale, source: "saved", version: record.version, changed: true };
  }

  // LocaleResolver order: explicit choice > saved preference >
  // Accept-Language > Bangla default. An invalid explicit choice is
  // an error, not a silent default.
  function resolveLocale({ actor, explicit, acceptLanguage } = {}) {
    requireActor(actor);
    if (explicit !== undefined && explicit !== null)
      return { locale: requireLocale(explicit), source: "explicit" };
    const saved = getPreference(actor);
    if (saved.locale) return { locale: saved.locale, source: "saved" };
    const fromHeader = parseAcceptLanguage(acceptLanguage);
    if (fromHeader) return { locale: fromHeader, source: "accept_language" };
    return { locale: DEFAULT_LOCALE, source: "default" };
  }

  // User-written content keeps its original language. It is labelled,
  // never machine-rewritten behind the reader's back.
  function presentUserContent({ actor, text, sourceLocale, locale } = {}) {
    requireActor(actor);
    requireLocale(locale);
    if (typeof text !== "string") fail("VALIDATION_FAILED", { field: "text" });
    return {
      text, sourceLocale: LOCALES.includes(sourceLocale) ? sourceLocale : null,
      locale, translated: false, machineTranslated: false,
    };
  }

  function formatNumber({ value, locale } = {}) {
    requireLocale(locale);
    if (typeof value !== "number" || !Number.isFinite(value))
      fail("VALIDATION_FAILED", { field: "value" });
    return new Intl.NumberFormat(locale === "bn" ? "bn-BD" : "en-US")
      .format(value);
  }
  function formatCurrency({ value, locale, currency = "BDT" } = {}) {
    requireLocale(locale);
    if (typeof value !== "number" || !Number.isFinite(value))
      fail("VALIDATION_FAILED", { field: "value" });
    if (!/^[A-Z]{3}$/.test(currency)) fail("VALIDATION_FAILED", { field: "currency" });
    return new Intl.NumberFormat(locale === "bn" ? "bn-BD" : "en-US",
      { style: "currency", currency }).format(value);
  }

  return {
    register, resolveMessage, catalogFor, getPreference, setPreference,
    resolveLocale, presentUserContent, formatNumber, formatCurrency,
    preferenceDurable: preferenceStore.durable === true,
  };
}
