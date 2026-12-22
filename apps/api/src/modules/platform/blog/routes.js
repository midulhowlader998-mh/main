// ধাপ ৮৮৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /blog/posts,
// POST /blog/posts/:id/publish, GET /blog/posts/:slug,
// POST /blog/posts/:id/comments) এই নাম-স্থানের নিচে বসে।
import { errorMessages } from "./errors.js";
import { blogScreen, blogErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const BLOG_ROUTES = Object.freeze([
  "POST /api/platform/blog/posts",
  "GET /api/platform/blog/posts",
  "GET /api/platform/blog/posts/:slug",
  "PATCH /api/platform/blog/posts/:slug",
  "POST /api/platform/blog/posts/:slug/submit",
  "POST /api/platform/blog/posts/:slug/request-changes",
  "POST /api/platform/blog/posts/:slug/publish",
  "POST /api/platform/blog/posts/:slug/withdraw",
  "POST /api/platform/blog/posts/:slug/tighten",
  "POST /api/platform/blog/posts/:slug/comments",
  "GET /api/platform/blog/posts/:slug/comments",
  "POST /api/platform/blog/posts/:slug/comments/:commentId/approve",
  "POST /api/platform/blog/posts/:slug/comments/:commentId/reject",
  "POST /api/platform/blog/posts/:slug/comments/:commentId/spam",
  "POST /api/platform/blog/posts/:slug/comments/:commentId/withdraw",
  "POST /api/platform/blog/authors",
  "GET /api/platform/blog/authors/:authorId",
  "PATCH /api/platform/blog/authors/:authorId",
  "POST /api/platform/blog/authors/:authorId/withdraw",
  "POST /api/platform/blog/subscriptions",
  "POST /api/platform/blog/subscriptions/unsubscribe",
  "GET /api/platform/blog/subscriptions",
  "GET /api/platform/blog/screen",
  "GET /api/platform/blog/audit",
  "GET /api/platform/blog/stats",
]);
export function createBlogRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/blog";
      if (method === "POST" && clean === `${base}/posts`)
        return { status: 201, body: await service.createPost(a, body) };
      if (method === "GET" && clean === `${base}/posts`)
        return { status: 200, body: await service.listPosts(a) };
      if (method === "POST" && clean === `${base}/authors`)
        return { status: 201,
          body: service.createAuthorProfile(a, body) };
      if (method === "POST" && clean === `${base}/subscriptions`)
        return { status: 201, body: service.subscribe(a, body) };
      if (method === "POST"
        && clean === `${base}/subscriptions/unsubscribe`)
        return { status: 200, body: service.unsubscribe(a, body) };
      if (method === "GET" && clean === `${base}/subscriptions`)
        return { status: 200, body: service.getSubscription(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: blogScreen(
          await service.screenData(a, query.slug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/posts/([^/]+)/comments/([^/]+)/`
        + "(approve|reject|spam|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { approve: "approveComment",
          reject: "rejectComment", spam: "spamComment",
          withdraw: "withdrawComment" }[m[3]];
        return { status: 200, body: await service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(`^${base}/posts/([^/]+)/comments$`));
      if (method === "POST" && m)
        return { status: 201,
          body: await service.createComment(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200,
          body: await service.listComments(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/posts/([^/]+)/`
        + "(submit|request-changes|publish|withdraw|tighten)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitPost",
          "request-changes": "requestChanges",
          publish: "publishPost", withdraw: "withdrawPost",
          tighten: "tightenPost" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/authors/([^/]+)/withdraw$`));
      if (method === "POST" && m)
        return { status: 200, body: service.withdrawAuthorProfile(
          a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/authors/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getAuthorProfile(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updateAuthorProfile(
          a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/posts/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: await service.getPost(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: await service.updatePost(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: blogErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: blogErrorScreen(code, locale) } };
    }
  };
}
