import { fail } from "./errors.js";
import { PERMISSION_BY_CODE, RESERVED_ROLE_CODES } from "./catalog.js";

export const MAX_ASSIGNMENT_MS = 365 * 24 * 60 * 60 * 1000;
export const MAX_DELEGATABLE_MS = 90 * 24 * 60 * 60 * 1000;

export function assertId(name, value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 128 ||
      /[\s\u0000-\u001f\u007f]/.test(value)) {
    fail("INVALID_ID", `${name} must be a non-empty id string (<=128 chars, no whitespace/control)`);
  }
  return value;
}

export function assertReason(reason, { required = false } = {}) {
  if (reason == null) {
    if (required) fail("REASON_REQUIRED", "a reason is required for this change");
    return null;
  }
  if (typeof reason !== "string" || reason.trim().length < 3 || reason.length > 500) {
    fail("INVALID_REASON", "reason must be 3-500 characters");
  }
  return reason.trim();
}

/** Returns epoch ms or null. Expiry must be in the future and bounded. */
export function parseExpiry(expiresAt, nowMs, { maxMs = MAX_ASSIGNMENT_MS } = {}) {
  if (expiresAt == null) return null;
  const ms = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
  if (!Number.isFinite(ms)) fail("INVALID_EXPIRY", "expiresAt must be an ISO date or epoch ms");
  if (ms <= nowMs) fail("INVALID_EXPIRY", "expiresAt must be in the future");
  if (ms - nowMs > maxMs) {
    fail("INVALID_EXPIRY", `expiresAt exceeds the maximum lifetime of ${Math.round(maxMs / 86400000)} days`);
  }
  return ms;
}

export function assertCustomRoleCode(code) {
  if (typeof code !== "string" || !/^[a-z][a-z0-9_]{2,39}$/.test(code)) {
    fail("CUSTOM_ROLE_INVALID", "custom role code must match ^[a-z][a-z0-9_]{2,39}$");
  }
  if (RESERVED_ROLE_CODES.includes(code)) {
    fail("CUSTOM_ROLE_INVALID", `custom role code is reserved: ${code}`);
  }
  return code;
}

export function assertRoleName(name) {
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 80) {
    fail("CUSTOM_ROLE_INVALID", "custom role name must be 2-80 characters");
  }
  return name.trim();
}

/**
 * Validates a permission set for a tenant custom role: non-empty, unique,
 * every code known, tenant-scope only, and delegatable (sensitive system-only
 * powers such as tenant.rbac.assign / tenant.data.delete are refused).
 */
export function assertCustomPermissions(permissions) {
  if (!Array.isArray(permissions) || permissions.length === 0) {
    fail("CUSTOM_ROLE_INVALID", "custom role needs at least one permission");
  }
  const seen = new Set();
  for (const code of permissions) {
    if (seen.has(code)) fail("CUSTOM_ROLE_INVALID", `duplicate permission: ${code}`);
    seen.add(code);
    const perm = PERMISSION_BY_CODE.get(code);
    if (!perm) fail("UNKNOWN_PERMISSION", `unknown permission: ${code}`);
    if (perm.scope !== "tenant") {
      fail("SCOPE_MISMATCH", `tenant custom role cannot hold platform permission: ${code}`,
        { status: 403 });
    }
    if (!perm.delegatable) {
      fail("PERMISSION_NOT_DELEGATABLE",
        `permission may only come from a system role, not a custom role: ${code}`,
        { status: 403 });
    }
  }
  return [...seen].sort();
}
