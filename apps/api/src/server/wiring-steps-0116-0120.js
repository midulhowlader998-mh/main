/**
 * Steps 116-120 — webhook verification shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: POST /api/v1/webhooks/payments/:provider
 * (public:signature-verified, RAW body — app.js route.rawBody skips JSON
 * parsing so signature proof is over the exact bytes received; body limit
 * 256KiB matches the module cap), admin list/detail/reprocess under
 * /api/v1/admin/webhooks/events (platform.payment.read / .operate, actor
 * role platform_admin derived from the RBAC gate, never the body).
 * No provider/secret is registered by default (merchant accounts 0):
 * unknown provider answers the module's honest 404, nothing is applied.
 * attemptPort is bound by the coordinator to the SAME payment-adapter
 * attempt store (steps 111-115); ledger/invoice settlement ports stay
 * unbound until a real accounting ledger + mark-paid exist, so a verified
 * success parks settlement_pending (502), never fake-paid.
 */
import { HttpError } from "./errors.js";
import {
  WebhookService, createWebhookRoutes, errorMessages,
} from "../modules/payments/webhooks/index.js";

export const WEBHOOK_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/webhooks/payments/:provider": "public:signature-verified",
  "GET /api/v1/admin/webhooks/events": "platform.payment.read",
  "GET /api/v1/admin/webhooks/events/:id": "platform.payment.read",
  "POST /api/v1/admin/webhooks/events/:id/reprocess": "platform.payment.operate",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  413: "অনুরোধের দেহ অনুমোদিত সীমার চেয়ে বড়",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "মীমাংসা এখনো সম্পন্ন হয়নি; আবার চেষ্টা করুন",
  503: "সরবরাহকারী এখনো চালু হয়নি",
};

function toHttpError(res) {
  const e = res.body?.error ?? {};
  const code = e.code ?? "INTERNAL";
  const messages = e.messages ?? errorMessages(code);
  const details = {};
  if (res.body?.outcome) details.outcome = res.body.outcome;
  if (e.details && typeof e.details === "object") {
    for (const k of ["providerId", "field", "status"])
      if (typeof e.details[k] === "string") details[k] = e.details[k];
  }
  return new HttpError(res.status, code, messages.en ?? code,
    messages.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
    Object.keys(details).length ? details : undefined);
}

export function createWebhookWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    if (typeof deps.attemptPort?.findAttempt !== "function")
      throw new TypeError(
        "createWebhookWiring needs deps.attemptPort.findAttempt (same attempt store as steps 111-115)");
    const { service: _s, providers, isPlatformAdmin, ...opts } = deps;
    service = new WebhookService(opts);
  }
  if (deps.providers !== undefined) {
    if (!Array.isArray(deps.providers))
      throw new TypeError("createWebhookWiring providers must be an array");
    for (const p of deps.providers) service.registerProvider(p);
  }
  const handle = createWebhookRoutes(service);
  const adminActor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    const admin = typeof deps.isPlatformAdmin === "function"
      ? deps.isPlatformAdmin(ctx) === true : false;
    return { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
      role: admin ? "platform_admin" : "member" };
  };
  const delegate = async (ctx, method, path, extra = {}) => {
    const res = await handle({ method, path,
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn",
        providerId: ctx.query?.providerId, status: ctx.query?.status,
        limit: ctx.query?.limit, beforeSeq: ctx.query?.beforeSeq },
      ...extra });
    if (res.status >= 400) throw toHttpError(res);
    return { status: res.status, body: res.body };
  };
  const route = (method, path, fn, extra = {}) => {
    const permission = WEBHOOK_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission) throw new TypeError(`no gate for ${method} ${path}`);
    return { method, path, permission, handler: fn, ...extra };
  };
  const routes = [
    route("POST", "/api/v1/webhooks/payments/:provider", (ctx) =>
      delegate(ctx, "POST",
        `/api/webhooks/payments/${encodeURIComponent(ctx.params?.provider ?? "")}`,
        { rawBody: ctx.rawBody ?? "", headers: ctx.headers ?? {} }),
      { rawBody: true, bodyLimitBytes: 256 * 1024 }),
    route("GET", "/api/v1/admin/webhooks/events", (ctx) =>
      delegate(ctx, "GET", "/api/admin/webhooks/events",
        { actor: adminActor(ctx) })),
    route("GET", "/api/v1/admin/webhooks/events/:id", (ctx) =>
      delegate(ctx, "GET",
        `/api/admin/webhooks/events/${encodeURIComponent(ctx.params?.id ?? "")}`,
        { actor: adminActor(ctx) })),
    route("POST", "/api/v1/admin/webhooks/events/:id/reprocess", (ctx) =>
      delegate(ctx, "POST",
        `/api/admin/webhooks/events/${encodeURIComponent(ctx.params?.id ?? "")}/reprocess`,
        { actor: adminActor(ctx) })),
  ];
  return {
    routes, service,
    get providerConfigured() { return service.providers.size > 0; },
    registerProvider: (p) => service.registerProvider(p),
  };
}
