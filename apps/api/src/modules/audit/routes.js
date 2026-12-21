import { AuditError } from "./errors.js";
import { presentAuditPage, presentAuditEntry, presentCoverage } from "./presentation.js";

/**
 * Audit-owned HTTP route table (steps 66-70). NOT yet mounted by
 * shared wiring — the coordinator either mounts this table or ports
 * viewer/actorRole passing into the existing wiring (design doc).
 * Nothing here claims to be live.
 *
 * Tenant and actor come only from the verified session
 * (ctx.tenantId / ctx.accountId); body/query fields naming a tenant,
 * viewer or role are never read. Power is re-derived per request via
 * the injected can(accountId, code, tenantId), default deny, and is
 * passed to the service as viewer/actorRole so the service enforces
 * it again (defense in depth). There is deliberately NO append route:
 * audit evidence cannot be forged over HTTP.
 */
const STATUS_BY_CODE = {
  VALIDATION: 400, PII_ID: 400, SECRET_ID: 400, ACTOR_REQUIRED: 400,
  REASON_REQUIRED: 400, UNKNOWN_FLAG: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404, NO_LEGAL_HOLD: 404,
  IDEMPOTENCY_CONFLICT: 409, CHAIN_FORK: 409,
  LEGAL_HOLD: 409, LEGAL_HOLD_EXISTS: 409, TENANT_MISMATCH: 409,
  RATE_LIMITED: 429,
  MODULE_DISABLED: 503,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অল্প সময়ে অনেক চেষ্টা হয়েছে, পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

export function auditHttpError(err) {
  if (err instanceof AuditError) {
    const status = err.status ?? STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = err.messageBn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.retryAfterMs !== undefined) out.retryAfterMs = err.retryAfterMs;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const FILTERS = ["actorId", "actorType", "action", "actionPrefix",
  "resourceType", "resourceId", "outcome", "from", "to"];
const intOr = (value, fallback) => {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) {
    const err = new AuditError("VALIDATION", "expected an integer");
    throw err;
  }
  return n;
};

export function createAuditRoutes(service, { can = () => false } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try { return { status, body: await fn(ctx) }; }
    catch (err) { throw auditHttpError(err); }
  };
  const allowed = (ctx, code) =>
    Boolean(ctx.accountId) && can(ctx.accountId, code, ctx.tenantId) === true;
  const requireAuth = (ctx, { tenant = true } = {}) => {
    // Platform kill-switch routes need a login only: a platform
    // operator may hold no tenant context at all (coordinator merge
    // found ops locked out of the toggle). Tenant routes keep both.
    if (!ctx.accountId || (tenant && !ctx.tenantId)) {
      const err = new AuditError("FORBIDDEN", "login and tenant context required");
      err.status = 401;
      throw err;
    }
  };
  // Role derived from permissions, never from the request. Platform
  // auditor outranks tenant admin for cross-tenant reads; the service
  // still checks viewer.tenantId for tenant roles.
  const viewerOf = (ctx, { forExport = false } = {}) => {
    requireAuth(ctx);
    const role = forExport
      ? (allowed(ctx, "platform.audit.export") ? "platform_auditor"
        : allowed(ctx, "tenant.audit.export") ? "tenant_admin" : "member")
      : (allowed(ctx, "platform.audit.read") ? "platform_auditor"
        : allowed(ctx, "tenant.audit.read") ? "tenant_admin" : "member");
    return { accountId: ctx.accountId, role, tenantId: ctx.tenantId };
  };
  const adminRoleOf = (ctx, code) => {
    requireAuth(ctx);
    return allowed(ctx, code) ? "tenant_admin" : "member";
  };
  const localeOf = (ctx) => {
    const locale = ctx.query?.locale ?? "bn";
    if (!["bn", "en"].includes(locale))
      throw new AuditError("VALIDATION", "locale must be bn or en");
    return locale;
  };

  return [
    { method: "GET", path: "/api/v1/audit/entries",
      permission: "tenant.audit.read",
      handler: wrap(200, (ctx) => {
        const page = service.query(ctx.tenantId, {
          ...pick(ctx.query, FILTERS),
          limit: intOr(ctx.query?.limit, 100),
          cursor: ctx.query?.cursor ?? null,
          order: ctx.query?.order ?? "desc",
          viewer: viewerOf(ctx),
        });
        return { ...page,
          presentation: presentAuditPage(page, { locale: localeOf(ctx) }) };
      }) },
    { method: "GET", path: "/api/v1/audit/entries/:seq",
      permission: "tenant.audit.read",
      handler: wrap(200, (ctx) => {
        const entry = service.get(ctx.tenantId,
          intOr(ctx.params?.seq, null), { viewer: viewerOf(ctx) });
        if (!entry) throw new AuditError("NOT_FOUND", "audit entry not found");
        return { entry,
          presentation: presentAuditEntry(entry, { locale: localeOf(ctx) }) };
      }) },
    { method: "GET", path: "/api/v1/audit/head",
      permission: "tenant.audit.read",
      handler: wrap(200, (ctx) =>
        service.head(ctx.tenantId, { viewer: viewerOf(ctx) })) },
    { method: "GET", path: "/api/v1/audit/verify",
      permission: "tenant.audit.read",
      handler: wrap(200, (ctx) => {
        requireAuth(ctx);
        return service.verify(ctx.tenantId, {
          expectedHeadHash: ctx.query?.expectedHeadHash ?? null,
          expectedCount: intOr(ctx.query?.expectedCount, null),
          viewer: viewerOf(ctx),
        });
      }) },
    { method: "GET", path: "/api/v1/audit/coverage",
      permission: "tenant.audit.read",
      handler: wrap(200, (ctx) => {
        const coverage = service.mandatoryCoverage(ctx.tenantId,
          { viewer: viewerOf(ctx) });
        return { coverage,
          presentation: presentCoverage(coverage, { locale: localeOf(ctx) }) };
      }) },
    { method: "POST", path: "/api/v1/audit/export",
      permission: "tenant.audit.export",
      handler: wrap(200, (ctx) => {
        requireAuth(ctx);
        return service.export(ctx.tenantId, {
          ...pick(ctx.body, [...FILTERS, "format", "limit"]),
          viewer: viewerOf(ctx, { forExport: true }),
        });
      }) },
    { method: "POST", path: "/api/v1/audit/legal-hold",
      permission: "tenant.data.delete",
      handler: wrap(200, (ctx) => service.setLegalHold(ctx.tenantId, {
        by: ctx.accountId, reason: ctx.body?.reason,
        actorRole: adminRoleOf(ctx, "tenant.data.delete"),
      })) },
    { method: "POST", path: "/api/v1/audit/legal-hold/release",
      permission: "tenant.data.delete",
      handler: wrap(200, (ctx) => service.releaseLegalHold(ctx.tenantId, {
        by: ctx.accountId, reason: ctx.body?.reason,
        actorRole: adminRoleOf(ctx, "tenant.data.delete"),
      })) },
    { method: "POST", path: "/api/v1/audit/retention",
      permission: "tenant.data.delete",
      handler: wrap(200, (ctx) => service.applyRetention(ctx.tenantId, {
        by: ctx.accountId, reason: ctx.body?.reason,
        ...pick(ctx.body, ["retentionDays", "dryRun"]),
        actorRole: adminRoleOf(ctx, "tenant.data.delete"),
      })) },
    { method: "GET", path: "/api/v1/audit/kill-switch",
      permission: "platform.audit.read",
      handler: wrap(200, (ctx) => {
        requireAuth(ctx, { tenant: false });
        if (!allowed(ctx, "platform.audit.read"))
          throw new AuditError("FORBIDDEN", "platform audit read required");
        return service.killSwitch.snapshot();
      }) },
    { method: "POST", path: "/api/v1/audit/kill-switch",
      permission: "platform.kill_switch.toggle",
      handler: wrap(200, (ctx) => {
        requireAuth(ctx, { tenant: false });
        if (typeof ctx.body?.value !== "boolean")
          throw new AuditError("VALIDATION", "value must be a boolean");
        return service.killSwitch.set(ctx.body.flag, ctx.body.value, {
          by: ctx.accountId, reason: ctx.body.reason ?? null,
          actorRole: allowed(ctx, "platform.kill_switch.toggle")
            ? "platform_ops" : "member",
        });
      }) },
  ];
}
