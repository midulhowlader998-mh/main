/**
 * Steps 111-115 — payment adapter shared-wiring follow-up.
 *
 * The adapter module passed QA/Security at module level
 * (docs/qa/steps-0111-0115-qa.md,
 * docs/security/steps-0111-0115-security.md; design
 * docs/architecture/steps-0111-0115-payment-adapter-design.md).
 * What remained was the shared wiring. This module is that wiring,
 * as a drop-in route table; it does not edit wiring.js /
 * money-wiring.js itself — the coordinator mounts it there (exact
 * instructions below).
 *
 * COORDINATOR INSTRUCTIONS (mandatory, in order):
 *  1. Construct ONE instance and share it everywhere:
 *       const paymentAdapter111 = createPaymentAdapterWiring({
 *         invoicePort,   // REQUIRED, real invoice module:
 *                        // { getPayableInvoice({tenantId, invoiceId})
 *                        //     -> {id, tenantId, payerId, amountMinor,
 *                        //         currency, status} | null,
 *                        //   markPaid({tenantId, invoiceId, attemptId,
 *                        //     amountMinor, currency, idempotencyKey}) }
 *         ledgerPort,    // { postDoubleEntry({...}) } — without it a
 *                        // verified payment honestly stays
 *                        // settlement_pending, never verified_paid
 *         returnUrlOrigins: ["https://<real app origin>"],
 *         membershipRole, // (tenantId, accountId) -> role|null, the
 *                        // same re-read infra-wiring does; owner maps
 *                        // to tenant_owner, buyer stays buyer,
 *                        // platform_admin stays platform_admin, every
 *                        // other role (staff, ...) is passed through
 *                        // and the module answers 403
 *         // providers: [...]  // OPTIONAL, host-only registration
 *       });
 *     Routes and any host port MUST use this same instance/service,
 *     or an attempt created through one store is unknown (404) to
 *     another. `paymentAdapter111.service` is the underlying
 *     PaymentAdapterService if a host port needs it.
 *  2. Mount `paymentAdapter111.routes` beside the existing payments
 *     routes (money-wiring.js payments mount) and add the three
 *     method+path -> permission entries to that wiring's permission
 *     table exactly as exported in PAYMENT_ADAPTER_ROUTE_PERMISSIONS.
 *     Paths extend /api/v1/payments and collide with none of the
 *     existing payments patterns (providers/summary/webhooks, the
 *     collection, /:id, /:id/reconcile, /:id/refunds): checkout and
 *     verify are POST-only siblings, attempts/:id is two segments.
 *     Do not rename paths; the module contract is
 *     /api/payments/{checkout,verify,attempts/{id}} and this layer
 *     is the /api/v1 translation of it.
 *  3. MERCHANT: register a real licensed provider host-side only,
 *     via deps.providers or paymentAdapter111.registerProvider({
 *     id, currencies, adapter }) where adapter.createCheckout /
 *     adapter.fetchStatus close over the merchant secret from the
 *     secret store. Registration is never routed; secret-shaped
 *     fields (secret/apiKey/password/token/...) in the registration
 *     object are rejected by the module. With NO provider registered
 *     (the current honest state: merchant accounts 0) checkout
 *     answers 503 PROVIDER_NOT_CONFIGURED and creates NO attempt —
 *     never inject a fake/demo adapter as a production default, and
 *     never wire a personal mobile-banking account as a gateway.
 *     Without a licence there is no money capture, by design.
 *  4. Amount/currency truth is the invoice: checkout accepts only
 *     invoiceId (+ providerId, idempotencyKey, returnUrl). Any
 *     client-sent amount/currency/actor/tenant/payer/role field is
 *     allowlist-dropped here and never reaches the module; card or
 *     secret fields are rejected outright (400), not dropped.
 *  5. Remaining coordinator work, not claimed here: OpenAPI entries,
 *     PROGRESS-BANGLA.md, migration adapter/migrations/0001 in
 *     sequence + live PostgreSQL proof, binding invoicePort /
 *     ledgerPort to the real invoice/ledger modules, the real
 *     merchant adapter + secret-store keys, webhook verification
 *     (steps 116-120), live-HTTP proof.
 *
 * Routes (all under /api/v1/payments):
 *  - POST /api/v1/payments/checkout       tenant.payment.write
 *  - POST /api/v1/payments/verify         tenant.payment.write
 *  - GET  /api/v1/payments/attempts/:id   tenant.payment.read
 * The table delegates to the module's own adapter/routes.js factory,
 * so checkout/verify/attempt semantics stay the module's; this layer
 * only binds the session actor, the permission table, the body
 * allowlist and HttpError translation.
 *
 * Actor identity is the verified session only (ctx.accountId +
 * ctx.tenantId) plus the coordinator's membership re-read for the
 * role. Body/query fields naming an actor, tenant, payer, role or
 * amount are never read. Cross-tenant / other-payer invoices and
 * attempts answer the same 404 as missing ones (the module enforces
 * it; this layer must not pre-check existence in a way that leaks).
 * platform_admin may only read an attempt; checkout/verify are
 * payer roles (tenant_owner/buyer) only, staff gets 403.
 *
 * Honest limits: default store is the module's in-memory reference
 * store (not persistent, single process). No merchant is configured
 * by this file. Customers 0, revenue 0, pilot 0.
 */
import { HttpError } from "./errors.js";
import {
  PaymentAdapterService, createPaymentAdapterRoutes, errorMessages,
  findForbiddenField,
} from "../modules/payments/adapter/index.js";

/** Every adapter route and its gate; the coordinator mounts exactly
 *  these, so route-table drift is visible in one place. */
export const PAYMENT_ADAPTER_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/payments/checkout": "tenant.payment.write",
  "POST /api/v1/payments/verify": "tenant.payment.write",
  "GET /api/v1/payments/attempts/:id": "tenant.payment.read",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  422: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "সরবরাহকারীর উত্তর পাওয়া যায়নি; আবার চেষ্টা করুন",
  503: "পরিশোধ সরবরাহকারী এখনো চালু হয়নি",
};

/* Card data must never reach this server (payment happens on the
 * licensed provider's page) and secrets must never ride a request
 * body: both are rejected, never silently dropped. The scan
 * recurses through arrays as well as nested objects
 * (items: [{ cardNumber }] is refused, not allowlist-dropped) and
 * matches field names by token boundary, so companyName is not
 * mistaken for a PAN while cardNumber/pan/cvv still are
 * (adapter/forbidden-fields.js). */
function rejectForbiddenFields(body) {
  const found = findForbiddenField(body);
  if (!found) return;
  if (found.kind === "card")
    throw new HttpError(400, "CARD_DATA_FORBIDDEN",
      errorMessages("CARD_DATA_FORBIDDEN").en,
      errorMessages("CARD_DATA_FORBIDDEN").bn, { field: found.field });
  throw new HttpError(400, "SECRET_DATA_FORBIDDEN",
    "secret fields must never be sent here",
    "গোপন তথ্য এখানে পাঠানো যাবে না", { field: found.field });
}

/** Defensive strip for response bodies: the module's attempt view is
 *  already clean, but secret/card/raw-provider fields must not ride
 *  out even if a future view grows them. */
const STRIP_KEY = /secret|api_?key|password|private_?key|token|credential|card|cvv|cvc|raw/i;
export function sanitizePaymentAdapterBody(value) {
  if (Array.isArray(value)) return value.map(sanitizePaymentAdapterBody);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (STRIP_KEY.test(k)) continue;
    out[k] = sanitizePaymentAdapterBody(v);
  }
  return out;
}

/** Translate an adapter module error (code + statusCode) into the
 *  server HttpError. Details are allowlisted: provider/attempt ids,
 *  status and field names only — never amounts, secrets or raw
 *  provider payloads. */
const DETAIL_KEYS = ["providerId", "attemptId", "status", "field"];
export function paymentAdapterWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = err.statusCode ?? err.status ?? 400;
    const details = {};
    if (err.details && typeof err.details === "object") {
      for (const k of DETAIL_KEYS)
        if (typeof err.details[k] === "string") details[k] = err.details[k];
    }
    const messages = errorMessages(err.code);
    return new HttpError(status, err.code,
      String(err.message ?? messages.en),
      err.messageBn ?? messages.bn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      Object.keys(details).length ? details : undefined);
  }
  return err;
}

/* Membership role -> module role. Only the payer roles and the
 * read-only platform admin are recognised; anything else (staff,
 * manager, viewer, unknown) passes through unchanged so the module
 * answers its own 403 — this layer never upgrades a role. */
function moduleRole(role) {
  if (role === "owner") return "tenant_owner";
  return typeof role === "string" && role ? role : undefined;
}

/**
 * Build the steps 111-115 payment-adapter wiring.
 * deps: { service?, invoicePort, ledgerPort?, returnUrlOrigins?,
 *         providers?, membershipRole?, roleFor?, now?, idGen?,
 *         ...serviceOptions }
 * An injected service wins; otherwise one is constructed from
 * deps.invoicePort (required — a half-configured host fails at boot,
 * never silently degrades). deps.providers, when given, are
 * registered host-side at construction; absent providers mean the
 * honest config-gated 503, no attempt created. Returns { routes,
 * service, providerConfigured, registerProvider, counts }.
 */
export function createPaymentAdapterWiring(deps = {}) {
  let service = deps.service ?? null;
  if (service) {
    for (const method of ["checkout", "verify", "getAttempt",
      "registerProvider", "listProviders", "counts"]) {
      if (typeof service[method] !== "function")
        throw new TypeError(
          `createPaymentAdapterWiring needs a payment adapter service (missing ${method})`);
    }
  } else {
    if (typeof deps.invoicePort?.getPayableInvoice !== "function")
      throw new TypeError(
        "createPaymentAdapterWiring needs deps.invoicePort.getPayableInvoice (amount truth is the server-side invoice)");
    const { membershipRole, roleFor, providers, service: _s,
      ...serviceOptions } = deps;
    service = new PaymentAdapterService(serviceOptions);
  }
  if (deps.providers !== undefined) {
    if (!Array.isArray(deps.providers))
      throw new TypeError("createPaymentAdapterWiring providers must be an array");
    // Host-only registration; the module rejects secret-shaped
    // fields, so a merchant key can never be stored or echoed here.
    for (const provider of deps.providers) {
      try {
        service.registerProvider(provider);
      } catch (err) {
        throw paymentAdapterWiringHttpError(err);
      }
    }
  }
  const handle = createPaymentAdapterRoutes(service);

  const requireSession = (ctx) => {
    if (!ctx?.accountId || !ctx?.tenantId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    return { accountId: ctx.accountId, tenantId: ctx.tenantId };
  };
  const actorFor = async (ctx) => {
    const { accountId, tenantId } = requireSession(ctx);
    let role;
    if (typeof deps.roleFor === "function") role = await deps.roleFor(ctx);
    else if (typeof deps.membershipRole === "function")
      role = await deps.membershipRole(tenantId, accountId);
    else role = ctx.tenantRole;
    return { tenantId, accountId, role: moduleRole(role) };
  };

  // Delegate to the module route factory with the session actor and
  // an allowlisted body; its { status, body } / error envelope
  // becomes { status, body } or a thrown HttpError, matching every
  // other server wiring. Client amount/currency/actor fields are
  // dropped by the allowlist — the invoice is the amount truth.
  const delegate = async (ctx, method, path, body) => {
    rejectForbiddenFields(ctx.body);
    const actor = await actorFor(ctx);
    const locale = ctx.query?.locale === "en" ? "en" : "bn";
    const res = await handle({ method, path, actor, body, query: { locale } });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const err = new Error(e.messages?.en ?? e.code ?? "payment adapter error");
      err.code = e.code ?? "INTERNAL";
      err.statusCode = res.status;
      err.messageBn = e.messages?.bn;
      err.details = e.details;
      throw paymentAdapterWiringHttpError(err);
    }
    return { status: res.status, body: sanitizePaymentAdapterBody(res.body) };
  };

  const route = (method, path, fn) => {
    const permission = PAYMENT_ADAPTER_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission)
      throw new TypeError(
        `wiring-steps-0111-0115: no gate declared for ${method} ${path}`);
    return { method, path, permission, handler: fn };
  };

  const routes = [
    route("POST", "/api/v1/payments/checkout", (ctx) => {
      const body = ctx.body ?? {};
      const headerKey = ctx.headers?.["idempotency-key"] ??
        ctx.headers?.["Idempotency-Key"];
      return delegate(ctx, "POST", "/api/payments/checkout", {
        invoiceId: body.invoiceId,
        providerId: body.providerId,
        idempotencyKey: typeof headerKey === "string"
          ? headerKey : body.idempotencyKey,
        returnUrl: body.returnUrl,
      });
    }),
    route("POST", "/api/v1/payments/verify", (ctx) =>
      delegate(ctx, "POST", "/api/payments/verify", {
        attemptId: ctx.body?.attemptId,
      })),
    route("GET", "/api/v1/payments/attempts/:id", (ctx) =>
      delegate(ctx, "GET",
        `/api/payments/attempts/${encodeURIComponent(ctx.params?.id ?? "")}`,
        {})),
  ];

  /** Host-only merchant registration (never routed). Secrets stay in
   *  the adapter closure / secret store; secret-shaped fields are
   *  rejected by the module and surfaced as HttpError here. */
  const registerProvider = (provider) => {
    try {
      return service.registerProvider(provider);
    } catch (err) {
      throw paymentAdapterWiringHttpError(err);
    }
  };

  return {
    routes,
    service,
    get providerConfigured() { return service.listProviders().length > 0; },
    registerProvider,
    counts: () => service.counts(),
  };
}
