// Membership API surface (step 533). Pure handler: actor comes from the
// host session argument, never the body. Shared wiring/OpenAPI are the
// Coordinator's; these paths are not claimed as live until wired.
//   GET   /api/memberships/plans
//   POST  /api/admin/memberships/plans        PATCH /api/admin/memberships/plans/{id}
//   POST  /api/memberships/join               (pending until verified payment)
//   POST  /api/memberships/confirm-payment    POST /api/memberships/renew
//   POST  /api/memberships/cancel             POST /api/memberships/resume
//   POST  /api/memberships/change-plan
//   POST  /api/memberships/refund/request     POST /api/memberships/refund/confirm
//   POST  /api/memberships/renewal-failure    (billing/platform only)
//   POST  /api/memberships/suspend            POST /api/memberships/reinstate
//   POST  /api/memberships/seats/assign       POST /api/memberships/seats/revoke
//   GET   /api/memberships/me/entitlements    GET  /api/memberships/{id}
//   GET   /api/memberships                    GET  /api/memberships/audit
export function createMembershipRoutes(service) {
  return async function handle({ method, path, actor, body = {} } = {}) {
    try {
      if (!actor?.accountId || !actor?.role)
        return { status: 401, body: { error: { code: "UNAUTHENTICATED",
          message: { bn: "সাইন ইন প্রয়োজন", en: "sign in required" } } } };
      const cleanPath = String(path ?? "").split("?")[0];
      const b = body ?? {};
      const post = {
        "/api/admin/memberships/plans": () => [201, service.createPlan(actor, b)],
        "/api/memberships/join": () => [202, service.join(actor, b)],
        "/api/memberships/confirm-payment": async () => [200, await service.confirmPayment(actor, b)],
        "/api/memberships/renew": async () => [200, await service.renew(actor, b)],
        "/api/memberships/cancel": () => [200, service.cancel(actor, b)],
        "/api/memberships/resume": () => [200, service.resume(actor, b)],
        "/api/memberships/change-plan": () => [202, service.changePlan(actor, b)],
        "/api/memberships/refund/request": () => [202, service.requestRefund(actor, b)],
        "/api/memberships/refund/confirm": async () => [200, await service.confirmRefund(actor, b)],
        "/api/memberships/renewal-failure": () => [200, service.recordRenewalFailure(actor, b)],
        "/api/memberships/suspend": () => [200, service.suspend(actor, b)],
        "/api/memberships/reinstate": () => [200, service.reinstate(actor, b)],
        "/api/memberships/seats/assign": () => [200, service.assignSeat(actor, b)],
        "/api/memberships/seats/revoke": () => [200, service.revokeSeat(actor, b)],
      };
      if (method === "GET" && cleanPath === "/api/memberships/plans")
        return { status: 200, body: service.listPlans(actor) };
      if (method === "GET" && cleanPath === "/api/memberships/me/entitlements")
        return { status: 200, body: service.getMyEntitlements(actor) };
      if (method === "GET" && cleanPath === "/api/memberships/audit")
        return { status: 200, body: service.listAudit(actor) };
      if (method === "GET" && cleanPath === "/api/memberships")
        return { status: 200, body: service.listTenantMemberships(actor) };
      if (method === "POST" && post[cleanPath]) {
        const [status, result] = await post[cleanPath]();
        return { status: result?.deduplicated ? 200 : status, body: result };
      }
      const adminPlan = /^\/api\/admin\/memberships\/plans\/([^/]+)$/.exec(cleanPath);
      if (method === "PATCH" && adminPlan)
        return { status: 200,
          body: service.updatePlan(actor, decodeURIComponent(adminPlan[1]), b) };
      const one = /^\/api\/memberships\/([^/]+)$/.exec(cleanPath);
      if (method === "GET" && one)
        return { status: 200, body: service.getMembership(actor, decodeURIComponent(one[1])) };
      const known = cleanPath.startsWith("/api/memberships")
        || cleanPath.startsWith("/api/admin/memberships");
      return { status: known ? 405 : 404, body: { error: {
        code: known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND",
        message: { bn: known ? "এই পদ্ধতি চলবে না" : "পাওয়া যায়নি",
          en: known ? "method not allowed" : "not found" } } } };
    } catch (e) {
      return { status: e.statusCode ?? 500, body: { error: {
        code: e.code ?? "INTERNAL",
        message: { bn: e.messageBn ?? "ভেতরের ত্রুটি", en: e.messageEn ?? "internal error" },
        ...(e.detail ? { detail: e.detail } : {}) } } };
    }
  };
}
