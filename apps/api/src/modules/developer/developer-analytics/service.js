// ধাপ ৬৬৬–৬৭০ ডেভেলপার বিশ্লেষণ সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা:
// পর্দা ও পথ সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া
// হয়নি, শুধু পড়া হয়েছে।
//
// সততার ভিত্তি:
// - প্রতিটি সংখ্যা আসল খাতা-ভুক্তি (ledger event) গুনে/যোগ করে
//   আসে। মোট/সারাংশ/শতাংশ/বৃদ্ধি দেহে পাঠানোই যায় না; উৎস
//   পোর্টকেও একেকটি ভুক্তি দিতে হয়, মোট নয়।
// - ভুক্তি লিখতে পারে শুধু system ভূমিকা; ডেভেলপার নিজের সংখ্যা
//   নিজে ফোলাতে পারেন না। ডেভেলপার উৎস-সমন্বয় (sync) ডাকতে
//   পারেন, কিন্তু সংখ্যা আসে পোর্টের ভুক্তি থেকে।
// - উৎস পোর্ট অসংযুক্ত ও খাতা খালি থাকলে অবস্থা unavailable এবং
//   সংখ্যা null — শূন্য বলে চালানো হয় না। পোর্ট যুক্ত থাকলে বা
//   খাতায় ভুক্তি থাকলে পরিসরে ভুক্তি না থাকা মানেই আসল শূন্য।
// - ছোট-দল দমন (k>=5): কোনো ভাঙন-ঘর বা দিনের ঘরে স্বতন্ত্র
//   বিষয় ১–৪ হলে সেই ঘরের সংখ্যা লুকানো (suppressed, null)।
//   ঠিক একটি ঘর লুকালে বিয়োগে বের করা ঠেকাতে সবচেয়ে ছোট
//   দেখানো ঘরটিও লুকানো হয় (পরিপূরক দমন)। বিষয়-চিহ্ন শুধু
//   হ্যাশ হয়ে থাকে, উত্তরে কখনো আসে না; ব্যক্তিগত ক্ষেত্র
//   (নাম/ইমেইল/আইপি) নেওয়াই হয় না।
// - ভাড়াটে ও মালিক বিচ্ছিন্নতা: ডেভেলপার শুধু নিজের ভুক্তি
//   দেখেন; অন্যের অ্যাপ চাইলে সৎ খালি/unavailable, অস্তিত্ব
//   ফাঁস নয়। পর্যালোচক শুধু অডিট, সুপার-অ্যাডমিন অডিট ও
//   পরিসংখ্যান — অন্যের বিশ্লেষণ কেউ পড়েন না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const ANALYTICS_SOURCES = Object.freeze(["usage", "install", "revenue"]);
export const ANALYTICS_METRICS = Object.freeze({
  usage: Object.freeze(["api_calls", "webhook_deliveries", "app_opens"]),
  install: Object.freeze(["installs", "uninstalls"]),
  revenue: Object.freeze(["sales", "refunds"]),
});
export const ANALYTICS_ROLES = Object.freeze(
  ["developer", "analytics_reviewer", "super_admin", "system"]);
export const SMALL_GROUP_K = 5;
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_RANGE_DAYS = 30;
export const MAX_SYNC_EVENTS = 1000;
const MAX_MINOR = 1_000_000_000_000;
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "isAdmin", "superAdmin", "total", "totals", "count", "counts",
  "sum", "average", "percent", "percentage", "growth", "distinctSubjects",
  "suppressed", "state", "available", "email", "name", "phone", "ip",
  "ipAddress", "userAgent", "customerId", "buyerId", "subjectName"];
const EVENT_FIELDS = ["eventRef", "developerActorId", "appSlug", "source",
  "metric", "occurredOn", "subjectRef", "dimension", "amountMinor",
  "currency"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOKEN_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const RESERVED_DIMENSIONS = new Set(["email", "phone", "name", "ip",
  "user", "customer", "buyer", "subject", "actor"]);

const dayMs = 86_400_000;
const toDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const parseDay = (v) => {
  if (typeof v !== "string" || !DAY_RE.test(v)) return null;
  const ms = Date.parse(`${v}T00:00:00.000Z`);
  return Number.isFinite(ms) && toDay(ms) === v ? ms : null;
};
const cleanSlug = (v) => typeof v === "string" && v.length >= 3
  && v.length <= 64 && SLUG_RE.test(v) ? v : null;
const cleanToken = (v, max = 40) => typeof v === "string"
  && v.length >= 2 && v.length <= max && TOKEN_RE.test(v) ? v : null;
const digest = (parts) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex");

export class DeveloperAnalyticsService {
  // পোর্ট: sourcePorts.usage/install/revenue অসংযুক্ত থাকলে সেই
  // উৎস unavailable (খাতায় ভুক্তি না থাকলে); ভুয়া সংখ্যা নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    sourcePorts = {}, maxAuditRows = 5000,
    maxExportsPerWindow = 10, maxSyncsPerWindow = 20,
    windowSec = 3600 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.sourcePorts = sourcePorts ?? {};
    this.maxAuditRows = maxAuditRows;
    this.maxExportsPerWindow = maxExportsPerWindow;
    this.maxSyncsPerWindow = maxSyncsPerWindow;
    this.windowSec = windowSec;
    this.events = new Map(); // `${tenantId}\0${eventRef}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.rate = new Map();   // `${kind}\0${tenantId}\0${actorId}` -> [ms]
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !ANALYTICS_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role };
  }
  #developer(actor) {
    const a = this.#actor(actor);
    if (a.role !== "developer") {
      this.#audit(a.tenantId, a.actorId, "analytics.access", a.role,
        "denied");
      fail("FORBIDDEN", 403);
    }
    return a;
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, target, outcome) {
    this.audit.push({ seq: ++this.seq,
      at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, target, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #rate(kind, a, max) {
    const key = `${kind}\u0000${a.tenantId}\u0000${a.actorId}`;
    const cutoff = this.now() - this.windowSec * 1000;
    const rows = (this.rate.get(key) ?? []).filter((t) => t > cutoff);
    if (rows.length >= max) fail("RATE_LIMITED", 429);
    rows.push(this.now()); this.rate.set(key, rows);
  }
  #portBound(source) {
    return typeof this.sourcePorts[source] === "function";
  }

  // ---- পরিসর: ভবিষ্যৎ নয়, উল্টো নয়, ছাদের বেশি নয় ----
  #range(query = {}) {
    for (const f of Object.keys(query))
      if (FORBIDDEN_BODY.includes(f)) fail("FORBIDDEN_FIELD");
    const today = parseDay(toDay(this.now()));
    const to = query.to == null || query.to === "" ? today
      : parseDay(String(query.to));
    const from = query.from == null || query.from === ""
      ? to - (DEFAULT_RANGE_DAYS - 1) * dayMs
      : parseDay(String(query.from));
    if (from == null || to == null) fail("INVALID_RANGE");
    if (from > to || to > today) fail("INVALID_RANGE");
    const days = Math.round((to - from) / dayMs) + 1;
    if (days > MAX_RANGE_DAYS) fail("RANGE_TOO_LARGE");
    return { from: toDay(from), to: toDay(to), days };
  }
  #appFilter(query = {}) {
    if (query.appSlug == null || query.appSlug === "") return null;
    const slug = cleanSlug(String(query.appSlug));
    if (!slug) fail("VALIDATION");
    return slug;
  }
  #sourceFilter(query = {}) {
    if (query.source == null || query.source === "") return null;
    if (!ANALYTICS_SOURCES.includes(query.source)) fail("VALIDATION");
    return query.source;
  }

  // ---- খাতা-ভুক্তি যাচাই: মোট নয়, একেকটি ঘটনা ----
  #validateEvent(raw, tenantId) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    for (const f of Object.keys(raw))
      if (FORBIDDEN_BODY.includes(f) || !EVENT_FIELDS.includes(f))
        return null;
    const eventRef = typeof raw.eventRef === "string"
      && ID_RE.test(raw.eventRef) ? raw.eventRef : null;
    const developerActorId = typeof raw.developerActorId === "string"
      && ID_RE.test(raw.developerActorId) ? raw.developerActorId : null;
    const appSlug = cleanSlug(raw.appSlug);
    const source = ANALYTICS_SOURCES.includes(raw.source)
      ? raw.source : null;
    const metric = source && ANALYTICS_METRICS[source].includes(raw.metric)
      ? raw.metric : null;
    const occurredMs = parseDay(raw.occurredOn);
    const today = parseDay(toDay(this.now()));
    if (!eventRef || !developerActorId || !appSlug || !source || !metric
      || occurredMs == null || occurredMs > today) return null;
    // বিষয়: install/revenue-এ বাধ্যতামূলক (দমনের ভিত্তি);
    // usage-এ না থাকলে অ্যাপ নিজেই বিষয়।
    let subjectRef = null;
    if (raw.subjectRef != null) {
      if (typeof raw.subjectRef !== "string" || !ID_RE.test(raw.subjectRef))
        return null;
      subjectRef = raw.subjectRef;
    } else if (source !== "usage") return null;
    let dimension = null;
    if (raw.dimension != null) {
      const d = raw.dimension;
      if (!d || typeof d !== "object" || Array.isArray(d)
        || Object.keys(d).some((f) => !["name", "value"].includes(f)))
        return null;
      const name = cleanToken(d.name), value = cleanToken(d.value, 64);
      if (!name || !value || RESERVED_DIMENSIONS.has(name)) return null;
      dimension = { name, value };
    }
    let amountMinor = null, currency = null;
    if (source === "revenue") {
      if (!Number.isSafeInteger(raw.amountMinor) || raw.amountMinor < 1
        || raw.amountMinor > MAX_MINOR
        || !CURRENCY_RE.test(raw.currency ?? "")) return null;
      amountMinor = raw.amountMinor; currency = raw.currency;
    } else if (raw.amountMinor != null || raw.currency != null) return null;
    return { tenantId, eventRef, developerActorId, appSlug, source, metric,
      occurredOn: raw.occurredOn,
      subjectHash: digest([tenantId, subjectRef ?? `app:${appSlug}`]),
      dimension, amountMinor, currency };
  }
  #ingest(record) {
    const key = `${record.tenantId}\u0000${record.eventRef}`;
    const existing = this.events.get(key);
    if (existing) {
      const same = ["developerActorId", "appSlug", "source", "metric",
        "occurredOn", "subjectHash", "amountMinor", "currency"]
        .every((f) => existing[f] === record[f])
        && JSON.stringify(existing.dimension)
          === JSON.stringify(record.dimension);
      if (!same) fail("EVENT_CONFLICT", 409);
      return { duplicate: true };
    }
    this.events.set(key, { ...record, seq: ++this.seq });
    return { duplicate: false };
  }
  // শুধু system: ডেভেলপার/সুপার-অ্যাডমিন নিজে ভুক্তি বানান না।
  recordEvent(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body, EVENT_FIELDS);
    this.#writable();
    if (a.role !== "system") {
      this.#audit(a.tenantId, a.actorId, "analytics.event_record",
        a.role, "denied");
      fail("FORBIDDEN", 403);
    }
    const record = this.#validateEvent(body, a.tenantId);
    if (!record) fail("VALIDATION");
    const result = this.#ingest(record);
    this.#audit(a.tenantId, a.actorId, "analytics.event_record",
      record.source, result.duplicate ? "duplicate" : "ok");
    return { eventRef: record.eventRef, source: record.source,
      duplicate: result.duplicate };
  }
  // ডেভেলপার সমন্বয় ডাকেন; সংখ্যা পোর্টের ভুক্তি গুনে আসে।
  // পোর্ট মোট পাঠালে বা একটি ভুক্তিও ভুল হলে কিছুই নেওয়া হয় না।
  async syncSource(actor, source, query = {}) {
    const a = this.#developer(actor); this.#writable();
    if (!ANALYTICS_SOURCES.includes(source)) fail("VALIDATION");
    const range = this.#range(query);
    if (!this.#portBound(source)) {
      this.#audit(a.tenantId, a.actorId, "analytics.sync", source,
        "source_unbound");
      fail("SOURCE_UNBOUND", 503);
    }
    this.#rate("sync", a, this.maxSyncsPerWindow);
    let reply;
    try {
      reply = await this.sourcePorts[source]({ tenantId: a.tenantId,
        developerActorId: a.actorId, from: range.from, to: range.to });
    } catch { fail("SOURCE_INVALID", 502); }
    if (!reply || typeof reply !== "object" || Array.isArray(reply)
      || !Array.isArray(reply.events)
      || reply.events.length > MAX_SYNC_EVENTS
      || Object.keys(reply).some((f) => f !== "events"))
      fail("SOURCE_INVALID", 502);
    const records = [];
    for (const raw of reply.events) {
      const record = this.#validateEvent(raw, a.tenantId);
      // পোর্ট অন্য ডেভেলপারের বা অন্য উৎসের ভুক্তি ঢোকাতে পারে না।
      if (!record || record.developerActorId !== a.actorId
        || record.source !== source
        || record.occurredOn < range.from || record.occurredOn > range.to)
        fail("SOURCE_INVALID", 502);
      records.push(record);
    }
    // সংঘর্ষ আগে যাচাই: আংশিক লেখা থাকে না।
    const seen = new Map();
    for (const r of records) {
      const prior = seen.get(r.eventRef)
        ?? this.events.get(`${a.tenantId}\u0000${r.eventRef}`);
      if (prior && JSON.stringify({ ...prior, seq: undefined })
        !== JSON.stringify({ ...r, seq: undefined }))
        fail("EVENT_CONFLICT", 409);
      seen.set(r.eventRef, r);
    }
    let accepted = 0, duplicates = 0;
    for (const r of records)
      if (this.#ingest(r).duplicate) duplicates += 1; else accepted += 1;
    this.#audit(a.tenantId, a.actorId, "analytics.sync", source, "ok");
    return { source, range, accepted, duplicates };
  }

  // ---- গণনা: শুধু নিজের খাতা থেকে ----
  #ownEvents(a, { source = null, appSlug = null, range = null } = {}) {
    return [...this.events.values()].filter((e) =>
      e.tenantId === a.tenantId && e.developerActorId === a.actorId
      && (!source || e.source === source)
      && (!appSlug || e.appSlug === appSlug)
      && (!range || (e.occurredOn >= range.from
        && e.occurredOn <= range.to)));
  }
  #available(a, source, appSlug) {
    return this.#portBound(source)
      || this.#ownEvents(a, { source, appSlug }).length > 0;
  }
  // একটি ঘরের সারাংশ; দমন প্রযোজ্য হলে সংখ্যা null।
  #cell(events, { suppressSmall = false } = {}) {
    const subjects = new Set(events.map((e) => e.subjectHash));
    const distinct = subjects.size;
    const suppressed = suppressSmall && distinct > 0
      && distinct < SMALL_GROUP_K;
    const byMetric = {};
    const revenueByCurrency = {};
    for (const e of events) {
      byMetric[e.metric] = (byMetric[e.metric] ?? 0) + 1;
      if (e.source === "revenue") {
        const row = revenueByCurrency[e.currency]
          ?? { salesMinor: 0, refundsMinor: 0, netMinor: 0 };
        if (e.metric === "sales") row.salesMinor += e.amountMinor;
        else row.refundsMinor += e.amountMinor;
        row.netMinor = row.salesMinor - row.refundsMinor;
        revenueByCurrency[e.currency] = row;
      }
    }
    if (suppressed)
      return { state: "suppressed", suppressed: true, eventCount: null,
        distinctSubjects: null, byMetric: null,
        revenueByCurrency: null };
    return { state: events.length ? "ready" : "empty", suppressed: false,
      eventCount: events.length,
      // স্বতন্ত্র বিষয়ের সংখ্যা নিজেই ছোট-দল তথ্য: ১–৪ হলে লুকানো।
      distinctSubjects: distinct > 0 && distinct < SMALL_GROUP_K
        ? null : distinct,
      distinctSuppressed: distinct > 0 && distinct < SMALL_GROUP_K,
      byMetric, revenueByCurrency };
  }
  // ঠিক একটি ঘর লুকালে বিয়োগ-আক্রমণ ঠেকাতে পরিপূরক দমন।
  #complementary(cells) {
    const hidden = cells.filter((c) => c.suppressed);
    if (hidden.length !== 1) return cells;
    const shown = cells.filter((c) => !c.suppressed && c.eventCount > 0)
      .sort((x, y) => x.eventCount - y.eventCount);
    if (!shown.length)
      // পরিপূরক ঘর নেই: সব ঘর লুকালে কোন দিন/দলে কত তা বিয়োগে
      // বের হয় না (মোট মালিকের নিজের খাতার হিসাবই থাকে)।
      return cells.map((c) => c.suppressed ? c
        : { ...c, state: "suppressed", suppressed: true,
            complementary: true, eventCount: null,
            distinctSubjects: null, byMetric: null,
            revenueByCurrency: null });
    const target = shown[0];
    return cells.map((c) => c === target
      ? { ...c, state: "suppressed", suppressed: true,
          complementary: true, eventCount: null, distinctSubjects: null,
          byMetric: null, revenueByCurrency: null }
      : c);
  }
  #sourceSummary(a, source, range, appSlug) {
    if (!this.#available(a, source, appSlug))
      return { source, state: "unavailable", sourceBound: false,
        suppressed: false, eventCount: null, distinctSubjects: null,
        byMetric: null, revenueByCurrency: null, series: null };
    const events = this.#ownEvents(a, { source, appSlug, range });
    const total = this.#cell(events);
    const days = [];
    for (let ms = parseDay(range.from); ms <= parseDay(range.to);
      ms += dayMs) {
      const day = toDay(ms);
      days.push({ day,
        ...this.#cell(events.filter((e) => e.occurredOn === day),
          { suppressSmall: true }) });
    }
    return { source, ...total, sourceBound: this.#portBound(source),
      series: this.#complementary(days) };
  }
  overview(actor, query = {}) {
    const a = this.#developer(actor);
    const range = this.#range(query);
    const appSlug = this.#appFilter(query);
    const only = this.#sourceFilter(query);
    const sources = (only ? [only] : ANALYTICS_SOURCES)
      .map((s) => this.#sourceSummary(a, s, range, appSlug));
    return { range, appSlug, smallGroupK: SMALL_GROUP_K, sources,
      definition: { bn: "প্রতিটি সংখ্যা আপনার খাতা-ভুক্তি গুনে পাওয়া; অনুমান নয়।",
        en: "Every number is counted from your ledger entries; nothing is estimated." } };
  }
  appOverview(actor, appSlug, query = {}) {
    const slug = cleanSlug(appSlug);
    if (!slug) fail("VALIDATION");
    // অন্যের অ্যাপ হলেও একই সৎ খালি/unavailable: অস্তিত্ব ফাঁস নয়।
    return this.overview(actor, { ...query, appSlug: slug });
  }
  listApps(actor) {
    const a = this.#developer(actor);
    const slugs = [...new Set(this.#ownEvents(a).map((e) => e.appSlug))]
      .sort();
    return { apps: slugs.map((slug) => ({ slug,
      sources: ANALYTICS_SOURCES.filter((s) =>
        this.#ownEvents(a, { source: s, appSlug: slug }).length > 0) })),
      total: slugs.length };
  }
  breakdown(actor, query = {}) {
    const a = this.#developer(actor);
    const range = this.#range(query);
    const appSlug = this.#appFilter(query);
    const source = this.#sourceFilter(query);
    if (!source) fail("VALIDATION");
    const dimension = cleanToken(String(query.dimension ?? ""));
    if (!dimension) fail("VALIDATION");
    if (!this.#available(a, source, appSlug))
      return { source, dimension, range, appSlug, state: "unavailable",
        smallGroupK: SMALL_GROUP_K, groups: null, total: null };
    const events = this.#ownEvents(a, { source, appSlug, range })
      .filter((e) => e.dimension?.name === dimension);
    const values = [...new Set(events.map((e) => e.dimension.value))]
      .sort();
    const groups = this.#complementary(values.map((value) => ({
      value, ...this.#cell(
        events.filter((e) => e.dimension.value === value),
        { suppressSmall: true }) })));
    const loneSuppressed = groups.length === 1 && groups[0].suppressed;
    return { source, dimension, range, appSlug,
      state: events.length ? "ready" : "empty",
      smallGroupK: SMALL_GROUP_K, groups,
      total: loneSuppressed
        ? { state: "suppressed", suppressed: true, eventCount: null,
            distinctSubjects: null, byMetric: null,
            revenueByCurrency: null }
        : this.#cell(events) };
  }
  // রপ্তানি: শুধু সারাংশ, ভুক্তি-স্তরের সারি বা বিষয় কখনো নয়।
  exportSummary(actor, query = {}) {
    const a = this.#developer(actor);
    const format = query.format ?? "json";
    if (!["json", "csv"].includes(format)) fail("VALIDATION");
    const data = this.overview(a, query);
    this.#rate("export", a, this.maxExportsPerWindow);
    this.#audit(a.tenantId, a.actorId, "analytics.export", format, "ok");
    const filename = `developer-analytics-${data.range.from}-${data.range.to}.${format}`;
    if (format === "json")
      return { format, filename, contentType: "application/json",
        content: JSON.stringify({ range: data.range,
          appSlug: data.appSlug, smallGroupK: data.smallGroupK,
          sources: data.sources.map(({ series, ...rest }) => rest) },
          null, 2) };
    const esc = (v) => {
      let s = v == null ? "" : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    };
    const rows = [["source", "state", "event_count", "distinct_subjects",
      "metric", "metric_count", "currency", "sales_minor",
      "refunds_minor", "net_minor"]];
    for (const s of data.sources) {
      if (s.state === "unavailable") {
        rows.push([s.source, s.state, "", "", "", "", "", "", "", ""]);
        continue;
      }
      const metrics = Object.entries(s.byMetric ?? {});
      const currencies = Object.entries(s.revenueByCurrency ?? {});
      if (!metrics.length)
        rows.push([s.source, s.state, s.eventCount,
          s.distinctSubjects ?? "", "", "", "", "", "", ""]);
      for (const [metric, count] of metrics) {
        if (s.source === "revenue" && currencies.length)
          for (const [currency, r] of currencies)
            rows.push([s.source, s.state, s.eventCount,
              s.distinctSubjects ?? "", metric, count, currency,
              r.salesMinor, r.refundsMinor, r.netMinor]);
        else
          rows.push([s.source, s.state, s.eventCount,
            s.distinctSubjects ?? "", metric, count, "", "", "", ""]);
      }
    }
    return { format, filename, contentType: "text/csv",
      content: rows.map((r) => r.map(esc).join(",")).join("\n") + "\n" };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "analytics_reviewer" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = [...this.events.values()]
      .filter((e) => e.tenantId === a.tenantId);
    const bySource = {};
    for (const s of ANALYTICS_SOURCES)
      bySource[s] = mine.filter((e) => e.source === s).length;
    return { tenantId: a.tenantId, events: mine.length, bySource,
      sourceBound: Object.fromEntries(ANALYTICS_SOURCES
        .map((s) => [s, this.#portBound(s)])),
      smallGroupK: SMALL_GROUP_K,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
