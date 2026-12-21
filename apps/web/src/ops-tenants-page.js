/** Wave 29 Dev4: platform tenant review/suspension (#/ops/tenants).
 * Pure render like ops-page.js / kill-switch-page.js; main.js fetches
 * the real server answers and passes them in `state`:
 * { status, permissions, permissionsError, tenants, tenantsError,
 *   busy, noticeKey, actionError, formErrors, values, lastResult }
 * where tenants is GET /api/v1/tenants' own-membership list and
 * lastResult is the TenantView the server returned for the last
 * platform action.
 *
 * Server contract (apps/api tenant routes.ts/service.ts, wiring
 * tested — probed in code, proven live in real-api-e2e):
 *  - There is NO platform-wide tenant list endpoint. GET /tenants
 *    answers only the caller's own memberships (listMyTenants);
 *    platform.tenant.read exists in the RBAC catalog but no route
 *    uses it. This page therefore never presents the own list as a
 *    platform list: it is labelled as own memberships, the missing
 *    endpoint is stated plainly, and a tenant the operator does not
 *    belong to can only be acted on by its exact id (below).
 *  - POST /tenants/:id/activate   (platform.tenant.review)
 *    pending_review -> active. The service also allows
 *    suspended -> active, but that would skip the suspendedFrom
 *    restore, so this UI offers activate only for pending_review
 *    and reactivate for suspended.
 *  - POST /tenants/:id/suspension (platform.tenant.suspend)
 *    body { suspended: true } suspends draft/pending_review/active;
 *    { suspended: false } reactivates a suspended tenant back to
 *    the status it was suspended from. The route treats anything
 *    except explicit false as suspend, so the client always sends
 *    an explicit boolean (api.js).
 *  - Permission is checked server-side before the tenant is loaded:
 *    a non-platform caller gets PERMISSION_DENIED and cannot probe
 *    existence; unknown/closed tenants answer TENANT_NOT_FOUND and
 *    illegal moves INVALID_TRANSITION — all shown verbatim, the
 *    status is never flipped locally.
 * Gate honesty: controls follow the server's effective platform
 * permissions only. Read-only (platform.tenant.read alone) shows
 * the own list with no control; review/suspend each unlock only
 * their own action. Tenant names/slugs/ids are server strings and
 * are escaped everywhere, including data-* attributes. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";

export const OPS_TENANT_READ_PERMISSION = "platform.tenant.read";
export const OPS_TENANT_REVIEW_PERMISSION = "platform.tenant.review";
export const OPS_TENANT_SUSPEND_PERMISSION = "platform.tenant.suspend";

/** Only the server's effective-permissions answer counts. */
function hasPermission(permissions, code) {
  return Array.isArray(permissions?.permissions)
    && permissions.permissions.includes(code);
}
export function canReadOpsTenants(permissions) {
  return hasPermission(permissions, OPS_TENANT_READ_PERMISSION);
}
export function canReviewOpsTenants(permissions) {
  return hasPermission(permissions, OPS_TENANT_REVIEW_PERMISSION);
}
export function canSuspendOpsTenants(permissions) {
  return hasPermission(permissions, OPS_TENANT_SUSPEND_PERMISSION);
}
/** Any of the three tenant platform powers opens the page; without
 * one of them nothing is fetched and nothing is claimed. */
export function canViewOpsTenants(permissions) {
  return canReadOpsTenants(permissions)
    || canReviewOpsTenants(permissions)
    || canSuspendOpsTenants(permissions);
}

export const OPS_TENANT_ACTIONS = Object.freeze(
  ["activate", "suspend", "reactivate"]);

/** Actions the server state machine allows from `status`, narrowed
 * to the caller's own permission. closed/unknown: none. */
export function opsTenantActionsFor(status, permissions) {
  const actions = [];
  if (status === "pending_review" && canReviewOpsTenants(permissions)) {
    actions.push("activate");
  }
  if (["draft", "pending_review", "active"].includes(status)
      && canSuspendOpsTenants(permissions)) {
    actions.push("suspend");
  }
  if (status === "suspended" && canSuspendOpsTenants(permissions)) {
    actions.push("reactivate");
  }
  return actions;
}

/** Manual by-id form: exact tenant id + one permitted action.
 * Returns { values: { tenantId, action }, errors } with i18n keys.
 * Legality of the move itself is the server's call — its refusal
 * (INVALID_TRANSITION / TENANT_NOT_FOUND) is shown verbatim. */
export function validateOpsTenantAction(input = {}, permissions = null) {
  const tenantId = typeof input.tenantId === "string"
    ? input.tenantId.trim() : "";
  const action = typeof input.action === "string" ? input.action : "";
  const errors = {};
  if (!tenantId) errors.tenantId = "opsTenants.idRequired";
  const allowed = OPS_TENANT_ACTIONS.filter((a) =>
    a === "activate"
      ? canReviewOpsTenants(permissions)
      : canSuspendOpsTenants(permissions));
  if (!allowed.includes(action)) errors.action = "opsTenants.actionRequired";
  return { values: { tenantId, action }, errors };
}

const KNOWN_STATUSES = Object.freeze(
  ["draft", "pending_review", "active", "suspended", "closed"]);

function statusLabel(locale, status) {
  return KNOWN_STATUSES.includes(status)
    ? t(locale, `opsTenants.status.${status}`) : String(status ?? "—");
}

function errorLine(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

function actionForm(locale, state, tenantId, action) {
  const busy = state?.busy === `${action}:${tenantId}`
    ? ' disabled aria-busy="true"' : "";
  return `<form class="ops-tenant-action" data-page-form="ops-tenant-action"
    data-tenant-id="${escapeHtml(tenantId)}" data-action-kind="${escapeHtml(action)}">
    <button type="submit" class="btn${action === "suspend" ? "" : " btn-primary"}"${busy}>${escapeHtml(t(locale, `opsTenants.action.${action}`))}</button>
  </form>`;
}

function tenantCard(locale, state, tenant, permissions) {
  const id = String(tenant?.id ?? "");
  const name = String(tenant?.settings?.displayName ?? tenant?.slug ?? "—");
  const status = String(tenant?.status ?? "—");
  const meta = [
    tenant?.slug ? `/${tenant.slug}` : null,
    tenant?.kind ? String(tenant.kind) : null,
    tenant?.role ? `${t(locale, "opsTenants.role")}: ${tenant.role}` : null,
    Number.isInteger(tenant?.memberCount) && Number.isInteger(tenant?.maxMembers)
      ? `${t(locale, "opsTenants.members")}: ${tenant.memberCount}/${tenant.maxMembers}`
      : null,
    tenant?.createdAt ? String(tenant.createdAt) : null,
  ].filter(Boolean).join(" · ");
  const actions = id ? opsTenantActionsFor(status, permissions) : [];
  return `<li class="card ops-tenant">
    <p class="member-head"><strong>${escapeHtml(name)}</strong>
    <span class="state-badge ks-state-${status === "active" ? "on" : "off"}">${escapeHtml(statusLabel(locale, status))}</span></p>
    ${meta ? `<p class="muted">${escapeHtml(meta)}</p>` : ""}
    ${id ? `<p class="muted">${escapeHtml(t(locale, "opsTenants.tenantId"))}: <code>${escapeHtml(id)}</code></p>` : ""}
    ${actions.length ? `<div class="cta-row ops-tenant-actions">${actions.map((a) =>
      actionForm(locale, state, id, a)).join("")}</div>` : ""}
  </li>`;
}

function ownListSection(locale, state, permissions) {
  const head = `<h2>${escapeHtml(t(locale, "opsTenants.ownTitle"))}</h2>
  <p class="muted">${escapeHtml(t(locale, "opsTenants.ownLead"))}</p>`;
  const wrap = (inner) => `<section class="page-section" aria-label="${escapeHtml(t(locale, "opsTenants.ownTitle"))}">${head}${inner}</section>`;
  if (state.tenantsError) {
    return wrap(`<p class="muted">${escapeHtml(t(locale, "opsTenants.listError"))}</p>
  ${errorLine(locale, state.tenantsError)}`);
  }
  if (!Array.isArray(state.tenants)) {
    return wrap(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`);
  }
  if (state.tenants.length === 0) {
    return wrap(`<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "opsTenants.ownNone"))}</p></div>`);
  }
  return wrap(`<ul class="page-list">${state.tenants.map((tenant) =>
    tenantCard(locale, state, tenant, permissions)).join("")}</ul>`);
}

function manualSection(locale, state, permissions) {
  const allowed = OPS_TENANT_ACTIONS.filter((a) =>
    a === "activate"
      ? canReviewOpsTenants(permissions)
      : canSuspendOpsTenants(permissions));
  if (allowed.length === 0) return "";
  const errors = state?.formErrors ?? {};
  const busy = state?.busy === "manual" ? ' disabled aria-busy="true"' : "";
  const fieldError = (key) => errors[key]
    ? `<p class="field-error" role="alert">${escapeHtml(t(locale, errors[key]))}</p>` : "";
  return `<section class="page-section" aria-label="${escapeHtml(t(locale, "opsTenants.manualTitle"))}">
  <h2>${escapeHtml(t(locale, "opsTenants.manualTitle"))}</h2>
  <p class="muted">${escapeHtml(t(locale, "opsTenants.manualLead"))}</p>
  <form class="page-form" data-page-form="ops-tenant-manual">
    <div class="field">
      <label for="ops-tenant-id">${escapeHtml(t(locale, "opsTenants.tenantId"))}</label>
      <input id="ops-tenant-id" name="tenantId" value="${escapeHtml(state?.values?.tenantId ?? "")}"
        required maxlength="200" autocomplete="off"${errors.tenantId ? ' aria-invalid="true"' : ""}>
      ${fieldError("tenantId")}
    </div>
    <div class="field">
      <label for="ops-tenant-action">${escapeHtml(t(locale, "opsTenants.actionLabel"))}</label>
      <select id="ops-tenant-action" name="action"${errors.action ? ' aria-invalid="true"' : ""}>
        ${allowed.map((a) => `<option value="${escapeHtml(a)}"${state?.values?.action === a ? " selected" : ""}>${escapeHtml(t(locale, `opsTenants.action.${a}`))}</option>`).join("")}
      </select>
      ${fieldError("action")}
    </div>
    <button type="submit" class="btn btn-primary"${busy}>${escapeHtml(t(locale, "opsTenants.manualSubmit"))}</button>
  </form>
</section>`;
}

function lastResultSection(locale, state) {
  const result = state?.lastResult;
  if (!result || typeof result !== "object") return "";
  return `<section class="page-section" aria-label="${escapeHtml(t(locale, "opsTenants.resultTitle"))}">
  <h2>${escapeHtml(t(locale, "opsTenants.resultTitle"))}</h2>
  <ul class="page-list">${tenantCard(locale, state, result, null)}</ul>
</section>`;
}

export function renderOpsTenantsPage(locale, auth, state = null) {
  const loc = normalizeLocale(locale);
  const head = `<h1>${escapeHtml(t(loc, "opsTenants.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "opsTenants.lead"))}</p>`;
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
  <p>${escapeHtml(t(loc, "opsTenants.gateUnknown"))}</p>
  <p class="cta-row"><button type="button" class="btn" data-action="retry-ops-tenants">${escapeHtml(t(loc, "page.retry"))}</button></p>`);
  }
  if (!state || state.status === "checking" || !state.permissions) {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  if (!canViewOpsTenants(state.permissions)) {
    return shell(`<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "opsTenants.noPermission"))}</p></div>`);
  }
  const permissions = state.permissions;
  const notice = state.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, state.noticeKey))}</p></div>` : "";
  const viewOnly = !canReviewOpsTenants(permissions)
      && !canSuspendOpsTenants(permissions)
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "opsTenants.viewOnly"))}</p></div>` : "";
  const noList = `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "opsTenants.noPlatformList"))}</p></div>`;
  const retry = state.tenantsError
    ? `<p class="cta-row"><button type="button" class="btn" data-action="retry-ops-tenants">${escapeHtml(t(loc, "page.retry"))}</button></p>` : "";
  return shell(`${notice}${errorLine(loc, state.actionError)}${viewOnly}${noList}${
    ownListSection(loc, state, permissions)}${retry}${
    manualSection(loc, state, permissions)}${lastResultSection(loc, state)}`);
}
