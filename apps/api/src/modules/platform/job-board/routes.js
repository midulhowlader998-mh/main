// ধাপ ৯১৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা হোস্ট অধিবেশনের সদস্যপদ থেকে;
// দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/jobs/postings,
// GET /api/jobs/postings, POST /api/jobs/postings/{id}/applications,
// PATCH /api/jobs/applications/{id}, POST /api/jobs/postings/{id}/report)
// এই নাম-স্থানের নিচে বসে, কারণ /api/jobs আগে ফ্রিল্যান্স মডিউলে
// ব্যবহৃত (সংঘর্ষ যাচাইয়ে ধরা) — পরিধি একই, পথের নাম আলাদা।
// প্রকাশ্য পথে শুধু প্রকাশিত বিজ্ঞপ্তি খোলে; আবেদনকারীর তথ্যের
// পথে সদস্যপদ বাধ্যতামূলক।
import { errorMessages } from "./errors.js";
import { jobBoardScreen, jobBoardErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const JOB_BOARD_ROUTES = Object.freeze([
  "POST /api/platform/job-board/employer-verification",
  "GET /api/platform/job-board/employer-verification",
  "GET /api/platform/job-board/verification-queue",
  "POST /api/platform/job-board/verification-review",
  "POST /api/platform/job-board/postings",
  "GET /api/platform/job-board/postings/mine",
  "GET /api/platform/job-board/postings/:postingId",
  "PATCH /api/platform/job-board/postings/:postingId",
  "POST /api/platform/job-board/postings/:postingId/submit",
  "GET /api/platform/job-board/review-queue",
  "POST /api/platform/job-board/postings/:postingId/review",
  "POST /api/platform/job-board/postings/:postingId/publish",
  "POST /api/platform/job-board/postings/:postingId/close",
  "POST /api/platform/job-board/postings/:postingId/withdraw",
  "GET /api/platform/job-board/public/postings",
  "GET /api/platform/job-board/public/postings/:postingId",
  "POST /api/platform/job-board/postings/:postingId/applications",
  "GET /api/platform/job-board/postings/:postingId/applications",
  "GET /api/platform/job-board/applications/mine",
  "GET /api/platform/job-board/applications/:applicationId",
  "PATCH /api/platform/job-board/applications/:applicationId",
  "POST /api/platform/job-board/applications/:applicationId/withdraw",
  "POST /api/platform/job-board/postings/:postingId/report",
  "GET /api/platform/job-board/reports",
  "POST /api/platform/job-board/reports/:reportId/review",
  "GET /api/platform/job-board/screen",
  "GET /api/platform/job-board/audit",
  "GET /api/platform/job-board/stats",
]);
export function createJobBoardRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {},
      sourceRef = null } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer" };
    try {
      const base = "/api/platform/job-board";
      if (method === "POST" && clean === `${base}/employer-verification`)
        return { status: 201,
          body: service.submitEmployerVerification(a, body) };
      if (method === "GET" && clean === `${base}/employer-verification`)
        return { status: 200,
          body: service.getEmployerVerification(a) };
      if (method === "GET" && clean === `${base}/verification-queue`)
        return { status: 200,
          body: service.listVerificationQueue(a) };
      if (method === "POST" && clean === `${base}/verification-review`)
        return { status: 200,
          body: await service.reviewEmployerVerification(a, body) };
      if (method === "POST" && clean === `${base}/postings`)
        return { status: 201, body: service.createPosting(a, body) };
      if (method === "GET" && clean === `${base}/postings/mine`)
        return { status: 200, body: service.listMyPostings(a) };
      if (method === "GET" && clean === `${base}/review-queue`)
        return { status: 200, body: service.listReviewQueue(a) };
      if (method === "GET" && clean === `${base}/public/postings`)
        return { status: 200, body: service.searchPublic({
          query: query.query ?? "", skill: query.skill ?? "",
          location: query.location ?? "",
          employmentType: query.employmentType ?? "",
          workMode: query.workMode ?? "" }) };
      if (method === "GET" && clean === `${base}/applications/mine`)
        return { status: 200, body: service.listMyApplications(a) };
      if (method === "GET" && clean === `${base}/reports`)
        return { status: 200, body: service.listReports(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: jobBoardScreen(
          service.screenData(a), locale) } };
      if (method === "GET" && clean === `${base}/audit`)
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === `${base}/stats`)
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/public/postings/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getPosting(
          { tenantId: "public", actorId: "guest", role: "viewer" },
          dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/postings/([^/]+)/applications$`));
      if (method === "POST" && m)
        return { status: 201, body: await service.apply(
          a, dec(m[1]), body, sourceRef) };
      if (method === "GET" && m)
        return { status: 200,
          body: service.listPostingApplications(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/postings/([^/]+)/report$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.reportPosting(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/postings/([^/]+)/`
        + "(submit|review|publish|close|withdraw)$"));
      if (method === "POST" && m) {
        const fn = { submit: "submitPosting",
          review: "reviewPosting", publish: "publishPosting",
          close: "closePosting", withdraw: "withdrawPosting" }[m[2]];
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/postings/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getPosting(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updatePosting(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/applications/([^/]+)/withdraw$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.withdrawApplication(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/applications/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getMyApplication(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200, body: await service
          .updateApplicationStatus(a, dec(m[1]), body) };
      m = clean.match(new RegExp(
        `^${base}/reports/([^/]+)/review$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.reviewReport(a, dec(m[1]), body) };
      const known = clean.startsWith(base);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: jobBoardErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: jobBoardErrorScreen(code, locale) } };
    }
  };
}
