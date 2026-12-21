/**
 * Steps 76-80 — mail honest-state shared-wiring follow-up.
 *
 * The mail module passed QA/Security at module level
 * (docs/qa/steps-0076-0080-qa.md,
 * docs/security/steps-0076-0080-security.md; design
 * docs/architecture/steps-0076-0080-mail-honest-state-design.md).
 * What remained was the shared wiring: the mail-owned route table
 * (modules/notifications/mail-routes.js — status / outbox / detail /
 * requeue-no-provider / recover-stuck) was never mounted, and the
 * Security report is explicit that its verdict only holds live if
 * the mount binds session/tenant and can() to the real RBAC. This
 * module is that binding, as a drop-in route table; it does not edit
 * wiring.js / comms-wiring.js itself.
 *
 * COORDINATOR MOUNT (exact place): in apps/api/src/server/wiring.js,
 * right after the Wave 19 mail block that follows
 * registerCommsModules (the `serverMail?.configured` setProvider /
 * requeueNoProvider block, ~line 1615 — comms.notifications, rbac,
 * tenant and serverMail are all in scope there, and the provider is
 * already attached so status/requeue tell the truth):
 *
 *   import { createMailHonestStateWiring }
 *     from "./wiring-steps-0076-0080.js";
 *   ...
 *   const mailHonest = createMailHonestStateWiring({
 *     notifications: comms.notifications, rbac, tenant, serverMail,
 *   });
 *   app.registry.registerModule(
 *     { name: "mail", routes: mailHonest.routes });
 *
 * No existing /api/v1/mail/* route exists, so nothing is replaced
 * and no duplicate method+path can occur. OpenAPI entries for the
 * five paths are the coordinator's remaining follow-up (design doc);
 * until mounted + OpenAPI, nothing here claims to be live, and with
 * no real provider account no real mail delivery is claimed either.
 *
 * Binding rules enforced here (the module table alone cannot):
 *  - Identity and tenant come only from the verified session ctx
 *    (ctx.accountId / ctx.tenantId, set by app.js from auth).
 *    Body/query actor/tenant/status fields are never read here;
 *    ?tenantId stays a platform-scope filter inside mail-routes and
 *    is ignored in tenant scope.
 *  - can() is the real RBAC: deps.rbac.can(accountId, code,
 *    { tenantId }) (or an injected deps.can with the same shape).
 *    platform.system.configure is checked at platform scope
 *    (tenantId: null); tenant.content.moderate is checked against
 *    the session-bound tenant only — never a query/body tenant.
 *    With no permission source injected, every check is false
 *    (default deny): the table mounts but answers 401/403 rather
 *    than faking a pass. The coordinator must pass rbac.
 *  - Tenant scope additionally requires current membership of the
 *    bound tenant when a checker is available (deps.tenant
 *    .membershipRole(tenantId, accountId), as comms-wiring's
 *    requireTenantMember uses, or deps.requireTenantMember(ctx)).
 *    A stale/revoked binding is stripped before the handler runs,
 *    so the answer is the same 403 as any non-admin — no oracle.
 *  - Route permissions: the module table labels every route
 *    platform.system.configure, which the framework gate would use
 *    to block tenant admins before the handler's own scope check.
 *    The three read routes are therefore re-labelled
 *    "authenticated" here and the handler re-derives platform vs
 *    tenant scope per request (member -> 403, other tenant -> 404);
 *    the two action routes keep platform.system.configure at the
 *    gate AND in the handler. Nothing widens: requeue/recover stay
 *    platform-only.
 *  - Provider honesty is wired from the real server mail bundle
 *    (mail-wiring.js): describeProvider exposes only
 *    { state, provider } from serverMail.describe() (never from
 *    address, host, counts or any secret), and providerProof is
 *    non-null only on real evidence already recorded by the bundle
 *    (provenAt with provenBy "send" -> provider_acceptance,
 *    "verify" -> smtp_verify) and only while no later send failure
 *    has invalidated it. Configured alone stays
 *    configured_unverified; no provider stays not_configured and
 *    requeue answers 503 with mail left in no_provider — never a
 *    "sent" claim. Explicit deps.describeProvider /
 *    deps.providerProof override the bundle-derived ones.
 *  - Responses stay the module's redacted read model: masked
 *    recipient (a***@domain), masked providerMessageId, no
 *    subject/body/vars (OTP/reset links), no raw lastError.
 */
import { HttpError } from "./errors.js";
import { createMailRoutes } from "../modules/notifications/mail-routes.js";

export const MAIL_PLATFORM_PERMISSION = "platform.system.configure";
export const MAIL_TENANT_PERMISSION = "tenant.content.moderate";
const AUTH = "authenticated";
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "মেইল সরবরাহকারী যুক্ত নেই; মেইল পাঠানো হয়নি",
};

/** Translate a mail-route error (status/code/messageBn) to HttpError. */
export function mailWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code
      && Number.isInteger(err.status)) {
    return new HttpError(err.status, err.code,
      String(err.message ?? err.code),
      err.messageBn ?? BN_BY_STATUS[err.status] ?? BN_BY_STATUS[400],
      err.details);
  }
  return err;
}

/**
 * Redacted describe for presentProviderState: only state + provider
 * name may cross into a response (Security probe 11). Anything else
 * a describe() carries (from address, host, proof counters) is cut.
 */
export function redactedMailDescribe(describe) {
  if (!describe || typeof describe !== "object") return null;
  return {
    state: typeof describe.state === "string" ? describe.state : null,
    provider: typeof describe.provider === "string"
      ? describe.provider : null,
  };
}

/**
 * Real-evidence proof from the server mail bundle's describe(), or
 * null. A later send failure than the proof invalidates it (the
 * bundle's readiness flips to send_failed the same way), so a stale
 * acceptance never keeps claiming "proven".
 */
export function mailProofFromDescribe(describe) {
  if (!describe?.provenAt) return null;
  if (describe.lastFailureAt && describe.lastFailureAt > describe.provenAt)
    return null;
  const evidence = describe.provenBy === "send"
    ? "provider_acceptance"
    : describe.provenBy === "verify" ? "smtp_verify" : null;
  return evidence ? { at: describe.provenAt, evidence } : null;
}

/**
 * Build the steps 76-80 mail wiring over the EXISTING notifications
 * service instance (deps.notifications or deps.service — the same
 * instance comms-wiring registered and mail-wiring attached the
 * provider to; a second instance would report an empty outbox).
 * deps: { notifications|service, rbac?, can?, tenant?,
 *         requireTenantMember?, serverMail?, describeProvider?,
 *         providerProof?, clock? }
 * Returns { routes, canFor } — routes is the drop-in table; canFor
 * exposes the same bound permission derivation for coordinator use.
 */
export function createMailHonestStateWiring(deps = {}) {
  const service = deps.notifications ?? deps.service;
  if (!service || typeof service !== "object"
      || !service.store?.deliveries || !service.store?.notifications
      || typeof service.requeueNoProvider !== "function")
    throw new TypeError(
      "createMailHonestStateWiring needs the existing notifications " +
      "service (store.deliveries/notifications + requeueNoProvider)");

  // Real RBAC, default deny. Platform code at platform scope, tenant
  // code only against the session-bound tenant.
  const rawCan = (accountId, code, tenantId) => {
    if (!accountId) return false;
    if (typeof deps.can === "function")
      return deps.can(accountId, code, { tenantId }) === true;
    if (deps.rbac && typeof deps.rbac.can === "function")
      return deps.rbac.can(accountId, code, { tenantId }) === true;
    return false; // no permission source: fail closed, never fake
  };
  const canFor = (ctx) => (accountId, code) => {
    if (!ctx?.accountId || accountId !== ctx.accountId) return false;
    if (code === MAIL_PLATFORM_PERMISSION)
      return rawCan(accountId, code, null);
    if (code === MAIL_TENANT_PERMISSION)
      return Boolean(ctx.tenantId)
        && rawCan(accountId, code, ctx.tenantId);
    return false; // this table asks for nothing else; deny the rest
  };

  const describeProvider = typeof deps.describeProvider === "function"
    ? () => redactedMailDescribe(deps.describeProvider())
    : deps.serverMail && typeof deps.serverMail.describe === "function"
      ? () => redactedMailDescribe(deps.serverMail.describe())
      : null;
  const providerProof = typeof deps.providerProof === "function"
    ? deps.providerProof
    : deps.serverMail && typeof deps.serverMail.describe === "function"
      ? () => mailProofFromDescribe(deps.serverMail.describe())
      : null;

  // Current-membership re-check for tenant scope (stale binding ->
  // stripped, handler answers plain 403). Platform scope needs none.
  const membershipOk = async (ctx) => {
    if (typeof deps.requireTenantMember === "function") {
      try { await deps.requireTenantMember(ctx); return true; }
      catch { return false; }
    }
    if (deps.tenant && typeof deps.tenant.membershipRole === "function")
      return Boolean(await deps.tenant.membershipRole(
        ctx.tenantId, ctx.accountId));
    return true; // no checker injected: session binding stands
  };

  const boundCtx = async (ctx) => {
    if (!ctx?.accountId || !ctx.tenantId) return ctx;
    if (rawCan(ctx.accountId, MAIL_PLATFORM_PERMISSION, null)) return ctx;
    return (await membershipOk(ctx)) ? ctx : { ...ctx, tenantId: null };
  };

  // Per-request table: can() must close over THIS request's bound
  // tenant (mail-routes calls can(accountId, code) with no tenant),
  // so a shared table could not tell two tenants apart.
  const routesFor = (ctx) => createMailRoutes(service, {
    can: canFor(ctx),
    describeProvider,
    providerProof,
    ...(typeof deps.clock === "function" ? { clock: deps.clock } : {}),
  });

  const template = routesFor({ accountId: null, tenantId: null });
  const routes = template.map(({ method, path }) => ({
    method,
    path,
    // Reads: authenticated at the gate, scope re-derived in the
    // handler (tenant admin must reach it; member still gets 403).
    // Actions: platform-only at the gate and in the handler.
    permission: method === "GET" ? AUTH : MAIL_PLATFORM_PERMISSION,
    handler: async (ctx) => {
      try {
        const bound = await boundCtx(ctx);
        const route = routesFor(bound).find(
          (r) => r.method === method && r.path === path);
        return await route.handler(bound);
      } catch (err) {
        throw mailWiringHttpError(err);
      }
    },
  }));

  return { routes, canFor };
}
