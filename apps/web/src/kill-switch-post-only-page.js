/** Wave 30 Dev4: POST-only kill-switch ops page
 * (#/ops/kill-switch-post-only) for search / reputation / miniapps.
 * Pure render like kill-switch-page.js; main.js fetches the real
 * server answers and passes them in `state`:
 * { status, permissions, permissionsError,
 *   systems: { [id]: { state, error } }, busy, noticeKey,
 *   actionError, formErrors, reasons }
 * where state is api.js's parsed postOnlyKillSwitchState answer.
 *
 * Server truth (platform-wiring.js; mobile Wave 29 model): these
 * systems have no GET snapshot — the toggle is POST-only
 * (platform.kill_switch.toggle) and state is read from each
 * system's own audit-gated surface (platform.audit.read): search
 * GET /search/stats, reputation GET /reputation/status, miniapps
 * audit-derived from GET /miniapps/audit. Miniapps with no
 * platform.killed/platform.revived event is honestly unknown
 * (enabled: null), never assumed enabled, and offers both
 * explicit set actions.
 *
 * Gate honesty: controls follow the server's effective platform
 * permissions (GET /rbac/me/effective?scope=platform) only.
 * Without platform.audit.read nothing is fetched (main.js), no
 * state is shown and no blind toggle is offered — not even with
 * the toggle permission alone. Audit-only is view-only. A toggle
 * is claimed only after main.js re-reads the system's state and
 * it shows the new value; the POST answer alone is not proof.
 * Reason rules are the server's own (api.js catalog): search
 * records no reason (none asked), reputation requires one to
 * disable, miniapps always. Partial failure stays partial: one
 * system's verbatim error beside the others' real answers.
 * Server strings (tenant ids, actors, reasons, actions) are
 * escaped everywhere, including data-* attributes. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";
import { moduleBySlug, moduleTitle } from "./modules.js";
import {
  POST_ONLY_KILL_SWITCH_SYSTEMS, postOnlyReasonRequired,
} from "./api.js";
import { canToggleKillSwitch, canViewKillSwitch } from "./kill-switch-page.js";

export { POST_ONLY_KILL_SWITCH_SYSTEMS };
export { canToggleKillSwitch, canViewKillSwitch };

const SOURCE_KEYS = Object.freeze({
  stats: "po.sourceStats", status: "po.sourceStatus",
  audit: "po.sourceAudit",
});

/** Reason validation per the server's own rule for this toggle.
 * Returns { values: { reason }, errors } with an i18n key. */
export function validatePostOnlyToggle(system, enabled, input = {}) {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const errors = {};
  if (postOnlyReasonRequired(system, enabled) && !reason) {
    errors.reason = "ks.reasonRequired";
  } else if (reason.length > 500) {
    errors.reason = "po.reasonTooLong";
  }
  return { values: { reason }, errors };
}

/** Counted view: every number counted from the catalog + the
 * server rows actually loaded; unknown (miniapps no-event) is
 * its own bucket, never folded into enabled. */
export function postOnlyCounts(state) {
  const rows = POST_ONLY_KILL_SWITCH_SYSTEMS
    .map((s) => state?.systems?.[s.id]?.state ?? null);
  return {
    catalogTotal: POST_ONLY_KILL_SWITCH_SYSTEMS.length,
    loaded: rows.filter((r) => r !== null).length,
    enabled: rows.filter((r) => r?.enabled === true).length,
    disabled: rows.filter((r) => r?.enabled === false).length,
    unknown: rows.filter((r) => r !== null && r.enabled === null).length,
    failed: POST_ONLY_KILL_SWITCH_SYSTEMS
      .filter((s) => state?.systems?.[s.id]?.error).length,
  };
}

function errorLine(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

function detailList(locale, row) {
  const items = [];
  if (Array.isArray(row.killedTenants)) {
    items.push([t(locale, "po.killedTenants"),
      row.killedTenants.length === 0 ? "0"
        : `${row.killedTenants.length}: ${row.killedTenants.join(", ")}`]);
    items.push([t(locale, "po.documents"), String(row.documents)]);
    items.push([t(locale, "po.terms"), String(row.terms)]);
  }
  if (row.entries !== null && row.entries !== undefined) {
    items.push([t(locale, "po.entries"), String(row.entries)]);
  }
  if (row.auditTotal !== null && row.auditTotal !== undefined) {
    items.push([t(locale, "po.auditRecords"), String(row.auditTotal)]);
  }
  if (items.length === 0) return "";
  return `<dl class="profile-list po-detail">${items.map(([label, value]) =>
    `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>`;
}

function toggleForm(locale, state, system, nextEnabled) {
  const key = `${system.id}:${nextEnabled}`;
  const busy = state?.busy === system.id ? ' disabled aria-busy="true"' : "";
  const reasonRequired = postOnlyReasonRequired(system, nextEnabled);
  const reasonId = `po-reason-${system.id}-${nextEnabled ? "on" : "off"}`;
  const formErrorKey = state?.formErrors?.[key];
  const reason = escapeHtml(state?.reasons?.[key] ?? "");
  const reasonField = reasonRequired ? `<div class="field">
        <label for="${reasonId}">${escapeHtml(t(locale, "ks.reason"))}</label>
        <input id="${reasonId}" name="reason" value="${reason}" required
          maxlength="500" autocomplete="off"
          aria-describedby="${reasonId}-hint"${formErrorKey ? ` aria-invalid="true"` : ""}>
        <p class="hint" id="${reasonId}-hint">${escapeHtml(t(locale, "ks.reasonHint"))}</p>
        ${formErrorKey ? `<p class="field-error" role="alert">${escapeHtml(t(locale, formErrorKey))}</p>` : ""}
      </div>` : "";
  return `<form class="page-form ks-form" data-page-form="kill-switch-post-only-toggle"
      data-system="${escapeHtml(system.id)}" data-enabled="${nextEnabled ? "true" : "false"}">
      ${reasonField}
      <button type="submit" class="btn${nextEnabled ? " btn-primary" : ""}"${busy}>${escapeHtml(t(locale, nextEnabled ? "ks.enable" : "ks.disable"))}</button>
    </form>`;
}

function systemSection(locale, state, system, canToggle) {
  const entry = state?.systems?.[system.id] ?? null;
  const mod = moduleBySlug(system.id);
  const title = mod ? moduleTitle(locale, mod) : system.id;
  const head = `<h2>${escapeHtml(title)} <code class="muted">${escapeHtml(system.id)}</code></h2>
  <p class="muted">${escapeHtml(t(locale, SOURCE_KEYS[system.source]))}</p>`;
  let body;
  if (entry?.error) {
    // Partial failure stays partial: verbatim error, no state claimed.
    body = errorLine(locale, entry.error);
  } else if (!entry?.state) {
    body = `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`;
  } else {
    const row = entry.state;
    const badge = row.enabled === null
      ? `<span class="state-badge">${escapeHtml(t(locale, "po.unknownShort"))}</span>`
      : `<span class="state-badge ks-state-${row.enabled ? "on" : "off"}">${escapeHtml(t(locale, row.enabled ? "ks.on" : "ks.off"))}</span>`;
    const unknownNote = row.enabled === null
      ? `<p class="muted">${escapeHtml(t(locale, "po.auditUnknown"))}</p>` : "";
    const killReason = row.killReason
      ? `<p class="muted ks-history">${escapeHtml(
          `${t(locale, "po.changedBy")}: ${row.killReason.by} · ${row.killReason.reason} · ${row.killReason.at}`)}</p>`
      : "";
    const lastEvent = row.lastEvent
      ? `<p class="muted ks-history">${escapeHtml(
          `${t(locale, "po.lastEvent")}: ${row.lastEvent.action} · ${t(locale, "po.changedBy")}: ${row.lastEvent.actorId}`
          + `${row.lastEvent.reason ? ` · ${row.lastEvent.reason}` : ""} · ${row.lastEvent.at}`)}</p>`
      : "";
    const noReasonNote = system.reasonRule === "never"
      ? `<p class="muted">${escapeHtml(t(locale, "po.noReason"))}</p>` : "";
    // Known state: one flip action. Unknown (miniapps): both
    // explicit sets. View-only: none.
    const forms = !canToggle ? ""
      : row.enabled === null
        ? toggleForm(locale, state, system, true)
          + toggleForm(locale, state, system, false)
        : toggleForm(locale, state, system, !row.enabled);
    body = `<div class="card ks-flag">
    <p class="ks-flag-head">${badge}</p>
    ${unknownNote}${detailList(locale, row)}${killReason}${lastEvent}${noReasonNote}${forms}
  </div>`;
  }
  return `<section class="page-section" aria-label="${escapeHtml(title)}">
  ${head}
  ${body}
</section>`;
}

export function renderKillSwitchPostOnlyPage(locale, auth, state = null) {
  const loc = normalizeLocale(locale);
  const head = `<h1>${escapeHtml(t(loc, "po.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "po.lead"))}</p>`;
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
  <p class="cta-row"><button type="button" class="btn" data-action="retry-kill-switch-post-only">${escapeHtml(t(loc, "page.retry"))}</button></p>`);
  }
  if (!state || state.status === "checking" || !state.permissions) {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  const canView = canViewKillSwitch(state.permissions);
  const canToggle = canToggleKillSwitch(state.permissions);
  if (!canView) {
    // No audit.read: no state, no blind toggle — even toggle-only.
    return shell(`<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "po.noAudit"))}</p></div>`);
  }
  const notice = state.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, state.noticeKey))}</p></div>` : "";
  const viewOnly = !canToggle
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "ks.viewOnly"))}</p></div>` : "";
  const counts = postOnlyCounts(state);
  const countsLine = `<p class="muted po-counts">${escapeHtml(
    `${t(loc, "po.loaded")}: ${counts.loaded}/${counts.catalogTotal}`
    + ` · ${t(loc, "ks.on")}: ${counts.enabled}`
    + ` · ${t(loc, "ks.off")}: ${counts.disabled}`
    + ` · ${t(loc, "po.unknownShort")}: ${counts.unknown}`
    + ` · ${t(loc, "po.failed")}: ${counts.failed}`)}</p>`;
  const sections = POST_ONLY_KILL_SWITCH_SYSTEMS
    .map((system) => systemSection(loc, state, system, canToggle)).join("");
  const retry = counts.failed > 0
    ? `<p class="cta-row"><button type="button" class="btn" data-action="retry-kill-switch-post-only">${escapeHtml(t(loc, "page.retry"))}</button></p>` : "";
  return shell(`${notice}${errorLine(loc, state.actionError)}${viewOnly}${countsLine}${sections}${retry}`);
}
