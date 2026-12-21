/** Pure render functions for the web shell (string in, string out) so the
 * landing, auth screens, dashboard and honest states are unit-testable
 * without a DOM. No data is fetched here and none is invented: callers pass
 * the real auth state obtained from the API (src/api.js) and every panel
 * renders exactly what that state proves — checking, signed out, a server
 * error shown verbatim, or the signed-in account's own profile.
 * Notifications links to its real inbox page (data loads there). Module navigation (Wave 14) lists
 * every API module; each module's wired/not-wired state comes only
 * from the server's live /health/modules answer (modulesState), and
 * modules without a built page state their web UI is not built yet. */
import { normalizeLocale, otherLocale, t } from "./i18n.js";
import {
  MODULE_GROUPS, moduleBody, moduleBySlug, moduleState, moduleTitle, modulesInGroup,
} from "./modules.js";
import { escapeHtml, renderPendingScreen, renderRegisterScreen, renderVerifyScreen } from "./register.js";
import { BUILT_MODULE_PAGES, PAGE_NAMES, renderPage } from "./pages.js";
import { renderTermsPage } from "./terms-page.js";
import { renderKillSwitchPage } from "./kill-switch-page.js";
import { renderKillSwitchPostOnlyPage } from "./kill-switch-post-only-page.js";
import { renderTermsAdminPage } from "./terms-admin-page.js";
import { renderOpsPage } from "./ops-page.js";
import { renderOpsTenantsPage } from "./ops-tenants-page.js";
import { renderSessionsPage } from "./sessions.js";
import { renderPasskeyLogin } from "./passkey.js";

export { PAGE_NAMES };

export { escapeHtml };

export const THEMES = Object.freeze(["light", "dark", "paper"]);
export const SYSTEMS = Object.freeze(["learning", "work", "business", "services", "community", "creator"]);
export const DASH_PANELS = Object.freeze(["overview", "learning", "wallet", "notifications"]);
export const AUTH_ROUTES = Object.freeze(["login", "register", "recovery", "reset", "verify", "verify-pending"]);

/** Auth state shape (owned by main.js):
 * { status: "unknown"|"checking"|"anonymous"|"authenticated"|"error",
 *   me: { accountId, tenantId, authMethod } | null,          // GET /auth/me
 *   profile: PrivateProfile | null,                          // GET /identity/profile
 *   profileError: { message, code } | null,  // session ok, profile failed
 *   emailVerified: boolean | null,  // from the login answer; null = unknown
 *   error: { message, code } | null }        // session check failed (501/network…)
 * Form state shape: { values, fieldErrors: {field: i18nKey},
 *   error: { message, code } | null, noticeKey, submitting,
 *   mfaChallenge?: { challengeToken, challengeExpiresAt, methods } }.
 * Passwords/codes are never echoed back into values; the MFA
 * challenge token lives only in mfaChallenge (memory) and is never
 * rendered into HTML. */
export const ANONYMOUS = Object.freeze({ status: "anonymous", me: null, profile: null, profileError: null, emailVerified: null, error: null });

/** Hash routes only (static hosting, no server rewrites assumed).
 * Query after ? is parsed (recovery links carry ?token=…). */
export function parseRoute(hash) {
  const raw = String(hash ?? "").replace(/^#/, "");
  const [pathPart, queryPart = ""] = raw.split("?");
  const path = pathPart || "/";
  const query = {};
  for (const [k, v] of new URLSearchParams(queryPart)) query[k] = v;
  if (path === "/" || path === "") return { name: "landing", query };
  if (path === "/dashboard") return { name: "dashboard", query };
  // Security settings lives at #/settings/security; #/security is the
  // flat page-name alias the header nav links to. Same page either way.
  if (path === "/settings/security") return { name: "security", query };
  // Terms is a standalone honesty page (Wave 23), not a module page:
  // it stays out of PAGE_NAMES/module nav and is linked from the
  // footer and the registration consent box.
  if (path === "/terms") return { name: "terms", query };
  // Platform kill-switch admin (Wave 24): standalone like terms, out
  // of PAGE_NAMES/module nav; the page itself enforces the platform
  // gate from the server's effective permissions.
  if (path === "/ops/kill-switch") return { name: "kill-switch", query };
  // POST-only kill-switch systems (Wave 30): search/reputation/
  // miniapps have no snapshot GET; their own gated page reads the
  // audit-gated state surfaces instead.
  if (path === "/ops/kill-switch-post-only") return { name: "kill-switch-post-only", query };
  // Terms admin (Wave 26): standalone like kill-switch; the page
  // enforces the platform gate (audit.read / terms.manage).
  if (path === "/ops/terms") return { name: "terms-admin", query };
  // Platform ops summary (Wave 28): readiness + module state, gated
  // on platform.audit.read by the page itself; links onward to the
  // kill-switch / terms-admin pages above.
  if (path === "/ops") return { name: "ops", query };
  // Platform tenant review/suspension (Wave 29): standalone like
  // kill-switch; the page enforces platform.tenant.* itself.
  if (path === "/ops/tenants") return { name: "ops-tenants", query };
  // Device/session list (steps 11-15): standalone like terms, out of
  // PAGE_NAMES/module nav; linked from the header, bottom nav and
  // dashboard for signed-in accounts.
  if (path === "/sessions") return { name: "sessions", query };
  for (const name of PAGE_NAMES) if (path === `/${name}`) return { name, query };
  if (path === "/modules") return { name: "modules", query };
  const moduleMatch = path.match(/^\/modules\/([a-z][a-z0-9-]*)$/);
  if (moduleMatch && moduleBySlug(moduleMatch[1])) {
    return { name: "module", module: moduleMatch[1], query };
  }
  for (const name of AUTH_ROUTES) if (path === `/${name}`) return { name, query };
  return { name: "notfound", path, query };
}

export function normalizeTheme(value) {
  return THEMES.includes(value) ? value : "light";
}

function displayIdentity(auth) {
  const profile = auth?.profile;
  if (profile?.displayName) return profile.displayName;
  if (profile?.handle) return `@${profile.handle}`;
  return null;
}

function header(locale, route, theme, auth) {
  const other = otherLocale(locale);
  const current = (name) => (route.name === name ? ' aria-current="page"' : "");
  const modulesCurrent = route.name === "modules" || route.name === "module"
    ? ' aria-current="page"' : "";
  const themeOptions = THEMES.map((name) =>
    `<option value="${name}"${name === theme ? " selected" : ""}>${escapeHtml(t(locale, `theme.${name}`))}</option>`).join("");
  const signedIn = auth?.status === "authenticated";
  const identity = signedIn ? displayIdentity(auth) : null;
  const accountLinks = signedIn
    ? `${identity ? `<span class="account-chip" title="${escapeHtml(identity)}">${escapeHtml(identity)}</span>` : ""}
    <a href="#/sessions"${current("sessions")}>${escapeHtml(t(locale, "nav.sessions"))}</a>
    <button type="button" class="nav-action" data-action="logout">${escapeHtml(t(locale, "nav.logout"))}</button>`
    : `<a href="#/login"${current("login")}>${escapeHtml(t(locale, "nav.login"))}</a>
    <a href="#/register"${current("register")}>${escapeHtml(t(locale, "nav.register"))}</a>`;
  return `<header class="topbar">
  <a class="brand" href="#/">${escapeHtml(t(locale, "brand"))}</a>
  <nav class="topnav" aria-label="Primary">
    <a href="#/"${current("landing")}>${escapeHtml(t(locale, "nav.home"))}</a>
    <a href="#/dashboard"${current("dashboard")}>${escapeHtml(t(locale, "nav.dashboard"))}</a>
    <a href="#/modules"${modulesCurrent}>${escapeHtml(t(locale, "nav.modules"))}</a>
    ${PAGE_NAMES.map((name) => `<a href="#/${name}"${current(name)}>${escapeHtml(t(locale, `nav.${name}`))}</a>`).join("")}
    ${accountLinks}
  </nav>
  <div class="topbar-actions">
    <label class="theme-picker"><span class="sr-only">${escapeHtml(t(locale, "theme.label"))}</span>
      <select data-action="theme" aria-label="${escapeHtml(t(locale, "theme.label"))}">${themeOptions}</select></label>
    <button type="button" class="lang-toggle" data-action="lang" data-locale="${other}"
      aria-label="${escapeHtml(t(locale, "lang.toggle"))}">${locale === "bn" ? "বাংলা | EN" : "EN | বাংলা"}</button>
  </div>
</header>`;
}

function bottomNav(locale, route, auth) {
  const current = (name) => (route.name === name ? ' aria-current="page"' : "");
  const modulesCurrent = route.name === "modules" || route.name === "module"
    ? ' aria-current="page"' : "";
  const signedIn = auth?.status === "authenticated";
  const account = signedIn
    ? `<a href="#/sessions"${current("sessions")}>${escapeHtml(t(locale, "nav.sessions"))}</a>
  <button type="button" data-action="logout">${escapeHtml(t(locale, "nav.logout"))}</button>`
    : `<a href="#/login"${current("login")}>${escapeHtml(t(locale, "nav.login"))}</a>`;
  return `<nav class="bottom-nav" aria-label="Primary">
  <a href="#/"${current("landing")}>${escapeHtml(t(locale, "nav.home"))}</a>
  <a href="#/dashboard"${current("dashboard")}>${escapeHtml(t(locale, "nav.dashboard"))}</a>
  <a href="#/modules"${modulesCurrent}>${escapeHtml(t(locale, "nav.modules"))}</a>
  ${account}
</nav>`;
}

export function emptyState(locale, panel) {
  return `<div class="empty-state" role="status">
  <p class="empty-title">${escapeHtml(t(locale, "empty.title"))}</p>
  <p>${escapeHtml(t(locale, `empty.${panel}`))}</p>
  <p class="muted">${escapeHtml(t(locale, "empty.body"))}</p>
</div>`;
}

/** Honest error box: the server's own localized message, plus its machine
 * code when present so support can act on it. Never a fake success. */
export function errorBox(locale, error) {
  if (!error?.message) return "";
  const code = error.code
    ? `<p class="error-code">${escapeHtml(t(locale, "err.code"))}: <code>${escapeHtml(error.code)}</code></p>` : "";
  return `<div class="alert alert-error" role="alert" tabindex="-1" data-error-summary>
  <p class="alert-title">${escapeHtml(t(locale, "form.errorTitle"))}</p>
  <p>${escapeHtml(error.message)}</p>${code}
</div>`;
}

function noticeBox(locale, form) {
  if (!form?.noticeKey) return "";
  return `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(locale, form.noticeKey))}</p></div>`;
}

function landing(locale, auth) {
  const cards = SYSTEMS.map((sys) => `<article class="card">
    <h3>${escapeHtml(t(locale, `sys.${sys}.title`))}</h3>
    <p>${escapeHtml(t(locale, `sys.${sys}.body`))}</p>
    <p class="state-badge">${escapeHtml(t(locale, "sys.state"))}</p>
  </article>`).join("\n");
  const signedIn = auth?.status === "authenticated";
  const ctas = signedIn
    ? `<a class="btn btn-primary" href="#/dashboard">${escapeHtml(t(locale, "hero.ctaDashboard"))}</a>`
    : `<a class="btn btn-primary" href="#/register">${escapeHtml(t(locale, "nav.register"))}</a>
    <a class="btn" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>
    <a class="btn" href="#/dashboard">${escapeHtml(t(locale, "hero.ctaDashboard"))}</a>`;
  return `<section class="hero">
  <p class="kicker">${escapeHtml(t(locale, "hero.kicker"))}</p>
  <h1>${escapeHtml(t(locale, "hero.title"))}</h1>
  <p class="lead">${escapeHtml(t(locale, "hero.lead"))}</p>
  <p class="cta-row">${ctas}
    <button type="button" class="btn" data-action="scroll" data-target="systems">${escapeHtml(t(locale, "hero.ctaSystems"))}</button>
  </p>
</section>
<section id="systems" class="section">
  <h2>${escapeHtml(t(locale, "systems.title"))}</h2>
  <p class="muted">${escapeHtml(t(locale, "systems.lead"))}</p>
  <div class="grid">${cards}</div>
</section>
<section class="section">
  <h2>${escapeHtml(t(locale, "principles.title"))}</h2>
  <ul class="principles">
    <li>${escapeHtml(t(locale, "principles.honest"))}</li>
    <li>${escapeHtml(t(locale, "principles.mobile"))}</li>
    <li>${escapeHtml(t(locale, "principles.language"))}</li>
  </ul>
</section>
<section class="section notice" aria-label="${escapeHtml(t(locale, "nav.status"))}">
  <h2>${escapeHtml(t(locale, "status.title"))}</h2>
  <p>${escapeHtml(t(locale, "status.body"))}</p>
</section>`;
}

/* ---- Auth screens ---------------------------------------------------- */

function field(locale, form, { name, labelKey, type = "text", autocomplete = "", hintKey = null, required = true, inputmode = null }) {
  const errorKey = form?.fieldErrors?.[name];
  const describedBy = [hintKey ? `hint-${name}` : null, errorKey ? `err-${name}` : null].filter(Boolean).join(" ");
  // Passwords are never written back into the page. (The recovery token
  // arrives in the link itself, so pre-filling it adds no exposure.)
  const secret = type === "password";
  const value = secret ? "" : escapeHtml(form?.values?.[name] ?? "");
  return `<div class="field">
  <label for="field-${name}">${escapeHtml(t(locale, labelKey))}</label>
  <input id="field-${name}" name="${name}" type="${type}" value="${value}"
    ${autocomplete ? `autocomplete="${autocomplete}"` : ""}${inputmode ? ` inputmode="${inputmode}"` : ""}
    ${required ? "required" : ""}${errorKey ? ' aria-invalid="true"' : ""}
    ${describedBy ? `aria-describedby="${describedBy}"` : ""}>
  ${hintKey ? `<p class="hint" id="hint-${name}">${escapeHtml(t(locale, hintKey))}</p>` : ""}
  ${errorKey ? `<p class="field-error" id="err-${name}" role="alert">${escapeHtml(t(locale, errorKey))}</p>` : ""}
</div>`;
}

/** Second login step (SEC-35): rendered only when the server's login
 * answer carried mfaRequired + a challenge. The challenge token
 * itself is never rendered (main.js holds it in memory); only the
 * methods the server offered are offered back, exactly one factor
 * per submit. No session exists yet — the copy says so. */
function mfaChallengeScreen(locale, form) {
  const challenge = form?.mfaChallenge ?? {};
  const methods = Array.isArray(challenge.methods)
    ? challenge.methods.filter((m) => m === "totp" || m === "backup_code") : [];
  const submitting = form?.submitting === true;
  const methodOptions = methods.map((method) =>
    `<option value="${method}">${escapeHtml(t(locale,
      method === "totp" ? "security.stepUpTotp" : "security.stepUpBackup"))}</option>`).join("");
  const body = methods.length === 0
    ? `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "auth.mfa.noMethod"))}</p></div>`
    : `<form class="auth-form" data-auth-form="login-mfa" novalidate>
  <div class="field"><label for="field-mfa-method">${escapeHtml(t(locale, "security.stepUpMethod"))}</label>
    <select id="field-mfa-method" name="method">${methodOptions}</select></div>
  ${methods.includes("totp") ? field(locale, form, { name: "totpCode", labelKey: "security.totpCode", autocomplete: "one-time-code", inputmode: "numeric", required: false }) : ""}
  ${methods.includes("backup_code") ? field(locale, form, { name: "backupCode", labelKey: "security.backupCode", autocomplete: "one-time-code", required: false }) : ""}
  <button type="submit" class="btn btn-primary btn-block" ${submitting ? 'disabled aria-busy="true"' : ""}>${escapeHtml(t(locale, submitting ? "auth.mfa.submitting" : "auth.mfa.submit"))}</button>
  </form>`;
  const expires = typeof challenge.challengeExpiresAt === "string" && challenge.challengeExpiresAt
    ? `<p class="muted">${escapeHtml(t(locale, "auth.mfa.expires"))}: ${escapeHtml(challenge.challengeExpiresAt)}</p>` : "";
  return `<section class="section auth-section">
  <h1>${escapeHtml(t(locale, "auth.mfa.title"))}</h1>
  <p class="lead">${escapeHtml(t(locale, "auth.mfa.lead"))}</p>
  ${noticeBox(locale, form)}
  ${errorBox(locale, form?.error)}
  ${body}
  ${expires}
  <p class="form-links"><button type="button" class="btn" data-action="mfa-cancel">${escapeHtml(t(locale, "auth.mfa.cancel"))}</button></p>
</section>`;
}

function authScreen(locale, kind, form, route, registerTermsState = null) {
  if (kind === "login" && form?.mfaChallenge) return mfaChallengeScreen(locale, form);
  if (kind === "register") {
    return renderRegisterScreen(locale, form, {
      errorBoxHtml: errorBox(locale, form?.error), noticeHtml: noticeBox(locale, form),
      termsState: registerTermsState,
    });
  }
  const submitting = form?.submitting === true;
  const email = field(locale, form, { name: "email", labelKey: "field.email", type: "email", autocomplete: "email", inputmode: "email" });
  const fields = {
    login: `${email}
  ${field(locale, form, { name: "password", labelKey: "field.password", type: "password", autocomplete: "current-password" })}
  <div class="field">
  <label class="check-field" for="field-rememberMe">
    <input id="field-rememberMe" name="rememberMe" type="checkbox" value="on"
      ${form?.values?.rememberMe === true || form?.values?.rememberMe === "on" ? "checked" : ""}>
    <span>${escapeHtml(t(locale, "field.rememberMe"))}</span>
  </label>
  </div>
  <p class="form-links"><a href="#/recovery">${escapeHtml(t(locale, "auth.forgot"))}</a></p>`,
    recovery: email,
    reset: `${field(locale, { ...form, values: { ...form?.values, token: route?.query?.token ?? form?.values?.token } },
      { name: "token", labelKey: "field.token", autocomplete: "one-time-code" })}
  ${field(locale, form, { name: "newPassword", labelKey: "field.newPassword", type: "password", autocomplete: "new-password", hintKey: "hint.password" })}`,
  }[kind];
  const switchLink = kind === "login"
    ? `<p class="form-links">${escapeHtml(t(locale, "auth.noAccount"))} <a href="#/register">${escapeHtml(t(locale, "nav.register"))}</a></p>`
    : kind === "register"
      ? `<p class="form-links">${escapeHtml(t(locale, "auth.haveAccount"))} <a href="#/login">${escapeHtml(t(locale, "nav.login"))}</a></p>`
      : `<p class="form-links"><a href="#/login">${escapeHtml(t(locale, "auth.backToLogin"))}</a></p>`;
  return `<section class="section auth-section">
  <h1>${escapeHtml(t(locale, `auth.${kind}.title`))}</h1>
  <p class="lead">${escapeHtml(t(locale, `auth.${kind}.lead`))}</p>
  ${noticeBox(locale, form)}
  ${errorBox(locale, form?.error)}
  <form class="auth-form" data-auth-form="${kind}" novalidate>
  ${fields}
  <button type="submit" class="btn btn-primary btn-block" ${submitting ? 'disabled aria-busy="true"' : ""}>${escapeHtml(t(locale, submitting ? `auth.${kind}.submitting` : `auth.${kind}.submit`))}</button>
  </form>
  ${kind === "login" ? renderPasskeyLogin(locale, form) : ""}
  ${switchLink}
</section>`;
}

/* ---- Module navigation (all modules, honest state) ------------------- */

const MODULE_STATE_KEYS = Object.freeze({
  "wired": "module.state.wired",
  "not-wired": "module.state.notWired",
  "load-failed": "module.state.loadFailed",
  "not-reported": "module.state.notReported",
  "unknown": "module.state.unknown",
});

/** State badge from the server's live answer only. The route count is
 * shown only when the server reported it for a wired module. */
export function moduleStateBadge(locale, modulesState, slug) {
  const state = moduleState(modulesState, slug);
  const label = t(locale, MODULE_STATE_KEYS[state.kind]);
  const routes = state.kind === "wired" && state.routes !== null
    ? ` · ${t(locale, "module.routes")}: ${state.routes}` : "";
  const code = state.loadErrorCode ? ` (${state.loadErrorCode})` : "";
  return `<span class="state-badge module-state-${state.kind}">${escapeHtml(label + routes + code)}</span>`;
}

/** Grouped navigation to EVERY module in the catalog. Used on the
 * dashboard and on #/modules; nothing is omitted or ranked. */
export function moduleNav(locale, modulesState) {
  return MODULE_GROUPS.map((group) => `<section class="module-group" aria-label="${escapeHtml(t(locale, `modules.group.${group}`))}">
    <h3>${escapeHtml(t(locale, `modules.group.${group}`))}</h3>
    <ul class="module-list">${modulesInGroup(group).map((mod) => `
      <li><a class="module-link" href="#/modules/${mod.slug}">
        <span class="module-name">${escapeHtml(moduleTitle(locale, mod))}</span>
        <span class="module-body">${escapeHtml(moduleBody(locale, mod))}</span>
        ${moduleStateBadge(locale, modulesState, mod.slug)}
      </a></li>`).join("")}
    </ul>
  </section>`).join("\n");
}

/** Honest banner for the module-state fetch itself: checking, or the
 * real error with a retry. Ready/unknown-before-first-fetch claim
 * nothing here (badges say "state unknown" until the server answers). */
function modulesStateBanner(locale, modulesState) {
  if (modulesState?.status === "checking") {
    return `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "modules.checking"))}</p></div>`;
  }
  if (modulesState?.status === "error") {
    return `<h2>${escapeHtml(t(locale, "modules.errorTitle"))}</h2>
  ${errorBox(locale, modulesState.error)}
  <p class="cta-row"><button type="button" class="btn btn-primary" data-action="retry-modules">${escapeHtml(t(locale, "modules.retry"))}</button></p>`;
  }
  return "";
}

function modulesPage(locale, modulesState) {
  return `<section class="section">
  <h1>${escapeHtml(t(locale, "modules.title"))}</h1>
  <p class="lead">${escapeHtml(t(locale, "modules.lead"))}</p>
  ${modulesStateBanner(locale, modulesState)}
  ${moduleNav(locale, modulesState)}
</section>`;
}

function modulePage(locale, slug, modulesState, auth) {
  const mod = moduleBySlug(slug);
  const signedIn = auth?.status === "authenticated";
  return `<section class="section">
  <h1>${escapeHtml(moduleTitle(locale, mod))}</h1>
  <p class="lead">${escapeHtml(moduleBody(locale, mod))}</p>
  <p>${moduleStateBadge(locale, modulesState, slug)}</p>
  ${modulesStateBanner(locale, modulesState)}
  ${BUILT_MODULE_PAGES[slug]
    ? `<div class="notice"><p><a class="btn btn-primary" href="${BUILT_MODULE_PAGES[slug]}">${escapeHtml(t(locale, "module.openPage"))}</a></p>`
    : `<div class="notice"><p>${escapeHtml(t(locale, "module.uiNotBuilt"))}</p>`}
  ${signedIn ? "" : `<p>${escapeHtml(t(locale, "module.signInNote"))} <a href="#/login">${escapeHtml(t(locale, "nav.login"))}</a></p>`}
  </div>
  <p class="cta-row"><a class="btn" href="#/modules">${escapeHtml(t(locale, "module.backToModules"))}</a>
  <a class="btn" href="#/dashboard">${escapeHtml(t(locale, "module.backToDashboard"))}</a></p>
</section>`;
}

/* ---- Dashboard -------------------------------------------------------- */

function profilePanel(locale, auth) {
  const profile = auth.profile;
  if (!profile) {
    const detail = auth.profileError
      ? `<p>${escapeHtml(t(locale, "dash.profileError"))} ${escapeHtml(auth.profileError.message)}${auth.profileError.code ? ` (<code>${escapeHtml(auth.profileError.code)}</code>)` : ""}</p>` : "";
    return `${detail}${emptyState(locale, "overview")}`;
  }
  const verifyKey = ["none", "contact", "document", "enhanced"].includes(profile.verificationLevel)
    ? `verify.${profile.verificationLevel}` : null;
  const statusKey = ["active", "closed", "pending_verification"].includes(profile.status) ? `accountStatus.${profile.status}` : null;
  const rows = [
    [t(locale, "field.displayName"), profile.displayName],
    [t(locale, "dash.handle"), profile.handle ? `@${profile.handle}` : null],
    [t(locale, "dash.email"), profile.email],
    [t(locale, "dash.emailVerified"), t(locale, profile.emailVerified ? "dash.verifiedYes" : "dash.verifiedNo")],
    [t(locale, "dash.verification"), verifyKey ? t(locale, verifyKey) : profile.verificationLevel],
    [t(locale, "dash.accountStatus"), statusKey ? t(locale, statusKey) : profile.status],
  ].filter(([, v]) => v !== null && v !== undefined && v !== "");
  return `<dl class="profile-list">${rows.map(([k, v]) =>
    `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>`;
}

function dashboard(locale, auth, modulesState) {
  const head = `<h1>${escapeHtml(t(locale, "dash.title"))}</h1>
  <p class="lead">${escapeHtml(t(locale, "dash.lead"))}</p>`;
  if (!auth || auth.status === "unknown" || auth.status === "checking") {
    return `<section class="section">${head}
  <div class="empty-state" role="status" aria-busy="true"><p class="empty-title">${escapeHtml(t(locale, "dash.checking"))}</p></div>
</section>`;
  }
  if (auth.status === "anonymous") {
    return `<section class="section">${head}
  <div class="notice">
    <h2>${escapeHtml(t(locale, "dash.signInTitle"))}</h2>
    <p>${escapeHtml(t(locale, "dash.signInBody"))}</p>
    <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>
    <a class="btn" href="#/register">${escapeHtml(t(locale, "nav.register"))}</a></p>
  </div>
</section>`;
  }
  if (auth.status === "error") {
    return `<section class="section">${head}
  <h2>${escapeHtml(t(locale, "dash.loadErrorTitle"))}</h2>
  ${errorBox(locale, auth.error)}
  <p class="cta-row"><button type="button" class="btn btn-primary" data-action="retry-session">${escapeHtml(t(locale, "dash.retry"))}</button>
  <a class="btn" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a></p>
</section>`;
  }
  // authenticated: overview is the account's real profile; learning
  // and wallet link to their real pages (data loads there, not faked
  // here); notifications likewise links to its real inbox page.
  const panels = DASH_PANELS.map((panel) => `<section class="card panel" aria-label="${escapeHtml(t(locale, `dash.${panel}`))}">
    <h2>${escapeHtml(t(locale, `dash.${panel}`))}</h2>
    ${panel === "overview" ? profilePanel(locale, auth)
      : panel === "learning" || panel === "wallet" || panel === "notifications"
        ? `<p>${escapeHtml(t(locale, panel === "learning" ? "dash.openLearning"
            : panel === "wallet" ? "dash.openWallet" : "dash.openNotifications"))}</p>
    <p><a class="btn" href="#/${panel}">${escapeHtml(t(locale, "page.open"))}</a></p>`
        : emptyState(locale, panel)}
  </section>`).join("\n");
  // Pending-verification notice: shown only when a real answer says the
  // email is unverified — the profile when it loaded, otherwise the
  // login answer. Unknown (null/absent) claims nothing either way, and
  // a verified email never sees this banner.
  const emailUnverified = auth.profile
    ? auth.profile.emailVerified === false
    : auth.emailVerified === false;
  const verifyNotice = emailUnverified
    ? `<div class="alert alert-notice" role="status" data-email-unverified>
  <p>${escapeHtml(t(locale, "notice.emailUnverified"))}</p>
  <p class="form-links"><a href="#/verify-pending">${escapeHtml(t(locale, "pending.resendTitle"))}</a></p>
</div>`
    : "";
  return `<section class="section">${head}
  ${verifyNotice}
  <div class="grid dashboard-grid">${panels}</div>
  <p class="cta-row"><a class="btn" href="#/sessions">${escapeHtml(t(locale, "nav.sessions"))}</a>
  <a class="btn" href="#/ops">${escapeHtml(t(locale, "nav.ops"))}</a>
  <a class="btn" href="#/ops/kill-switch">${escapeHtml(t(locale, "nav.killSwitch"))}</a>
  <a class="btn" href="#/ops/kill-switch-post-only">${escapeHtml(t(locale, "nav.killSwitchPostOnly"))}</a>
  <a class="btn" href="#/ops/terms">${escapeHtml(t(locale, "nav.termsAdmin"))}</a>
  <a class="btn" href="#/ops/tenants">${escapeHtml(t(locale, "nav.opsTenants"))}</a></p>
  <h2>${escapeHtml(t(locale, "dash.modulesTitle"))}</h2>
  <p class="muted">${escapeHtml(t(locale, "dash.modulesLead"))}</p>
  ${modulesStateBanner(locale, modulesState)}
  <nav aria-label="${escapeHtml(t(locale, "nav.modules"))}">${moduleNav(locale, modulesState)}</nav>
</section>`;
}

function notFound(locale) {
  return `<section class="section">
  <h1>${escapeHtml(t(locale, "notfound.title"))}</h1>
  <p>${escapeHtml(t(locale, "notfound.body"))}</p>
  <p><a class="btn" href="#/">${escapeHtml(t(locale, "notfound.back"))}</a></p>
</section>`;
}

/** Render the whole shell for a route/locale/theme/auth/form state. The
 * single বাংলা|EN toggle and the theme picker live in the header on
 * every route, auth screens included. */
export function renderApp({ hash = "#/", locale = "bn", theme = "light", auth = null, form = null, verifyState = null, modulesState = null, pageState = null, termsState = null, registerTermsState = null, killSwitchState = null, killSwitchPostOnlyState = null, termsAdminState = null, opsState = null, opsTenantsState = null, sessionsState = null, sessionNotice = null } = {}) {
  const loc = normalizeLocale(locale);
  const th = normalizeTheme(theme);
  const route = parseRoute(hash);
  const main = route.name === "terms" ? renderTermsPage(loc, auth, termsState)
    : route.name === "kill-switch" ? renderKillSwitchPage(loc, auth, killSwitchState)
    : route.name === "kill-switch-post-only" ? renderKillSwitchPostOnlyPage(loc, auth, killSwitchPostOnlyState)
    : route.name === "terms-admin" ? renderTermsAdminPage(loc, auth, termsAdminState)
    : route.name === "ops" ? renderOpsPage(loc, auth, opsState)
    : route.name === "ops-tenants" ? renderOpsTenantsPage(loc, auth, opsTenantsState)
    : route.name === "sessions" ? renderSessionsPage(loc, sessionsState, auth)
    : PAGE_NAMES.includes(route.name) ? renderPage(route.name, loc, pageState?.[route.name] ?? null, auth)
    : route.name === "dashboard" ? dashboard(loc, auth, modulesState)
    : route.name === "modules" ? modulesPage(loc, modulesState)
    : route.name === "module" ? modulePage(loc, route.module, modulesState, auth)
    : route.name === "verify" ? renderVerifyScreen(loc, verifyState, { errorBoxHtml: errorBox(loc, verifyState?.error) })
    : route.name === "verify-pending" ? renderPendingScreen(loc, form, { errorBoxHtml: errorBox(loc, form?.error) })
    : AUTH_ROUTES.includes(route.name) ? authScreen(loc, route.name, form, route, registerTermsState)
    : route.name === "notfound" ? notFound(loc) : landing(loc, auth);
  return `<a class="skip-link" href="#main">${escapeHtml(t(loc, "skip"))}</a>
${header(loc, route, th, auth)}
<main id="main" class="container">${sessionNotice?.message ? errorBox(loc, sessionNotice) : ""}${main}</main>
<footer class="footer container"><p class="muted">${escapeHtml(t(loc, "footer.note"))}</p>
<p class="form-links"><a href="#/terms">${escapeHtml(t(loc, "nav.terms"))}</a></p></footer>
${bottomNav(loc, route, auth)}`;
}
