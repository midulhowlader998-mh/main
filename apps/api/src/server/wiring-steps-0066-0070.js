/**
 * Steps 66-70 — audit ledger shared-wiring follow-up.
 *
 * The audit module passed QA/Security at module level
 * (docs/qa/steps-0066-0070-qa.md,
 * docs/security/steps-0066-0070-security.md; design
 * docs/architecture/steps-0066-0070-audit-ledger-design.md). What
 * remained was the shared wiring: infra-wiring.js already mounts
 * entries / entries/:seq / head / verify / export / legal-hold /
 * legal-hold/release / retention and (via killSwitchRoutes) GET+POST
 * kill-switch, but none of those calls passes viewer/actorRole, so
 * the service-level role check stays optional, and there is no
 * coverage route at all. This module is that wiring: it builds the
 * complete route set from the audit-owned table
 * (createAuditRoutes in modules/audit/routes.js), which always
 * binds viewer/tenant/role from the verified session and passes
 * actorRole on legal-hold/retention/kill-switch. It does not edit
 * infra-wiring.js itself.
 *
 * COORDINATOR — replace, do not append (the registry rejects
 * duplicate method+path atomically):
 *  1. import { createAuditLedgerWiring } from
 *     "./wiring-steps-0066-0070.js";
 *  2. Add the one new gate to INFRA_ROUTE_PERMISSIONS:
 *       "GET /api/v1/audit/coverage": "tenant.audit.read",
 *     (the other ten gates already match AUDIT_ROUTE_PERMISSIONS
 *     below exactly; mount() throws on drift, so a mismatch fails
 *     at boot, not silently).
 *  3. Replace the whole mount("audit", [ ... ]) block — including
 *     its ...killSwitchRoutes("/api/v1/audit", audit) line — with:
 *       mount("audit",
 *         createAuditLedgerWiring({ audit, rbac, tenant }).routes);
 *     `audit`, `rbac` and `tenant` are already in scope inside
 *     registerInfraModules. Passing rbac binds can() to the real
 *     permission service; passing tenant keeps infra-wiring's
 *     per-request tenant-membership re-check for tenant.* routes
 *     (the old route() wrapper did it; mount() alone does not).
 *  4. Add the coverage route to OpenAPI
 *     (openapi-overrides/audit.js).
 *
 * Behaviour changes vs the old block, all deliberate: viewer and
 * actorRole now reach the service on every call (defense in depth);
 * GET /api/v1/audit/coverage is new; entries/entry/coverage bodies
 * gain a bn/en `presentation`; entries default order becomes "desc"
 * (the audit-owned table's default; the old wiring defaulted to
 * "asc" — ?order=asc still works); kill-switch POST now forwards
 * actorRole "platform_ops" only when the caller really holds
 * platform.kill_switch.toggle, and the service validates the
 * reason. There is still deliberately NO append route: audit
 * evidence cannot be forged over HTTP.
 *
 * Known gate limit (unchanged from the old block, coordinator
 * decision if it should change): read/export routes keep their
 * tenant.* gates, and a tenant-scope permission is only granted
 * through a tenant assignment, so a platform auditor who is not a
 * tenant member cannot read/export a tenant ledger over HTTP even
 * though routes.js can derive a platform_auditor viewer. Loosening
 * that means changing the route gates, not just this wiring.
 *
 * Permission binding: deps.can(accountId, code, { tenantId }) or
 * deps.rbac.can(accountId, code, { tenantId }) — tenant.* codes are
 * checked in the session tenant, platform.* codes with
 * tenantId: null, matching the rest of the server wiring. With no
 * permission source injected, can() denies everything: viewer role
 * degrades to "member", admin actorRole to "member", and the
 * service rejects read/export/hold/retention/kill-switch rather
 * than faking a pass (default deny). A permission source that
 * throws also denies. Actor, tenant and role come only from the
 * verified session (ctx.accountId / ctx.tenantId) and this checker;
 * body/query fields naming a tenant, viewer or role are never read
 * (enforced inside createAuditRoutes).
 */
import { HttpError } from "./errors.js";
import { createAuditRoutes } from "../modules/audit/index.js";

/** Gate for every route this wiring returns; coordinator merges
 *  this into INFRA_ROUTE_PERMISSIONS (only coverage is new). */
export const AUDIT_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/audit/entries": "tenant.audit.read",
  "GET /api/v1/audit/entries/:seq": "tenant.audit.read",
  "GET /api/v1/audit/head": "tenant.audit.read",
  "GET /api/v1/audit/verify": "tenant.audit.read",
  "GET /api/v1/audit/coverage": "tenant.audit.read",
  "POST /api/v1/audit/export": "tenant.audit.export",
  "POST /api/v1/audit/legal-hold": "tenant.data.delete",
  "POST /api/v1/audit/legal-hold/release": "tenant.data.delete",
  "POST /api/v1/audit/retention": "tenant.data.delete",
  "GET /api/v1/audit/kill-switch": "platform.audit.read",
  "POST /api/v1/audit/kill-switch": "platform.kill_switch.toggle",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অল্প সময়ে অনেক চেষ্টা হয়েছে, পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate an audit route-table error (status/code/messageBn)
 *  into the server HttpError envelope shape. */
export function auditWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code &&
      Number.isInteger(err.status)) {
    const details = { ...(err.details ?? {}) };
    if (err.retryAfterMs !== undefined)
      details.retryAfterMs = err.retryAfterMs;
    return new HttpError(err.status, err.code,
      String(err.message ?? err.code),
      err.messageBn ?? BN_BY_STATUS[err.status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

/**
 * Build the steps 66-70 audit wiring over the EXISTING service
 * instance from infra-wiring (deps.audit or deps.service).
 * deps: { audit|service, rbac?, can?, tenant?, membershipRole? }
 * Returns { routes, can, permissions } — routes is the drop-in
 * table for mount("audit", ...); can is the bound permission
 * adapter (accountId, code, tenantId) the table was built with.
 */
export function createAuditLedgerWiring(deps = {}) {
  const service = deps.audit ?? deps.service;
  // Coordinator merge: an injected auditDeps.service is the same
  // instance the login-audit binding uses, and a broken/partial store
  // must not crash boot (login answers never depend on audit). Only a
  // missing service object is a wiring error; missing methods fail
  // honestly per audit request instead.
  if (!service || typeof service !== "object")
    throw new TypeError(
      "createAuditLedgerWiring needs the existing audit service");

  // Bind can() to the real permission source, default deny.
  // tenant.* is scoped to the session tenant; platform.* is not.
  const can = (accountId, code, tenantId) => {
    if (!accountId || typeof code !== "string") return false;
    const scopedTenantId = code.startsWith("tenant.")
      ? (tenantId ?? null) : null;
    try {
      if (typeof deps.can === "function")
        return deps.can(accountId, code,
          { tenantId: scopedTenantId }) === true;
      if (deps.rbac && typeof deps.rbac.can === "function")
        return deps.rbac.can(accountId, code,
          { tenantId: scopedTenantId }) === true;
    } catch {
      return false; // a broken permission source denies, never passes
    }
    return false; // no source injected: default deny
  };

  // Preserve infra-wiring's per-request membership re-check for
  // tenant.* routes (a stale custom-role grant without membership
  // gets nothing). Active only when the coordinator passes tenant
  // (already in scope) or an explicit membershipRole function;
  // unauthenticated/tenant-less calls fall through to the route
  // table's own 401.
  const membershipRole = typeof deps.membershipRole === "function"
    ? deps.membershipRole
    : (typeof deps.tenant?.membershipRole === "function"
      ? deps.tenant.membershipRole.bind(deps.tenant) : null);

  const routes = createAuditRoutes(service, { can }).map((route) => ({
    ...route,
    handler: async (ctx) => {
      try {
        if (membershipRole && route.permission.startsWith("tenant.") &&
            ctx?.accountId && ctx?.tenantId) {
          const tenantRole = await membershipRole(
            ctx.tenantId, ctx.accountId);
          if (!tenantRole)
            throw new HttpError(403, "PERMISSION_DENIED",
              "this module requires membership of the bound tenant",
              "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
              { permission: route.permission,
                reason: "not_tenant_member" });
        }
        return await route.handler(ctx);
      } catch (err) {
        throw auditWiringHttpError(err);
      }
    },
  }));

  return { routes, can, permissions: AUDIT_ROUTE_PERMISSIONS };
}
