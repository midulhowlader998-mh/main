// Billing-plan API surface (step 103). Pure handler: actor comes from the
// host session argument, never the body. Shared wiring/OpenAPI are the
// Coordinator's; these paths are not claimed as live until wired.
//   GET   /api/billing/plans
//   GET   /api/billing/subscription
//   POST  /api/admin/billing/plans
//   PATCH /api/admin/billing/plans/{id}
//   POST  /api/billing/subscription/change
export function createBillingPlanRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {} } = {}) {
    try {
      if (!actor?.accountId || !actor?.role)
        return { status: 401, body: { error: { code: "UNAUTHENTICATED",
          message: { bn: "সাইন ইন প্রয়োজন", en: "sign in required" } } } };
      const cleanPath = String(path ?? "").split("?")[0];
      const locale = query.locale === "en" ? "en" : "bn";
      void locale; // payloads carry both languages; screens pick
      if (method === "GET" && cleanPath === "/api/billing/plans")
        return { status: 200, body: service.listPlans(actor) };
      if (method === "GET" && cleanPath === "/api/billing/subscription")
        return { status: 200, body: service.getSubscription(actor) };
      if (method === "POST" && cleanPath === "/api/admin/billing/plans")
        return { status: 201, body: service.createPlan(actor, body ?? {}) };
      const m = /^\/api\/admin\/billing\/plans\/([^/]+)$/.exec(cleanPath);
      if (method === "PATCH" && m)
        return { status: 200, body: service.updatePlan(actor, decodeURIComponent(m[1]), body ?? {}) };
      if (method === "POST" && cleanPath === "/api/billing/subscription/change") {
        // body actor/tenant/amount/limits/usage fields are ignored by design:
        // only these four fields are read, price comes from the server.
        const { planId, currency, interval, idempotencyKey } = body ?? {};
        const r = service.requestChange(actor, { planId, currency, interval, idempotencyKey });
        return { status: r.deduplicated ? 200 : 202, body: r };
      }
      const known = ["/api/billing/plans", "/api/billing/subscription",
        "/api/admin/billing/plans", "/api/billing/subscription/change"].includes(cleanPath) || m;
      return { status: known ? 405 : 404, body: { error: {
        code: known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND",
        message: { bn: known ? "এই পদ্ধতি চলবে না" : "পাওয়া যায়নি",
          en: known ? "method not allowed" : "not found" } } } };
    } catch (e) {
      return { status: e.statusCode ?? 500, body: { error: {
        code: e.code ?? "INTERNAL",
        message: { bn: e.messageBn ?? "ভেতরের ত্রুটি", en: e.messageEn ?? "internal error" },
        ...(e.details ? { details: e.details } : {}) } } };
    }
  };
}
