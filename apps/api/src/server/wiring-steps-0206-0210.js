/**
 * Steps 206-210 — institution onboarding shared wiring
 * (coordinator merge). Spec paths translate to /api/v1 under
 * /institutions: POST onboarding, GET onboarding/mine,
 * GET onboarding/:id, PUT onboarding/:id/steps/:step,
 * POST onboarding/:id/complete|admin/accept|transfer|
 * transfer/accept|subdomain/change-request|verify-eiin,
 * POST onboarding/:id/ops/approve-publication|
 * ops/approve-subdomain-change, GET public/:subdomain.
 * Routes register under the existing institution module name.
 *
 * Gates (no new RBAC code, gate necessary not sufficient): the
 * wizard itself is "authenticated" — the owner/pending-admin
 * relation is account-bound inside the module (another account's
 * draft is NOT_FOUND) and an applicant has no tenant yet, so no
 * tenant.* code can gate it. Ops approval gates on
 * platform.tenant.review (platform_ops + super admin; auditor
 * refused at the gate) and the module re-checks isOps plus
 * self-approval. The public read is "public": an unpublished or
 * unknown subdomain is the same 404, existence is not leaked.
 * Body role/owner/status/verified/isPublic never reach the
 * service (the module handler picks its fields itself).
 *
 * Ports: structurePort defaults to the module's real
 * InstitutionService adapter (all 10 types, counted structure;
 * one throwaway instance per draft — it does NOT create a tenant
 * or write the live institution records, that provisioning is
 * still unbound). subdomainPort is bound by wiring.js to the real
 * tenant slug availability + reserved-names checker, so a claimed
 * name cannot collide with an existing tenant slug or a reserved
 * word; the claim itself still lives only in this module's store
 * (no tenant/DNS provisioning is claimed). verificationPort
 * (EIIN) is host-injected only (onboardingDeps): without a real
 * provider verify-eiin answers honest 503
 * VERIFICATION_UNAVAILABLE and EIIN stays an unverified claim.
 */
import { HttpError } from "./errors.js";
import {
  InstitutionOnboardingService, createOnboardingRoutes,
} from "../modules/institution/onboarding/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export const ONBOARDING_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/institutions/onboarding": "authenticated",
  "GET /api/v1/institutions/onboarding/mine": "authenticated",
  "GET /api/v1/institutions/onboarding/:id": "authenticated",
  "PUT /api/v1/institutions/onboarding/:id/steps/:step":
    "authenticated",
  "POST /api/v1/institutions/onboarding/:id/complete":
    "authenticated",
  "POST /api/v1/institutions/onboarding/:id/admin/accept":
    "authenticated",
  "POST /api/v1/institutions/onboarding/:id/transfer":
    "authenticated",
  "POST /api/v1/institutions/onboarding/:id/transfer/accept":
    "authenticated",
  "POST /api/v1/institutions/onboarding/:id/subdomain/change-request":
    "authenticated",
  "POST /api/v1/institutions/onboarding/:id/verify-eiin":
    "authenticated",
  "POST /api/v1/institutions/onboarding/:id/ops/approve-publication":
    "platform.tenant.review",
  "POST /api/v1/institutions/onboarding/:id/ops/approve-subdomain-change":
    "platform.tenant.review",
  "GET /api/v1/institutions/public/:subdomain": "public",
});

export function createOnboardingWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = new InstitutionOnboardingService(opts);
  }
  const handle = createOnboardingRoutes(service);
  const portsBound = Object.freeze({
    structure: true, // module default: real InstitutionService
    subdomain: Boolean(deps.subdomainPort?.checkAvailable),
    verification: Boolean(deps.verificationPort?.verifyEiin),
  });
  const actorFor = async (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    return typeof deps.resolveActor === "function"
      ? deps.resolveActor(ctx)
      : { accountId: ctx.accountId, isOps: false };
  };
  const delegate = async (ctx, method, path, { body } = {}) => {
    const res = await handle({ method, path,
      actor: await actorFor(ctx), body: body ?? {},
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn" } });
    if (res.status >= 400) throw migrationHttpError(res);
    return { status: res.status, body: { ...res.body, portsBound } };
  };
  const pick = (body, keys) => Object.fromEntries(
    keys.filter((k) => body?.[k] !== undefined)
      .map((k) => [k, body[k]]));
  const id = (ctx) => encodeURIComponent(ctx.params?.id ?? "");
  const base = "/api/institutions/onboarding";
  const route = (method, path, handler) => ({
    method, path,
    permission: ONBOARDING_ROUTE_PERMISSIONS[`${method} ${path}`],
    handler,
  });
  const action = (suffix, keys) => (ctx) =>
    delegate(ctx, "POST", `${base}/${id(ctx)}/${suffix}`,
      { body: pick(ctx.body, keys) });
  const routes = [
    route("POST", "/api/v1/institutions/onboarding", (ctx) =>
      delegate(ctx, "POST", base, { body: pick(ctx.body,
        ["idempotencyKey", "profile"]) })),
    route("GET", "/api/v1/institutions/onboarding/mine", (ctx) =>
      delegate(ctx, "GET", `${base}/mine`)),
    route("GET", "/api/v1/institutions/onboarding/:id", (ctx) =>
      delegate(ctx, "GET", `${base}/${id(ctx)}`)),
    route("PUT", "/api/v1/institutions/onboarding/:id/steps/:step",
      (ctx) => delegate(ctx, "PUT",
        `${base}/${id(ctx)}/steps/` +
          encodeURIComponent(ctx.params?.step ?? ""),
        { body: pick(ctx.body, ["data", "expectedVersion"]) })),
    route("POST", "/api/v1/institutions/onboarding/:id/complete",
      action("complete", ["expectedVersion"])),
    route("POST",
      "/api/v1/institutions/onboarding/:id/admin/accept",
      action("admin/accept", [])),
    route("POST", "/api/v1/institutions/onboarding/:id/transfer",
      action("transfer", ["toAccountId", "reason"])),
    route("POST",
      "/api/v1/institutions/onboarding/:id/transfer/accept",
      action("transfer/accept", [])),
    route("POST",
      "/api/v1/institutions/onboarding/:id/subdomain/change-request",
      action("subdomain/change-request",
        ["newSubdomain", "reason"])),
    route("POST", "/api/v1/institutions/onboarding/:id/verify-eiin",
      action("verify-eiin", [])),
    route("POST",
      "/api/v1/institutions/onboarding/:id/ops/approve-publication",
      action("ops/approve-publication", ["reason"])),
    route("POST",
      "/api/v1/institutions/onboarding/:id/ops/approve-subdomain-change",
      action("ops/approve-subdomain-change", ["reason"])),
    { method: "GET", path: "/api/v1/institutions/public/:subdomain",
      permission: ONBOARDING_ROUTE_PERMISSIONS[
        "GET /api/v1/institutions/public/:subdomain"],
      handler: async (ctx) => {
        // Public: no actor is minted; the module answers only for
        // a published institution, everything else is one 404.
        const res = await handle({ method: "GET",
          path: "/api/institutions/public/" +
            encodeURIComponent(ctx.params?.subdomain ?? ""),
          actor: null, body: {},
          query: { locale: ctx.query?.locale === "en" ? "en" : "bn" } });
        if (res.status >= 400) throw migrationHttpError(res);
        return { status: res.status,
          body: { ...res.body, portsBound } };
      } },
  ];
  return { routes, service, portsBound };
}
