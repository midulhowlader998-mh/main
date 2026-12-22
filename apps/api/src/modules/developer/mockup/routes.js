// ধাপ ৭২৩ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। সব পথ developer/mockup উপসর্গে। ভাড়াটে,
// অভিনেতা ও ভূমিকা শুধু হোস্ট অধিবেশন থেকে।
import { errorMessages } from "./errors.js";
import {
  mockupListScreen, mockupDetailScreen, mockupErrorScreen,
} from "./screen.js";

const BASE = "/api/developer/mockup";
export const MOCKUP_ROUTES = Object.freeze([
  `GET ${BASE}`,
  `GET ${BASE}/screen`,
  `GET ${BASE}/criteria`,
  `POST ${BASE}`,
  `POST ${BASE}/gate-check`,
  `GET ${BASE}/admin/audit`,
  `GET ${BASE}/admin/stats`,
  `GET ${BASE}/:slug`,
  `GET ${BASE}/:slug/screen`,
  `GET ${BASE}/:slug/compare`,
  `POST ${BASE}/:slug/versions`,
  `POST ${BASE}/:slug/archive`,
  `POST ${BASE}/:slug/versions/:version/submit`,
  `POST ${BASE}/:slug/versions/:version/review`,
  `POST ${BASE}/:slug/versions/:version/image`,
  `GET ${BASE}/:slug/versions/:version/comments`,
  `POST ${BASE}/:slug/versions/:version/comments`,
  `POST ${BASE}/:slug/versions/:version/comments/:commentId/resolve`,
  `DELETE ${BASE}/:slug/versions/:version/comments/:commentId`,
]);

export function createMockupRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "member",
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      const dec = (s) => decodeURIComponent(s);
      if (method === "GET" && clean === BASE)
        return { status: 200, body: service.listMockups(a, { targetKey: query.targetKey, status: query.status }) };
      if (method === "GET" && clean === `${BASE}/screen`) {
        const result = service.listMockups(a, { targetKey: query.targetKey, status: query.status });
        return { status: 200, body: { screen: mockupListScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === `${BASE}/criteria`)
        return { status: 200, body: service.criteria(a) };
      if (method === "POST" && clean === BASE)
        return { status: 201, body: service.createMockup(a, body) };
      if (method === "POST" && clean === `${BASE}/gate-check`)
        return { status: 200, body: service.gateCheck(a, body) };
      if (method === "GET" && clean === `${BASE}/admin/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${BASE}/admin/stats`)
        return { status: 200, body: service.stats(a) };

      const commentAction = clean.match(new RegExp(
        `^${BASE}/([^/]+)/versions/([^/]+)/comments/([^/]+)/resolve$`));
      if (method === "POST" && commentAction)
        return { status: 200, body: service.resolveComment(
          a, dec(commentAction[1]), dec(commentAction[2]), dec(commentAction[3])) };
      const commentDelete = clean.match(new RegExp(
        `^${BASE}/([^/]+)/versions/([^/]+)/comments/([^/]+)$`));
      if (method === "DELETE" && commentDelete)
        return { status: 200, body: service.deleteComment(
          a, dec(commentDelete[1]), dec(commentDelete[2]), dec(commentDelete[3])) };
      const comments = clean.match(new RegExp(
        `^${BASE}/([^/]+)/versions/([^/]+)/comments$`));
      if (comments && method === "GET")
        return { status: 200, body: service.listComments(a, dec(comments[1]), dec(comments[2])) };
      if (comments && method === "POST")
        return { status: 201, body: service.addComment(a, dec(comments[1]), dec(comments[2]), body) };

      const versionAction = clean.match(new RegExp(
        `^${BASE}/([^/]+)/versions/([^/]+)/(submit|review|image)$`));
      if (method === "POST" && versionAction) {
        const slug = dec(versionAction[1]), version = dec(versionAction[2]);
        if (versionAction[3] === "submit")
          return { status: 200, body: service.submitForReview(a, slug, version) };
        if (versionAction[3] === "review")
          return { status: 200, body: service.reviewMockup(a, slug, version, body) };
        return { status: 200, body: await service.attachImage(a, slug, version, body) };
      }
      const newVersion = clean.match(new RegExp(`^${BASE}/([^/]+)/versions$`));
      if (method === "POST" && newVersion)
        return { status: 201, body: service.addVersion(a, dec(newVersion[1]), body) };
      const archive = clean.match(new RegExp(`^${BASE}/([^/]+)/archive$`));
      if (method === "POST" && archive)
        return { status: 200, body: service.archiveMockup(a, dec(archive[1]), body) };
      const compare = clean.match(new RegExp(`^${BASE}/([^/]+)/compare$`));
      if (method === "GET" && compare)
        return { status: 200, body: service.compareVersions(
          a, dec(compare[1]), query.from, query.to) };
      const detailScreen = clean.match(new RegExp(`^${BASE}/([^/]+)/screen$`));
      if (method === "GET" && detailScreen)
        return { status: 200, body: {
          screen: mockupDetailScreen(service.getMockup(a, dec(detailScreen[1])), locale) } };
      const getOne = clean.match(new RegExp(`^${BASE}/([^/]+)$`));
      if (method === "GET" && getOne)
        return { status: 200, body: service.getMockup(a, dec(getOne[1])) };

      const known = clean === BASE || clean.startsWith(`${BASE}/`);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: mockupErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const status = e instanceof URIError ? 404 : (e.status ?? 500);
      const finalCode = e instanceof URIError ? "NOT_FOUND" : code;
      return { status,
        body: { error: { code: finalCode, messages: errorMessages(finalCode),
            ...(e.details ? { details: e.details } : {}) },
          screen: mockupErrorScreen(finalCode, locale) } };
    }
  };
}
