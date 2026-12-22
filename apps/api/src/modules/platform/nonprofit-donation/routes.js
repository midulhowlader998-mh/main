// ধাপ ৯৫৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/nonprofit/orgs,
// POST /api/nonprofit/campaigns,
// POST /api/nonprofit/campaigns/{campaignId}/donate,
// GET /api/public/nonprofit/{orgSlug}, POST /api/nonprofit/reports)
// এই নাম-স্থানের নিচে বসে; লগইন-ছাড়া প্রকাশ্য পৃষ্ঠা হোস্টের
// কাজ, এখানে দাবি নয়।
import { errorMessages } from "./errors.js";
import { nonprofitDonationScreen, nonprofitDonationErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const NONPROFIT_DONATION_ROUTES = Object.freeze([
  "POST /api/platform/nonprofit-donation/orgs",
  "GET /api/platform/nonprofit-donation/orgs",
  "GET /api/platform/nonprofit-donation/orgs/:orgSlug",
  "PATCH /api/platform/nonprofit-donation/orgs/:orgSlug",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/verify",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/suspend",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/reinstate",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/withdraw",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/campaigns",
  "GET /api/platform/nonprofit-donation/campaigns",
  "GET /api/platform/nonprofit-donation/campaigns/:campaignSlug",
  "PATCH /api/platform/nonprofit-donation/campaigns/:campaignSlug",
  "POST /api/platform/nonprofit-donation/campaigns/:campaignSlug/publish",
  "POST /api/platform/nonprofit-donation/campaigns/:campaignSlug/close",
  "POST /api/platform/nonprofit-donation/campaigns/:campaignSlug/withdraw",
  "POST /api/platform/nonprofit-donation/campaigns/:campaignSlug/suspend",
  "POST /api/platform/nonprofit-donation/campaigns/:campaignSlug/donate",
  "GET /api/platform/nonprofit-donation/campaigns/:campaignSlug/donations",
  "GET /api/platform/nonprofit-donation/donations/:donationId/receipt",
  "POST /api/platform/nonprofit-donation/donations/:donationId/withdraw",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/reports",
  "GET /api/platform/nonprofit-donation/orgs/:orgSlug/reports",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/reports/:reportSlug/publish",
  "POST /api/platform/nonprofit-donation/orgs/:orgSlug/reports/:reportSlug/withdraw",
  "GET /api/platform/nonprofit-donation/screen",
  "GET /api/platform/nonprofit-donation/audit",
  "GET /api/platform/nonprofit-donation/stats",
]);
export function createNonprofitDonationRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member" };
    try {
      const base = "/api/platform/nonprofit-donation";
      if (method === "POST" && clean === `${base}/orgs`)
        return { status: 201, body: service.createOrg(a, body) };
      if (method === "GET" && clean === `${base}/orgs`)
        return { status: 200, body: service.listOrgs(a) };
      if (method === "GET" && clean === `${base}/campaigns`)
        return { status: 200, body: service.listCampaigns(a, {
          orgSlug: query.orgSlug ?? null }) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: nonprofitDonationScreen(
          service.screenData(a, query.orgSlug ?? null,
            query.campaignSlug ?? null), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/orgs/([^/]+)/reports/([^/]+)/(publish|withdraw)$`));
      if (method === "POST" && m) {
        const fn = m[3] === "publish"
          ? "publishReport" : "withdrawReport";
        return { status: 200,
          body: service[fn](a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(`^${base}/orgs/([^/]+)/reports$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.createReport(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200,
          body: service.listReports(a, dec(m[1])) };
      m = clean.match(new RegExp(`^${base}/orgs/([^/]+)/campaigns$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.createCampaign(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/orgs/([^/]+)/(verify|suspend|reinstate|withdraw)$`));
      if (method === "POST" && m) {
        const fn = { verify: "submitOrgVerification",
          suspend: "suspendOrg", reinstate: "reinstateOrg",
          withdraw: "withdrawOrg" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/orgs/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getOrg(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateOrg(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/campaigns/([^/]+)/donate$`));
      if (method === "POST" && m)
        return { status: 201,
          body: await service.donate(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/campaigns/([^/]+)/donations$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.listDonations(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/campaigns/([^/]+)/`
        + "(publish|close|withdraw|suspend)$"));
      if (method === "POST" && m) {
        const fn = { publish: "publishCampaign",
          close: "closeCampaign", withdraw: "withdrawCampaign",
          suspend: "suspendCampaign" }[m[2]];
        return { status: 200,
          body: service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/campaigns/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getCampaign(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateCampaign(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/donations/([^/]+)/receipt$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getReceipt(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/donations/([^/]+)/withdraw$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.withdrawDonation(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: nonprofitDonationErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: nonprofitDonationErrorScreen(code, locale) } };
    }
  };
}
