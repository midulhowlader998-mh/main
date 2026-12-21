// Website-draft API surface (step 233). Pure handler; shared wiring/
// OpenAPI are the Coordinator's — not claimed live until wired. Actor
// and tenant come from the host session argument, never body/query.
import { errorBody } from "./errors.js";
import { screenForDrafts, screenForPreview, screenForReview } from "./screen.js";

export const WEBSITE_DRAFT_ROUTES = Object.freeze([
  "POST /api/site/website-draft",
  "GET /api/site/website-draft",
  "GET /api/site/website-draft/{id}",
  "POST /api/site/website-draft/{id}/facts",
  "POST /api/site/website-draft/{id}/theme",
  "POST /api/site/website-draft/{id}/pages",
  "PATCH /api/site/website-draft/{id}/pages/{slug}",
  "POST /api/site/website-draft/{id}/media",
  "POST /api/site/website-draft/{id}/media/{mediaId}/remove",
  "GET /api/site/website-draft/{id}/preview",
  "POST /api/site/website-draft/{id}/preview-token",
  "POST /api/site/website-draft/{id}/preview-token/{tokenId}/revoke",
  "GET /api/site/website-draft/{id}/checklist",
  "POST /api/site/website-draft/{id}/publish-request",
  "POST /api/site/website-draft/publish-request/{requestId}/approve",
  "POST /api/site/website-draft/publish-request/{requestId}/reject",
  "POST /api/site/website-draft/{id}/unpublish",
  "GET /api/site/website-draft/{id}/revisions",
  "POST /api/site/website-draft/{id}/restore",
  "GET /api/site/website-draft/{id}/audit",
  "GET /api/site/public/{tenantId}/{institutionId}",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const DRAFT = new RegExp(`^/api/site/website-draft/${ID}$`);
const ACTION = new RegExp(`^/api/site/website-draft/${ID}/` +
  "(facts|theme|pages|media|preview|preview-token|checklist|" +
  "publish-request|unpublish|revisions|restore|audit)$");
const PAGE = new RegExp(`^/api/site/website-draft/${ID}/pages/${ID}$`);
const MEDIA_REMOVE = new RegExp(
  `^/api/site/website-draft/${ID}/media/${ID}/remove$`);
const TOKEN_REVOKE = new RegExp(
  `^/api/site/website-draft/${ID}/preview-token/${ID}/revoke$`);
const REVIEW = new RegExp(
  `^/api/site/website-draft/publish-request/${ID}/(approve|reject)$`);
const PUBLIC = new RegExp(`^/api/site/public/${ID}/${ID}$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

export function createWebsiteDraftRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const draftM = clean.match(DRAFT);
    const actionM = clean.match(ACTION);
    const pageM = clean.match(PAGE);
    const mediaM = clean.match(MEDIA_REMOVE);
    const tokenM = clean.match(TOKEN_REVOKE);
    const reviewM = clean.match(REVIEW);
    const publicM = clean.match(PUBLIC);
    const known = clean === "/api/site/website-draft" ||
      Boolean(draftM || actionM || pageM || mediaM || tokenM || reviewM || publicM);
    const ctx = { tenantId, actor };
    try {
      if (method === "GET" && publicM) {
        return { status: 200, body: { data: service.getPublicSite(
          { tenantId: publicM[1], institutionId: publicM[2] }) } };
      }
      if (method === "POST" && clean === "/api/site/website-draft") {
        const data = service.createDraft({ ...ctx,
          ...pick(body, ["institutionId", "institutionType", "themeId",
            "facts", "idempotencyKey"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/site/website-draft") {
        const data = service.listDrafts({ ...ctx,
          institutionId: query.institutionId });
        return { status: 200, body: { data,
          screen: screenForDrafts(data, locale) } };
      }
      if (method === "POST" && reviewM) {
        const data = reviewM[2] === "approve"
          ? service.approvePublish({ actor, requestId: reviewM[1],
              ...pick(body, ["note"]) })
          : service.rejectPublish({ actor, requestId: reviewM[1],
              ...pick(body, ["reason"]) });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && draftM) {
        const data = service.getDraft({ ...ctx, draftId: draftM[1] });
        return { status: 200, body: { data,
          screen: screenForDrafts([data], locale) } };
      }
      if (method === "PATCH" && pageM) {
        const data = service.updatePage({ ...ctx, draftId: pageM[1],
          slug: pageM[2], ...pick(body, ["titleBn", "titleEn", "bodyBn",
            "bodyEn", "expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && mediaM) {
        const data = service.removeMedia({ ...ctx, draftId: mediaM[1],
          mediaId: mediaM[2] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && tokenM) {
        const data = service.revokePreviewToken({ ...ctx,
          draftId: tokenM[1], tokenId: tokenM[2] });
        return { status: 200, body: { data } };
      }
      if (actionM) {
        const [, draftId, action] = actionM;
        if (method === "GET" && action === "preview") {
          const data = service.getPreview({ ...ctx, draftId });
          return { status: 200, body: { data,
            screen: screenForPreview(data, locale) } };
        }
        if (method === "GET" && action === "checklist") {
          const data = service.getChecklist({ ...ctx, draftId });
          return { status: 200, body: { data,
            screen: screenForReview(data, locale) } };
        }
        if (method === "GET" && action === "revisions")
          return { status: 200, body: { data: service.listRevisions(
            { ...ctx, draftId }) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.auditForDraft(
            { ...ctx, draftId }) } };
        if (method === "POST" && action === "facts")
          return { status: 200, body: { data: service.syncFacts(
            { ...ctx, draftId, ...pick(body,
              ["facts", "source", "expectedVersion"]) }) } };
        if (method === "POST" && action === "theme")
          return { status: 200, body: { data: service.setTheme(
            { ...ctx, draftId, ...pick(body,
              ["themeId", "expectedVersion"]) }) } };
        if (method === "POST" && action === "pages")
          return { status: 201, body: { data: service.addPage(
            { ...ctx, draftId, ...pick(body,
              ["slug", "titleBn", "titleEn"]) }) } };
        if (method === "POST" && action === "media")
          return { status: 201, body: { data: service.addMedia(
            { ...ctx, draftId, ...pick(body, ["mediaId", "ownerTenantId",
              "url", "altBn", "altEn", "mime", "sizeBytes", "containsMinors",
              "consentRef", "pageSlug", "isLogo"]) }) } };
        if (method === "POST" && action === "preview-token")
          return { status: 201, body: { data: service.issuePreviewToken(
            { ...ctx, draftId, ...pick(body, ["ttlMinutes"]) }) } };
        if (method === "POST" && action === "publish-request") {
          const data = service.requestPublish({ ...ctx, draftId,
            ...pick(body, ["idempotencyKey"]) });
          return { status: data.duplicate ? 200 : 201, body: { data } };
        }
        if (method === "POST" && action === "unpublish")
          return { status: 200, body: { data: service.unpublish(
            { ...ctx, draftId }) } };
        if (method === "POST" && action === "restore")
          return { status: 200, body: { data: service.restoreRevision(
            { ...ctx, draftId, ...pick(body, ["revisionId"]) }) } };
      }
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code) };
    }
  };
}
