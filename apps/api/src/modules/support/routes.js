import { SupportError, denied, fail } from "./errors.js";

/**
 * Framework-agnostic handler. tenantId + actor come from the host session
 * context ONLY — tenantId/actorId/role in a request body are ignored,
 * never trusted. Kill-switch toggling is deliberately NOT routed.
 *
 *   POST   /support/tickets
 *   GET    /support/tickets?status=&priority=&assigneeId=&tag=&q=&breachedOnly=&limit=&offset=
 *   GET    /support/tickets/:id
 *   POST   /support/tickets/:id/replies        public reply
 *   POST   /support/tickets/:id/notes          internal note (staff)
 *   POST   /support/tickets/:id/status         {status, reason?}
 *   POST   /support/tickets/:id/assign         {assigneeId?, team?} (staff)
 *   POST   /support/tickets/:id/priority       {priority, reason?} (staff)
 *   POST   /support/tickets/:id/tags           {tags} (staff)
 *   POST   /support/tickets/:id/escalate       {reason} (staff)
 *   POST   /support/tickets/:id/csat           {rating, comment?} (requester)
 *   POST   /support/tickets/:id/macros/:macroId/apply   (staff)
 *   GET    /support/macros                     (staff)
 *   POST   /support/macros                     (staff)
 *   PATCH  /support/macros/:id                 (staff)
 *   DELETE /support/macros/:id                 (staff)
 *   GET    /support/sla-policy
 *   PUT    /support/sla-policy                 {policies} (admin)
 *   GET    /support/stats                      (staff)
 *   GET    /support/csat/stats                 (staff)
 *   POST   /support/sweep                      (staff)
 */
export function createSupportRoutes(service) {
  return async function handle({
    method, path, tenantId = null, actorId = null, actorRole = null,
    body = {}, query = {},
  } = {}) {
    try {
      if (!actorId || !actorRole) {
        fail("UNAUTHENTICATED", "authentication required", { status: 401 });
      }
      if (!tenantId) fail("INVALID_TENANT", "tenant context required");
      const actor = { id: actorId, role: actorRole };
      const seg = String(path).split("?")[0].split("/").filter(Boolean)
        .map((s) => decodeURIComponent(s));
      if (seg[0] !== "support") fail("NOT_FOUND", "route not found", { status: 404 });
      const rest = seg.slice(1);
      const joined = rest.join("/");

      if (joined === "kill-switch") denied("host-only operation, not available over HTTP");

      if (joined === "tickets" && method === "POST") {
        const { subject, body: text, category, channel, priority, tags,
          attachments, idempotencyKey, requesterId, assigneeId, team } = body;
        const result = await service.createTicket(tenantId, actor, {
          subject, body: text, category, channel, priority, tags,
          attachments, idempotencyKey, requesterId, assigneeId, team,
        });
        return ok(result.deduplicated ? 200 : 201, result);
      }
      if (joined === "tickets" && method === "GET") {
        return ok(200, service.listTickets(tenantId, actor, {
          status: query.status, priority: query.priority,
          assigneeId: query.assigneeId, requesterId: query.requesterId,
          team: query.team, tag: query.tag, q: query.q,
          breachedOnly: query.breachedOnly === "true",
          limit: query.limit == null ? undefined : Number(query.limit),
          offset: query.offset == null ? undefined : Number(query.offset),
        }));
      }
      if (rest[0] === "tickets" && rest.length === 2 && method === "GET") {
        return ok(200, service.getTicket(tenantId, actor, rest[1]));
      }
      if (rest[0] === "tickets" && rest.length === 3 && method === "POST") {
        const [, ticketId, action] = rest;
        switch (action) {
          case "replies":
            return ok(200, service.reply(tenantId, actor, ticketId,
              { body: body.body, attachments: body.attachments,
                expectedVersion: body.expectedVersion ?? null }));
          case "notes":
            return ok(200, service.addNote(tenantId, actor, ticketId,
              { body: body.body, attachments: body.attachments }));
          case "status":
            return ok(200, service.changeStatus(tenantId, actor, ticketId,
              { status: body.status, reason: body.reason ?? null,
                expectedVersion: body.expectedVersion ?? null }));
          case "assign":
            return ok(200, service.assign(tenantId, actor, ticketId,
              { assigneeId: body.assigneeId, team: body.team,
                expectedVersion: body.expectedVersion ?? null }));
          case "priority":
            return ok(200, service.setPriority(tenantId, actor, ticketId,
              { priority: body.priority, reason: body.reason ?? null,
                expectedVersion: body.expectedVersion ?? null }));
          case "tags":
            return ok(200, service.setTags(tenantId, actor, ticketId, { tags: body.tags }));
          case "escalate":
            return ok(200, service.escalate(tenantId, actor, ticketId, { reason: body.reason }));
          case "csat":
            return ok(200, service.submitCsat(tenantId, actor, ticketId,
              { rating: body.rating, comment: body.comment ?? null }));
          default:
            fail("NOT_FOUND", "route not found", { status: 404 });
        }
      }
      if (rest[0] === "tickets" && rest.length === 5 &&
          rest[2] === "macros" && rest[4] === "apply" && method === "POST") {
        return ok(200, service.applyMacro(tenantId, actor, rest[1], rest[3],
          { expectedVersion: body.expectedVersion ?? null }));
      }
      if (joined === "macros" && method === "GET") {
        return ok(200, { macros: service.listMacros(tenantId, actor,
          { includeDisabled: query.includeDisabled === "true" }) });
      }
      if (joined === "macros" && method === "POST") {
        const { name, body: text, visibility, actions } = body;
        return ok(201, service.createMacro(tenantId, actor,
          { name, body: text, visibility, actions }));
      }
      if (rest[0] === "macros" && rest.length === 2 && method === "PATCH") {
        const { name, body: text, visibility, actions, enabled } = body;
        return ok(200, service.updateMacro(tenantId, actor, rest[1],
          { name, body: text, visibility, actions, enabled }));
      }
      if (rest[0] === "macros" && rest.length === 2 && method === "DELETE") {
        return ok(200, service.deleteMacro(tenantId, actor, rest[1]));
      }
      if (joined === "sla-policy" && method === "GET") {
        return ok(200, service.getSlaPolicies(tenantId, actor));
      }
      if (joined === "sla-policy" && method === "PUT") {
        return ok(200, service.setSlaPolicies(tenantId, actor, body.policies));
      }
      if (joined === "stats" && method === "GET") {
        return ok(200, service.stats(tenantId, actor));
      }
      if (joined === "csat/stats" && method === "GET") {
        return ok(200, service.csatStats(tenantId, actor));
      }
      if (joined === "sweep" && method === "POST") {
        return ok(200, service.sweep(tenantId, actor,
          { atRiskRatio: body.atRiskRatio ?? undefined }));
      }
      fail("NOT_FOUND", "route not found", { status: 404 });
    } catch (err) {
      if (err instanceof SupportError) return { status: err.status, body: err.toWire() };
      throw err;
    }
  };
}
// Write-through services resolve mutations after persistence; the
// body may be that promise and must be awaited, never serialized.
const ok = async (status, body) => ({ status, body: await body });
