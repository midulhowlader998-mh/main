/**
 * Framework-agnostic permission-matrix handler. `actorId` comes from the
 * host session context ONLY — an actorId in the body/query is ignored.
 *
 *   GET  /rbac/permission-matrix?scope=&tenantId=          guarded grid
 *   GET  /rbac/permission-matrix/export?scope=&tenantId=   audited export
 *   GET  /rbac/permission-matrix/cell?scope=&tenantId=&roleCode=&permission=
 *   POST /rbac/permission-matrix/cells
 *        { tenantId, roleCode, permission, action: "grant"|"revoke",
 *          reason, expectedVersion? }
 */
import { RbacError, fail } from "../errors.js";

export function createPermissionMatrixRoutes(matrixService) {
  return async function handle({ method, path, actorId = null, body, query } = {}) {
      body = body && typeof body === "object" ? body : {};
      query = query && typeof query === "object" ? query : {};
    try {
      if (!actorId) fail("UNAUTHENTICATED", "authentication required", { status: 401 });
      const seg = String(path).split("?")[0].split("/").filter(Boolean);
      if (seg[0] !== "rbac" || seg[1] !== "permission-matrix") {
        fail("NOT_FOUND", "route not found", { status: 404 });
      }
      const rest = seg.slice(2);
      const scope = query.scope ?? "tenant";
      const tenantId = query.tenantId ?? null;

      if (method === "GET" && rest.length === 0) {
        return ok(200, matrixService.view(actorId, { scope, tenantId }));
      }
      if (method === "GET" && rest.join("/") === "export") {
        return ok(200, matrixService.exportMatrix(actorId, { scope, tenantId }));
      }
      if (method === "GET" && rest.join("/") === "cell") {
        return ok(200, matrixService.cell(actorId, {
          scope, tenantId,
          roleCode: query.roleCode, permission: query.permission,
        }));
      }
      if (method === "POST" && rest.join("/") === "cells") {
        const { tenantId: bodyTenant, roleCode, permission, action,
          reason, expectedVersion } = body;
        if (action !== "grant" && action !== "revoke") {
          fail("INVALID_ACTION", `action must be "grant" or "revoke", got: ${action}`);
        }
        const args = {
          tenantId: bodyTenant, roleCode, permission, reason,
          expectedVersion: expectedVersion ?? null,
        };
        const result = action === "grant"
          ? matrixService.grantPermission(actorId, args)
          : matrixService.revokePermission(actorId, args);
        return ok(200, result);
      }
      fail("NOT_FOUND", "route not found", { status: 404 });
    } catch (err) {
      if (err instanceof RbacError) return { status: err.status, body: err.toWire() };
      throw err;
    }
  };
}
const ok = (status, body) => ({ status, body });
