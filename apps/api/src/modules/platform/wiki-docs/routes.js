// ধাপ ৯৩৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /wiki/spaces/{spaceId}/pages,
// PUT /wiki/pages/{pageId}, GET /wiki/pages/{pageId}/revisions,
// POST /wiki/pages/{pageId}/proposals, GET /wiki/search) এই
// নাম-স্থানের নিচে slug-ভিত্তিক ঠিকানায় বসে।
import { errorMessages } from "./errors.js";
import { wikiDocsScreen, wikiDocsErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const WIKI_DOCS_ROUTES = Object.freeze([
  "POST /api/platform/wiki-docs/spaces",
  "GET /api/platform/wiki-docs/spaces",
  "GET /api/platform/wiki-docs/spaces/:spaceSlug",
  "PATCH /api/platform/wiki-docs/spaces/:spaceSlug",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/tighten",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/withdraw",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages",
  "GET /api/platform/wiki-docs/spaces/:spaceSlug/pages",
  "GET /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug",
  "PUT /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/rename",
  "GET /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/revisions",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/revert",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/publish",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/withdraw",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/proposals",
  "GET /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/proposals",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/proposals/:proposalId/approve",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/proposals/:proposalId/reject",
  "POST /api/platform/wiki-docs/spaces/:spaceSlug/pages/:pageSlug/proposals/:proposalId/withdraw",
  "GET /api/platform/wiki-docs/spaces/:spaceSlug/broken-links",
  "GET /api/platform/wiki-docs/search",
  "GET /api/platform/wiki-docs/screen",
  "GET /api/platform/wiki-docs/audit",
  "GET /api/platform/wiki-docs/stats",
]);
export function createWikiDocsRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/wiki-docs";
      if (method === "POST" && clean === `${base}/spaces`)
        return { status: 201, body: service.createSpace(a, body) };
      if (method === "GET" && clean === `${base}/spaces`)
        return { status: 200, body: service.listSpaces(a) };
      if (method === "GET" && clean === `${base}/search`)
        return { status: 200,
          body: service.search(a, query.q ?? "") };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: wikiDocsScreen(
          await service.screenData(a, query.space ?? null,
            query.page ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/spaces/([^/]+)/pages/([^/]+)/proposals/([^/]+)/`
        + "(approve|reject|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { approve: "approveProposal",
          reject: "rejectProposal",
          withdraw: "withdrawProposal" }[m[4]];
        return { status: 200, body: service[fn](
          a, dec(m[1]), dec(m[2]), dec(m[3]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/spaces/([^/]+)/pages/([^/]+)/proposals$`));
      if (method === "POST" && m)
        return { status: 201, body: service.createProposal(
          a, dec(m[1]), dec(m[2]), body) };
      if (method === "GET" && m)
        return { status: 200, body: service.listProposals(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/spaces/([^/]+)/pages/([^/]+)/revisions$`));
      if (method === "GET" && m)
        return { status: 200, body: service.listRevisions(
          a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/spaces/([^/]+)/pages/([^/]+)/`
        + "(rename|revert|publish|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { rename: "renamePage", revert: "revertPage",
          publish: "publishPage", withdraw: "withdrawPage" }[m[3]];
        return { status: 200, body: await service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/spaces/([^/]+)/pages/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPage(
          a, dec(m[1]), dec(m[2])) };
      if (method === "PUT" && m)
        return { status: 200, body: service.updatePage(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(`^${base}/spaces/([^/]+)/pages$`));
      if (method === "POST" && m)
        return { status: 201, body: service.createPage(
          a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200, body: service.listPages(
          a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/spaces/([^/]+)/broken-links$`));
      if (method === "GET" && m)
        return { status: 200, body: service.brokenLinks(
          a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/spaces/([^/]+)/(tighten|withdraw)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "tighten"
          ? "tightenSpace" : "withdrawSpace";
        return { status: 200, body: service[fn](
          a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/spaces/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getSpace(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updateSpace(
          a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: wikiDocsErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: wikiDocsErrorScreen(code, locale) } };
    }
  };
}
