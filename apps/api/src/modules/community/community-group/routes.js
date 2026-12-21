// Route table. Session ctx (tenant, actor, adult verification) always
// wins; identical fields in the body are stripped, never trusted.
import { CommunityGroupError } from "./errors.js";

export function createCommunityGroupRoutes(service) {
  const strip = (body = {}) => {
    const { tenantId, actorId, adultVerified, memberCount, role, ownerId, ...rest } = body ?? {};
    return rest;
  };
  const routes = [
    ["POST", /^\/api\/v1\/community\/groups$/, (ctx, m, b) => [201, service.createGroup(ctx, strip(b))]],
    ["GET", /^\/api\/v1\/community\/groups$/, (ctx) => [200, service.listGroups(ctx)]],
    ["GET", /^\/api\/v1\/community\/groups\/([^/]+)$/, (ctx, m) => [200, service.getGroup(ctx, m[1])]],
    ["POST", /^\/api\/v1\/community\/groups\/([^/]+)\/join$/, (ctx, m, b) => [200, service.join(ctx, m[1], strip(b))]],
    ["POST", /^\/api\/v1\/community\/groups\/([^/]+)\/leave$/, (ctx, m) => [200, service.leave(ctx, m[1])]],
    ["GET", /^\/api\/v1\/community\/groups\/([^/]+)\/posts$/, (ctx, m) => [200, service.listPosts(ctx, m[1])]],
    ["POST", /^\/api\/v1\/community\/groups\/([^/]+)\/posts$/, (ctx, m, b) => [201, service.createPost(ctx, m[1], strip(b))]],
    ["GET", /^\/api\/v1\/community\/groups\/([^/]+)\/members$/, (ctx, m) => [200, service.listMembers(ctx, m[1])]],
    ["POST", /^\/api\/v1\/community\/groups\/([^/]+)\/reports$/, (ctx, m, b) => [201, service.report(ctx, m[1], strip(b))]],
    ["POST", /^\/api\/v1\/community\/groups\/([^/]+)\/moderate$/, (ctx, m, b) => [200, service.moderate(ctx, m[1], strip(b))]],
  ];
  return {
    dispatch(ctx, method, path, body) {
      for (const [verb, re, fn] of routes) {
        const m = path.match(re);
        if (verb === method && m) {
          try { const [status, data] = fn(ctx, m, body); return { status, body: data }; }
          catch (e) {
            if (e instanceof CommunityGroupError)
              return { status: e.httpStatus, body: { error: { code: e.code, messageEn: e.messageEn, messageBn: e.messageBn } } };
            throw e;
          }
        }
      }
      return { status: 404, body: { error: { code: "NOT_FOUND", messageEn: "Route not found.", messageBn: "পথ পাওয়া যায়নি।" } } };
    },
  };
}
