// Offline-draft API surface (step 373), spec paths only:
//   POST /api/sync/drafts          record + attempt one draft sync
//   GET  /api/sync/drafts/status   own drafts/queue/conflicts
//   POST /api/sync/drafts/resolve  owner resolves a conflict
// Actor comes from the host session argument, never body/query:
// body owner/tenant/status/submitted claims are ignored, so a caller
// cannot fake a saved or submitted state. POST answers with the
// recorded outcome: 200 synced, 202 queued/retryable (not saved),
// 409 conflict (both versions kept, resolve next), 422 failed.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live
// until wired.
import { screenForSyncStatus } from "./screen.js";

export const OFFLINE_DRAFT_ROUTES = Object.freeze([
  "POST /api/sync/drafts",
  "GET /api/sync/drafts/status",
  "POST /api/sync/drafts/resolve",
]);

const ERRORS = {
  UNAUTHENTICATED: { status: 401, bn: "প্রবেশ করুন", en: "Sign in required" },
  FORBIDDEN: { status: 403, bn: "অনুমতি নেই", en: "Forbidden" },
  VALIDATION_FAILED: { status: 400, bn: "ভুল অনুরোধ", en: "Invalid request" },
  NOT_FOUND: { status: 404, bn: "পাওয়া যায়নি", en: "Not found" },
  CHECKSUM_MISMATCH: { status: 422, bn: "লেখা মেলেনি — আবার পাঠান",
    en: "Content checksum mismatch — send again" },
  IDEMPOTENCY_CONFLICT: { status: 409, bn: "একই পাঠানো-পরিচয়ে ভিন্ন লেখা",
    en: "Same mutation id with different content" },
  CONFLICT_ALREADY_RESOLVED: { status: 409, bn: "দ্বন্দ্ব আগেই মেটানো হয়েছে",
    en: "Conflict already resolved" },
  CONFLICT_STALE: { status: 409, bn: "সার্ভারে আবার বদল হয়েছে — নতুনটি দেখুন",
    en: "Server changed again — review the newest version" },
  METHOD_NOT_ALLOWED: { status: 405, bn: "এই পদ্ধতি চলবে না",
    en: "Method not allowed" },
};

export function createOfflineDraftRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const errorBody = (code) => {
      const e = ERRORS[code] ?? ERRORS.VALIDATION_FAILED;
      return { status: e.status,
        body: { error: { code, message: { bn: e.bn, en: e.en } } } };
    };
    try {
      if (method === "POST" && clean === "/api/sync/drafts") {
        const data = service.submitForSync(actor, {
          clientDraftId: body.clientDraftId,
          clientMutationId: body.clientMutationId,
          kind: body.kind, targetRef: body.targetRef ?? null,
          content: body.content, deviceId: body.deviceId,
          baseVersion: body.baseVersion, checksum: body.checksum ?? null,
        });
        const status = data.status === "synced" ? 200
          : data.status === "conflict" ? 409
          : data.status === "failed" ? 422 : 202;
        return { status, body: { data } };
      }
      if (method === "GET" && clean === "/api/sync/drafts/status") {
        const data = service.status(actor,
          { includeContent: query.includeContent === "1" });
        return { status: 200,
          body: { data, screen: screenForSyncStatus(data, locale) } };
      }
      if (method === "POST" && clean === "/api/sync/drafts/resolve") {
        const data = service.resolveConflict(actor, {
          conflictId: body.conflictId, choice: body.choice,
          mergedContent: body.mergedContent ?? null,
        });
        return { status: 200, body: { data } };
      }
      const known = OFFLINE_DRAFT_ROUTES.some((r) => r.endsWith(` ${clean}`));
      return errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND");
    } catch (e) {
      return errorBody(ERRORS[e?.code] ? e.code : "VALIDATION_FAILED");
    }
  };
}
