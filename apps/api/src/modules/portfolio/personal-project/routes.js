import { PersonalProjectError, ERROR_TEXT } from "./errors.js";
import { personalProjectListScreen, personalProjectDetailScreen, personalProjectShareScreen } from "./screen.js";
/** Route factory (step 463) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant/actor come from the host session only;
 * body tenantId/actorId/ownerId are overridden/ignored. Link token is
 * accepted in the request body, never required in a URL. */
export function createPersonalProjectRoutes(service) {
  const routes = [
    ["POST", /^\/api\/me\/projects$/, (c, b) => service.createProject({ ...b, tenantId: c.tenantId, actorId: c.actorId })],
    ["GET", /^\/api\/me\/projects$/, (c, b) => service.listProjects({ tenantId: c.tenantId, actorId: c.actorId, status: b?.status, query: b?.query })],
    ["GET", /^\/api\/me\/projects\/list-screen$/, async (c) =>
      personalProjectListScreen(await service.listProjects({ tenantId: c.tenantId, actorId: c.actorId }), c.locale)],
    ["POST", /^\/api\/me\/projects\/shared-link\/access$/, (c, b) =>
      service.accessByLink({ tenantId: c.tenantId, token: b?.token })],
    ["GET", /^\/api\/me\/projects\/([^/]+)$/, (c, b, [projectId]) =>
      service.getProject({ tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["GET", /^\/api\/me\/projects\/([^/]+)\/detail-screen$/, async (c, b, [projectId]) =>
      personalProjectDetailScreen(await service.getProject({ tenantId: c.tenantId, actorId: c.actorId, projectId }), c.locale)],
    ["GET", /^\/api\/me\/projects\/([^/]+)\/share-screen$/, async (c, b, [projectId]) =>
      personalProjectShareScreen(await service.getProject({ tenantId: c.tenantId, actorId: c.actorId, projectId }), c.locale)],
    ["GET", /^\/api\/me\/projects\/([^/]+)\/export$/, (c, b, [projectId]) =>
      service.exportProject({ tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["GET", /^\/api\/me\/projects\/([^/]+)\/audit$/, (c, b, [projectId]) =>
      service.listAudit({ tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["PATCH", /^\/api\/me\/projects\/([^/]+)$/, (c, b, [projectId]) =>
      service.updateProject({ ...b, tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["DELETE", /^\/api\/me\/projects\/([^/]+)$/, (c, b, [projectId]) =>
      service.deleteProject({ tenantId: c.tenantId, actorId: c.actorId, projectId, confirm: b?.confirm })],
    ["POST", /^\/api\/me\/projects\/([^/]+)\/restore$/, (c, b, [projectId]) =>
      service.restoreProject({ tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["POST", /^\/api\/me\/projects\/([^/]+)\/purge$/, (c, b, [projectId]) =>
      service.purgeProject({ tenantId: c.tenantId, actorId: c.actorId, projectId, confirm: b?.confirm })],
    ["POST", /^\/api\/me\/projects\/([^/]+)\/tasks$/, (c, b, [projectId]) =>
      service.addTask({ ...b, tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["PATCH", /^\/api\/me\/projects\/([^/]+)\/tasks\/([^/]+)$/, (c, b, [projectId, taskId]) =>
      service.updateTask({ ...b, tenantId: c.tenantId, actorId: c.actorId, projectId, taskId })],
    ["POST", /^\/api\/me\/projects\/([^/]+)\/attachments$/, (c, b, [projectId]) =>
      service.addAttachment({ ...b, tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["POST", /^\/api\/me\/projects\/([^/]+)\/share$/, (c, b, [projectId]) =>
      service.shareProject({ ...b, tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["DELETE", /^\/api\/me\/projects\/([^/]+)\/share\/([^/]+)$/, (c, b, [projectId, recipientId]) =>
      service.revokeShare({ tenantId: c.tenantId, actorId: c.actorId, projectId, recipientId })],
    ["POST", /^\/api\/me\/projects\/([^/]+)\/link$/, (c, b, [projectId]) =>
      service.createLink({ ...b, tenantId: c.tenantId, actorId: c.actorId, projectId })],
    ["DELETE", /^\/api\/me\/projects\/([^/]+)\/link$/, (c, b, [projectId]) =>
      service.revokeLink({ tenantId: c.tenantId, actorId: c.actorId, projectId })],
  ];
  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path); if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof PersonalProjectError) {
          const text = ERROR_TEXT[e.code] ?? ERROR_TEXT.VALIDATION;
          return { status: e.status, body: { error: { code: e.code, message: context?.locale === "en" ? text.en : text.bn, details: null } } };
        }
        throw e;
      }
    }
    return { status: 404, body: { error: { code: "NOT_FOUND", message: ERROR_TEXT.NOT_FOUND.bn, details: null } } };
  };
}
