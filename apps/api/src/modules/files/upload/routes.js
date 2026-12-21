import { contextCatalogue } from "./contexts.js";

// ধাপ 83 API চুক্তি (upload-owned, এখনো shared wiring-এ যুক্ত নয় —
// Coordinator যুক্ত করবেন)। actor সবসময় হোস্টের session থেকে আসে;
// body-তে tenantId/ownerId/isAdmin পাঠালে তা উপেক্ষিত — spoofing পথ নেই।
// উত্তরে storageKey কখনো থাকে না।
export function createUploadRoutes(service) {
  const ok = (status, body) => ({ status, body });
  return {
    async handle({ method, path, actor = null, body = {}, chunk = null, query = {} } = {}) {
      try {
        if (!actor?.tenantId || !actor?.actorId)
          return ok(401, { error: { code: "ACTOR_REQUIRED", message: "sign-in required" } });
        const { tenantId, actorId } = actor;
        const seg = String(path ?? "").split("/").filter(Boolean);
        if (seg[0] !== "uploads") return ok(404, { error: { code: "ROUTE_NOT_FOUND", message: "not found" } });
        if (method === "GET" && seg.length === 1)
          return ok(200, service.listMine({ tenantId, actorId, state: query.state ?? null }));
        if (method === "GET" && seg[1] === "contexts")
          return ok(200, { contexts: contextCatalogue(query.locale) });
        if (method === "GET" && seg[1] === "storage-status")
          return ok(200, { storage: service.storageStatus() });
        if (method === "POST" && seg.length === 1) {
          const r = await service.start({ tenantId, ownerId: actorId,
            context: body.context, filename: body.filename, contentType: body.contentType,
            sizeBytes: body.sizeBytes, sha256: body.sha256 ?? null,
            visibility: body.visibility ?? "private",
            idempotencyKey: body.idempotencyKey ?? null });
          return ok(r.deduplicated ? 200 : 201, r);
        }
        const uploadId = seg[1];
        if (method === "GET" && seg.length === 2)
          return ok(200, service.get({ tenantId, actorId, uploadId }));
        if (method === "POST" && seg[2] === "chunks")
          return ok(200, await service.writeChunk({ tenantId, actorId, uploadId, chunk }));
        if (method === "POST" && seg[2] === "complete")
          return ok(200, await service.complete({ tenantId, actorId, uploadId }));
        if (method === "POST" && seg[2] === "cancel")
          return ok(200, await service.cancel({ tenantId, actorId, uploadId }));
        return ok(404, { error: { code: "ROUTE_NOT_FOUND", message: "not found" } });
      } catch (e) {
        const status = Number.isInteger(e?.statusCode) ? e.statusCode : 500;
        return ok(status, { error: {
          code: status === 500 ? "INTERNAL_ERROR" : (e.code ?? "ERROR"),
          message: status === 500 ? "internal error" : e.message,
          ...(e?.details ? { details: e.details } : {}),
        } });
      }
    },
  };
}
