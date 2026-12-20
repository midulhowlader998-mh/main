import { RbacError, denied, fail } from "./errors.js";

/**
 * Framework-agnostic handler. `actorId` comes from the host session context
 * ONLY — an actorId in the request body is ignored, never trusted.
 * Bootstrap and kill-switch toggling are deliberately NOT routed (host-only).
 *
 *   GET    /rbac/matrix?tenantId=            system matrix (+ tenant customs)
 *   GET    /rbac/me/effective?scope=&tenantId=   caller's own permissions
 *   POST   /rbac/check {permission, tenantId}    caller's own decision only
 *   GET    /rbac/assignments?scope=&tenantId=    needs <scope>.rbac.read
 *   POST   /rbac/assignments                     needs <scope>.rbac.assign
 *   DELETE /rbac/assignments/:id {reason}        needs <scope>.rbac.revoke / self
 *   GET    /rbac/custom-roles?tenantId=          needs tenant.rbac.read
 *   POST   /rbac/custom-roles
 *   PATCH  /rbac/custom-roles/:code?tenantId=
 *   DELETE /rbac/custom-roles/:code?tenantId=
 */
export function createRbacRoutes(service) {
  return async function handle({ method, path, actorId = null, body = {}, query = {} } = {}) {
    try {
      if (!actorId) fail("UNAUTHENTICATED", "authentication required", { status: 401 });
      const seg = String(path).split("?")[0].split("/").filter(Boolean);
      if (seg[0] !== "rbac") fail("NOT_FOUND", "route not found", { status: 404 });
      const rest = seg.slice(1);

      if (method === "GET" && rest.join("/") === "matrix") {
        if (query.tenantId) service.assertCan(actorId, "tenant.rbac.read", { tenantId: query.tenantId });
        return ok(200, service.matrix(query.tenantId ?? null));
      }
      if (method === "GET" && rest.join("/") === "me/effective") {
        const scope = query.scope ?? "tenant";
        return ok(200, { userId: actorId, scope, tenantId: query.tenantId ?? null,
          permissions: service.effectivePermissions(actorId, { scope, tenantId: query.tenantId ?? null }) });
      }
      if (method === "POST" && rest.join("/") === "check") {
        // Self-check only: checking others would be a permission oracle.
        return ok(200, service.explain(actorId, body.permission, { tenantId: body.tenantId ?? null }));
      }
      if (rest[0] === "assignments" && rest.length === 1 && method === "GET") {
        const scope = query.scope ?? "tenant";
        if (scope !== "platform" && scope !== "tenant") fail("INVALID_SCOPE", `unknown scope: ${scope}`);
        service.assertCan(actorId, `${scope}.rbac.read`,
          { tenantId: scope === "tenant" ? query.tenantId ?? null : null });
        return ok(200, { assignments: service.listAssignments({
          scope, tenantId: scope === "tenant" ? query.tenantId : null,
          userId: query.userId ?? null, activeOnly: query.activeOnly === "true",
        }) });
      }
      if (rest[0] === "assignments" && rest.length === 1 && method === "POST") {
        const { userId, roleCode, tenantId, expiresAt, canDelegate, reason } = body;
        return ok(201, await service.assignRole(actorId,
          { userId, roleCode, tenantId: tenantId ?? null, expiresAt, canDelegate, reason }));
      }
      if (rest[0] === "assignments" && rest.length === 2 && method === "DELETE") {
        return ok(200, await service.revokeRole(actorId, rest[1], { reason: body.reason ?? query.reason }));
      }
      if (rest[0] === "custom-roles" && rest.length === 1 && method === "GET") {
        service.assertCan(actorId, "tenant.rbac.read", { tenantId: query.tenantId ?? null });
        return ok(200, { customRoles: service.listCustomRoles(query.tenantId) });
      }
      if (rest[0] === "custom-roles" && rest.length === 1 && method === "POST") {
        const { tenantId, code, name, permissions } = body;
        return ok(201, await service.createCustomRole(actorId, { tenantId, code, name, permissions }));
      }
      if (rest[0] === "custom-roles" && rest.length === 2 && method === "PATCH") {
        return ok(200, await service.updateCustomRole(actorId, {
          tenantId: query.tenantId ?? body.tenantId, code: rest[1],
          name: body.name ?? null, permissions: body.permissions ?? null,
        }));
      }
      if (rest[0] === "custom-roles" && rest.length === 2 && method === "DELETE") {
        return ok(200, await service.deleteCustomRole(actorId,
          { tenantId: query.tenantId ?? body.tenantId, code: rest[1] }));
      }
      if (rest[0] === "bootstrap" || rest[0] === "kill-switch") {
        denied("host-only operation, not available over HTTP");
      }
      fail("NOT_FOUND", "route not found", { status: 404 });
    } catch (err) {
      if (err instanceof RbacError) return { status: err.status, body: err.toWire() };
      throw err;
    }
  };
}
const ok = (status, body) => ({ status, body });
