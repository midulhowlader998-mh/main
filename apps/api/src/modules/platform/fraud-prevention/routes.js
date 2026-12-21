// Fraud-prevention API surface (steps 512-513), spec paths:
//   POST  /internal/risk/evaluate
//   GET   /admin/risk/queue
//   POST  /admin/risk/:id/release
//   GET   /admin/risk/rules
// plus the review/appeal/challenge paths the no-automated-punishment
// rule requires:
//   POST  /admin/risk/:id/review        POST /admin/risk/:id/appeal-decision
//   PATCH /admin/risk/rules             POST /internal/risk/:id/challenge-result
//   GET   /risk/assessments/:id         POST /risk/assessments/:id/appeal
// Pure handlers: actor (identity, role, tenant) comes from the host
// session argument only, never the query/body/headers. Shared
// wiring/OpenAPI are the Coordinator's; not claimed live until wired.
import { errorMessages } from "./errors.js";
import { screenForQueue, screenForSubject } from "./screen.js";

export const FRAUD_PREVENTION_ROUTES = Object.freeze([
  "POST /internal/risk/evaluate",
  "POST /internal/risk/:id/challenge-result",
  "GET /admin/risk/queue",
  "POST /admin/risk/:id/release",
  "POST /admin/risk/:id/review",
  "POST /admin/risk/:id/appeal-decision",
  "GET /admin/risk/rules",
  "PATCH /admin/risk/rules",
  "GET /risk/assessments/:id",
  "POST /risk/assessments/:id/appeal",
]);

export function createFraudPreventionRoutes(service) {
  return async function handle({ method, path, actor, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      const idOf = (re) => re.exec(clean)?.[1] ?? null;
      let m;
      if (method === "POST" && clean === "/internal/risk/evaluate") {
        return { status: 200, body: await service.evaluate(actor, body) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/internal\/risk\/([\w-]+)\/challenge-result$/))) {
        return { status: 200,
          body: await service.challengeResult(actor, m, body) };
      }
      if (method === "GET" && clean === "/admin/risk/queue") {
        const limit = Number(query.limit);
        const result = await service.queue(actor, {
          status: query.status ?? null,
          limit: Number.isInteger(limit) && limit > 0 ? limit : 50 });
        return { status: 200,
          body: { ...result, screen: screenForQueue(result, locale) } };
      }
      if (method === "GET" && clean === "/admin/risk/rules") {
        return { status: 200, body: service.getRules(actor) };
      }
      if (method === "PATCH" && clean === "/admin/risk/rules") {
        return { status: 200, body: await service.patchRules(actor, body) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/admin\/risk\/([\w-]+)\/release$/))) {
        return { status: 200, body: await service.release(actor, m, body) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/admin\/risk\/([\w-]+)\/review$/))) {
        return { status: 200, body: await service.review(actor, m, body) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/admin\/risk\/([\w-]+)\/appeal-decision$/))) {
        return { status: 200,
          body: await service.decideAppeal(actor, m, body) };
      }
      if (method === "GET" &&
          (m = idOf(/^\/risk\/assessments\/([\w-]+)$/))) {
        const view = service.subjectView(actor, m);
        return { status: 200,
          body: { ...view, screen: screenForSubject(view, locale) } };
      }
      if (method === "POST" &&
          (m = idOf(/^\/risk\/assessments\/([\w-]+)\/appeal$/))) {
        const view = await service.appeal(actor, m, body);
        return { status: 200,
          body: { ...view, screen: screenForSubject(view, locale) } };
      }
      const known = FRAUD_PREVENTION_ROUTES.some((r) => {
        const pattern = r.split(" ")[1]
          .replace(/:[^/]+/g, "[^/]+").replace(/\//g, "\\/");
        return new RegExp(`^${pattern}$`).test(clean);
      });
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) } } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
          ...(e.details ? { details: e.details } : {}) } } };
    }
  };
}
