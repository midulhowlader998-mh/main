/** Mobile screen models (Wave 20 Dev2): pure descriptors the native
 * shell renders. No JSX, no platform imports — so every screen's
 * content, language and honesty state is unit-testable in Node.
 *
 * Honesty rules baked into the models:
 *  - Exactly one language toggle per screen (header.toggle).
 *  - No fake numbers, users, balances or sample rows anywhere: a
 *    list screen carries only items the caller fetched from the API,
 *    or an explicit empty/error/loading state.
 *  - Module state text comes from the server answer via
 *    modules.moduleState(); unknown is shown as unknown.
 *  - emailVerified:false renders the unverified notice.
 *  - Password fields are secure-entry and never prefilled.
 */
import { normalizeLocale, languageToggle, t } from "./i18n.js";
import { MODULES, moduleBody, moduleBySlug, moduleState, moduleTitle } from "./modules.js";
import { TABS, guardRoute } from "./navigation.js";
import { errorText } from "./api-client.js";

function header(locale) {
  return { brand: t(locale, "brand"), toggle: languageToggle(locale) };
}

function tabBar(locale, activeRoute, sessionStatus) {
  return TABS.map((tab) => ({
    id: tab.id,
    route: tab.route,
    label: t(locale, tab.labelKey),
    active: tab.route === activeRoute,
    // Locked tabs stay visible; tapping one goes through the guard
    // to login instead of hiding features or faking access.
    locked: tab.authRequired && sessionStatus !== "signedIn",
  }));
}

const STATE_KEY = {
  "unknown": "module.state.unknown",
  "not-reported": "module.state.notReported",
  "wired": "module.state.wired",
  "not-wired": "module.state.notWired",
  "load-failed": "module.state.loadFailed",
};

export function moduleCard(locale, mod, modulesState) {
  const loc = normalizeLocale(locale);
  const state = modulesState?.status === "checking"
    ? { kind: "checking", routes: null, loadErrorCode: null }
    : moduleState(modulesState, mod.slug);
  return {
    slug: mod.slug,
    group: mod.group,
    title: moduleTitle(loc, mod),
    body: moduleBody(loc, mod),
    stateKind: state.kind,
    stateLabel: state.kind === "checking"
      ? t(loc, "module.state.checking") : t(loc, STATE_KEY[state.kind]),
    route: { name: "module", params: { slug: mod.slug } },
  };
}

export function homeScreen({ locale, session, modulesState }) {
  const loc = normalizeLocale(locale);
  return {
    name: "home",
    header: header(loc),
    tabs: tabBar(loc, "home", session?.status),
    title: t(loc, "home.title"),
    lead: t(loc, "home.lead"),
    signedIn: session?.status === "signedIn",
    emailUnverifiedNotice: session?.status === "signedIn" && session.emailVerified !== true
      ? t(loc, "notice.emailUnverified") : null,
    sessionError: session?.status === "error" && session.error
      ? errorText(loc, session.error) : null,
    actions: session?.status === "signedIn"
      ? [{ id: "systems", label: t(loc, "home.ctaSystems"), route: { name: "systems", params: {} } }]
      : [
          { id: "login", label: t(loc, "home.ctaLogin"), route: { name: "login", params: {} } },
          { id: "systems", label: t(loc, "home.ctaSystems"), route: { name: "systems", params: {} } },
        ],
    // Preview cards carry live state only; no counts are invented.
    modulePreview: MODULES.slice(0, 6).map((mod) => moduleCard(loc, mod, modulesState)),
  };
}

export function systemsScreen({ locale, session, modulesState }) {
  const loc = normalizeLocale(locale);
  return {
    name: "systems",
    header: header(loc),
    tabs: tabBar(loc, "systems", session?.status),
    title: t(loc, "systems.title"),
    lead: t(loc, "systems.lead"),
    modulesError: modulesState?.status === "error" && modulesState.error
      ? errorText(loc, modulesState.error) : null,
    cards: MODULES.map((mod) => moduleCard(loc, mod, modulesState)),
  };
}

export function moduleScreen({ locale, session, modulesState, slug }) {
  const loc = normalizeLocale(locale);
  const mod = moduleBySlug(slug);
  if (mod === null) return notFoundScreen({ locale: loc, session });
  const card = moduleCard(loc, mod, modulesState);
  return {
    name: "module",
    header: header(loc),
    tabs: tabBar(loc, "systems", session?.status),
    ...card,
    // No per-module native UI yet: say so, show no sample data.
    emptyLabel: t(loc, "module.noData"),
  };
}

function formScreen({ locale, session, name, titleKey, leadKey, fields, submitKey, submitting, error, fieldErrors, links }) {
  const loc = normalizeLocale(locale);
  return {
    name,
    header: header(loc),
    tabs: tabBar(loc, name, session?.status),
    title: t(loc, titleKey),
    lead: leadKey ? t(loc, leadKey) : null,
    fields: fields.map((f) => ({
      name: f.name,
      label: t(loc, f.labelKey),
      kind: f.kind,
      secure: f.kind === "password",
      autoComplete: f.autoComplete ?? "off",
      value: "", // never prefilled — least of all passwords/tokens
      error: fieldErrors?.[f.name] ? t(loc, fieldErrors[f.name]) : null,
    })),
    submit: { label: t(loc, submitKey), busy: submitting === true },
    error: error ? errorText(loc, error) : null,
    links: (links ?? []).map((l) => ({
      id: l.id, label: t(loc, l.labelKey), route: { name: l.route, params: {} },
    })),
  };
}

export function loginScreen({ locale, session, submitting = false, error = null, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  const screen = formScreen({
    locale: loc, session, name: "login",
    titleKey: "auth.login.title", leadKey: "auth.login.lead",
    fields: [
      { name: "email", labelKey: "field.email", kind: "email", autoComplete: "email" },
      { name: "password", labelKey: "field.password", kind: "password", autoComplete: "current-password" },
      { name: "rememberMe", labelKey: "field.rememberMe", kind: "checkbox" },
    ],
    submitKey: "auth.login.submit", submitting, error, fieldErrors,
    links: [
      { id: "register", labelKey: "auth.noAccount", route: "register" },
      { id: "recovery", labelKey: "auth.forgot", route: "recovery" },
    ],
  });
  screen.submit.label = t(loc, submitting ? "auth.login.submitting" : "auth.login.submit");
  return screen;
}

export function registerScreen({ locale, session, submitting = false, error = null, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  const screen = formScreen({
    locale: loc, session, name: "register",
    titleKey: "auth.register.title", leadKey: "auth.register.lead",
    fields: [
      { name: "displayName", labelKey: "field.displayName", kind: "text", autoComplete: "name" },
      { name: "handle", labelKey: "field.handle", kind: "text", autoComplete: "username" },
      { name: "email", labelKey: "field.email", kind: "email", autoComplete: "email" },
      { name: "phone", labelKey: "field.phone", kind: "tel", autoComplete: "tel" },
      { name: "dateOfBirth", labelKey: "field.dateOfBirth", kind: "date", autoComplete: "bday" },
      { name: "password", labelKey: "field.password", kind: "password", autoComplete: "new-password" },
      { name: "termsAccepted", labelKey: "field.termsAccepted", kind: "checkbox" },
    ],
    submitKey: "auth.register.submit", submitting, error, fieldErrors,
    links: [{ id: "login", labelKey: "auth.haveAccount", route: "login" }],
  });
  screen.submit.label = t(loc, submitting ? "auth.register.submitting" : "auth.register.submit");
  return screen;
}

export function recoveryScreen({ locale, session, submitting = false, error = null, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  return formScreen({
    locale: loc, session, name: "recovery",
    titleKey: "auth.recovery.title", leadKey: "auth.recovery.lead",
    fields: [{ name: "email", labelKey: "field.email", kind: "email", autoComplete: "email" }],
    submitKey: "auth.recovery.submit", submitting, error, fieldErrors,
    links: [{ id: "login", labelKey: "auth.backToLogin", route: "login" }],
  });
}

/** List screen from a real API answer only. `result` is one of
 * { status:"loading" } | { status:"error", error } |
 * { status:"ready", items:[...] } — items are passed through
 * untouched; this layer invents none. */
export function notificationsScreen({ locale, session, result }) {
  const loc = normalizeLocale(locale);
  const base = {
    name: "notifications",
    header: header(loc),
    tabs: tabBar(loc, "notifications", session?.status),
    title: t(loc, "notifications.title"),
  };
  if (result?.status === "ready" && Array.isArray(result.items)) {
    return { ...base, state: result.items.length === 0 ? "empty" : "ready",
      items: result.items,
      emptyLabel: result.items.length === 0 ? t(loc, "notifications.empty") : null,
      error: null };
  }
  if (result?.status === "error") {
    return { ...base, state: "error", items: [], emptyLabel: null,
      error: errorText(loc, result.error),
      retryLabel: t(loc, "common.retry") };
  }
  return { ...base, state: "loading", items: [], emptyLabel: null,
    error: null, loadingLabel: t(loc, "common.loading") };
}

export function profileScreen({ locale, session, profile = null, error = null }) {
  const loc = normalizeLocale(locale);
  return {
    name: "profile",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "profile.title"),
    signedIn: session?.status === "signedIn",
    signedOutLabel: session?.status === "signedIn" ? null : t(loc, "auth.signedOut"),
    emailUnverifiedNotice: session?.status === "signedIn" && session.emailVerified !== true
      ? t(loc, "notice.emailUnverified") : null,
    // Only fields the server actually sent; missing stays null.
    displayName: typeof profile?.displayName === "string" ? profile.displayName : null,
    handle: typeof profile?.handle === "string" ? profile.handle : null,
    avatarUrl: typeof profile?.avatarUrl === "string" && profile.avatarUrl ? profile.avatarUrl : null,
    error: error ? errorText(loc, error) : null,
    logout: session?.status === "signedIn" ? { label: t(loc, "auth.logout") } : null,
  };
}

export function settingsScreen({ locale, session, theme }) {
  const loc = normalizeLocale(locale);
  return {
    name: "settings",
    header: header(loc),
    tabs: tabBar(loc, "settings", session?.status),
    title: t(loc, "settings.title"),
    language: { label: t(loc, "settings.language"), toggle: languageToggle(loc) },
    theme: {
      label: t(loc, "settings.theme"),
      current: theme,
      options: ["light", "dark", "paper"].map((id) => ({
        id, label: t(loc, `theme.${id}`), selected: id === theme,
      })),
    },
  };
}

export function notFoundScreen({ locale, session }) {
  const loc = normalizeLocale(locale);
  return {
    name: "not-found",
    header: header(loc),
    tabs: tabBar(loc, "not-found", session?.status),
    title: t(loc, "notFound.title"),
    body: t(loc, "notFound.body"),
    action: { label: t(loc, "tab.home"), route: { name: "home", params: {} } },
  };
}

/** Resolve a route to its screen model, applying the auth guard.
 * `context` carries { locale, session, modulesState, ... } and the
 * per-screen data the shell fetched. Returns { screen, redirectedFrom }. */
export function screenForRoute(route, context) {
  const { route: guarded, redirectedFrom } = guardRoute(route, context.session?.status);
  const ctx = { ...context, slug: guarded.params.slug };
  const builders = {
    "home": homeScreen, "systems": systemsScreen, "module": moduleScreen,
    "login": loginScreen, "register": registerScreen, "recovery": recoveryScreen,
    "reset": recoveryScreen, "notifications": notificationsScreen,
    "profile": profileScreen, "settings": settingsScreen, "not-found": notFoundScreen,
  };
  return { screen: builders[guarded.name](ctx), redirectedFrom };
}
