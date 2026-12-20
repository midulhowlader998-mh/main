import { fail } from "./errors.js";

export const EXPORT_FORMATS = Object.freeze(["json", "jsonl", "csv"]);

const CSV_COLUMNS = [
  "seq", "id", "tenantId", "recordedAt", "occurredAt", "actorId", "actorType",
  "action", "resourceType", "resourceId", "outcome", "requestId",
  "correlationId", "ipHash", "redactedPaths", "metadata", "changes",
  "prevHash", "hash",
];

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formula injection from caller-controlled text.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * Serialise entries. JSON carries the verification envelope (anchor, head,
 * counts) an auditor needs for verifyChain; JSONL/CSV are row formats and
 * the envelope travels in the service's return value alongside `content`.
 */
export function formatExport(entries, format, envelope) {
  if (!EXPORT_FORMATS.includes(format)) fail("VALIDATION", `format must be one of ${EXPORT_FORMATS.join("|")}`);
  if (format === "json") return JSON.stringify({ ...envelope, entries }, null, 2);
  if (format === "jsonl") return entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : "");
  const rows = entries.map((e) => CSV_COLUMNS.map((c) => csvCell(
    c === "requestId" ? e.context?.requestId
    : c === "correlationId" ? e.context?.correlationId
    : c === "ipHash" ? e.context?.ipHash
    : e[c],
  )).join(","));
  return [CSV_COLUMNS.join(","), ...rows].join("\n") + "\n";
}
