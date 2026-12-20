/**
 * HTTP route table for the portfolio module (Wave 12 Dev3).
 *
 * Actor identity comes only from the verified session
 * (ctx.accountId); body fields naming a user (ownerId, actorId,
 * reporterId, isOps, institutionId, …) are never read — handlers
 * allowlist what they forward. Provenance fields (provenance,
 * verifiedBy, verifiedAt, evidenceRef, verificationStatus) are
 * forwarded on owner writes on purpose so the service rejects
 * self-verification with PROVENANCE_FORBIDDEN instead of the route
 * silently dropping the claim.
 *
 * Permissions: public reads are the published snapshot only
 * (service-enforced: unpublished/draft/private/contact-hidden data
 * never leaves, existence of unpublished slugs is not leaked).
 * Owner flows are "authenticated". Ops powers are
 * platform.content.moderate (verify/revoke, reports, suspend/
 * restore — platform_ops holds it) re-derived per request via the
 * injected can(accountId, code), default deny. An
 * institution_confirmed stamp additionally needs the host-injected
 * institutionFor(ctx) to return an institution id for the caller;
 * a body institutionId is never forwarded, so without host wiring
 * that provenance honestly fails FORBIDDEN. NOT exposed:
 * kill-switch toggles, other owners' portfolios/audit.
 */
import { PortfolioError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, REASON_REQUIRED: 400, RESERVED_SLUG: 400,
  UNKNOWN_FLAG: 400,
  ACTOR_REQUIRED: 401,
  FORBIDDEN: 403, PROVENANCE_FORBIDDEN: 403,
  NOT_FOUND: 404,
  SLUG_TAKEN: 409, CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409,
  VERSION_CONFLICT: 409, INVALID_STATE: 409,
  LIMIT_EXCEEDED: 422,
  MODULE_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

export function portfolioHttpError(err) {
  if (err instanceof PortfolioError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const intOrUndefined = (v) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

// Forwarded so the service rejects self-verification loudly.
const PROVENANCE_FIELDS = [
  "provenance", "verifiedBy", "verifiedAt", "evidenceRef",
  "verificationStatus",
];
const PORTFOLIO_FIELDS = [
  "slug", "displayName", "headline", "bio", "locationText",
  "avatarFileRef", "contactEmail", "contactPhone", "showEmail",
  "showPhone", "links", "theme", "sections", "idempotencyKey",
  ...PROVENANCE_FIELDS,
];
const PORTFOLIO_PATCH_FIELDS = [
  "displayName", "headline", "bio", "locationText", "avatarFileRef",
  "contactEmail", "contactPhone", "links", "theme", "sections",
  "slug", ...PROVENANCE_FIELDS,
];
const PROJECT_FIELDS = [
  "title", "slug", "summary", "description", "role", "skills",
  "liveUrl", "repoUrl", "media", "startDate", "endDate", "current",
  "featured", "visibility", "sortOrder", "idempotencyKey",
  ...PROVENANCE_FIELDS,
];
const PROJECT_PATCH_FIELDS = [
  "title", "summary", "description", "role", "skills", "liveUrl",
  "repoUrl", "media", "startDate", "endDate", "current", "featured",
  "visibility", "sortOrder", ...PROVENANCE_FIELDS,
];
const CV_FIELDS = [
  "type", "title", "organization", "locationText", "description",
  "highlights", "level", "credentialId", "credentialUrl",
  "startDate", "endDate", "current", "expiresDate", "visibility",
  "sortOrder", "idempotencyKey", ...PROVENANCE_FIELDS,
];
const CV_PATCH_FIELDS = [
  "title", "organization", "locationText", "description",
  "highlights", "level", "credentialId", "credentialUrl",
  "startDate", "endDate", "current", "expiresDate", "visibility",
  "sortOrder", ...PROVENANCE_FIELDS,
];
const SKILL_FIELDS = [
  "name", "level", "yearsExperience", "visibility",
  ...PROVENANCE_FIELDS,
];
const SKILL_PATCH_FIELDS = [
  "level", "yearsExperience", "visibility", ...PROVENANCE_FIELDS,
];

const MODERATE = "platform.content.moderate";

export function createPortfolioRoutes(svc, { can = () => false, institutionFor = null } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw portfolioHttpError(err);
    }
  };
  const actor = (ctx) => ctx.accountId;
  const ops = (ctx) => Boolean(ctx.accountId) && can(ctx.accountId, MODERATE) === true;
  const institutionId = async (ctx) => {
    if (typeof institutionFor !== "function") return null;
    const id = await institutionFor(ctx);
    return typeof id === "string" && id ? id : null;
  };

  return [
    // ---- public snapshot reads ----
    { method: "GET", path: "/api/v1/portfolio/public", permission: "public",
      handler: wrap(200, (ctx) => svc.listPublicPortfolios({
        skill: ctx.query?.skill ?? null,
        text: ctx.query?.q ?? null,
        theme: ctx.query?.theme ?? null,
        limit: intOrUndefined(ctx.query?.limit) ?? 20,
        offset: intOrUndefined(ctx.query?.offset) ?? 0,
      })) },
    { method: "GET", path: "/api/v1/portfolio/public/:slug", permission: "public",
      handler: wrap(200, (ctx) => svc.getPublicSite(ctx.params.slug)) },
    { method: "GET", path: "/api/v1/portfolio/public/:slug/cv", permission: "public",
      handler: wrap(200, (ctx) => svc.exportPublicCv(ctx.params.slug)) },

    // ---- portfolio (owner) ----
    { method: "POST", path: "/api/v1/portfolio/portfolios", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createPortfolio({
        ...pick(ctx.body, PORTFOLIO_FIELDS), ownerId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/portfolio/my-portfolio", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        portfolio: svc.getPortfolioByOwner(actor(ctx)),
        summary: svc.summaryForOwner(actor(ctx)),
      })) },
    { method: "GET", path: "/api/v1/portfolio/portfolios/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getPortfolio({
        portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
      })) },
    { method: "PATCH", path: "/api/v1/portfolio/portfolios/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updatePortfolio({
        portfolioId: ctx.params.id, actorId: actor(ctx),
        expectedVersion: ctx.body?.expectedVersion,
        patch: pick(ctx.body, PORTFOLIO_PATCH_FIELDS),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/contact-visibility",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.setContactVisibility({
        portfolioId: ctx.params.id, actorId: actor(ctx),
        ...pick(ctx.body, ["showEmail", "showPhone"]),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archivePortfolio({
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/unarchive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unarchivePortfolio({
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/portfolio/portfolios/:id/completeness",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.completeness({
        portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/preview", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.previewSite({
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishSite({
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/unpublish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unpublishSite({
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/portfolio/portfolios/:id/cv-export", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.exportCv({
        portfolioId: ctx.params.id, actorId: actor(ctx),
        includeDrafts: ctx.query?.includeDrafts === "true",
      })) },
    { method: "GET", path: "/api/v1/portfolio/portfolios/:id/audit", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        entries: svc.listAudit({
          portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        }),
      })) },

    // ---- projects ----
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/projects", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createProject({
        ...pick(ctx.body, PROJECT_FIELDS),
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/portfolio/portfolios/:id/projects", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        projects: svc.listProjects({
          portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        }),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/projects/reorder",
      permission: "authenticated",
      handler: wrap(200, async (ctx) => ({
        projects: await svc.reorderProjects({
          portfolioId: ctx.params.id, actorId: actor(ctx),
          orderedIds: ctx.body?.orderedIds,
        }),
      })) },
    { method: "PATCH", path: "/api/v1/portfolio/projects/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateProject({
        projectId: ctx.params.id, actorId: actor(ctx),
        expectedVersion: ctx.body?.expectedVersion,
        patch: pick(ctx.body, PROJECT_PATCH_FIELDS),
      })) },
    { method: "POST", path: "/api/v1/portfolio/projects/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishProject({
        projectId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/projects/:id/unpublish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unpublishProject({
        projectId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/projects/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveProject({
        projectId: ctx.params.id, actorId: actor(ctx),
      })) },

    // ---- CV entries ----
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/cv-entries",
      permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createCvEntry({
        ...pick(ctx.body, CV_FIELDS),
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/portfolio/portfolios/:id/cv-entries",
      permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        entries: svc.listCvEntries({
          portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
          type: ctx.query?.type ?? null,
        }),
      })) },
    { method: "PATCH", path: "/api/v1/portfolio/cv-entries/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateCvEntry({
        cvEntryId: ctx.params.id, actorId: actor(ctx),
        expectedVersion: ctx.body?.expectedVersion,
        patch: pick(ctx.body, CV_PATCH_FIELDS),
      })) },
    { method: "POST", path: "/api/v1/portfolio/cv-entries/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishCvEntry({
        cvEntryId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/cv-entries/:id/unpublish",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unpublishCvEntry({
        cvEntryId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/cv-entries/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveCvEntry({
        cvEntryId: ctx.params.id, actorId: actor(ctx),
      })) },

    // ---- skills ----
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/skills", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.addSkill({
        ...pick(ctx.body, SKILL_FIELDS),
        portfolioId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/portfolio/portfolios/:id/skills", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        skills: svc.listSkills({
          portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        }),
      })) },
    { method: "PATCH", path: "/api/v1/portfolio/skills/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateSkill({
        skillId: ctx.params.id, actorId: actor(ctx),
        patch: pick(ctx.body, SKILL_PATCH_FIELDS),
      })) },
    { method: "DELETE", path: "/api/v1/portfolio/skills/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.removeSkill({
        skillId: ctx.params.id, actorId: actor(ctx),
      })) },

    // ---- reports (reporter) ----
    { method: "POST", path: "/api/v1/portfolio/reports", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.reportPortfolio({
        ...pick(ctx.body, ["portfolioId", "slug", "reason", "detail"]),
        reporterId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/reports/:id/withdraw", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.withdrawReport({
        reportId: ctx.params.id, reporterId: actor(ctx),
      })) },

    // ---- ops: verification + moderation ----
    { method: "POST", path: "/api/v1/portfolio/verify", permission: MODERATE,
      handler: wrap(200, async (ctx) => svc.verifyItem({
        ...pick(ctx.body, ["kind", "itemId", "provenance", "evidenceRef", "note"]),
        actorId: actor(ctx), isOps: ops(ctx),
        institutionId: await institutionId(ctx),
      })) },
    { method: "POST", path: "/api/v1/portfolio/revoke-verification", permission: MODERATE,
      handler: wrap(200, async (ctx) => svc.revokeVerification({
        ...pick(ctx.body, ["kind", "itemId", "reason"]),
        actorId: actor(ctx), isOps: ops(ctx),
        institutionId: await institutionId(ctx),
      })) },
    { method: "GET", path: "/api/v1/portfolio/admin/reports", permission: MODERATE,
      handler: wrap(200, (ctx) => ({
        reports: svc.listReports({
          actorId: actor(ctx), isOps: ops(ctx), status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "POST", path: "/api/v1/portfolio/reports/:id/resolve", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.resolveReport({
        reportId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        ...pick(ctx.body, ["outcome", "note"]),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/suspend", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.suspendPortfolio({
        portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/portfolio/portfolios/:id/restore", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.restorePortfolio({
        portfolioId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx),
      })) },
  ];
}
