/**
 * HTTP route table for the fees module (Wave 12 Dev2).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. ctx.accountId / ctx.tenantId /
 * ctx.tenantRole / ctx.permissions come only from the verified
 * session + tenant membership + RBAC effective permissions (the
 * wiring layer overwrites tenantRole/permissions per request); body
 * fields naming a tenant/actor/role/isOps/status/paid are never
 * read — handlers allowlist what they forward (the service also
 * rejects status-like fields), and the actor is forced from the
 * session. payerAccountId in a body names the invoice's payer (a
 * target), never the caller.
 *
 * Actor role derivation (membership + grants, never the request):
 * owner/admin keep their role (plans, waivers, voids, reversals,
 * audit); a fees.collect holder or manager acts as "accountant"
 * (issue invoices, record/verify collections — four-eyes still
 * applies); member/viewer act as "payer" and the service scopes
 * them to their own invoices/collections/receipts. Fee plans are a
 * price catalog with no personal data, so any fees.read holder may
 * list them. Ops read access is not routed (host-only).
 * Discount request/approve (steps 251-255) routes opened by the
 * coordinator merge together with the write-through mutating list
 * + discounts collection, so an approved discount cannot vanish on
 * restart while looking final.
 *
 * Permissions (RBAC catalog): tenant.fees.read (viewer+),
 * tenant.fees.collect (manager+, delegatable accountant role),
 * tenant.fees.manage (owner/admin, non-delegatable). Idempotency
 * keys (header or body) pass to the service, which scopes them per
 * tenant+operation: a staff retry replays, never double-records.
 * Gateway collections settle only through the host-injected
 * paymentVerifier; with none configured the service answers
 * PROVIDER_NOT_CONFIGURED and creates nothing. Kill-switch is not
 * routed.
 */
import { FeesError } from "./errors.js";

const STATUS_BY_CODE = {
  INVALID_INPUT: 400, INVALID_FIELD: 400, INVALID_AMOUNT: 400,
  INVALID_CURRENCY: 400, ACTOR_REQUIRED: 400, REASON_REQUIRED: 400,
  UNKNOWN_FLAG: 400, AMOUNT_OVERFLOW: 400,
  FORBIDDEN: 403, FOUR_EYES_REQUIRED: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409, OVERPAYMENT: 409, PENDING_COLLECTIONS: 409,
  WAIVER_EXCEEDS_OUTSTANDING: 409,
  INVALID_STATE: 422, PLAN_INACTIVE: 422, NOT_SETTLED: 422,
  PROVIDER_NOT_CONFIGURED: 503, MODULE_DISABLED: 503, RATE_LIMITED: 429,
  DISCOUNT_EXCEEDS_OUTSTANDING: 409,
  PROVIDER_ERROR: 502,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেকবার চেষ্টা করা হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "পেমেন্ট যাচাই করা যায়নি; আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a FeesError into the server error shape. */
export function feesHttpError(err) {
  if (err instanceof FeesError) {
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

export function createFeesRoutes(svc) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw feesHttpError(err);
    }
  };
  const role = (ctx) => {
    if (ctx.tenantRole === "owner" || ctx.tenantRole === "admin") return ctx.tenantRole;
    if (ctx.tenantRole === "manager" ||
        (ctx.permissions ?? []).includes("tenant.fees.collect")) return "accountant";
    return "payer";
  };
  const actor = (ctx) => ({
    accountId: ctx.accountId, tenantId: ctx.tenantId, role: role(ctx),
    // Guardian link claim from the host session only (never the body):
    // a guardian reads only these children's fees.
    ...(Array.isArray(ctx.childAccountIds) ? { childAccountIds: ctx.childAccountIds } : {}),
  });
  const base = (ctx) => ({ tenantId: ctx.tenantId, actor: actor(ctx) });
  const idempotencyKey = (ctx) =>
    ctx.headers?.["idempotency-key"] ?? ctx.body?.idempotencyKey;

  return [
    // ---- fee plans ----
    { method: "POST", path: "/api/v1/fees/plans", permission: "tenant.fees.manage",
      handler: wrap(201, (ctx) => svc.createFeePlan({
        ...base(ctx), ...pick(ctx.body, ["name", "currency", "items"]),
        idempotencyKey: idempotencyKey(ctx),
      })) },
    { method: "GET", path: "/api/v1/fees/plans", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => ({ plans: svc.listFeePlans({
        tenantId: ctx.tenantId,
        // Catalog read: plans carry no personal data, so a payer may
        // list them (the service's read roles include viewer).
        actor: { accountId: ctx.accountId, tenantId: ctx.tenantId, role: "viewer" },
      }) })) },
    { method: "POST", path: "/api/v1/fees/plans/:id/deactivate", permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => svc.deactivateFeePlan({ ...base(ctx), planId: ctx.params.id })) },

    // ---- invoices (static generate before :id) ----
    { method: "POST", path: "/api/v1/fees/invoices/generate", permission: "tenant.fees.collect",
      handler: wrap(201, (ctx) => svc.generateInvoices({
        ...base(ctx),
        ...pick(ctx.body, ["feePlanId", "periodLabel", "dueDate", "payerAccountIds", "classId"]),
      })) },
    { method: "POST", path: "/api/v1/fees/invoices", permission: "tenant.fees.collect",
      handler: wrap(201, (ctx) => svc.createInvoice({
        ...base(ctx),
        ...pick(ctx.body, ["payerAccountId", "feePlanId", "items", "currency", "periodLabel", "dueDate", "classId"]),
        idempotencyKey: idempotencyKey(ctx),
      })) },
    { method: "GET", path: "/api/v1/fees/invoices", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => ({ invoices: svc.listInvoices({
        ...base(ctx),
        payerAccountId: ctx.query?.payerAccountId || null,
        effectiveStatus: ctx.query?.effectiveStatus || null,
      }) })) },
    { method: "GET", path: "/api/v1/fees/invoices/:id", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => svc.getInvoice({ ...base(ctx), invoiceId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/fees/invoices/:id/issue", permission: "tenant.fees.collect",
      handler: wrap(200, (ctx) => svc.issueInvoice({ ...base(ctx), invoiceId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/fees/invoices/:id/void", permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => svc.voidInvoice({
        ...base(ctx), invoiceId: ctx.params.id, ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/fees/invoices/:id/waiver", permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => svc.applyWaiver({
        ...base(ctx), invoiceId: ctx.params.id,
        ...pick(ctx.body, ["amountMinor", "reason"]),
        idempotencyKey: idempotencyKey(ctx),
      })) },
    { method: "POST", path: "/api/v1/fees/invoices/:id/late-fee", permission: "tenant.fees.collect",
      handler: wrap(200, (ctx) => svc.assessLateFee({
        ...base(ctx), invoiceId: ctx.params.id,
        ...pick(ctx.body, ["amountMinor", "reason"]),
        idempotencyKey: idempotencyKey(ctx),
      })) },

    // ---- collections ----
    { method: "POST", path: "/api/v1/fees/invoices/:id/collections",
      permission: "tenant.fees.collect",
      handler: wrap(201, (ctx) => svc.recordCollection({
        ...base(ctx), invoiceId: ctx.params.id,
        ...pick(ctx.body, ["method", "amountMinor", "reference"]),
        idempotencyKey: idempotencyKey(ctx),
      })) },
    { method: "GET", path: "/api/v1/fees/collections", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => ({ collections: svc.listCollections({
        ...base(ctx),
        invoiceId: ctx.query?.invoiceId || null,
        status: ctx.query?.status || null,
      }) })) },
    { method: "GET", path: "/api/v1/fees/collections/:id", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => svc.getCollection({ ...base(ctx), collectionId: ctx.params.id })) },
    { method: "GET", path: "/api/v1/fees/collections/:id/receipt", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => svc.getReceipt({ ...base(ctx), collectionId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/fees/collections/:id/verify", permission: "tenant.fees.collect",
      handler: wrap(200, (ctx) => svc.verifyCollection({ ...base(ctx), collectionId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/fees/collections/:id/verify-gateway",
      permission: "tenant.fees.collect",
      handler: wrap(200, (ctx) => svc.verifyGatewayCollection(
        { ...base(ctx), collectionId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/fees/collections/:id/reject", permission: "tenant.fees.collect",
      handler: wrap(200, (ctx) => svc.rejectCollection({
        ...base(ctx), collectionId: ctx.params.id, ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/fees/collections/:id/reverse", permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => svc.reverseCollection({
        ...base(ctx), collectionId: ctx.params.id,
        ...pick(ctx.body, ["reason", "proofRef"]),
      })) },

    // ---- guardian/self statement + receipt anti-forgery (read-only) ----
    { method: "GET", path: "/api/v1/fees/payers/:id/statement", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => svc.payerStatement({ ...base(ctx), payerAccountId: ctx.params.id })) },
    { method: "GET", path: "/api/v1/fees/receipts/:number/verify", permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => svc.verifyReceipt({ ...base(ctx), receiptNumber: ctx.params.number })) },

    // ---- discounts (steps 251-255): staff request, admin decides,
    // four-eyes in the service; pending discount reduces nothing ----
    { method: "POST", path: "/api/v1/fees/invoices/:id/discounts",
      permission: "tenant.fees.collect",
      handler: wrap(201, (ctx) => svc.requestDiscount({
        ...base(ctx), invoiceId: ctx.params.id,
        ...pick(ctx.body, ["kind", "amountMinor", "percent", "reason"]),
        idempotencyKey: idempotencyKey(ctx),
      })) },
    { method: "GET", path: "/api/v1/fees/discounts",
      permission: "tenant.fees.read",
      handler: wrap(200, (ctx) => ({ discounts: svc.listDiscounts({
        ...base(ctx),
        invoiceId: ctx.query?.invoiceId || null,
        status: ctx.query?.status || null,
      }) })) },
    { method: "POST", path: "/api/v1/fees/discounts/:id/approve",
      permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => svc.approveDiscount({
        ...base(ctx), discountId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/fees/discounts/:id/reject",
      permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => svc.rejectDiscount({
        ...base(ctx), discountId: ctx.params.id,
        ...pick(ctx.body, ["reason"]) })) },
    { method: "POST", path: "/api/v1/fees/discounts/:id/cancel",
      permission: "tenant.fees.collect",
      handler: wrap(200, (ctx) => svc.cancelDiscount({
        ...base(ctx), discountId: ctx.params.id })) },
    { method: "POST", path: "/api/v1/fees/discounts/:id/reverse",
      permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => svc.reverseDiscount({
        ...base(ctx), discountId: ctx.params.id,
        ...pick(ctx.body, ["reason"]) })) },

    // ---- reporting ----
    { method: "GET", path: "/api/v1/fees/summary", permission: "tenant.fees.collect",
      handler: wrap(200, (ctx) => svc.collectionSummary({
        ...base(ctx), currency: ctx.query?.currency || null,
      })) },
    { method: "GET", path: "/api/v1/fees/audit", permission: "tenant.fees.manage",
      handler: wrap(200, (ctx) => ({ audit: svc.auditLog(base(ctx)) })) },
  ];
}
