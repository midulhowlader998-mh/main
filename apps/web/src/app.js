/** Pure render functions for the web shell (string in, string out) so the
 * landing, dashboard and honest empty states are unit-testable without a DOM.
 * No data is fetched here and none is invented: every dashboard panel renders
 * an explicit empty state until a real backend connection exists. */
import { normalizeLocale, otherLocale, t } from "./i18n.js";

export const THEMES = Object.freeze(["light", "dark", "paper"]);
export const SYSTEMS = Object.freeze(["learning", "work", "business", "services", "community", "creator"]);
export const DASH_PANELS = Object.freeze(["overview", "learning", "wallet", "notifications"]);

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

/** Hash routes only (static hosting, no server rewrites assumed). */
export function parseRoute(hash) {
  const path = String(hash ?? "").replace(/^#/, "").split("?")[0] || "/";
  if (path === "/" || path === "") return { name: "landing" };
  if (path === "/dashboard") return { name: "dashboard" };
  return { name: "notfound", path };
}

export function normalizeTheme(value) {
  return THEMES.includes(value) ? value : "light";
}

function header(locale, route, theme) {
  const other = otherLocale(locale);
  const current = (name) => (route.name === name ? ' aria-current="page"' : "");
  const themeOptions = THEMES.map((name) =>
    `<option value="${name}"${name === theme ? " selected" : ""}>${escapeHtml(t(locale, `theme.${name}`))}</option>`).join("");
  return `<header class="topbar">
  <a class="brand" href="#/">${escapeHtml(t(locale, "brand"))}</a>
  <nav class="topnav" aria-label="Primary">
    <a href="#/"${current("landing")}>${escapeHtml(t(locale, "nav.home"))}</a>
    <a href="#/dashboard"${current("dashboard")}>${escapeHtml(t(locale, "nav.dashboard"))}</a>
  </nav>
  <div class="topbar-actions">
    <label class="theme-picker"><span class="sr-only">${escapeHtml(t(locale, "theme.label"))}</span>
      <select data-action="theme" aria-label="${escapeHtml(t(locale, "theme.label"))}">${themeOptions}</select></label>
    <button type="button" class="lang-toggle" data-action="lang" data-locale="${other}"
      aria-label="${escapeHtml(t(locale, "lang.toggle"))}">${locale === "bn" ? "বাংলা | EN" : "EN | বাংলা"}</button>
  </div>
</header>`;
}

function bottomNav(locale, route) {
  const current = (name) => (route.name === name ? ' aria-current="page"' : "");
  return `<nav class="bottom-nav" aria-label="Primary">
  <a href="#/"${current("landing")}>${escapeHtml(t(locale, "nav.home"))}</a>
  <a href="#/dashboard"${current("dashboard")}>${escapeHtml(t(locale, "nav.dashboard"))}</a>
</nav>`;
}

export function emptyState(locale, panel) {
  return `<div class="empty-state" role="status">
  <p class="empty-title">${escapeHtml(t(locale, "empty.title"))}</p>
  <p>${escapeHtml(t(locale, `empty.${panel}`))}</p>
  <p class="muted">${escapeHtml(t(locale, "empty.body"))}</p>
</div>`;
}

function landing(locale) {
  const cards = SYSTEMS.map((sys) => `<article class="card">
    <h3>${escapeHtml(t(locale, `sys.${sys}.title`))}</h3>
    <p>${escapeHtml(t(locale, `sys.${sys}.body`))}</p>
    <p class="state-badge">${escapeHtml(t(locale, "sys.state"))}</p>
  </article>`).join("\n");
  return `<section class="hero">
  <p class="kicker">${escapeHtml(t(locale, "hero.kicker"))}</p>
  <h1>${escapeHtml(t(locale, "hero.title"))}</h1>
  <p class="lead">${escapeHtml(t(locale, "hero.lead"))}</p>
  <p class="cta-row">
    <a class="btn btn-primary" href="#/dashboard">${escapeHtml(t(locale, "hero.ctaDashboard"))}</a>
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

function dashboard(locale) {
  const panels = DASH_PANELS.map((panel) => `<section class="card panel" aria-label="${escapeHtml(t(locale, `dash.${panel}`))}">
    <h2>${escapeHtml(t(locale, `dash.${panel}`))}</h2>
    ${emptyState(locale, panel)}
  </section>`).join("\n");
  return `<section class="section">
  <h1>${escapeHtml(t(locale, "dash.title"))}</h1>
  <p class="lead">${escapeHtml(t(locale, "dash.lead"))}</p>
  <div class="grid dashboard-grid">${panels}</div>
</section>`;
}

function notFound(locale) {
  return `<section class="section">
  <h1>${escapeHtml(t(locale, "notfound.title"))}</h1>
  <p>${escapeHtml(t(locale, "notfound.body"))}</p>
  <p><a class="btn" href="#/">${escapeHtml(t(locale, "notfound.back"))}</a></p>
</section>`;
}

/** Render the whole shell for a route/locale/theme. The single বাংলা|EN
 * toggle and the theme picker live in the header on every route. */
export function renderApp({ hash = "#/", locale = "bn", theme = "light" } = {}) {
  const loc = normalizeLocale(locale);
  const th = normalizeTheme(theme);
  const route = parseRoute(hash);
  const main = route.name === "dashboard" ? dashboard(loc)
    : route.name === "notfound" ? notFound(loc) : landing(loc);
  return `<a class="skip-link" href="#main">${escapeHtml(t(loc, "skip"))}</a>
${header(loc, route, th)}
<main id="main" class="container">${main}</main>
<footer class="footer container"><p class="muted">${escapeHtml(t(loc, "footer.note"))}</p></footer>
${bottomNav(loc, route)}`;
}
