// Analytics core (steps 521-525): honest reporting over RECORDED
// events only. No sampling, estimates, invented baselines or personal
// profiles. A number is either counted from the ledger, an honest
// zero, or suppressed because the group is too small to show without
// risking identification. Existing ../analytics module is untouched;
// this is the disjoint reporting layer the coordinator asked for.
//
// Privacy by construction: events carry only an opaque subject
// reference (stored solely as a tenant-salted hash), a scope id, a
// day, and allowlisted code-valued dimensions. There is no field in
// which a name, contact detail, free text or precise location could
// be stored; anything outside the allowlist is rejected, not stripped.
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const SUPPRESSION_THRESHOLD = 5; // distinct subjects
export const KNOWN_EVENTS = Object.freeze([
  "enrollment_completed", "course_completed", "lesson_started",
  "course_dropped", "order_completed", "refund_completed",
]);
const DIMENSIONS = Object.freeze(["category", "channel", "level", "course_ref", "store_ref"]);
const READ_ROLES = ["institution_admin", "teacher", "seller", "director", "super_admin"];
const SCOPED_ROLES = ["teacher", "seller"]; // see only their own scope
const CODE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_EXPORT_ROWS = 1000;

const DEFAULT_METRICS = [
  { key: "enrollments", eventName: "enrollment_completed", kind: "distinct_subjects",
    labelBn: "ভর্তি", labelEn: "Enrollments" },
  { key: "completions", eventName: "course_completed", kind: "distinct_subjects",
    labelBn: "সম্পন্ন", labelEn: "Completions" },
  { key: "dropouts", eventName: "course_dropped", kind: "distinct_subjects",
    labelBn: "ঝরে পড়া", labelEn: "Dropouts" },
  { key: "active_learners", eventName: "lesson_started", kind: "distinct_subjects",
    labelBn: "সক্রিয় শিক্ষার্থী", labelEn: "Active learners" },
  { key: "orders", eventName: "order_completed", kind: "events",
    labelBn: "অর্ডার", labelEn: "Orders" },
  { key: "refunds", eventName: "refund_completed", kind: "events",
    labelBn: "ফেরত", labelEn: "Refunds" },
  { key: "completion_rate", numerator: "completions", denominator: "enrollments",
    kind: "rate", labelBn: "সম্পন্নের হার", labelEn: "Completion rate" },
];

function isPlainObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function rejectExtra(obj, allowed) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail("VALIDATION_FAILED");
}
function validDay(day) {
  if (typeof day !== "string" || !DAY_RE.test(day)) return false;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

export class AnalyticsCoreService {
  // audit(event) is host-injected and awaited; if it throws, the
  // action does not happen (fail closed, no unaudited read/export).
  constructor({ audit = async () => {}, today = () => new Date().toISOString().slice(0, 10),
    maxEventsPerTenant = 1_000_000 } = {}) {
    this.audit = audit; this.today = today;
    this.maxEventsPerTenant = maxEventsPerTenant;
    this.events = [];            // ledger: recorded events only
    this.byEventId = new Map();  // `${tenantId}\0${eventId}` -> record
    this.deadLetters = [];       // unknown events: name+reason, no payload
    this.exports = new Map();    // exportId -> record (aggregate rows only)
    this.definitions = new Map(); // key -> [versions...] (history kept)
    for (const m of DEFAULT_METRICS)
      this.definitions.set(m.key, [{ ...m, version: 1 }]);
  }

  // ---- actor ------------------------------------------------------
  #actor(actor, roles) {
    if (!isPlainObject(actor) || typeof actor.actorId !== "string" || !actor.actorId
      || typeof actor.role !== "string" || typeof actor.tenantId !== "string"
      || !CODE_RE.test(actor.tenantId)) fail("UNAUTHENTICATED");
    if (!roles.includes(actor.role)) fail("FORBIDDEN");
    if (SCOPED_ROLES.includes(actor.role)
      && (typeof actor.scopeId !== "string" || !CODE_RE.test(actor.scopeId)))
      fail("FORBIDDEN"); // scoped role without a scope sees nothing
    return actor;
  }
  #visible(actor, record) {
    if (record.tenantId !== actor.tenantId) return false;
    if (SCOPED_ROLES.includes(actor.role)) return record.scopeId === actor.scopeId;
    return true;
  }
  async #audited(actor, action, detail = {}) {
    try {
      await this.audit({ action, actorId: actor.actorId, role: actor.role,
        tenantId: actor.tenantId, ...detail,
        messageBn: `বিশ্লেষণ: ${action}`, messageEn: `analytics: ${action}` });
    } catch { fail("SERVICE_UNAVAILABLE"); }
  }

  // ---- ingestion (522): recorded events only ----------------------
  async ingest(actor, input) {
    this.#actor(actor, ["internal_service", "institution_admin"]);
    if (!isPlainObject(input)) fail("VALIDATION_FAILED");
    // Tenant/role come from the host actor only; body copies rejected.
    rejectExtra(input, ["eventId", "eventName", "subjectRef", "scopeId", "day", "dimensions"]);
    const { eventId, eventName, subjectRef, scopeId, day } = input;
    const dimensions = input.dimensions ?? {};
    if (typeof eventId !== "string" || !/^[\w-]{1,128}$/.test(eventId)) fail("VALIDATION_FAILED");
    if (typeof scopeId !== "string" || !CODE_RE.test(scopeId)) fail("VALIDATION_FAILED");
    if (!validDay(day) || day > this.today()) fail("VALIDATION_FAILED");
    // Opaque reference only: anything contact-shaped is personal data.
    if (typeof subjectRef !== "string" || subjectRef.length < 4 || subjectRef.length > 128
      || /[@\s]/.test(subjectRef) || /^\+?\d{7,}$/.test(subjectRef)) fail("VALIDATION_FAILED");
    if (!isPlainObject(dimensions)) fail("VALIDATION_FAILED");
    for (const [k, v] of Object.entries(dimensions))
      if (!DIMENSIONS.includes(k) || typeof v !== "string" || !CODE_RE.test(v))
        fail("VALIDATION_FAILED"); // no free text, no personal fields

    if (typeof eventName !== "string" || !KNOWN_EVENTS.includes(eventName)) {
      // Unknown events are not silently dropped and never counted:
      // name + reason only, no payload, visible to tenant admins.
      const entry = { tenantId: actor.tenantId, eventId,
        eventName: typeof eventName === "string" ? eventName.slice(0, 64) : null,
        reason: "unknown_event" };
      if (!this.deadLetters.some((d) => d.tenantId === entry.tenantId && d.eventId === eventId))
        this.deadLetters.push(entry);
      await this.#audited(actor, "event_quarantined", { eventName: entry.eventName });
      return { status: "quarantined", counted: false };
    }

    const subjectHash = createHash("sha256")
      .update(`${actor.tenantId}\0${subjectRef}`).digest("hex");
    const fingerprint = createHash("sha256").update(JSON.stringify(
      [eventName, subjectHash, scopeId, day, dimensions])).digest("hex");
    const idKey = `${actor.tenantId}\0${eventId}`;
    const existing = this.byEventId.get(idKey);
    if (existing) {
      if (existing.fingerprint === fingerprint)
        return { status: "duplicate", counted: false }; // never double-counted
      fail("CONFLICT");
    }
    const tenantCount = this.events.reduce(
      (n, e) => n + (e.tenantId === actor.tenantId ? 1 : 0), 0);
    if (tenantCount >= this.maxEventsPerTenant) fail("CAPACITY_EXCEEDED");
    const record = { tenantId: actor.tenantId, eventId, eventName,
      subjectHash, scopeId, day, dimensions: { ...dimensions }, fingerprint };
    this.events.push(record); this.byEventId.set(idKey, record);
    return { status: "recorded", counted: true };
  }

  async deadLettersFor(actor) {
    this.#actor(actor, ["institution_admin", "director", "super_admin"]);
    await this.#audited(actor, "dead_letters_read");
    return { items: this.deadLetters.filter((d) => d.tenantId === actor.tenantId)
      .map(({ eventId, eventName, reason }) => ({ eventId, eventName, reason })) };
  }

  // ---- metric definitions: versioned, history kept (521) ----------
  #definition(key, version) {
    const versions = this.definitions.get(key);
    if (!versions) fail("NOT_FOUND");
    if (version === undefined) return versions[versions.length - 1];
    const found = versions.find((v) => v.version === version);
    if (!found) fail("NOT_FOUND");
    return found;
  }
  async listDefinitions(actor) {
    this.#actor(actor, READ_ROLES);
    await this.#audited(actor, "definitions_read");
    return { items: [...this.definitions.values()].map((versions) => ({
      ...versions[versions.length - 1],
      history: versions.map(({ version, eventName, kind }) => ({ version, eventName, kind })),
    })) };
  }
  async defineMetric(actor, input) {
    this.#actor(actor, ["institution_admin", "super_admin"]);
    if (!isPlainObject(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["key", "eventName", "kind", "labelBn", "labelEn", "expectedVersion"]);
    const { key, eventName, kind, labelBn, labelEn, expectedVersion } = input;
    if (typeof key !== "string" || !CODE_RE.test(key)) fail("VALIDATION_FAILED");
    if (!KNOWN_EVENTS.includes(eventName)) fail("VALIDATION_FAILED");
    if (!["distinct_subjects", "events"].includes(kind)) fail("VALIDATION_FAILED");
    if (typeof labelBn !== "string" || !labelBn || labelBn.length > 80
      || typeof labelEn !== "string" || !labelEn || labelEn.length > 80)
      fail("VALIDATION_FAILED");
    const versions = this.definitions.get(key) ?? [];
    const current = versions.length ? versions[versions.length - 1].version : 0;
    if (expectedVersion !== current) fail("CONFLICT"); // no silent overwrite
    const next = { key, eventName, kind, labelBn, labelEn, version: current + 1 };
    await this.#audited(actor, "definition_changed", { key, version: next.version });
    this.definitions.set(key, [...versions, next]); // old versions retained
    return { ...next };
  }

  // ---- counting: ledger -> numbers, with suppression --------------
  #range(query) {
    if (!isPlainObject(query)) fail("VALIDATION_FAILED");
    rejectExtra(query, ["fromDay", "toDay", "dimension", "definitionVersion", "format"]);
    const { fromDay, toDay } = query;
    if (fromDay !== undefined && !validDay(fromDay)) fail("VALIDATION_FAILED");
    if (toDay !== undefined && !validDay(toDay)) fail("VALIDATION_FAILED");
    if (fromDay && toDay && fromDay > toDay) fail("VALIDATION_FAILED");
    return { fromDay: fromDay ?? null, toDay: toDay ?? null };
  }
  #selected(actor, { fromDay, toDay }, eventName) {
    return this.events.filter((e) => e.eventName === eventName
      && this.#visible(actor, e)
      && (fromDay === null || e.day >= fromDay)
      && (toDay === null || e.day <= toDay));
  }
  // Returns {value, distinctSubjects, suppressed}. Zero is shown
  // honestly; 1..threshold-1 distinct subjects is suppressed so a
  // small group cannot be used to identify a person.
  #count(actor, range, definition) {
    const rows = this.#selected(actor, range, definition.eventName);
    const distinct = new Set(rows.map((r) => r.subjectHash)).size;
    const raw = definition.kind === "events" ? rows.length : distinct;
    if (distinct > 0 && distinct < SUPPRESSION_THRESHOLD)
      return { value: null, distinctSubjects: null, suppressed: true, recordedEvents: null };
    return { value: raw, distinctSubjects: distinct, suppressed: false,
      recordedEvents: rows.length };
  }
  #metricResult(actor, range, key, version) {
    const def = this.#definition(key, version);
    const base = { key: def.key, labelBn: def.labelBn, labelEn: def.labelEn,
      definitionVersion: def.version, source: "recorded_events",
      suppressionThreshold: SUPPRESSION_THRESHOLD };
    if (def.kind === "rate") {
      const num = this.#count(actor, range, this.#definition(def.numerator));
      const den = this.#count(actor, range, this.#definition(def.denominator));
      // No rate without a real, showable denominator; never 0%/100%
      // invented from nothing. A real zero numerator over a showable
      // denominator is an honest 0.
      if (den.suppressed || num.suppressed || den.value === 0)
        return { ...base, value: null, suppressed: den.suppressed || num.suppressed,
          numerator: num.value, denominator: den.value,
          empty: den.value === 0 && !den.suppressed };
      return { ...base, value: num.value / den.value, suppressed: false,
        numerator: num.value, denominator: den.value, empty: false };
    }
    const c = this.#count(actor, range, def);
    return { ...base, value: c.value, suppressed: c.suppressed,
      distinctSubjects: c.distinctSubjects, recordedEvents: c.recordedEvents,
      empty: c.value === 0 };
  }

  async overview(actor, query = {}) {
    this.#actor(actor, READ_ROLES);
    const range = this.#range(query);
    await this.#audited(actor, "overview_read", { ...range });
    const metrics = [...this.definitions.keys()]
      .map((key) => this.#metricResult(actor, range, key));
    return { tenantId: actor.tenantId, scopeId: SCOPED_ROLES.includes(actor.role)
      ? actor.scopeId : null, range, metrics,
      empty: metrics.every((m) => m.empty || m.value === 0 || m.suppressed) };
  }

  async metric(actor, key, query = {}) {
    this.#actor(actor, READ_ROLES);
    const range = this.#range(query);
    const { dimension, definitionVersion } = query;
    if (dimension !== undefined && !DIMENSIONS.includes(dimension))
      fail("VALIDATION_FAILED");
    if (definitionVersion !== undefined
      && (!Number.isInteger(definitionVersion) || definitionVersion < 1))
      fail("VALIDATION_FAILED");
    const def = this.#definition(key, definitionVersion);
    if (dimension && def.kind === "rate") fail("VALIDATION_FAILED");
    const result = this.#metricResult(actor, range, key, definitionVersion);
    await this.#audited(actor, "metric_read", { key, ...range });
    if (!dimension) return { ...result, range };
    const groups = new Map();
    for (const row of this.#selected(actor, range, def.eventName)) {
      const g = row.dimensions[dimension] ?? null;
      if (!groups.has(g)) groups.set(g, { rows: 0, subjects: new Set() });
      const entry = groups.get(g); entry.rows += 1; entry.subjects.add(row.subjectHash);
    }
    let breakdown = [...groups.entries()].map(([group, e]) => {
      const suppressed = e.subjects.size > 0 && e.subjects.size < SUPPRESSION_THRESHOLD;
      return { group, value: suppressed ? null
          : (def.kind === "events" ? e.rows : e.subjects.size),
        suppressed, complementary: false };
    }).sort((a, b) => String(a.group).localeCompare(String(b.group)));
    // Complementary suppression: if exactly the small groups were
    // hidden, subtracting visible groups from a known total would
    // reveal them. Hide the smallest visible group as well.
    if (breakdown.some((b) => b.suppressed)) {
      const visible = breakdown.filter((b) => !b.suppressed && b.value > 0)
        .sort((a, b) => a.value - b.value)[0];
      if (visible) { visible.value = null; visible.suppressed = true; visible.complementary = true; }
    }
    return { ...result, range, dimension, breakdown };
  }

  // Daily rollup rebuilt from the ledger: rerunning yields the same
  // rows (idempotent), late events land in their own day.
  async dailyRollup(actor, query = {}) {
    this.#actor(actor, READ_ROLES);
    const range = this.#range(query);
    await this.#audited(actor, "rollup_read", { ...range });
    const byDay = new Map();
    for (const e of this.events) {
      if (!this.#visible(actor, e)) continue;
      if (range.fromDay && e.day < range.fromDay) continue;
      if (range.toDay && e.day > range.toDay) continue;
      const k = `${e.day}\0${e.eventName}`;
      if (!byDay.has(k)) byDay.set(k, { day: e.day, eventName: e.eventName,
        recordedEvents: 0, subjects: new Set() });
      const row = byDay.get(k); row.recordedEvents += 1; row.subjects.add(e.subjectHash);
    }
    const rows = [...byDay.values()].sort((a, b) =>
      a.day.localeCompare(b.day) || a.eventName.localeCompare(b.eventName))
      .map(({ day, eventName, recordedEvents, subjects }) => {
        const suppressed = subjects.size > 0 && subjects.size < SUPPRESSION_THRESHOLD;
        return { day, eventName, recordedEvents: suppressed ? null : recordedEvents,
          distinctSubjects: suppressed ? null : subjects.size, suppressed };
      });
    return { range, rows, empty: rows.length === 0 };
  }

  // ---- export (523/524): aggregate rows only, same suppression ----
  async createExport(actor, input = {}) {
    this.#actor(actor, READ_ROLES);
    if (!isPlainObject(input)) fail("VALIDATION_FAILED");
    const range = this.#range(input);
    const format = input.format ?? "json";
    if (!["json", "csv"].includes(format)) fail("VALIDATION_FAILED");
    const metrics = [...this.definitions.keys()]
      .map((key) => this.#metricResult(actor, range, key));
    const allRows = metrics.map((m) => ({ metric: m.key,
      definitionVersion: m.definitionVersion, value: m.value,
      suppressed: m.suppressed, source: m.source }));
    const rows = allRows.slice(0, MAX_EXPORT_ROWS);
    const record = { exportId: randomUUID(), tenantId: actor.tenantId,
      ownerActorId: actor.actorId, role: actor.role,
      scopeId: SCOPED_ROLES.includes(actor.role) ? actor.scopeId : null,
      format, range, rows, totalMatching: allRows.length,
      truncated: allRows.length > rows.length };
    await this.#audited(actor, "export_created", { exportId: record.exportId, format });
    this.exports.set(record.exportId, record);
    return this.#exportView(record);
  }
  #exportView(record) {
    const { exportId, format, range, rows, totalMatching, truncated } = record;
    let content = null;
    if (format === "csv") {
      const esc = (v) => {
        let s = v === null ? "" : String(v);
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // formula-injection guard
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      content = ["metric,definition_version,value,suppressed,source",
        ...rows.map((r) => [r.metric, r.definitionVersion, r.value, r.suppressed, r.source]
          .map(esc).join(","))].join("\n");
    }
    return { exportId, format, range, rows, totalMatching, truncated,
      exported: rows.length, content };
  }
  async getExport(actor, exportId) {
    this.#actor(actor, READ_ROLES);
    const record = this.exports.get(exportId);
    // Another tenant's (or another scope's) export is indistinguishable
    // from a nonexistent one: no existence leak, unguessable id.
    if (!record || record.tenantId !== actor.tenantId
      || (SCOPED_ROLES.includes(actor.role) && record.scopeId !== actor.scopeId))
      fail("NOT_FOUND");
    await this.#audited(actor, "export_read", { exportId });
    return this.#exportView(record);
  }
}
