/**
 * HTTP route table for the institution module (Wave 12 Dev2).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. ctx.accountId / ctx.tenantId /
 * ctx.tenantRole come only from the verified session + tenant
 * membership (the wiring layer overwrites tenantRole per request);
 * body fields naming a tenant/actor/role/isOps are never read —
 * handlers allowlist what they forward, and the actor is forced to
 * { accountId: ctx.accountId, tenantId: ctx.tenantId,
 * role: ctx.tenantRole }. Nobody can onboard or read another
 * tenant's institution by naming it, and ops read access is
 * deliberately NOT routed (host-only support path).
 *
 * Permissions (RBAC catalog): reads are tenant.institution.read
 * (every tenant role); onboarding and structure changes are
 * tenant.institution.manage (owner/admin, non-delegatable), which
 * matches the service's own owner/admin write rule — both layers
 * must pass. The audit log is manage-only. Kill-switch toggling is
 * not routed. The stored idempotencyKey/fingerprint never leave
 * the server.
 */
import { InstitutionError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, INVALID_TYPE: 400, ACTOR_REQUIRED: 400,
  REASON_REQUIRED: 400, UNKNOWN_FLAG: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  DUPLICATE: 409, ALREADY_ONBOARDED: 409, IDEMPOTENCY_CONFLICT: 409,
  INVALID_STATE: 422,
  MODULE_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "প্রতিষ্ঠান খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate an InstitutionError into the server error shape. */
export function institutionHttpError(err) {
  if (err instanceof InstitutionError) {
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

const ONBOARD_FIELDS = [
  "type", "name", "nameBn", "eiin", "locale", "academicYear",
  "selectedClassCodes", "selectedUnitCodes", "sectionNames",
  "sectionsPerClass", "subjectsMode", "customClasses", "terms",
];

/** The onboarding idempotency key/fingerprint are server internals. */
function publicInstitution(inst) {
  if (!inst || typeof inst !== "object") return inst;
  const { idempotencyKey: _key, fingerprint: _fp, ...rest } = inst;
  return rest;
}
const publicResult = (r) => ({ ...r, institution: publicInstitution(r.institution) });

export function createInstitutionRoutes(svc) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      const body = await fn(ctx);
      // A handler may answer { status, body } itself (duplicate
      // onboarding replay is 200, a fresh onboarding is 201).
      if (body && typeof body === "object" && Number.isInteger(body.status) && "body" in body) {
        return body;
      }
      return { status, body };
    } catch (err) {
      throw institutionHttpError(err);
    }
  };
  // Session-only actor. tenantRole is membership-derived by the
  // wiring layer; a missing role fails closed in the service
  // (reqActor rejects unknown roles), never defaults to admin.
  const actor = (ctx) => ({
    accountId: ctx.accountId, tenantId: ctx.tenantId, role: ctx.tenantRole,
  });
  const base = (ctx) => ({ tenantId: ctx.tenantId, actor: actor(ctx) });
  const idempotencyKey = (ctx) =>
    ctx.headers?.["idempotency-key"] ?? ctx.body?.idempotencyKey;

  return [
    // ---- onboarding (owner/admin) ----
    { method: "POST", path: "/api/v1/institution/onboarding/preview",
      permission: "tenant.institution.manage",
      handler: wrap(200, (ctx) => svc.previewOnboarding(pick(ctx.body, ONBOARD_FIELDS))) },
    { method: "POST", path: "/api/v1/institution/onboarding",
      permission: "tenant.institution.manage",
      handler: wrap(201, async (ctx) => {
        const result = await svc.onboard({
          ...base(ctx),
          ...pick(ctx.body, ONBOARD_FIELDS),
          idempotencyKey: idempotencyKey(ctx),
        });
        return { status: result.duplicate ? 200 : 201, body: publicResult(result) };
      }) },

    // ---- reads (every tenant role) ----
    { method: "GET", path: "/api/v1/institution", permission: "tenant.institution.read",
      handler: wrap(200, (ctx) => publicInstitution(svc.getInstitution(base(ctx)))) },
    { method: "GET", path: "/api/v1/institution/summary", permission: "tenant.institution.read",
      handler: wrap(200, (ctx) => {
        const s = svc.summary(base(ctx));
        return { institution: publicInstitution(s.institution), counts: s.counts };
      }) },
    { method: "GET", path: "/api/v1/institution/classes", permission: "tenant.institution.read",
      handler: wrap(200, (ctx) => ({ classes: svc.listClasses({
        ...base(ctx), includeArchived: ctx.query?.includeArchived === "true",
      }) })) },
    { method: "GET", path: "/api/v1/institution/classes/:id", permission: "tenant.institution.read",
      handler: wrap(200, (ctx) => svc.getClass({ ...base(ctx), classId: ctx.params.id })) },
    { method: "GET", path: "/api/v1/institution/subjects", permission: "tenant.institution.read",
      handler: wrap(200, (ctx) => ({ subjects: svc.listSubjects(base(ctx)) })) },
    { method: "GET", path: "/api/v1/institution/terms", permission: "tenant.institution.read",
      handler: wrap(200, (ctx) => ({ terms: svc.listTerms({
        ...base(ctx),
        academicYear: ctx.query?.academicYear === undefined
          ? undefined : Number(ctx.query.academicYear),
      }) })) },
    { method: "GET", path: "/api/v1/institution/audit", permission: "tenant.institution.manage",
      handler: wrap(200, (ctx) => ({ audit: svc.auditLog(base(ctx)) })) },

    // ---- structure mutations (owner/admin) ----
    { method: "POST", path: "/api/v1/institution/classes", permission: "tenant.institution.manage",
      handler: wrap(201, (ctx) => svc.addClass({
        ...base(ctx),
        ...pick(ctx.body, ["code", "nameEn", "nameBn", "ordinal", "stage", "sections", "subjects"]),
      })) },
    { method: "POST", path: "/api/v1/institution/classes/:id/sections",
      permission: "tenant.institution.manage",
      handler: wrap(201, (ctx) => svc.addSection({
        ...base(ctx), classId: ctx.params.id, ...pick(ctx.body, ["name"]),
      })) },
    { method: "POST", path: "/api/v1/institution/classes/:id/subjects",
      permission: "tenant.institution.manage",
      handler: wrap(201, (ctx) => svc.addSubjectToClass({
        ...base(ctx), classId: ctx.params.id,
        ...pick(ctx.body, ["sectionId", "code", "nameEn", "nameBn", "kind"]),
      })) },
    { method: "POST", path: "/api/v1/institution/classes/:id/archive",
      permission: "tenant.institution.manage",
      handler: wrap(200, (ctx) => svc.archiveClass({ ...base(ctx), classId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/institution/terms", permission: "tenant.institution.manage",
      handler: wrap(201, (ctx) => svc.addTerm({
        ...base(ctx),
        ...pick(ctx.body, ["code", "nameEn", "nameBn", "academicYear", "startsOn", "endsOn"]),
      })) },
  ];
}
