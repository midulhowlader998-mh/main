/** Wave 28 Dev4: platform ops dashboard summary (#/ops).
 * Pure render like kill-switch-page.js; main.js fetches the real
 * server answers and passes them in `state`:
 * { status, permissions, permissionsError,
 *   readiness, readinessError, modules, modulesError }
 * where readiness is GET /health/ready's { ready, checks } (200 or
 * 503 — both are answers, see api.js readiness()) and modules is
 * api.modules()'s { records: Map, total, summary } from
 * GET /health/modules.
 *
 * Server contract (apps/api health.js, SEC-19, probed live):
 *  - Readiness detail (check configuration, module name lists,
 *    persistence/terms state) and the module summary name lists are
 *    returned only to a verified platform.audit.read caller;
 *    everyone else gets ok-flags/counts. This page therefore gates
 *    on the server's effective platform permissions first and does
 *    not even fetch detail without platform.audit.read (main.js) —
 *    no state is claimed from a public answer dressed as ops detail.
 *  - Every number shown is the server's: summary counts exactly as
 *    sent (a name list renders as its length plus the names; a
 *    public count renders as the count), per-module status/wired/
 *    routes exactly as sent. Nothing is totalled, averaged or
 *    filled in client-side; a missing summary is said to be missing.
 *  - Check names and detail values are server strings, escaped
 *    everywhere. Unknown future checks render generically (name +
 *    ok/fail + scalar detail), never dropped silently.
 * Kill-switch and terms-admin stay on their own gated pages; this
 * summary only links to them. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";
import { moduleBySlug, moduleTitle } from "./modules.js";

export const OPS_VIEW_PERMISSION = "platform.audit.read";

/** Only the server's effective-permissions answer counts. */
export function canViewOps(permissions) {
  return Array.isArray(permissions?.permissions)
    && permissions.permissions.includes(OPS_VIEW_PERMISSION);
}

function errorLine(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

/** One server detail value, honestly: scalars as sent, string lists
 * as count + names (collapsed), anything else named by type only —
 * never stringified into a fake-looking value. */
function detailValue(locale, value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const names = value.filter((v) => typeof v === "string");
    const count = `${value.length} ${t(locale, "ops.detailItems")}`;
    if (names.length === 0) return count;
    return `${count}: ${names.join(", ")}`;
  }
  if (value === null) return "null";
  return typeof value;
}

function checkRow(locale, name, check) {
  const ok = check?.ok === true;
  const badge = `<span class="state-badge ks-state-${ok ? "on" : "off"}">${escapeHtml(t(locale, ok ? "ops.checkOk" : "ops.checkFail"))}</span>`;
  const details = check && typeof check === "object"
    ? Object.entries(check).filter(([key]) => key !== "ok")
    : [];
  const detailList = details.length === 0 ? ""
    : `<dl class="profile-list ops-detail">${details.map(([key, value]) =>
        `<div><dt><code>${escapeHtml(key)}</code></dt><dd>${escapeHtml(detailValue(locale, value))}</dd></div>`).join("")}</dl>`;
  return `<li class="card ops-check">
    <p class="member-head"><code>${escapeHtml(name)}</code> ${badge}</p>
    ${detailList}
  </li>`;
}

function readinessSection(locale, state) {
  const head = `<h2>${escapeHtml(t(locale, "ops.readinessTitle"))}</h2>`;
  if (state.readinessError) {
    return `<section class="page-section" aria-label="${escapeHtml(t(locale, "ops.readinessTitle"))}">${head}
  <p class="muted">${escapeHtml(t(locale, "ops.readinessError"))}</p>
  ${errorLine(locale, state.readinessError)}</section>`;
  }
  const readiness = state.readiness;
  if (!readiness || typeof readiness.ready !== "boolean"
      || !readiness.checks || typeof readiness.checks !== "object") {
    return `<section class="page-section" aria-label="${escapeHtml(t(locale, "ops.readinessTitle"))}">${head}
  <div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div></section>`;
  }
  const entries = Object.entries(readiness.checks);
  const overall = `<p><span class="state-badge ks-state-${readiness.ready ? "on" : "off"}">${escapeHtml(t(locale, readiness.ready ? "ops.ready" : "ops.notReady"))}</span></p>`;
  const list = entries.length === 0
    ? `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "ops.checksNone"))}</p></div>`
    : `<ul class="page-list">${entries.map(([name, check]) =>
        checkRow(locale, name, check)).join("")}</ul>`;
  return `<section class="page-section" aria-label="${escapeHtml(t(locale, "ops.readinessTitle"))}">${head}${overall}${list}</section>`;
}

/** Summary fields in server order; labels only for the known keys —
 * an unknown future field still renders under its own server name. */
const SUMMARY_KEYS = Object.freeze([
  "discovered", "loaded", "notLoaded", "loadFailed", "noEntry",
  "wired", "wiredRoutes",
]);

function summaryBlock(locale, summary) {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) {
    return `<p class="muted">${escapeHtml(t(locale, "ops.summaryMissing"))}</p>`;
  }
  const keys = [...SUMMARY_KEYS.filter((k) => k in summary),
    ...Object.keys(summary).filter((k) => !SUMMARY_KEYS.includes(k))];
  if (keys.length === 0) {
    return `<p class="muted">${escapeHtml(t(locale, "ops.summaryMissing"))}</p>`;
  }
  return `<dl class="profile-list ops-summary">${keys.map((key) => {
    const label = SUMMARY_KEYS.includes(key)
      ? t(locale, `ops.summary.${key}`) : key;
    return `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(detailValue(locale, summary[key]))}</dd></div>`;
  }).join("")}</dl>`;
}

function moduleRow(locale, record) {
  const name = String(record?.name ?? "—");
  const catalog = moduleBySlug(name);
  const title = catalog ? moduleTitle(locale, catalog) : name;
  const wired = record?.wired === true;
  const routes = Number.isInteger(record?.routes)
    ? ` · ${t(locale, "ops.moduleRoutes")}: ${record.routes}` : "";
  const loadError = record?.loadError
    ? `<p class="muted">${escapeHtml(String(
        record.loadError.message ?? record.loadError.code ?? "LOAD_FAILED"))}</p>`
    : "";
  return `<li class="card ops-module">
    <p class="member-head"><strong>${escapeHtml(title)}</strong> <code>${escapeHtml(name)}</code>
    <span class="state-badge">${escapeHtml(String(record?.status ?? "—"))}</span>
    <span class="state-badge ks-state-${wired ? "on" : "off"}">${escapeHtml(t(locale, wired ? "ops.moduleWired" : "ops.moduleNotWired"))}</span></p>
    ${routes ? `<p class="muted">${escapeHtml(routes.replace(/^ · /, ""))}</p>` : ""}
    ${loadError}
  </li>`;
}

function modulesSection(locale, state) {
  const head = `<h2>${escapeHtml(t(locale, "ops.modulesTitle"))}</h2>`;
  if (state.modulesError) {
    return `<section class="page-section" aria-label="${escapeHtml(t(locale, "ops.modulesTitle"))}">${head}
  <p class="muted">${escapeHtml(t(locale, "ops.modulesError"))}</p>
  ${errorLine(locale, state.modulesError)}</section>`;
  }
  const modules = state.modules;
  if (!modules || !(modules.records instanceof Map)) {
    return `<section class="page-section" aria-label="${escapeHtml(t(locale, "ops.modulesTitle"))}">${head}
  <div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div></section>`;
  }
  const records = [...modules.records.values()]
    .sort((a, b) => String(a?.name ?? "").localeCompare(String(b?.name ?? "")));
  return `<section class="page-section" aria-label="${escapeHtml(t(locale, "ops.modulesTitle"))}">${head}
  ${summaryBlock(locale, modules.summary)}
  <ul class="page-list ops-module-list">${records.map((record) =>
    moduleRow(locale, record)).join("")}</ul>
</section>`;
}

function linksSection(locale) {
  return `<section class="page-section" aria-label="${escapeHtml(t(locale, "ops.linksTitle"))}">
  <h2>${escapeHtml(t(locale, "ops.linksTitle"))}</h2>
  <p class="muted">${escapeHtml(t(locale, "ops.linksLead"))}</p>
  <p class="cta-row"><a class="btn" href="#/ops/kill-switch">${escapeHtml(t(locale, "nav.killSwitch"))}</a>
  <a class="btn" href="#/ops/kill-switch-post-only">${escapeHtml(t(locale, "nav.killSwitchPostOnly"))}</a>
  <a class="btn" href="#/ops/terms">${escapeHtml(t(locale, "nav.termsAdmin"))}</a>
  <a class="btn" href="#/ops/tenants">${escapeHtml(t(locale, "nav.opsTenants"))}</a></p>
</section>`;
}

export function renderOpsPage(locale, auth, state = null) {
  const loc = normalizeLocale(locale);
  const head = `<h1>${escapeHtml(t(loc, "ops.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "ops.lead"))}</p>`;
  const shell = (inner) => `<section class="section">${head}${inner}</section>`;

  if (!auth || auth.status === "unknown" || auth.status === "checking") {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  if (auth.status !== "authenticated") {
    return shell(`<div class="notice"><p>${escapeHtml(t(loc, "page.signIn"))}</p>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(loc, "nav.login"))}</a></p></div>${linksSection(loc)}`);
  }
  if (state?.permissionsError) {
    return shell(`${errorLine(loc, state.permissionsError)}
  <p>${escapeHtml(t(loc, "ops.gateUnknown"))}</p>
  <p class="cta-row"><button type="button" class="btn" data-action="retry-ops">${escapeHtml(t(loc, "page.retry"))}</button></p>${linksSection(loc)}`);
  }
  if (!state || state.status === "checking" || !state.permissions) {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  if (!canViewOps(state.permissions)) {
    return shell(`<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "ops.noPermission"))}</p></div>${linksSection(loc)}`);
  }
  const retry = state.readinessError || state.modulesError
    ? `<p class="cta-row"><button type="button" class="btn" data-action="retry-ops">${escapeHtml(t(loc, "page.retry"))}</button></p>` : "";
  return shell(`${readinessSection(loc, state)}${modulesSection(loc, state)}${retry}${linksSection(loc)}`);
}
