/** Wave 24/25 Dev4: platform kill-switch admin page (#/ops/kill-switch).
 * Pure render like terms-page.js; main.js fetches the real server
 * answers and passes them in `state`:
 * { status, permissions, permissionsError, modules, busy, noticeKey,
 *   actionError, formErrors, reasons }
 * where modules[slug] = { snapshot, error } and snapshot is the
 * server's { flags: {flag: boolean}, history: [record] }.
 *
 * Server contract (identity Wave 23, tenant/community/earning/ai/
 * developer Wave 22, the rest Wave 25 — verified per wiring file):
 *  - GET  /api/v1/<module>/kill-switch   (platform.audit.read)
 *      -> { flags, history } snapshot
 *  - POST /api/v1/<module>/kill-switch   (platform.kill_switch.toggle)
 *      body { flag, <field>, reason } -> the appended record
 *      { flag, value, by, reason, at }. The boolean field is
 *      `enabled` everywhere EXCEPT infra-wiring (files/audit/domains/
 *      language), whose handler reads `value` — sending `enabled`
 *      there is refused, so each module carries its real field.
 *      The server requires a reason to disable; this UI requires one
 *      for every change.
 * Modules with a POST-only kill-switch and no snapshot GET
 * (miniapps platform, search, reputation) are deliberately absent
 * here: without a server snapshot this page cannot show their
 * state, and inventing one would be fake state. Wave 30 gave them
 * their own page (#/ops/kill-switch-post-only) reading each
 * system's audit-gated state surface.
 *
 * Gate honesty: controls follow the server's effective platform
 * permissions (GET /rbac/me/effective?scope=platform) only.
 *  - No audit.read and no toggle: no state, no control, just the
 *    named permissions that would be needed. Snapshots are not even
 *    fetched (main.js), so nothing is claimed.
 *  - audit.read only (e.g. platform_ops / platform_auditor today):
 *    state is shown, toggle controls are not offered at all.
 *  - Toggle permission: one form per flag the SERVER reported (flag
 *    names are never hardcoded here), reason mandatory, and a server
 *    refusal is shown verbatim — the flag is never flipped locally.
 * Flag names, history actors and reasons are server strings and are
 * escaped everywhere, including data-* attributes. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";
import { moduleBySlug, moduleTitle } from "./modules.js";

export const KILL_SWITCH_VIEW_PERMISSION = "platform.audit.read";
export const KILL_SWITCH_TOGGLE_PERMISSION = "platform.kill_switch.toggle";

/** Modules whose kill-switch is HTTP-exposed with the uniform
 * contract above (identity first — the one this wave is anchored on).
 * `path` is the exact server route; tenant's route is plural. */
const ksModule = (slug, path, field = "enabled") =>
  Object.freeze({ slug, path, field });

export const KILL_SWITCH_MODULES = Object.freeze([
  ksModule("identity", "/api/v1/identity/kill-switch"),
  ksModule("tenant", "/api/v1/tenants/kill-switch"),
  ksModule("sso", "/api/v1/sso/kill-switch"),
  ksModule("community", "/api/v1/community/kill-switch"),
  ksModule("earning", "/api/v1/earning/kill-switch"),
  ksModule("ai", "/api/v1/ai/kill-switch"),
  ksModule("developer", "/api/v1/developer/kill-switch"),
  ksModule("site-builder", "/api/v1/site-builder/kill-switch"),
  ksModule("ads", "/api/v1/ads/kill-switch"),
  ksModule("automation", "/api/v1/automation/kill-switch"),
  ksModule("analytics", "/api/v1/analytics/kill-switch"),
  // infra-wiring handlers read `value`, not `enabled`.
  ksModule("files", "/api/v1/files/kill-switch", "value"),
  ksModule("audit", "/api/v1/audit/kill-switch", "value"),
  ksModule("domains", "/api/v1/domains/kill-switch", "value"),
  ksModule("language", "/api/v1/language/kill-switch", "value"),
]);

export function killSwitchModule(slug) {
  return KILL_SWITCH_MODULES.find((m) => m.slug === slug) ?? null;
}

/** Only the server's effective-permissions answer counts; a missing,
 * failed or tenant-scoped answer means the power is not offered. */
function hasPermission(permissions, code) {
  return Array.isArray(permissions?.permissions)
    && permissions.permissions.includes(code);
}
export function canViewKillSwitch(permissions) {
  return hasPermission(permissions, KILL_SWITCH_VIEW_PERMISSION);
}
export function canToggleKillSwitch(permissions) {
  return hasPermission(permissions, KILL_SWITCH_TOGGLE_PERMISSION);
}

/** Reason is mandatory for every change in this UI (the server
 * requires it to disable and records it either way). Returns
 * { values: { reason }, errors } with an i18n key, like other forms. */
export function validateKillSwitchToggle(input = {}) {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const errors = {};
  if (!reason) errors.reason = "ks.reasonRequired";
  return { values: { reason }, errors };
}

function errorLine(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

function flagRow(locale, state, mod, flag, enabled, index, canToggle) {
  const key = `${mod.slug}:${flag}`;
  const badge = `<span class="state-badge ks-state-${enabled ? "on" : "off"}">${escapeHtml(t(locale, enabled ? "ks.on" : "ks.off"))}</span>`;
  const head = `<p class="ks-flag-head"><code>${escapeHtml(flag)}</code> ${badge}</p>`;
  if (!canToggle) return `<li class="card ks-flag">${head}</li>`;
  const busy = state?.busy === key ? ' disabled aria-busy="true"' : "";
  const reasonId = `ks-reason-${mod.slug}-${index}`;
  const formErrorKey = state?.formErrors?.[key];
  const reason = escapeHtml(state?.reasons?.[key] ?? "");
  return `<li class="card ks-flag">${head}
    <form class="page-form ks-form" data-page-form="kill-switch-toggle"
      data-module="${escapeHtml(mod.slug)}" data-flag="${escapeHtml(flag)}"
      data-enabled="${enabled ? "false" : "true"}">
      <div class="field">
        <label for="${reasonId}">${escapeHtml(t(locale, "ks.reason"))}</label>
        <input id="${reasonId}" name="reason" value="${reason}" required
          maxlength="500" autocomplete="off"
          aria-describedby="${reasonId}-hint"${formErrorKey ? ` aria-invalid="true"` : ""}>
        <p class="hint" id="${reasonId}-hint">${escapeHtml(t(locale, "ks.reasonHint"))}</p>
        ${formErrorKey ? `<p class="field-error" role="alert">${escapeHtml(t(locale, formErrorKey))}</p>` : ""}
      </div>
      <button type="submit" class="btn${enabled ? "" : " btn-primary"}"${busy}>${escapeHtml(t(locale, enabled ? "ks.disable" : "ks.enable"))}</button>
    </form>
  </li>`;
}

function historyLine(locale, snapshot) {
  const history = Array.isArray(snapshot?.history) ? snapshot.history : [];
  if (history.length === 0) {
    return `<p class="muted">${escapeHtml(t(locale, "ks.historyNone"))}</p>`;
  }
  const last = history[history.length - 1] ?? {};
  const parts = [
    `${t(locale, "ks.lastChange")}: ${String(last.flag ?? "—")} = ${last.value === true ? t(locale, "ks.on") : last.value === false ? t(locale, "ks.off") : "—"}`,
    last.by ? String(last.by) : null,
    last.reason ? String(last.reason) : null,
    last.at ? String(last.at) : null,
    `${t(locale, "ks.history")}: ${history.length}`,
  ].filter(Boolean).join(" · ");
  return `<p class="muted ks-history">${escapeHtml(parts)}</p>`;
}

function moduleSection(locale, state, mod, canToggle) {
  const entry = state?.modules?.[mod.slug] ?? null;
  const title = moduleTitle(locale, moduleBySlug(mod.slug));
  let body;
  if (entry?.error) {
    // The server's refusal, verbatim; no state is claimed for it.
    body = errorLine(locale, entry.error);
  } else if (!entry?.snapshot || typeof entry.snapshot.flags !== "object"
      || entry.snapshot.flags === null) {
    body = `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`;
  } else {
    const flags = Object.entries(entry.snapshot.flags)
      .filter(([, value]) => typeof value === "boolean");
    body = flags.length === 0
      ? `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "ks.historyNone"))}</p></div>`
      : `<ul class="page-list ks-list">${flags.map(([flag, enabled], i) =>
          flagRow(locale, state, mod, flag, enabled, i, canToggle)).join("")}</ul>
    ${historyLine(locale, entry.snapshot)}`;
  }
  return `<section class="page-section" aria-label="${escapeHtml(title)}">
  <h2>${escapeHtml(title)} <code class="muted">${escapeHtml(mod.slug)}</code></h2>
  ${body}
</section>`;
}

export function renderKillSwitchPage(locale, auth, state = null) {
  const loc = normalizeLocale(locale);
  const head = `<h1>${escapeHtml(t(loc, "ks.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "ks.lead"))}</p>`;
  const shell = (inner) => `<section class="section">${head}${inner}</section>`;

  if (!auth || auth.status === "unknown" || auth.status === "checking") {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  if (auth.status !== "authenticated") {
    return shell(`<div class="notice"><p>${escapeHtml(t(loc, "page.signIn"))}</p>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(loc, "nav.login"))}</a></p></div>`);
  }
  if (state?.permissionsError) {
    return shell(`${errorLine(loc, state.permissionsError)}
  <p>${escapeHtml(t(loc, "ks.gateUnknown"))}</p>
  <p class="cta-row"><button type="button" class="btn" data-action="retry-kill-switch">${escapeHtml(t(loc, "page.retry"))}</button></p>`);
  }
  if (!state || state.status === "checking" || !state.permissions) {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  const canView = canViewKillSwitch(state.permissions);
  const canToggle = canToggleKillSwitch(state.permissions);
  if (!canView && !canToggle) {
    return shell(`<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "ks.noPermission"))}</p></div>`);
  }
  const notice = state.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, state.noticeKey))}</p></div>` : "";
  const viewOnly = canView && !canToggle
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "ks.viewOnly"))}</p></div>` : "";
  // Toggle without view: snapshots cannot be read, so each module
  // shows the server's refusal and no flag control is invented.
  const sections = KILL_SWITCH_MODULES
    .map((mod) => moduleSection(loc, state, mod, canToggle)).join("");
  const retry = Object.values(state.modules ?? {}).some((m) => m?.error)
    ? `<p class="cta-row"><button type="button" class="btn" data-action="retry-kill-switch">${escapeHtml(t(loc, "page.retry"))}</button></p>` : "";
  return shell(`${notice}${errorLine(loc, state.actionError)}${viewOnly}${sections}${retry}`);
}
