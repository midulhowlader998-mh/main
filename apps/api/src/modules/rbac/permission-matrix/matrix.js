/**
 * Permission-matrix grid: the single view/export shape built from the same
 * catalog + tenant custom roles the server decides with, so a screen or an
 * export can never tell a different truth from enforcement.
 *
 * Default-deny is structural: a cell is true only when the role's explicit
 * permission set contains the code. There are no wildcards and no runtime
 * inheritance to resolve (catalog.js), so the grid is the whole truth.
 * No user, assignment, session or creator fields ever enter this shape.
 */
import { createHash } from "node:crypto";
import { PERMISSIONS, ROLE_DEFINITIONS } from "../catalog.js";
import { fail } from "../errors.js";
import { permissionLabelBn } from "./labels.js";

export const MATRIX_FORMAT = "permission-matrix/v1";

export function assertScope(scope) {
  if (scope !== "platform" && scope !== "tenant") {
    fail("INVALID_SCOPE", `unknown scope: ${scope}`);
  }
  return scope;
}

/**
 * Build the grid for one scope. `customRoles` are the tenant's custom role
 * records (tenant scope only; ignored for platform). Rows and columns are
 * sorted deterministically so etags and diffs are stable.
 */
export function buildMatrix({ scope, tenantId = null, customRoles = [], version = 1 } = {}) {
  assertScope(scope);
  if (scope === "tenant" && !tenantId) {
    fail("TENANT_REQUIRED", "tenant matrix requires tenantId");
  }
  if (scope === "platform" && tenantId != null) {
    fail("SCOPE_MISMATCH", "platform matrix cannot carry a tenantId", { status: 403 });
  }
  const columns = PERMISSIONS
    .filter((p) => p.scope === scope)
    .map((p) => ({
      code: p.code,
      scope: p.scope,
      sensitive: p.sensitive,
      delegatable: p.delegatable,
      labelEn: p.description,
      labelBn: permissionLabelBn(p.code),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const columnIndex = new Map(columns.map((c, i) => [c.code, i]));

  const roleRecords = [
    ...ROLE_DEFINITIONS.filter((r) => r.scope === scope)
      .map((r) => ({ code: r.code, system: true, permissions: r.permissions })),
    ...(scope === "tenant"
      ? customRoles
          .filter((r) => r.tenantId === tenantId)
          .map((r) => ({ code: r.code, system: false, permissions: r.permissions }))
      : []),
  ].sort((a, b) => a.code.localeCompare(b.code));

  const seenCodes = new Set();
  for (const r of roleRecords) {
    if (seenCodes.has(r.code)) {
      fail("MATRIX_DUPLICATE_ROLE", `duplicate role in matrix: ${r.code}`,
        { status: 409 });
    }
    seenCodes.add(r.code);
  }
  const rows = roleRecords.map((r) => {
    const granted = [...new Set(r.permissions)]
      .filter((code) => columnIndex.has(code))
      .sort();
    const cells = columns.map(() => false);
    for (const code of granted) cells[columnIndex.get(code)] = true;
    return {
      roleCode: r.code,
      system: r.system,
      permissions: granted,
      cells,
      grantCount: granted.length,
    };
  });

  const matrix = {
    format: MATRIX_FORMAT,
    scope,
    tenantId: scope === "tenant" ? tenantId : null,
    version,
    permissions: columns,
    roles: rows,
    counts: {
      permissions: columns.length,
      roles: rows.length,
      systemRoles: rows.filter((r) => r.system).length,
      customRoles: rows.filter((r) => !r.system).length,
      grants: rows.reduce((n, r) => n + r.grantCount, 0),
    },
  };
  matrix.etag = matrixEtag(matrix);
  return matrix;
}

/** Content etag: same grid content, same etag, across restarts. */
export function matrixEtag(matrix) {
  const canonical = JSON.stringify({
    scope: matrix.scope,
    tenantId: matrix.tenantId,
    permissions: matrix.permissions.map((p) => p.code),
    roles: matrix.roles.map((r) => [r.roleCode, r.system, r.permissions]),
  });
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

/**
 * One cell of the grid. Unknown permission/role are honest errors, never a
 * silent false that could hide a typo'd code; a known pair with no grant
 * is false (default-deny).
 */
export function cellState(matrix, roleCode, permissionCode) {
  const column = matrix.permissions.findIndex((p) => p.code === permissionCode);
  if (column === -1) {
    fail("UNKNOWN_PERMISSION", `unknown permission: ${permissionCode}`);
  }
  const row = matrix.roles.find((r) => r.roleCode === roleCode);
  if (!row) fail("ROLE_NOT_FOUND", `role not found: ${roleCode}`, { status: 404 });
  return row.cells[column];
}

/**
 * Cell-level diff between two snapshots of the same scope/tenant, for
 * screens and reviewers: exactly which grants appeared or disappeared.
 */
export function diffMatrices(before, after) {
  if (before.scope !== after.scope || before.tenantId !== after.tenantId) {
    fail("SCOPE_MISMATCH", "cannot diff matrices of different scope/tenant",
      { status: 403 });
  }
  const key = (roleCode, permission) => `${roleCode}\0${permission}`;
  const grantsOf = (m) => {
    const out = new Map();
    for (const row of m.roles) {
      for (const code of row.permissions) out.set(key(row.roleCode, code), {
        roleCode: row.roleCode, permission: code,
      });
    }
    return out;
  };
  const a = grantsOf(before);
  const b = grantsOf(after);
  const byKey = (x, y) => key(x.roleCode, x.permission)
    .localeCompare(key(y.roleCode, y.permission));
  return {
    scope: after.scope,
    tenantId: after.tenantId,
    fromVersion: before.version,
    toVersion: after.version,
    added: [...b.entries()].filter(([k]) => !a.has(k)).map(([, v]) => v).sort(byKey),
    removed: [...a.entries()].filter(([k]) => !b.has(k)).map(([, v]) => v).sort(byKey),
  };
}
