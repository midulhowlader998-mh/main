// Ads-structure API surface (steps 517-518), spec paths:
//   POST /ads/campaigns            POST /admin/ads/:id/approve
//   GET  /ads/serve                POST /ads/click
//   GET  /ads/campaigns/:id/report
// plus the paths the approval gate, honest counting and viewer
// controls require:
//   GET  /ads/campaigns            POST /ads/campaigns/:id/submit
//   POST /ads/campaigns/:id/fund   POST /ads/campaigns/:id/start|pause|end
//   PATCH /ads/campaigns/:id/creative
//   POST /admin/ads/:id/reject     POST /admin/ads/:id/suspend
//   GET  /admin/ads/queue          POST /admin/ads/serving
//   POST /ads/impressions          POST /ads/hide   POST /ads/report-ad
// Pure handlers: actor (identity, role, tenant, audience) comes from
// the host session argument only, never the query/body/headers.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live
// until wired.
import { errorMessages } from "./errors.js";
import { screenForAdSlot, screenForCampaigns, screenForQueue,
  screenForReport } from "./screen.js";

export const ADS_STRUCTURE_ROUTES = Object.freeze([
  "POST /ads/campaigns",
  "GET /ads/campaigns",
  "POST /ads/campaigns/:id/submit",
  "POST /ads/campaigns/:id/fund",
  "POST /ads/campaigns/:id/start",
  "POST /ads/campaigns/:id/pause",
  "POST /ads/campaigns/:id/end",
  "PATCH /ads/campaigns/:id/creative",
  "GET /ads/campaigns/:id/report",
  "GET /ads/serve",
  "POST /ads/impressions",
  "POST /ads/click",
  "POST /ads/hide",
  "POST /ads/report-ad",
  "GET /admin/ads/queue",
  "POST /admin/ads/:id/approve",
  "POST /admin/ads/:id/reject",
  "POST /admin/ads/:id/suspend",
  "POST /admin/ads/serving",
]);

export function createAdsStructureRoutes(service) {
  return async function handle({ method, path, actor, body = {},
    query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      const idOf = (re) => re.exec(clean)?.[1] ?? null;
      let m;
      if (method === "POST" && clean === "/ads/campaigns") {
        return { status: 201,
          body: await service.createCampaign(actor, body) };
      }
      if (method === "GET" && clean === "/ads/campaigns") {
        const items = service.listOwnCampaigns(actor);
        return { status: 200,
          body: { items, screen: screenForCampaigns(items, locale) } };
      }
      if (method === "POST" &&
          (m = idOf(/^\/ads\/campaigns\/([\w-]+)\/submit$/))) {
        return { status: 200,
          body: await service.submitForReview(actor, m) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/ads\/campaigns\/([\w-]+)\/fund$/))) {
        return { status: 200,
          body: await service.fundCampaign(actor, m, body) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/ads\/campaigns\/([\w-]+)\/(start|pause|end)$/))) {
        const action = clean.split("/").pop();
        return { status: 200,
          body: await service.setStatus(actor, m, action) };
      }
      if (method === "PATCH" &&
          (m = idOf(/^\/ads\/campaigns\/([\w-]+)\/creative$/))) {
        return { status: 200,
          body: await service.editCreative(actor, m, body) };
      }
      if (method === "GET" &&
          (m = idOf(/^\/ads\/campaigns\/([\w-]+)\/report$/))) {
        const report = await service.report(actor, m);
        return { status: 200,
          body: { ...report, screen: screenForReport(report, locale) } };
      }
      if (method === "GET" && clean === "/ads/serve") {
        const result = service.serve(actor, {
          placement: query.placement,
          ...(query.category ? { category: query.category } : {}),
          ...(query.language ? { language: query.language } : {}),
          ...(query.ageBand ? { ageBand: query.ageBand } : {}),
        });
        return { status: 200,
          body: { ...result, screen: screenForAdSlot(result, locale) } };
      }
      if (method === "POST" && clean === "/ads/impressions") {
        return { status: 200,
          body: service.confirmImpression(actor, body) };
      }
      if (method === "POST" && clean === "/ads/click") {
        return { status: 200, body: service.click(actor, body) };
      }
      if (method === "POST" && clean === "/ads/hide") {
        return { status: 200,
          body: await service.hideAdvertiser(actor, body) };
      }
      if (method === "POST" && clean === "/ads/report-ad") {
        return { status: 200, body: await service.reportAd(actor, body) };
      }
      if (method === "GET" && clean === "/admin/ads/queue") {
        const items = service.reviewQueue(actor);
        return { status: 200,
          body: { items, screen: screenForQueue(items, locale) } };
      }
      if (method === "POST" && clean === "/admin/ads/serving") {
        return { status: 200, body: await service.setServing(actor, body) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/admin\/ads\/([\w-]+)\/approve$/))) {
        return { status: 200, body: await service.review(actor, m,
          { decision: "approve" }) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/admin\/ads\/([\w-]+)\/reject$/))) {
        return { status: 200, body: await service.review(actor, m,
          { decision: "reject", reason: body.reason }) };
      }
      if (method === "POST" &&
          (m = idOf(/^\/admin\/ads\/([\w-]+)\/suspend$/))) {
        return { status: 200,
          body: await service.setStatus(actor, m, "suspend") };
      }
      const known = ADS_STRUCTURE_ROUTES.some((r) => {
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
