import { PortfolioItemError, ERROR_TEXT } from "./errors.js";
import {
  portfolioEditorScreen, portfolioPublicScreen, portfolioDetailScreen,
} from "./screen.js";

/**
 * Route factory (step 458) — NOT wired into the shared server here; the
 * coordinator mounts it. Tenant, actor and moderator role come from the
 * host session context only; any tenantId/actorId/isModerator in the
 * body is overridden (spoof-proof). Public portfolio reads allow a
 * guest actor (actorId null) but stay inside the session tenant.
 *
 *   POST /api/me/portfolio                       create item
 *   GET  /api/me/portfolio                       own list + editor screen
 *   POST /api/me/portfolio/reorder
 *   GET  /api/creators/:slug/portfolio           public list + screen
 *   GET  /api/portfolio-items/:id                public/owner detail
 *   PATCH /api/portfolio-items/:id               update (owner)
 *   POST /api/portfolio-items/:id/publish|hide|archive
 *   POST /api/portfolio-items/:id/media          add media (file port)
 *   POST /api/portfolio-items/:id/media/:mediaId/remove
 *   GET  /api/portfolio-items/:id/media/:mediaId/access
 *   POST /api/portfolio-items/:id/report
 *   POST /api/portfolio-reports/:id/withdraw|resolve
 *   POST /api/portfolio-items/:id/moderation/restore|clear-rights
 *   GET  /api/portfolio-reports                  own/moderator reports
 *   GET  /api/portfolio-audit                    own/moderator audit
 */
export function createPortfolioItemRoutes(service) {
  const ctx = (c, b) => {
    const { tenantId, actorId, isModerator, ...rest } = b ?? {};
    return { ...rest, tenantId: c.tenantId, actorId: c.actorId ?? null };
  };
  const routes = [
    ["POST", /^\/api\/me\/portfolio$/, (c, b) => service.createItem(ctx(c, b))],
    ["GET", /^\/api\/me\/portfolio$/, (c) => {
      const list = service.listMine({ tenantId: c.tenantId, actorId: c.actorId });
      return { list, screen: portfolioEditorScreen(list, c.locale) };
    }],
    ["POST", /^\/api\/me\/portfolio\/reorder$/, (c, b) =>
      service.reorderItems({ tenantId: c.tenantId, actorId: c.actorId, itemIds: b?.itemIds })],
    ["GET", /^\/api\/creators\/([^/]+)\/portfolio$/, (c, b, [creatorSlug]) => {
      const list = service.listPublic({ tenantId: c.tenantId, creatorSlug });
      return { list, screen: portfolioPublicScreen(list, c.locale) };
    }],
    ["GET", /^\/api\/portfolio-items\/([^/]+)$/, (c, b, [itemId]) => {
      const { item } = service.getItem({
        tenantId: c.tenantId, actorId: c.actorId ?? null,
        isModerator: c.isModerator === true, itemId,
      });
      return { item, screen: portfolioDetailScreen(item, c.locale) };
    }],
    ["PATCH", /^\/api\/portfolio-items\/([^/]+)$/, (c, b, [itemId]) =>
      service.updateItem({ ...ctx(c, b), itemId })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/publish$/, (c, b, [itemId]) =>
      service.publishItem({ tenantId: c.tenantId, actorId: c.actorId, itemId, expectedVersion: b?.expectedVersion })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/hide$/, (c, b, [itemId]) =>
      service.hideItem({ tenantId: c.tenantId, actorId: c.actorId, itemId, expectedVersion: b?.expectedVersion })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/archive$/, (c, b, [itemId]) =>
      service.archiveItem({ tenantId: c.tenantId, actorId: c.actorId, itemId, expectedVersion: b?.expectedVersion })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/media$/, (c, b, [itemId]) =>
      service.addMedia({ ...ctx(c, b), itemId })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/media\/([^/]+)\/remove$/, (c, b, [itemId, mediaId]) =>
      service.removeMedia({ tenantId: c.tenantId, actorId: c.actorId, itemId, mediaId })],
    ["GET", /^\/api\/portfolio-items\/([^/]+)\/media\/([^/]+)\/access$/, (c, b, [itemId, mediaId]) =>
      service.getMediaAccess({
        tenantId: c.tenantId, actorId: c.actorId ?? null,
        isModerator: c.isModerator === true, itemId, mediaId,
      })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/report$/, (c, b, [itemId]) =>
      service.reportItem({ ...ctx(c, b), itemId })],
    ["POST", /^\/api\/portfolio-reports\/([^/]+)\/withdraw$/, (c, b, [reportId]) =>
      service.withdrawReport({ tenantId: c.tenantId, actorId: c.actorId, reportId })],
    ["POST", /^\/api\/portfolio-reports\/([^/]+)\/resolve$/, (c, b, [reportId]) =>
      service.resolveReport({
        tenantId: c.tenantId, actorId: c.actorId,
        isModerator: c.isModerator === true, reportId, action: b?.action,
      })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/moderation\/restore$/, (c, b, [itemId]) =>
      service.moderationRestore({
        tenantId: c.tenantId, actorId: c.actorId,
        isModerator: c.isModerator === true, itemId,
      })],
    ["POST", /^\/api\/portfolio-items\/([^/]+)\/moderation\/clear-rights$/, (c, b, [itemId]) =>
      service.clearRightsFlag({
        tenantId: c.tenantId, actorId: c.actorId,
        isModerator: c.isModerator === true, itemId, reason: b?.reason,
      })],
    ["GET", /^\/api\/portfolio-reports$/, (c) =>
      service.listReports({
        tenantId: c.tenantId, actorId: c.actorId, isModerator: c.isModerator === true,
      })],
    ["GET", /^\/api\/portfolio-audit$/, (c) =>
      service.listAudit({
        tenantId: c.tenantId, actorId: c.actorId, isModerator: c.isModerator === true,
      })],
  ];

  return async function handle({ method, path, context, body = {} }) {
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const match = pattern.exec(path);
      if (!match) continue;
      try {
        const data = await fn(context, body ?? {}, match.slice(1).map(decodeURIComponent));
        return { status: method === "POST" ? 201 : 200, body: { data } };
      } catch (e) {
        if (e instanceof PortfolioItemError) {
          const text = ERROR_TEXT[e.code] ?? ERROR_TEXT.VALIDATION;
          return {
            status: e.status,
            body: {
              error: {
                code: e.code,
                message: context?.locale === "en" ? text.en : text.bn,
                details: e.details ?? null,
              },
            },
          };
        }
        throw e;
      }
    }
    return {
      status: 404,
      body: { error: { code: "NOT_FOUND", message: ERROR_TEXT.NOT_FOUND.bn, details: null } },
    };
  };
}
