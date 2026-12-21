// Verification-owned API surface (step 88). Pure handler: actor comes from
// the host session argument, never the body. Shared wiring/OpenAPI are the
// Coordinator's; this table is not claimed as live until wired.
export function createVerificationRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {} } = {}) {
    try {
      if (!actor?.tenantId || !actor?.accountId)
        return { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "sign in required" } } };
      const cleanPath = String(path ?? "").split("?")[0];
      const m = /^\/files\/([^/]+)\/verification(\/revalidate|\/download-gate)?$/.exec(cleanPath);
      if (!m) return { status: 404, body: { error: { code: "NOT_FOUND", message: "not found" } } };
      const fileId = decodeURIComponent(m[1]);
      const locale = query.locale === "en" ? "en" : "bn";
      const base = { tenantId: actor.tenantId, actorId: actor.accountId, fileId,
                     isAdmin: actor.role === "admin" || actor.role === "ops" };
      if (method === "GET" && !m[2])
        return { status: 200, body: { verification: service.getStatus({ ...base, locale }) } };
      if (method === "POST" && m[2] === "/revalidate") {
        // body actor/tenant fields are ignored on purpose.
        const r = service.revalidate(base);
        return { status: r.deduplicated ? 200 : 202, body: r };
      }
      if (method === "GET" && m[2] === "/download-gate") {
        // Gate only: no bytes, no storage key. Host streams after this passes
        // and must re-check on every redemption (state may have changed).
        // query.sha256 is client-supplied and therefore untrusted:
        // a mismatch refuses this call (403) but must never mutate
        // the verification record. Only a host-observed hash of the
        // stored bytes may declare the content changed.
        const gate = service.assertUsable({ ...base,
          currentSha256: query.sha256 ?? null, hostObservedHash: false });
        return { status: 200, body: gate };
      }
      return { status: 405, body: { error: { code: "METHOD_NOT_ALLOWED", message: "method not allowed" } } };
    } catch (e) {
      return { status: e.statusCode ?? 500,
               body: { error: { code: e.code ?? "INTERNAL", message: e.message,
                                ...(e.details ? { details: e.details } : {}) } } };
    }
  };
}
