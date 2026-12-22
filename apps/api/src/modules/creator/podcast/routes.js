// Route factory (step 543) -- NOT wired into the shared server here; the
// coordinator mounts it. Tenant, actor, role, age band and guardian
// consent come from the host session only; body copies are rejected by
// the service allowlist. Rights statements, media references and stream
// references never appear in listings, screens or errors.
import { errorMessages } from "./errors.js";
import { podcastScreen, podcastErrorScreen } from "./screen.js";

export const PODCAST_ROUTES = Object.freeze([
  "GET /api/podcasts/shows",
  "GET /api/podcasts/shows/screen",
  "POST /api/podcasts/shows",
  "GET /api/podcasts/shows/:slug",
  "GET /api/podcasts/shows/:slug/screen",
  "POST /api/podcasts/shows/:id/episodes",
  "POST /api/podcasts/shows/:id/follow",
  "POST /api/podcasts/shows/:id/unfollow",
  "POST /api/podcasts/shows/:id/withdraw",
  "POST /api/podcasts/episodes/:id/rights",
  "POST /api/podcasts/episodes/:id/transcript",
  "POST /api/podcasts/episodes/:id/media",
  "POST /api/podcasts/episodes/:id/processing",
  "POST /api/podcasts/episodes/:id/publish",
  "POST /api/podcasts/episodes/:id/withdraw",
  "GET /api/podcasts/episodes/:id/transcript",
  "GET /api/podcasts/episodes/:id/stream",
  "POST /api/podcasts/episodes/:id/progress",
  "GET /api/podcasts/my-follows",
  "GET /api/podcasts/my-progress",
  "GET /api/admin/podcasts/audit",
  "GET /api/admin/podcasts/stats",
]);
export function createPodcastRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "listener", ageBand: c.ageBand ?? "unknown",
    guardianConsent: c.guardianConsent === true,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "GET" && clean === "/api/podcasts/shows")
        return { status: 200, body: service.listShows(a) };
      if (method === "GET" && clean === "/api/podcasts/shows/screen") {
        const result = service.listShows(a);
        return { status: 200, body: { screen: podcastScreen(result, locale), total: result.total } };
      }
      if (method === "POST" && clean === "/api/podcasts/shows")
        return { status: 201, body: service.createShow(a, body) };
      if (method === "GET" && clean === "/api/podcasts/my-follows")
        return { status: 200, body: service.myFollows(a) };
      if (method === "GET" && clean === "/api/podcasts/my-progress")
        return { status: 200, body: service.myProgress(a) };
      if (method === "GET" && clean === "/api/admin/podcasts/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/podcasts/stats")
        return { status: 200, body: service.stats(a) };
      const showAction = clean.match(
        /^\/api\/podcasts\/shows\/([^/]+)\/(episodes|follow|unfollow|withdraw)$/);
      if (method === "POST" && showAction) {
        const id = decodeURIComponent(showAction[1]), action = showAction[2];
        if (action === "episodes") return { status: 201, body: service.createEpisode(a, id, body) };
        if (action === "follow") return { status: 200, body: service.follow(a, id, body) };
        if (action === "unfollow") return { status: 200, body: service.unfollow(a, id, body) };
        return { status: 200, body: service.withdrawShow(a, id, body) };
      }
      const showScreen = clean.match(/^\/api\/podcasts\/shows\/([^/]+)\/screen$/);
      if (method === "GET" && showScreen) {
        const result = service.getShowBySlug(a, decodeURIComponent(showScreen[1]));
        return { status: 200, body: { screen: podcastScreen(result, locale) } };
      }
      const episodeAction = clean.match(
        /^\/api\/podcasts\/episodes\/([^/]+)\/(rights|transcript|media|processing|publish|withdraw|stream|progress)$/);
      if (episodeAction) {
        const id = decodeURIComponent(episodeAction[1]), action = episodeAction[2];
        if (method === "GET" && action === "transcript")
          return { status: 200, body: await service.getTranscript(a, id) };
        if (method === "GET" && action === "stream")
          return { status: 200, body: await service.getStreamGrant(a, id) };
        if (method === "POST" && action === "rights")
          return { status: 200, body: service.declareRights(a, id, body) };
        if (method === "POST" && action === "transcript")
          return { status: 200, body: service.setTranscript(a, id, body) };
        if (method === "POST" && action === "media")
          return { status: 200, body: await service.attachMedia(a, id, body) };
        if (method === "POST" && action === "processing")
          return { status: 200, body: await service.refreshProcessing(a, id, body) };
        if (method === "POST" && action === "publish")
          return { status: 200, body: service.publishEpisode(a, id, body) };
        if (method === "POST" && action === "withdraw")
          return { status: 200, body: service.withdrawEpisode(a, id, body) };
        if (method === "POST" && action === "progress")
          return { status: 200, body: await service.recordProgress(a, id, body) };
      }
      const showBySlug = clean.match(/^\/api\/podcasts\/shows\/([^/]+)$/);
      if (method === "GET" && showBySlug)
        return { status: 200, body: service.getShowBySlug(a, decodeURIComponent(showBySlug[1])) };
      const known = clean.startsWith("/api/podcasts") || clean.startsWith("/api/admin/podcasts");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: podcastErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: podcastErrorScreen(code, locale) } };
    }
  };
}
