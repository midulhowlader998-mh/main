// Route factory (step 573) -- NOT wired into the shared server here;
// the coordinator mounts it. Tenant, actor and role come from the host
// session only; body copies are rejected by the service. Chunk
// endpoints: POST /developer/submissions, POST /developer/submissions/:id/package,
// POST /developer/submissions/:id/submit, GET /developer/submissions,
// POST /developer/submissions/:id/withdraw.
import { errorMessages } from "./errors.js";
import { submissionScreen, submissionErrorScreen } from "./screen.js";

export const SUBMISSION_ROUTES = Object.freeze([
  "POST /developer/submissions",
  "GET /developer/submissions",
  "GET /developer/submissions/screen",
  "GET /developer/submissions/:id",
  "POST /developer/submissions/:id/update",
  "POST /developer/submissions/:id/package",
  "POST /developer/submissions/:id/assets",
  "POST /developer/submissions/:id/submit",
  "POST /developer/submissions/:id/withdraw",
  "POST /developer/submissions/:id/clear-hold",
  "GET /developer/submissions/:id/checks",
  "GET /reviewer/submissions",
  "POST /admin/submissions/writes",
  "GET /admin/submissions/audit",
  "GET /admin/submissions/stats",
]);
export function createSubmissionRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null, role: c.role ?? null,
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    try {
      if (method === "POST" && clean === "/developer/submissions")
        return { status: 201, body: service.createDraft(a, body) };
      if (method === "GET" && clean === "/developer/submissions")
        return { status: 200, body: service.listMine(a) };
      if (method === "GET" && clean === "/developer/submissions/screen") {
        const result = service.listMine(a);
        return { status: 200, body: { screen: submissionScreen(result, locale), total: result.total } };
      }
      if (method === "GET" && clean === "/reviewer/submissions")
        return { status: 200, body: service.listForReview(a) };
      const checks = clean.match(/^\/developer\/submissions\/([^/]+)\/checks$/);
      if (method === "GET" && checks)
        return { status: 200, body: service.checksOf(a, decodeURIComponent(checks[1])) };
      const action = clean.match(/^\/developer\/submissions\/([^/]+)\/(update|package|assets|submit|withdraw|clear-hold)$/);
      if (method === "POST" && action) {
        const id = decodeURIComponent(action[1]);
        switch (action[2]) {
          case "update": return { status: 200, body: service.updateDraft(a, id, body) };
          case "package": return { status: 200, body: await service.attachPackage(a, id, body) };
          case "assets": return { status: 201, body: await service.attachAsset(a, id, body) };
          case "submit": {
            const result = service.submit(a, id, body);
            return result.state === "check_failed"
              ? { status: 422, body: { ...result, error: { ...result.error, messages: errorMessages("CHECK_FAILED") } } }
              : { status: 200, body: result };
          }
          case "withdraw": return { status: 200, body: service.withdraw(a, id, body) };
          case "clear-hold": return { status: 200, body: service.clearHold(a, id, body) };
        }
      }
      const one = clean.match(/^\/developer\/submissions\/([^/]+)$/);
      if (method === "GET" && one)
        return { status: 200, body: service.getSubmission(a, decodeURIComponent(one[1])) };
      if (method === "POST" && clean === "/admin/submissions/writes")
        return { status: 200, body: service.setModuleWrites(a, body) };
      if (method === "GET" && clean === "/admin/submissions/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/admin/submissions/stats")
        return { status: 200, body: service.stats(a) };
      const known = /^\/(developer\/submissions|reviewer\/submissions|admin\/submissions)/.test(clean);
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: submissionErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: submissionErrorScreen(code, locale) } };
    }
  };
}
