/**
 * Steps 106-110 — invoice (চালান) shared-wiring follow-up.
 *
 * The invoice module passed QA/Security at module level
 * (docs/qa/steps-0106-0110-qa.md,
 * docs/security/steps-0106-0110-security.md; design
 * docs/architecture/steps-0106-0110-invoice-design.md).
 * This module is the wiring as a drop-in route table plus host
 * helpers; it does not edit money-wiring.js / wiring.js / app.js
 * itself — the coordinator mounts it (exact instructions below).
 *
 * ⚠️ MOUNT COLLISION — COORDINATOR DECISION REQUIRED, NOT MADE HERE:
 * The design's four paths are /api/v1/billing/invoices,
 * /api/v1/billing/invoices/:id, .../:id/pay and .../:id/pdf.
 * The first two ALREADY EXIST live in money-wiring.js
 * (BILLING_ROUTE_PERMISSIONS: GET list + GET :id, tenant.billing.read)
 * backed by the existing billing module's invoices. Security doc:
 * two invoice systems must never run live side by side. So the
 * coordinator must choose ONE before mounting: (a) replace the
 * existing billing invoice reads with these routes after the
 * integration/migration decision, or (b) keep the existing system
 * and do not mount these. Mounting both, or mounting these under a
 * second prefix as a parallel live system, is explicitly not
 * approved by this file. The pay/pdf paths do not collide, but
 * they must not go live alone against a different invoice store
 * than the list/detail reads.
 *
 * COORDINATOR INSTRUCTIONS (mandatory, in order):
 *  1. Resolve the collision above first (integration/migration
 *     decision with the existing billing module).
 *  2. Construct ONE instance and share it everywhere:
 *       const invoices106 = createInvoiceWiring({
 *         priceBook,       // { resolve({tenantId, ref}) ->
 *                          //   {unitAmountMinor, currency, description} }
 *         taxEngine,       // { rateBps({tenantId, ref, currency}) -> bps }
 *         ledger,          // { post({tenantId, invoiceId, kind,
 *                          //   currency, entries, idempotencyKey}) }
 *         paymentGateway,  // { createCheckout({tenantId, invoiceId,
 *                          //   number, amountMinor, currency,
 *                          //   idempotencyKey}) -> {checkoutRef, redirectUrl} }
 *         membershipRole,  // (tenantId, accountId) -> role|null,
 *                          // REQUIRED, same re-read infra-wiring does
 *         isPlatformAdmin, // (ctx) -> boolean, membership-derived only
 *       });
 *     Routes and host helpers MUST use this same instance/service.
 *  3. Mount `invoices106.routes` and add the four method+path ->
 *     permission entries exactly as exported in
 *     INVOICE_ROUTE_PERMISSIONS (existing tenant.billing.* codes).
 *  4. PDF BYTES: the pdf handler returns { status, headers,
 *     bodyBytes } with real PDF bytes. app.js currently always
 *     sendJson()s handler results and has no binary path, so the
 *     coordinator must add bodyBytes handling there before the pdf
 *     route goes live — do not base64-wrap it into JSON instead.
 *  5. Host helpers are server-side only, never route-exposed:
 *     createDraftFromSubscriptionEvent / issueInvoice /
 *     voidInvoice / createCreditNote are called by subscription /
 *     platform host code; recordVerifiedPayment ONLY from the
 *     webhook path after host signature verification, passing
 *     signatureVerified: true explicitly (it is never defaulted).
 *     pay() only opens a checkout — status stays `issued`; `paid`
 *     comes only from that verified event.
 *  6. Remaining coordinator work, not claimed here: OpenAPI,
 *     PROGRESS-BANGLA.md, migration billing/invoices/migrations in
 *     sequence + live PostgreSQL proof, real port bindings.
 *
 * Actor identity is the verified session only (ctx.accountId +
 * ctx.tenantId), with the tenant role re-read per request via
 * deps.membershipRole: "owner" -> tenant_owner (read + pay),
 * "accountant" -> accountant (read only), anything else -> member
 * (nothing; the module answers 403). Platform power comes only
 * from deps.isPlatformAdmin(ctx) === true (oversight, never pay).
 * Body/query fields naming an actor, tenant, role or amount owner
 * are never forwarded; pay forwards only amountMinor (checked
 * against the server total by the module) and the idempotency key.
 * Cross-tenant lookups answer the same 404 as missing.
 *
 * Honest limits: any absent port fails closed with 503
 * (DEPENDENCY_UNAVAILABLE / GATEWAY_UNAVAILABLE) and no state
 * change — never a fake invoice, checkout or paid. Default store
 * is the module's in-memory reference store (not persistent,
 * single process). Customers 0, revenue 0, pilot 0.
 */
import { HttpError } from "./errors.js";
import {
  InvoiceService, createInvoiceRoutes,
} from "../modules/billing/invoices/index.js";

/** Every invoice route and its gate; the coordinator mounts
 *  exactly these, so route-table drift is visible in one place.
 *  Codes reuse the existing billing permission family. */
export const INVOICE_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/billing/invoices": "tenant.billing.read",
  "GET /api/v1/billing/invoices/:id": "tenant.billing.read",
  "POST /api/v1/billing/invoices/:id/pay": "tenant.billing.write",
  "GET /api/v1/billing/invoices/:id/pdf": "tenant.billing.read",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "চালান পাওয়া যায়নি",
  409: "চালানের বর্তমান অবস্থায় এই কাজ করা যাবে না",
  422: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "PDF তৈরি ব্যর্থ; চালান অপরিবর্তিত, আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে; কিছু বদলায়নি",
};

/** Translate an invoice module error (code + status + bn/en) into
 *  the server HttpError. Details are allowlisted to field/status/
 *  dependency/op/reason: refs and internals never leave. */
export function invoiceWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = err.statusCode ?? err.status ?? 400;
    const details = {};
    if (err.details && typeof err.details === "object") {
      for (const k of ["field", "status", "dependency", "op", "reason"])
        if (typeof err.details[k] === "string") details[k] = err.details[k];
    }
    return new HttpError(status, err.code,
      String(err.message ?? err.code),
      err.messageBn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

/** Defensive strip for response bodies: the module's view is
 *  already clean, but gateway/checkout refs, ledger ids and
 *  idempotency data must not ride out even if a view grows them. */
const STRIP_KEYS = new Set(["gatewayRef", "checkoutRef", "ledgerId",
  "ledgerEntryId", "idempotencyKey", "probe", "probes"]);
export function sanitizeInvoiceBody(value) {
  if (Array.isArray(value)) return value.map(sanitizeInvoiceBody);
  if (!value || typeof value !== "object" || value instanceof Uint8Array)
    return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (STRIP_KEYS.has(k)) continue;
    out[k] = sanitizeInvoiceBody(v);
  }
  return out;
}

const PORT_METHODS = {
  priceBook: "resolve", taxEngine: "rateBps",
  ledger: "post", paymentGateway: "createCheckout",
};

/**
 * Build the steps 106-110 invoice wiring.
 * deps: { service?, priceBook?, taxEngine?, ledger?,
 *         paymentGateway?, pdfRenderer?, membershipRole (required),
 *         isPlatformAdmin?, now?, idGen?, ...serviceOptions }
 * An injected service wins; otherwise one is constructed with the
 * ports (absent port = honest 503, see header). A present-but-
 * malformed port/service, or a missing membershipRole, throws
 * TypeError at construction: a half-configured host fails at
 * boot, never silently degrades. Returns { routes, service,
 * portsConfigured, createDraftFromSubscriptionEvent, issueInvoice,
 * voidInvoice, createCreditNote, recordVerifiedPayment }.
 */
export function createInvoiceWiring(deps = {}) {
  if (typeof deps.membershipRole !== "function")
    throw new TypeError(
      "createInvoiceWiring needs deps.membershipRole (tenant binding fails closed)");
  if (deps.isPlatformAdmin !== undefined &&
      typeof deps.isPlatformAdmin !== "function")
    throw new TypeError("createInvoiceWiring isPlatformAdmin must be a function");
  for (const [port, method] of Object.entries(PORT_METHODS)) {
    const v = deps[port];
    if (v !== undefined && v !== null && typeof v[method] !== "function")
      throw new TypeError(
        `createInvoiceWiring ${port} must expose ${method}()`);
  }
  if (deps.pdfRenderer !== undefined && deps.pdfRenderer !== null &&
      typeof deps.pdfRenderer !== "function")
    throw new TypeError("createInvoiceWiring pdfRenderer must be a function");

  let service = deps.service ?? null;
  if (service) {
    for (const method of ["createDraft", "issue", "voidInvoice",
      "createCreditNote", "pay", "recordVerifiedPayment",
      "getInvoice", "listInvoices", "getPdf"]) {
      if (typeof service[method] !== "function")
        throw new TypeError(
          `createInvoiceWiring needs an invoice service (missing ${method})`);
    }
  } else {
    const { membershipRole: _m, isPlatformAdmin: _p, service: _s,
      ...serviceOptions } = deps;
    service = new InvoiceService(serviceOptions);
  }
  const handle = createInvoiceRoutes(service);

  const actorFor = async (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    if (typeof deps.isPlatformAdmin === "function" &&
        deps.isPlatformAdmin(ctx) === true)
      return { tenantId: ctx.tenantId ?? "platform",
        accountId: ctx.accountId, role: "platform_admin" };
    if (!ctx.tenantId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    const role = await deps.membershipRole(ctx.tenantId, ctx.accountId);
    if (!role)
      throw new HttpError(403, "PERMISSION_DENIED",
        "this module requires membership of the bound tenant",
        "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
        { reason: "not_tenant_member" });
    return { tenantId: ctx.tenantId, accountId: ctx.accountId,
      role: role === "owner" ? "tenant_owner"
        : role === "accountant" ? "accountant" : "member" };
  };

  // Delegate to the module route factory with the session actor;
  // its { status, body } / { status, headers, bodyBytes } / error
  // envelope becomes the same shape or a thrown HttpError.
  const delegate = async (ctx, method, suffix, { body = {}, query = {} } = {}) => {
    const actor = await actorFor(ctx);
    const res = await handle({
      method,
      path: `/billing/invoices${suffix}`,
      actor,
      body, // allowlisted by the caller; actor/tenant/role never forwarded
      query,
      headers: { "idempotency-key": ctx.headers?.["idempotency-key"] },
    });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const err = new Error(e.message?.en ?? e.code ?? "invoice error");
      err.code = e.code ?? "INTERNAL";
      err.statusCode = res.status;
      err.messageBn = e.message?.bn;
      err.details = e.details;
      throw invoiceWiringHttpError(err);
    }
    if (res.bodyBytes)
      return { status: res.status, headers: res.headers, bodyBytes: res.bodyBytes };
    return { status: res.status, body: sanitizeInvoiceBody(res.body) };
  };

  const route = (method, path, fn) => {
    const permission = INVOICE_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission)
      throw new TypeError(
        `wiring-steps-0106-0110: no gate declared for ${method} ${path}`);
    return { method, path, permission, handler: fn };
  };
  const localeOf = (ctx) => {
    const locale = ctx.query?.locale ?? "bn";
    if (!["bn", "en"].includes(locale))
      throw new HttpError(400, "INVALID_QUERY",
        "locale must be bn or en", BN_BY_STATUS[400]);
    return locale;
  };
  const idOf = (ctx) => `/${encodeURIComponent(ctx.params.id)}`;

  const routes = [
    route("GET", "/api/v1/billing/invoices", (ctx) => delegate(ctx, "GET", "", {
      query: { status: ctx.query?.status, limit: ctx.query?.limit,
        cursor: ctx.query?.cursor, locale: localeOf(ctx) },
    })),
    route("GET", "/api/v1/billing/invoices/:id", (ctx) =>
      delegate(ctx, "GET", idOf(ctx), { query: { locale: localeOf(ctx) } })),
    route("POST", "/api/v1/billing/invoices/:id/pay", (ctx) =>
      // Checkout only: the module keeps status `issued`; paid needs
      // the host-verified payment event (recordVerifiedPayment).
      delegate(ctx, "POST", `${idOf(ctx)}/pay`, {
        body: { amountMinor: ctx.body?.amountMinor,
          idempotencyKey: ctx.body?.idempotencyKey },
      })),
    route("GET", "/api/v1/billing/invoices/:id/pdf", (ctx) =>
      delegate(ctx, "GET", `${idOf(ctx)}/pdf`)),
  ];

  // Host helpers: internal system actor, server-side only. Results
  // are sanitized like every other body here; module errors become
  // HttpError (absent port = honest 503, nothing changed).
  const systemActor = (tenantId) => ({
    tenantId: tenantId ?? "platform", accountId: "system", role: "system",
  });
  const hostCall = async (fn) => {
    try { return sanitizeInvoiceBody(await fn()); }
    catch (err) { throw invoiceWiringHttpError(err); }
  };

  return {
    routes,
    service,
    get portsConfigured() {
      return {
        priceBook: Boolean(service.priceBook?.resolve),
        taxEngine: Boolean(service.taxEngine?.rateBps),
        ledger: Boolean(service.ledger?.post),
        paymentGateway: Boolean(service.paymentGateway?.createCheckout),
      };
    },
    /** Subscription host: draft from a subscription event (dedupe
     *  inside the module). Lines are ref+quantity only. */
    createDraftFromSubscriptionEvent: (input = {}) =>
      hostCall(() => service.createDraft(systemActor(input.tenantId), input)),
    issueInvoice: (invoiceId, opts = {}) =>
      hostCall(() => service.issue(systemActor(opts.tenantId), invoiceId, opts)),
    voidInvoice: (invoiceId, opts = {}) =>
      hostCall(() => service.voidInvoice(systemActor(opts.tenantId), invoiceId, opts)),
    createCreditNote: (invoiceId, opts = {}) =>
      hostCall(() => service.createCreditNote(systemActor(opts.tenantId), invoiceId, opts)),
    /** Webhook host ONLY, after signature verification: pass
     *  signatureVerified: true explicitly; never defaulted here,
     *  so an unverified event is refused by the module. */
    recordVerifiedPayment: (input = {}) =>
      hostCall(() => service.recordVerifiedPayment(systemActor(input.tenantId), input)),
  };
}
