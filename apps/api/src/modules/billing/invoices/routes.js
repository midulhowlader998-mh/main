// Invoice-owned API surface (step 108): exactly the four spec paths.
// Pure handler; actor comes from the host session argument, never the body.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live until wired.
import { errorBody } from "./errors.js";

export function createInvoiceRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {}, headers = {} } = {}) {
    try {
      if (!actor?.tenantId || !actor?.accountId || !actor?.role)
        return { status: 401, body: { error: { code: "UNAUTHENTICATED",
          message: { bn: "সাইন ইন প্রয়োজন।", en: "Sign in required." } } } };
      const clean = String(path ?? "").split("?")[0];
      const locale = query.locale === "en" ? "en" : "bn";
      if (method === "GET" && clean === "/billing/invoices")
        return { status: 200, body: service.listInvoices(actor,
          { status: query.status, limit: query.limit, cursor: query.cursor }) };
      const m = /^\/billing\/invoices\/([^/]+)(\/pay|\/pdf)?$/.exec(clean);
      if (!m) return { status: 404, body: { error: { code: "NOT_FOUND",
        message: { bn: "পাওয়া যায়নি।", en: "Not found." } } } };
      const id = decodeURIComponent(m[1]);
      if (method === "GET" && !m[2])
        return { status: 200, body: { invoice: service.getInvoice(actor, id, { locale }) } };
      if (method === "POST" && m[2] === "/pay") {
        // Body actor/tenant/role fields are ignored on purpose.
        const r = await service.pay(actor, id, {
          amountMinor: body?.amountMinor,
          idempotencyKey: headers["idempotency-key"] ?? body?.idempotencyKey });
        return { status: 200, body: r };
      }
      if (method === "GET" && m[2] === "/pdf") {
        const pdf = await service.getPdf(actor, id);
        return { status: 200, headers: { "content-type": pdf.contentType,
          "content-disposition": `attachment; filename="${pdf.filename}"` },
          bodyBytes: pdf.bytes };
      }
      return { status: 405, body: { error: { code: "METHOD_NOT_ALLOWED",
        message: { bn: "পদ্ধতি অনুমোদিত নয়।", en: "Method not allowed." } } } };
    } catch (e) {
      return { status: e.status ?? 500, body: errorBody(e) };
    }
  };
}
