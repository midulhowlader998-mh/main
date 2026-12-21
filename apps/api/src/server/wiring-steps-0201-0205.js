/**
 * Steps 201-205 — identity-verification shared wiring
 * (coordinator merge). Spec paths translate to /api/v1 under
 * /identity/verifications: POST (submit), GET queue, GET :id,
 * POST :id/claim|decisions|resubmit|provider-check,
 * POST :id/documents/:docId/access.
 *
 * Collision resolved here: the identity core already mounted
 * POST /api/v1/identity/verifications as a level/evidenceRef stub
 * (202, no documents, no decision, no reason). One live system:
 * wiring.js drops that stub route (dropReplacedVerificationRoutes)
 * and this handler owns the path. The core service method stays
 * for its own tests; no route reaches it.
 *
 * Gate is "authenticated" for every route because applicant and
 * reviewer sit in different RBAC scopes and no single catalog code
 * admits both; the module re-checks exactly: reviewer =
 * platform_admin (platform.system.configure, all tenants) or
 * tenant_admin (owner/admin membership of the session-bound
 * tenant, own tenant only). The identity_reviewer role is not
 * bound — no existing grant distinguishes identity reviewers, and
 * mapping education managers (tenant.admission.review) onto it
 * would widen their power. A session tenant context is required
 * (the case record is tenant-bound); without one the wiring
 * answers 403 TENANT_REQUIRED instead of inventing a tenant.
 * Body/query role/tenant/status/applicantId never reach the
 * service (the module handler picks its fields itself).
 *
 * Ports: accountPort is bound by wiring.js to the real identity
 * service (hasAccount = exists and not closed) and auditPort to
 * the real per-tenant audit chain (events carry the case tenant;
 * written before the mutation, failure stops it). kycPort and
 * filePort are host-injected only (verificationDeps): no KYC
 * provider exists, so provider-check answers honest 503
 * KYC_PROVIDER_NOT_CONFIGURED and approval stays human-only;
 * document access grants are issued but redeeming bytes needs a
 * real filePort (503 FILE_ACCESS_NOT_CONFIGURED until bound).
 */
import { HttpError } from "./errors.js";
import {
  createVerificationService, createVerificationRoutes,
} from "../modules/identity/verification/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export const VERIFICATION_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/identity/verifications": "authenticated",
  "GET /api/v1/identity/verifications/queue": "authenticated",
  "GET /api/v1/identity/verifications/:id": "authenticated",
  "POST /api/v1/identity/verifications/:id/claim": "authenticated",
  "POST /api/v1/identity/verifications/:id/decisions":
    "authenticated",
  "POST /api/v1/identity/verifications/:id/resubmit":
    "authenticated",
  "POST /api/v1/identity/verifications/:id/provider-check":
    "authenticated",
  "POST /api/v1/identity/verifications/:id/documents/:docId/access":
    "authenticated",
});

/** The identity core's stub submit route, retired onto 201-205. */
export function dropReplacedVerificationRoutes(routes) {
  return routes.filter((r) =>
    !(r.method === "POST" &&
      r.path === "/api/v1/identity/verifications"));
}

export function createVerificationWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = createVerificationService(opts);
  }
  const handle = createVerificationRoutes(service);
  const portsBound = Object.freeze({
    account: Boolean(deps.accountPort?.getAccountStatus),
    audit: Boolean(deps.auditPort?.record),
    kyc: Boolean(deps.kycPort?.check),
    file: Boolean(deps.filePort?.serve),
  });
  const actorFor = async (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          roles: [] };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using identity verification",
        "পরিচয় যাচাই ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    return actor;
  };
  const delegate = async (ctx, method, path, { body, query } = {}) => {
    const res = await handle({ method, path,
      actor: await actorFor(ctx), body: body ?? {},
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn",
        ...(query ?? {}) } });
    if (res.status >= 400) throw migrationHttpError(res);
    return { status: res.status, body: { ...res.body, portsBound } };
  };
  const pick = (body, keys) => Object.fromEntries(
    keys.filter((k) => body?.[k] !== undefined)
      .map((k) => [k, body[k]]));
  const id = (ctx) => encodeURIComponent(ctx.params?.id ?? "");
  const base = "/api/identity/verifications";
  const route = (method, path, handler) => ({
    method, path,
    permission: VERIFICATION_ROUTE_PERMISSIONS[`${method} ${path}`],
    handler,
  });
  const routes = [
    route("POST", "/api/v1/identity/verifications", (ctx) =>
      delegate(ctx, "POST", base, { body: pick(ctx.body,
        ["subjectType", "subjectId", "documents",
          "idempotencyKey"]) })),
    route("GET", "/api/v1/identity/verifications/queue", (ctx) =>
      delegate(ctx, "GET", `${base}/queue`,
        { query: pick(ctx.query, ["status", "limit"]) })),
    route("GET", "/api/v1/identity/verifications/:id", (ctx) =>
      delegate(ctx, "GET", `${base}/${id(ctx)}`)),
    route("POST", "/api/v1/identity/verifications/:id/claim",
      (ctx) => delegate(ctx, "POST", `${base}/${id(ctx)}/claim`,
        { body: pick(ctx.body, ["expectedVersion"]) })),
    route("POST", "/api/v1/identity/verifications/:id/decisions",
      (ctx) => delegate(ctx, "POST", `${base}/${id(ctx)}/decisions`,
        { body: pick(ctx.body, ["decision", "reasonCode",
            "reasonDetail", "expectedVersion"]) })),
    route("POST", "/api/v1/identity/verifications/:id/resubmit",
      (ctx) => delegate(ctx, "POST", `${base}/${id(ctx)}/resubmit`,
        { body: pick(ctx.body, ["documents", "expectedVersion"]) })),
    route("POST",
      "/api/v1/identity/verifications/:id/provider-check",
      (ctx) => delegate(ctx, "POST",
        `${base}/${id(ctx)}/provider-check`)),
    route("POST",
      "/api/v1/identity/verifications/:id/documents/:docId/access",
      (ctx) => delegate(ctx, "POST",
        `${base}/${id(ctx)}/documents/` +
          `${encodeURIComponent(ctx.params?.docId ?? "")}/access`)),
  ];
  return { routes, service, portsBound };
}
