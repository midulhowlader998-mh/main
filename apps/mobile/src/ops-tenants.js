/** Ops tenant action state + flows (Wave 30, platform gate).
 *
 * Mobile mirror of web #/ops/tenants (Wave 29): platform review /
 * suspension of tenants, with the same server honesty.
 *
 * Server contract (apps/api tenant routes.ts/service.ts):
 *  - There is NO platform-wide tenant list endpoint.
 *    platform.tenant.read exists in the RBAC catalog but no route
 *    uses it; GET /tenants answers only the caller's own
 *    memberships (listMyTenants, closed tenants withheld). This
 *    model therefore never presents the own list as a platform
 *    list, and a tenant the operator does not belong to can only
 *    be acted on by its exact id (manual form).
 *  - POST /tenants/:id/activate   (platform.tenant.review)
 *    pending_review -> active. The service would also allow
 *    suspended -> active, but that skips the suspendedFrom
 *    restore, so activate is offered only for pending_review and
 *    reactivate for suspended.
 *  - POST /tenants/:id/suspension (platform.tenant.suspend)
 *    { suspended: true } suspends draft/pending_review/active;
 *    { suspended: false } reactivates a suspended tenant back to
 *    the status it was suspended from. The route treats anything
 *    except explicit false as suspend, so the client always
 *    sends an explicit boolean (api-client refuses otherwise).
 *    Row actions offer reactivate only for suspended; a manual
 *    reactivate on a non-suspended tenant is the server's call
 *    (its restore falls back to draft) and its answer/refusal
 *    shows verbatim — same as web.
 *  - Permission is checked server-side before the tenant loads:
 *    a non-platform caller gets PERMISSION_DENIED and cannot
 *    probe existence; unknown/closed tenants answer
 *    TENANT_NOT_FOUND, illegal moves INVALID_TRANSITION.
 *
 * Gate honesty: controls follow the server's effective platform
 * permissions only (GET /rbac/me/effective?scope=platform).
 * Read-only (platform.tenant.read alone) shows the own list with
 * no control; review/suspend each unlock only their own action.
 * Without any of the three the phase is "forbidden", the tenant
 * list is never fetched, and loaded rows are dropped.
 *
 * Action honesty: status is never flipped locally. A refusal
 * keeps the loaded rows standing and carries the server error
 * verbatim (code + bn/en message). A success counts only after
 * the own list is re-read: when the tenant is in it, its re-read
 * status must agree with the action answer; when it is not (a
 * foreign tenant acted on by exact id), the server's action
 * answer stands as the result and the notice says exactly that.
 * A failed re-read keeps the server result beside the verbatim
 * error and claims no confirmation.
 */
import { ApiError } from "./api-client.js";

export const PLATFORM_TENANT_READ = "platform.tenant.read";
export const PLATFORM_TENANT_REVIEW = "platform.tenant.review";
export const PLATFORM_TENANT_SUSPEND = "platform.tenant.suspend";

export const OPS_TENANT_ACTIONS = Object.freeze(
  ["activate", "suspend", "reactivate"]);

/** Only the server's effective-permissions answer counts. */
function hasPermission(permissions, code) {
  return Array.isArray(permissions) && permissions.includes(code);
}
export function canReadOpsTenants(permissions) {
  return hasPermission(permissions, PLATFORM_TENANT_READ);
}
export function canReviewOpsTenants(permissions) {
  return hasPermission(permissions, PLATFORM_TENANT_REVIEW);
}
export function canSuspendOpsTenants(permissions) {
  return hasPermission(permissions, PLATFORM_TENANT_SUSPEND);
}
/** Any of the three tenant platform powers opens the screen;
 * without one of them nothing is fetched and nothing claimed. */
export function canViewOpsTenants(permissions) {
  return canReadOpsTenants(permissions)
    || canReviewOpsTenants(permissions)
    || canSuspendOpsTenants(permissions);
}

/** Actions the server state machine allows from `status`,
 * narrowed to the caller's own permission. closed/unknown: none. */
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

/** Actions this caller may pick at all (manual form options). */
export function opsTenantAllowedActions(permissions) {
  return OPS_TENANT_ACTIONS.filter((action) =>
    action === "activate"
      ? canReviewOpsTenants(permissions)
      : canSuspendOpsTenants(permissions));
}

/** Manual by-id form: exact tenant id + one permitted action.
 * Returns { values: { tenantId, action }, errors } with i18n
 * keys. Legality of the move itself is the server's call — its
 * refusal (INVALID_TRANSITION / TENANT_NOT_FOUND) is shown
 * verbatim, so no local status guess blocks the submit. */
export function validateOpsTenantAction(input = {}, permissions = null) {
  const tenantId = typeof input.tenantId === "string"
    ? input.tenantId.trim() : "";
  const action = typeof input.action === "string" ? input.action : "";
  const errors = {};
  if (!tenantId || tenantId.length > 200 || /[\s\u0000-\u001f\u007f]/.test(tenantId)) {
    errors.tenantId = "opsTenants.idRequired";
  }
  if (!opsTenantAllowedActions(permissions).includes(action)) {
    errors.action = "opsTenants.actionRequired";
  }
  return { values: { tenantId, action }, errors };
}

export const OPS_TENANTS_UNKNOWN = Object.freeze({
  // unknown|loading|ready|busy|forbidden|error
  phase: "unknown",
  platformPermissions: null, // string[], null = unknown
  tenants: null, // own memberships (server rows), null = not loaded
  tenantsError: null, // verbatim list failure; manual form may stand
  busyAction: null, // "activate:<id>" | "suspend:<id>" | "reactivate:<id>"
  notice: null, // i18n key for a re-read-confirmed action
  lastResult: null, // TenantView the server returned for the last action
  error: null, // permission read / action refusal, verbatim
});

export function opsTenantsReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      // A refresh keeps previous rows standing until the server
      // answers again; first load stays honestly null.
      return { ...state, phase: "loading", notice: null, error: null };
    case "permissions-ok":
      return { ...state, platformPermissions: event.permissions };
    case "forbidden":
      // No gate, no data: a revoked permission must not keep
      // showing tenant rows or a previous action result.
      return { ...state, phase: "forbidden", tenants: null,
        tenantsError: null, busyAction: null, notice: null,
        lastResult: null, error: null };
    case "loaded":
      return { ...state, phase: "ready", tenants: event.tenants,
        tenantsError: null };
    case "list-failed":
      // The own list failed but the gate stands: manual by-id
      // actions remain possible, the failure shows verbatim.
      return { ...state, phase: "ready", tenants: null,
        tenantsError: event.error ?? null };
    case "busy":
      return { ...state, phase: "busy", busyAction: event.busyAction,
        notice: null, error: null };
    case "action-done":
      return { ...state, phase: "ready", busyAction: null,
        tenants: event.tenants, tenantsError: null,
        lastResult: event.result, notice: event.notice, error: null };
    case "action-unconfirmed":
      // The server answered the action but the re-read failed or
      // disagreed: keep the server result and the re-read rows
      // (when any) beside the verbatim error, claim no notice.
      return { ...state, phase: "ready", busyAction: null,
        tenants: event.tenants ?? state.tenants,
        tenantsError: event.tenants ? null : state.tenantsError,
        lastResult: event.result, notice: null,
        error: event.error ?? null };
    case "action-failed":
      // Refusal: loaded rows stand exactly as the server last
      // reported them; status is never flipped locally.
      return { ...state, phase: "ready", busyAction: null,
        lastResult: null, notice: null, error: event.error ?? null };
    case "error":
      return { ...state, phase: "error", busyAction: null,
        notice: null, error: event.error ?? null };
    case "reset":
      return { ...OPS_TENANTS_UNKNOWN };
    default:
      return state;
  }
}

/** Load behind the platform gate: own permissions first; without
 * any tenant platform power, forbidden with zero tenant calls.
 * With one, the own-membership list is read (labelled as such —
 * there is no platform list endpoint to call). */
export async function loadOpsTenants(api, state = OPS_TENANTS_UNKNOWN) {
  let next = opsTenantsReducer(state, { type: "load-started" });
  let permissions;
  try {
    ({ permissions } = await api.platformPermissions());
  } catch (error) {
    return { state: opsTenantsReducer(next, { type: "error", error }),
      tenants: null, error };
  }
  next = opsTenantsReducer(next, { type: "permissions-ok", permissions });
  if (!canViewOpsTenants(permissions)) {
    return { state: opsTenantsReducer(next, { type: "forbidden" }),
      tenants: null, error: null };
  }
  try {
    const { tenants } = await api.myTenants();
    return { state: opsTenantsReducer(next, { type: "loaded", tenants }),
      tenants, error: null };
  } catch (error) {
    return { state: opsTenantsReducer(next, { type: "list-failed", error }),
      tenants: null, error };
  }
}

/** Perform one platform tenant action (row or manual by-id).
 * Local refusals make zero network calls: malformed id/action,
 * or the action's permission missing from the server-reported
 * effective set. The move's legality is the server's call; its
 * refusal returns verbatim with rows standing. On success the
 * own list is re-read before any notice is claimed. */
export async function performOpsTenantAction(api, state, input = {}) {
  const { values, errors } = validateOpsTenantAction(
    input, state.platformPermissions);
  if (errors.tenantId || errors.action) {
    const error = new ApiError({ kind: "config",
      code: errors.tenantId ?? errors.action });
    return { state: { ...state, notice: null, error },
      result: null, error, fieldErrors: errors };
  }
  const { tenantId, action } = values;
  const busy = opsTenantsReducer(state,
    { type: "busy", busyAction: `${action}:${tenantId}` });
  let result;
  try {
    result = action === "activate"
      ? await api.activateTenant(tenantId)
      : await api.setTenantSuspension(tenantId, action === "suspend");
  } catch (error) {
    return { state: opsTenantsReducer(busy,
        { type: "action-failed", error }),
      result: null, error, fieldErrors: {} };
  }
  // Re-read proof: the action answer alone is not confirmation.
  let tenants;
  try {
    ({ tenants } = await api.myTenants());
  } catch (error) {
    return { state: opsTenantsReducer(busy,
        { type: "action-unconfirmed", result, tenants: null, error }),
      result, error, fieldErrors: {} };
  }
  const own = tenants.find((tenant) => tenant.id === tenantId) ?? null;
  if (own !== null && own.status !== result.status) {
    const error = new ApiError({ kind: "bad_response", status: 200 });
    return { state: opsTenantsReducer(busy,
        { type: "action-unconfirmed", result, tenants, error }),
      result, error, fieldErrors: {} };
  }
  return { state: opsTenantsReducer(busy, { type: "action-done",
      result, tenants,
      notice: own !== null
        ? "opsTenants.doneNotice" : "opsTenants.doneForeignNotice" }),
    result, error: null, fieldErrors: {} };
}

/** Counted view: every number counted from the server rows
 * actually loaded; an unloaded list counts as null (unknown),
 * never as zero. */
export function opsTenantsCounts(state) {
  const tenants = state?.tenants ?? null;
  if (tenants === null) {
    return { ownTotal: null, byStatus: null, actionable: null };
  }
  const byStatus = { draft: 0, pending_review: 0, active: 0,
    suspended: 0, closed: 0 };
  let actionable = 0;
  for (const tenant of tenants) {
    if (Object.hasOwn(byStatus, tenant.status)) byStatus[tenant.status]++;
    if (opsTenantActionsFor(tenant.status, state.platformPermissions)
        .length > 0) actionable++;
  }
  return { ownTotal: tenants.length, byStatus, actionable };
}
