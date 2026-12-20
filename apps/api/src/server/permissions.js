/**
 * Permission declaration + enforcement (Wave 9, closes SEC-01).
 *
 * A route permission is exactly one of:
 *  - "public"                    no authentication
 *  - "public:signature-verified" no session; the HANDLER must verify a
 *                                provider signature (webhooks). This is an
 *                                exact string, never a prefix rule — a
 *                                permission like "public:anything-else"
 *                                is rejected at registration.
 *  - "authenticated"             any verified session
 *  - a dotted code               "platform.payout.decide",
 *                                "tenant.rbac.assign",
 *                                "learning.course.read" — verified session
 *                                AND an RBAC grant for that exact code.
 *
 * Anything else (single words like "admin", wildcards, colons, spaces,
 * uppercase) is rejected when the route is registered, so a typo fails
 * at startup instead of silently becoming "any logged-in user".
 *
 * Enforcement is deny-by-default. For a dotted code the server asks, in
 * order:
 *  1. the injected permissionChecker ({ accountId, permission, tenantId,
 *     method, path }) -> boolean | { allowed, reason } — wire this to
 *     the RBAC module via rbacPermissionChecker(service) below; or
 *  2. the exact-match `permissions` list the auth verifier returned
 *     with the session (no wildcards: "*" grants nothing).
 * If neither can prove the grant — including when the checker throws —
 * the request is denied 403. tenant.* codes additionally require a
 * tenantId bound to the verified session (never from body/query/header);
 * without one they deny with reason "tenant_required".
 *
 * Honest limit: the RBAC catalog contains platform.* / tenant.* codes
 * only (Wave 11 money + Wave 12 education codes included), so module codes like
 * learning.course.read will come back
 * "unknown_permission" from that checker until the catalog grows. That
 * denial is the correct fail-closed behaviour, not a bug to paper over
 * by treating unknown codes as authenticated-only.
 */
import { httpError } from "./errors.js";

export const PUBLIC_PERMISSION = "public";
export const SIGNATURE_VERIFIED_PERMISSION = "public:signature-verified";
export const AUTHENTICATED_PERMISSION = "authenticated";

// Segments may contain "_" because the RBAC catalog itself ships
// platform.kill_switch.toggle; without it that catalog code could
// never gate a route (Wave 12 Dev5 found this wiring kill-switches).
const DOTTED_RE = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/;
const REASON_RE = /^[a-z][a-z0-9_]*$/;

export function isDottedPermission(permission) {
  return typeof permission === "string" && DOTTED_RE.test(permission);
}

export function isValidPermission(permission) {
  return (
    permission === PUBLIC_PERMISSION ||
    permission === SIGNATURE_VERIFIED_PERMISSION ||
    permission === AUTHENTICATED_PERMISSION ||
    isDottedPermission(permission)
  );
}

/** Registration-time guard: an invalid permission never mounts. */
export function assertValidPermission(permission, where = "route") {
  if (!isValidPermission(permission)) {
    throw new TypeError(
      `invalid permission for ${where}: ${JSON.stringify(permission)} — expected ` +
        `"public", "public:signature-verified", "authenticated", or a dotted code ` +
        `like "tenant.rbac.assign"`,
    );
  }
  return permission;
}

/** True when the route needs no session (public / signed webhook). */
export function isPublicPermission(permission) {
  return permission === PUBLIC_PERMISSION || permission === SIGNATURE_VERIFIED_PERMISSION;
}

/** Keep only well-formed dotted codes from a verifier-supplied list. */
export function sanitizePermissions(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(isDottedPermission))];
}

function deny(permission, reason) {
  const safeReason = typeof reason === "string" && REASON_RE.test(reason) ? reason : "not_granted";
  throw httpError.forbidden(permission, safeReason);
}

/**
 * Adapt an RBAC-module-shaped service (explain/can) into a
 * permissionChecker. Duck-typed on purpose: the server does not import
 * the module, the wiring layer passes the real service instance.
 * explain() is preferred because its reason (unknown_permission,
 * scope_mismatch, expired, ...) survives into the 403 details.
 */
export function rbacPermissionChecker(rbacService) {
  if (!rbacService || (typeof rbacService.explain !== "function" && typeof rbacService.can !== "function")) {
    throw new TypeError("rbacPermissionChecker needs a service with explain() or can()");
  }
  return async ({ accountId, permission, tenantId }) => {
    if (typeof rbacService.explain === "function") {
      const decision = rbacService.explain(accountId, permission, { tenantId: tenantId ?? null });
      return { allowed: decision?.allowed === true, reason: decision?.reason };
    }
    return rbacService.can(accountId, permission, { tenantId: tenantId ?? null }) === true;
  };
}

/**
 * Enforce one route permission against a verified auth result.
 * `auth` is the object from auth.js authenticate()/requireAuth().
 * Throws 403 PERMISSION_DENIED on any failure to prove the grant.
 */
export async function enforcePermission({ permission, auth, permissionChecker = null, method, path, logger = null }) {
  assertValidPermission(permission);
  if (isPublicPermission(permission)) return;
  // Non-public routes reach here only after requireAuth() succeeded.
  if (!auth?.authenticated) throw httpError.unauthenticated();
  if (permission === AUTHENTICATED_PERMISSION) return;

  const tenantId = typeof auth.tenantId === "string" && auth.tenantId !== "" ? auth.tenantId : null;
  if (permission.startsWith("tenant.") && !tenantId) deny(permission, "tenant_required");

  if (typeof permissionChecker === "function") {
    let decision;
    try {
      decision = await permissionChecker({
        accountId: auth.accountId,
        permission,
        tenantId,
        method,
        path,
      });
    } catch (err) {
      // Fail closed: a broken checker denies, it never waves through.
      logger?.error?.(`permission checker failed for ${permission}:`, err);
      deny(permission, "checker_error");
    }
    if (decision === true || decision?.allowed === true) return;
    deny(permission, typeof decision === "object" && decision !== null ? decision.reason : "not_granted");
  }

  // No checker wired: only an exact grant carried by the verified
  // session itself counts. No grant list at all = not configured =
  // deny, never "authenticated is close enough".
  const granted = sanitizePermissions(auth.permissions);
  if (granted.includes(permission)) return;
  deny(permission, auth.permissions === undefined ? "rbac_not_configured" : "not_granted");
}
