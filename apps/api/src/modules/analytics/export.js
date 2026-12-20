import { fail } from "./errors.js";

/**
 * Tenant-scoped export of real stored events. The service only ever passes
 * one tenant's events here. Truncation is reported, never silent: callers get
 * totalMatching + truncated so a partial export cannot pose as a full one.
 */
export const EXPORT_FORMATS = Object.freeze(["json", "csv"]);
export const MAX_EXPORT_ROWS = 10_000;

const csvCell = (v) => {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula-injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportEvents(events, { format = "json", limit = MAX_EXPORT_ROWS } = {}) {
  if (!EXPORT_FORMATS.includes(format)) fail("INVALID_QUERY", `export format must be one of ${EXPORT_FORMATS.join("|")}`);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EXPORT_ROWS)
    fail("INVALID_QUERY", `export limit must be 1-${MAX_EXPORT_ROWS}`);
  const slice = events.slice(0, limit);
  const meta = { format, totalMatching: events.length, exported: slice.length, truncated: events.length > slice.length };
  if (format === "json") {
    return { ...meta, data: slice.map((e) => ({
      id: e.id, tenantId: e.tenantId, name: e.name, subjectId: e.subjectId,
      anonymousId: e.anonymousId, sessionId: e.sessionId,
      occurredAt: e.occurredAt, receivedAt: e.receivedAt,
      properties: { ...e.properties }, context: { ...e.context },
    })) };
  }
  const header = ["id", "tenant_id", "name", "subject_id", "anonymous_id", "session_id",
    "occurred_at", "received_at", "properties", "context"];
  const lines = [header.join(",")];
  for (const e of slice) {
    lines.push([e.id, e.tenantId, e.name, e.subjectId, e.anonymousId, e.sessionId,
      e.occurredAt, e.receivedAt, JSON.stringify(e.properties), JSON.stringify(e.context)]
      .map(csvCell).join(","));
  }
  return { ...meta, data: lines.join("\n") + "\n" };
}
