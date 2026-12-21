// Down-migration API surface (step 188), spec paths:
//   GET  /api/admin/migrations/status        (spec)
//   release-pipeline rollback step, as pure handlers:
//   POST /api/admin/migrations/rollback/gate
//   POST /api/admin/migrations/rollback/plans
//   POST /api/admin/migrations/rollback/plans/{id}/drill
//   POST /api/admin/migrations/rollback/plans/{id}/execute
//   GET  /api/admin/migrations/rollback/plans/{id}
// Actor comes from the host session argument, never the query/body.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live
// until wired (the migrations topic 181-185 owns the parent module).
import { errorMessages } from "./errors.js";
import {
  screenForError, screenForPlan, screenForRun, screenForStatus,
} from "./screen.js";

export const ROLLBACK_ROUTES = Object.freeze([
  "GET /api/admin/migrations/status",
  "POST /api/admin/migrations/rollback/gate",
  "POST /api/admin/migrations/rollback/plans",
  "GET /api/admin/migrations/rollback/plans/{id}",
  "POST /api/admin/migrations/rollback/plans/{id}/drill",
  "POST /api/admin/migrations/rollback/plans/{id}/execute",
]);

const PLAN = /^\/api\/admin\/migrations\/rollback\/plans\/([^/]+)$/;
const DRILL = /^\/api\/admin\/migrations\/rollback\/plans\/([^/]+)\/drill$/;
const EXECUTE =
  /^\/api\/admin\/migrations\/rollback\/plans\/([^/]+)\/execute$/;

export function createRollbackRoutes(service) {
  return async function handle({ method, path, actor, body = {},
                                 query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      // body.role / body.tenantId / body.status / body.sql are ignored
      // on purpose: identity is the host session, state is derived
      // server-side, and raw SQL is never accepted.
      if (method === "GET" && clean === "/api/admin/migrations/status") {
        const limit = query.limit === undefined ? 20 : Number(query.limit);
        const result = service.status(actor, { limit });
        return { status: 200,
          body: { ...result, screen: screenForStatus(result, locale) } };
      }
      if (method === "POST"
          && clean === "/api/admin/migrations/rollback/gate") {
        const gate = service.evaluateReleaseGate(actor, body.migration);
        return { status: 200, body: { gate } };
      }
      if (method === "POST"
          && clean === "/api/admin/migrations/rollback/plans") {
        const plan = await service.planRollback(actor, {
          applied: body.applied,
          targetVersion: body.targetVersion ?? null,
          backupArtifactId: body.backupArtifactId ?? null,
          requestedVersions: body.requestedVersions ?? null,
        });
        return { status: 201,
          body: { plan, screen: screenForPlan(plan, locale) } };
      }
      const drill = method === "POST" ? clean.match(DRILL) : null;
      if (drill) {
        const plan = await service.drillRollback(actor, {
          planId: decodeURIComponent(drill[1]),
          environmentId: body.environmentId,
        });
        return { status: 200,
          body: { plan, screen: screenForPlan(plan, locale) } };
      }
      const execute = method === "POST" ? clean.match(EXECUTE) : null;
      if (execute) {
        const run = await service.executeRollback(actor, {
          planId: decodeURIComponent(execute[1]),
          approvalId: body.approvalId ?? null,
          idempotencyKey: body.idempotencyKey ?? null,
          acknowledgeDataLoss: body.acknowledgeDataLoss === true,
        });
        return { status: 200,
          body: { run, screen: screenForRun(run, locale) } };
      }
      const detail = method === "GET" ? clean.match(PLAN) : null;
      if (detail) {
        const plan = service.getPlan(actor, decodeURIComponent(detail[1]));
        return { status: 200,
          body: { plan, screen: screenForPlan(plan, locale) } };
      }
      const known = clean === "/api/admin/migrations/status"
        || clean === "/api/admin/migrations/rollback/gate"
        || clean === "/api/admin/migrations/rollback/plans"
        || PLAN.test(clean) || DRILL.test(clean) || EXECUTE.test(clean);
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: screenForError(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
                ...(e.details ? { details: e.details } : {}) },
                screen: screenForError(code, locale) } };
    }
  };
}
