/** Tenant picker state + flows (Wave 22 Dev3).
 *
 * The current tenant is SERVER session state (bound by
 * POST /api/v1/tenants/context, read back via GET /api/v1/auth/me).
 * This module never claims a switch succeeded on the context POST
 * alone: switchTenant() re-reads /auth/me and only a matching
 * tenantId there confirms the switch. If confirmation fails the
 * state says "unconfirmed" with currentTenantId null — the picker
 * shows that honestly instead of pretending either tenant is live.
 *
 * Cached tenant-scoped data (notifications, learning) is dropped
 * the moment a switch STARTS, so rows from the old tenant can
 * never render under the new one — even if the switch then fails,
 * the honest cost is a refetch, never cross-tenant leakage.
 * Nothing tenant-scoped is persisted to device storage.
 */
import { ApiError } from "./api-client.js";

export const TENANT_UNKNOWN = Object.freeze({
  status: "unknown", // unknown|loading|ready|switching|unconfirmed|error
  tenants: [],
  currentTenantId: null,
  switchingToId: null,
  error: null,
});

/** In-memory tenant-scoped cache. Keys are namespaced by tenantId;
 * dropAll() is the switch/logout hammer. No persistence, ever. */
export function createTenantCache() {
  const entries = new Map();
  const keyFor = (tenantId, key) => `${tenantId}\n${key}`;
  return Object.freeze({
    get(tenantId, key) {
      if (!tenantId) return undefined;
      return entries.get(keyFor(tenantId, key));
    },
    set(tenantId, key, value) {
      if (!tenantId) return;
      entries.set(keyFor(tenantId, key), value);
    },
    dropAll() { entries.clear(); },
    get size() { return entries.size; },
  });
}

/** Pure reducer. Events carry server answers only — no optimistic
 * current-tenant changes exist in this machine. */
export function tenantReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      return { ...state, status: "loading", error: null };
    case "load-ok":
      return { ...state, status: "ready", tenants: event.tenants,
        currentTenantId: event.currentTenantId ?? null, error: null };
    case "load-error":
      return { ...state, status: "error", error: event.error ?? null };
    case "switch-started":
      return { ...state, status: "switching",
        switchingToId: event.tenantId, error: null };
    case "switch-confirmed":
      // Only reached with a /auth/me answer naming this tenant.
      return { ...state, status: "ready", switchingToId: null,
        currentTenantId: event.tenantId, error: null };
    case "switch-failed":
      // Server refused the switch itself: previous confirmed
      // context still stands, error is shown.
      return { ...state, status: "ready", switchingToId: null,
        error: event.error ?? null };
    case "switch-unconfirmed":
      // Context POST answered but /auth/me did not confirm the
      // target. Trust /auth/me when it answered at all
      // (event.currentTenantId), else claim no current tenant.
      return { ...state, status: "unconfirmed", switchingToId: null,
        currentTenantId: event.currentTenantId ?? null,
        error: event.error ?? null };
    case "tenant-upserted": {
      const rest = state.tenants.filter((t) => t.id !== event.tenant.id);
      const existing = state.tenants.find((t) => t.id === event.tenant.id);
      const merged = { ...existing, ...event.tenant,
        role: event.tenant.role ?? existing?.role ?? "owner" };
      return { ...state, tenants: [...rest, merged] };
    }
    case "reset":
      return { ...TENANT_UNKNOWN };
    default:
      return state;
  }
}

/** Load my tenants + the server-confirmed current tenant.
 * currentTenantId comes from /auth/me (sessionTenantId passed in
 * from the session state, or fetched here when undefined). */
export async function loadTenants(api, state = TENANT_UNKNOWN, sessionTenantId = undefined) {
  const loading = tenantReducer(state, { type: "load-started" });
  try {
    const [{ tenants }, me] = await Promise.all([
      api.myTenants(),
      sessionTenantId === undefined ? api.me() : Promise.resolve(null),
    ]);
    const currentTenantId = sessionTenantId !== undefined
      ? sessionTenantId
      : (typeof me?.tenantId === "string" ? me.tenantId : null);
    return tenantReducer(loading,
      { type: "load-ok", tenants, currentTenantId });
  } catch (error) {
    return tenantReducer(loading, { type: "load-error", error });
  }
}

/** Switch tenant context with server confirmation.
 * Returns { state, confirmed }. Cache is dropped before the first
 * network call. Confirmation = GET /auth/me naming the target. */
export async function switchTenant(api, state, cache, tenantId) {
  cache?.dropAll();
  const switching = tenantReducer(state,
    { type: "switch-started", tenantId });
  let context;
  try {
    context = await api.switchTenant(tenantId);
  } catch (error) {
    return { state: tenantReducer(switching,
      { type: "switch-failed", error }), confirmed: false };
  }
  if (context.tenantId !== tenantId) {
    return { state: tenantReducer(switching, { type: "switch-unconfirmed",
      currentTenantId: null,
      error: new ApiError({ kind: "bad_response", status: 200 }) }),
      confirmed: false };
  }
  let me;
  try {
    me = await api.me();
  } catch (error) {
    return { state: tenantReducer(switching, { type: "switch-unconfirmed",
      currentTenantId: null, error }), confirmed: false };
  }
  const meTenantId = typeof me?.tenantId === "string" ? me.tenantId : null;
  if (meTenantId !== tenantId) {
    return { state: tenantReducer(switching, { type: "switch-unconfirmed",
      currentTenantId: meTenantId,
      error: new ApiError({ kind: "bad_response", status: 200 }) }),
      confirmed: false };
  }
  return { state: tenantReducer(switching,
    { type: "switch-confirmed", tenantId }), confirmed: true };
}

/** Create a draft tenant. The server answer (status "draft") is
 * upserted as-is; nothing here activates or submits it implicitly.
 * Returns { state, tenant } or { state, error }. */
export async function createTenantDraft(api, state, values) {
  try {
    const tenant = await api.createTenant(values);
    return { state: tenantReducer(state,
      { type: "tenant-upserted", tenant: { ...tenant, role: "owner" } }),
      tenant, error: null };
  } catch (error) {
    return { state: { ...state, error }, tenant: null, error };
  }
}

/** Submit a draft for review. Honest end state is whatever status
 * the server returns (pending_review) — never "active". */
export async function submitTenantReview(api, state, tenantId) {
  try {
    const tenant = await api.submitTenantReview(tenantId);
    return { state: tenantReducer(state,
      { type: "tenant-upserted", tenant }), tenant, error: null };
  } catch (error) {
    return { state: { ...state, error }, tenant: null, error };
  }
}

/* ---- Loaders (notifications / learning) ----
 * Learning is tenant-scoped: no context -> { status:
 * "no-tenant" } with ZERO network calls. Notifications changed
 * in Wave 27: the server's own-inbox also carries tenant-invite
 * notifications addressed to the caller, readable with no (or
 * any) tenant context, so a tenant-less load fetches the real
 * inbox — invite items only, server-filtered — and is NOT
 * tenant-cached (it is account-scoped, like my-invites). With
 * context, real API data cached per tenant until a switch
 * drops the cache. Errors are the server's own. */

async function loadScoped(cache, tenantId, key, fetchFn) {
  if (!tenantId) return { status: "no-tenant", items: [] };
  const cached = cache?.get(tenantId, key);
  if (cached !== undefined) return cached;
  try {
    const data = await fetchFn();
    const result = { status: "ready", items: data.items,
      ...(typeof data.unreadCount === "number"
        ? { unreadCount: data.unreadCount } : {}) };
    cache?.set(tenantId, key, result);
    return result;
  } catch (error) {
    return { status: "error", items: [], error };
  }
}

export async function loadNotifications(api, cache, tenantId) {
  if (!tenantId) {
    try {
      const data = await api.notificationsInbox();
      return { status: "ready", items: data.items,
        ...(typeof data.unreadCount === "number"
          ? { unreadCount: data.unreadCount } : {}) };
    } catch (error) {
      return { status: "error", items: [], error };
    }
  }
  return loadScoped(cache, tenantId, "notifications",
    () => api.notificationsInbox());
}

export function loadLearning(api, cache, tenantId) {
  if (!tenantId) {
    return Promise.resolve({ status: "no-tenant", courses: [], enrollments: [] });
  }
  const cached = cache?.get(tenantId, "learning");
  if (cached !== undefined) return Promise.resolve(cached);
  return (async () => {
    try {
      const [courses, enrollments] = await Promise.all([
        api.learningCourses(), api.learningMyEnrollments(),
      ]);
      const result = { status: "ready",
        courses: courses.items, enrollments: enrollments.items };
      cache?.set(tenantId, "learning", result);
      return result;
    } catch (error) {
      return { status: "error", courses: [], enrollments: [], error };
    }
  })();
}
