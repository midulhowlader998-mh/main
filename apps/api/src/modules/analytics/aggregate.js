import { fail } from "./errors.js";
import { validateEventName } from "./validation.js";

/**
 * Aggregation over REAL stored events only. No sampling, no estimates, no
 * invented baselines: an empty tenant yields zeros, and any rate with a zero
 * denominator is null (never 0%, never 100%). All functions are pure over the
 * event list the service hands them — which is already tenant-scoped — so
 * cross-tenant leakage cannot happen inside aggregation either.
 */

export const BUCKETS = Object.freeze(["hour", "day", "week"]);
const HOUR = 3_600_000, DAY = 86_400_000;

export function bucketStart(ms, bucket) {
  const d = new Date(ms);
  if (bucket === "hour") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours());
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (bucket === "day") return day;
  if (bucket === "week") { // ISO week: Monday (UTC) start
    const dow = (new Date(day).getUTCDay() + 6) % 7; // Mon=0
    return day - dow * DAY;
  }
  fail("INVALID_QUERY", `bucket must be one of ${BUCKETS.join("|")}`);
}
export const bucketSize = (bucket) => bucket === "hour" ? HOUR : bucket === "day" ? DAY : 7 * DAY;
const iso = (ms) => new Date(ms).toISOString();
const rate = (num, den) => (den === 0 ? null : num / den);

export function summarize(events) {
  const subjects = new Set(), sessions = new Set(), byName = new Map();
  for (const e of events) {
    subjects.add(e.identity);
    if (e.sessionId) sessions.add(e.sessionId);
    const row = byName.get(e.name) ?? { name: e.name, events: 0, subjects: new Set() };
    row.events++; row.subjects.add(e.identity); byName.set(e.name, row);
  }
  return {
    totalEvents: events.length,
    distinctSubjects: subjects.size,
    distinctSessions: sessions.size,
    firstEventAt: events.length ? iso(events.reduce((m, e) => Math.min(m, e.occurredAtMs), Infinity)) : null,
    lastEventAt: events.length ? iso(events.reduce((m, e) => Math.max(m, e.occurredAtMs), -Infinity)) : null,
    byName: [...byName.values()]
      .map((r) => ({ name: r.name, events: r.events, distinctSubjects: r.subjects.size }))
      .sort((a, b) => b.events - a.events || (a.name < b.name ? -1 : 1)),
  };
}

/**
 * Zero-filled series over [fromMs, toMs): buckets with no events are real
 * zeros from the data, not gaps. Range is required (service derives it from
 * the data when omitted); bucket count is capped so a query stays bounded.
 */
export function timeseries(events, { bucket = "day", fromMs, toMs }) {
  if (!BUCKETS.includes(bucket)) fail("INVALID_QUERY", `bucket must be one of ${BUCKETS.join("|")}`);
  const size = bucketSize(bucket);
  const start = bucketStart(fromMs, bucket);
  const count = Math.ceil((toMs - start) / size);
  if (count > 1000) fail("INVALID_QUERY", `timeseries would exceed 1000 buckets (${count}); narrow the range or widen the bucket`);
  const rows = Array.from({ length: count }, (_, i) => ({
    bucketStart: iso(start + i * size), events: 0, subjects: new Set(),
  }));
  for (const e of events) {
    const i = Math.floor((bucketStart(e.occurredAtMs, bucket) - start) / size);
    if (i >= 0 && i < count) { rows[i].events++; rows[i].subjects.add(e.identity); }
  }
  return rows.map((r) => ({ bucketStart: r.bucketStart, events: r.events, distinctSubjects: r.subjects.size }));
}

/**
 * Ordered funnel: a subject reaches step k only by doing steps 1..k in
 * order (by occurredAt, then ingestion seq). With windowMs, the whole
 * sequence must fit inside the window from a step-1 occurrence; every
 * step-1 occurrence is tried, so a later restart can still convert.
 */
export function funnel(events, { steps, windowMs = null }) {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 10)
    fail("INVALID_QUERY", "funnel steps must be an array of 2-10 event names");
  steps.forEach(validateEventName);
  if (windowMs !== null && (!Number.isFinite(windowMs) || windowMs <= 0))
    fail("INVALID_QUERY", "windowMs must be a positive number");
  const stepSet = new Set(steps);
  const byIdentity = new Map();
  for (const e of events) {
    if (!stepSet.has(e.name)) continue;
    if (!byIdentity.has(e.identity)) byIdentity.set(e.identity, []);
    byIdentity.get(e.identity).push(e); // events arrive sorted by (occurredAt, seq)
  }
  const reached = steps.map(() => 0);
  const completionMs = [];
  for (const list of byIdentity.values()) {
    let best = 0, bestDuration = null;
    for (let s = 0; s < list.length; s++) {
      if (list[s].name !== steps[0]) continue;
      let step = 1, prev = list[s];
      for (let i = s + 1; i < list.length && step < steps.length; i++) {
        if (list[i].name !== steps[step]) continue;
        if (windowMs !== null && list[i].occurredAtMs - list[s].occurredAtMs > windowMs) break;
        prev = list[i]; step++;
      }
      if (step > best) { best = step; bestDuration = step === steps.length ? prev.occurredAtMs - list[s].occurredAtMs : null; }
      else if (step === steps.length && bestDuration !== null)
        bestDuration = Math.min(bestDuration, prev.occurredAtMs - list[s].occurredAtMs);
      if (best === steps.length && windowMs === null) break;
    }
    for (let k = 0; k < best; k++) reached[k]++;
    if (best === steps.length && bestDuration !== null) completionMs.push(bestDuration);
  }
  completionMs.sort((a, b) => a - b);
  const median = completionMs.length === 0 ? null
    : completionMs.length % 2 ? completionMs[(completionMs.length - 1) / 2]
    : (completionMs[completionMs.length / 2 - 1] + completionMs[completionMs.length / 2]) / 2;
  return {
    steps: steps.map((name, i) => ({
      name,
      subjects: reached[i],
      conversionFromFirst: rate(reached[i], reached[0]),
      conversionFromPrevious: i === 0 ? null : rate(reached[i], reached[i - 1]),
    })),
    medianCompletionMs: median,
  };
}

/**
 * Retention cohorts. A subject's cohort is the period (UTC day or ISO week)
 * of their FIRST event ever in the supplied history (or first `cohortEvent`),
 * so the caller must pass full history up to `to`, not just the cohort range.
 * Cell offset k = subjects with any event (or `returnEvent`) in cohort+k
 * periods. Periods that have not fully elapsed by `toMs` are marked
 * complete:false; periods starting at/after `toMs` are null, not zero —
 * the future is unknown, not 0% retention.
 */
export function retention(events, { period = "week", periods = 8, cohortEvent = null, returnEvent = null, fromMs = null, toMs }) {
  if (!["day", "week"].includes(period)) fail("INVALID_QUERY", "retention period must be day|week");
  if (!Number.isInteger(periods) || periods < 1 || periods > 52)
    fail("INVALID_QUERY", "retention periods must be an integer 1-52");
  if (cohortEvent) validateEventName(cohortEvent);
  if (returnEvent) validateEventName(returnEvent);
  const size = bucketSize(period);
  const firstAt = new Map(), activePeriods = new Map();
  for (const e of events) {
    if ((!cohortEvent || e.name === cohortEvent) && !firstAt.has(e.identity))
      firstAt.set(e.identity, e.occurredAtMs); // sorted input => first seen is earliest
    if (!returnEvent || e.name === returnEvent) {
      if (!activePeriods.has(e.identity)) activePeriods.set(e.identity, new Set());
      activePeriods.get(e.identity).add(bucketStart(e.occurredAtMs, period));
    }
  }
  const cohorts = new Map();
  for (const [identity, ms] of firstAt) {
    const start = bucketStart(ms, period);
    if (fromMs !== null && start < bucketStart(fromMs, period)) continue;
    if (start >= toMs) continue;
    if (!cohorts.has(start)) cohorts.set(start, []);
    cohorts.get(start).push(identity);
  }
  return [...cohorts.entries()].sort(([a], [b]) => a - b).map(([start, members]) => ({
    cohortStart: iso(start),
    cohortSize: members.length,
    cells: Array.from({ length: periods }, (_, k) => {
      const pStart = start + k * size;
      if (pStart >= toMs) return { offset: k, retained: null, rate: null, complete: false };
      const retained = members.filter((id) => activePeriods.get(id)?.has(pStart)).length;
      return { offset: k, retained, rate: rate(retained, members.length), complete: pStart + size <= toMs };
    }),
  }));
}

/** Breakdown of events by one property (or context key via "context.platform"). */
export function breakdown(events, { property, limit = 50 }) {
  if (typeof property !== "string" || !property) fail("INVALID_QUERY", "breakdown property is required");
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail("INVALID_QUERY", "breakdown limit must be 1-200");
  const fromContext = property.startsWith("context.");
  const key = fromContext ? property.slice("context.".length) : property;
  const groups = new Map();
  for (const e of events) {
    const raw = fromContext ? e.context[key] : e.properties[key];
    const value = raw === undefined ? null : raw;
    const gk = `${typeof value}:${String(value)}`;
    const row = groups.get(gk) ?? { value, events: 0, subjects: new Set() };
    row.events++; row.subjects.add(e.identity); groups.set(gk, row);
  }
  const rows = [...groups.values()]
    .map((r) => ({ value: r.value, events: r.events, distinctSubjects: r.subjects.size }))
    .sort((a, b) => b.events - a.events);
  return { property, totalGroups: rows.length, truncated: rows.length > limit, rows: rows.slice(0, limit) };
}
