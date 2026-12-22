// ধাপ ৭৫৬–৭৬০ ঘটনা মোকাবিলা সেবা-স্তর। সেবা বন্ধ, তথ্য-ঝুঁকি,
// অর্থ-ভুল, নিরাপত্তা বা শিশু-নিরাপত্তা ঘটনা ঘটলে লিখিত পদ্ধতি:
// গুরুত্ব-শ্রেণি, দায়িত্বপ্রাপ্ত commander, প্রথমে নিয়ন্ত্রণ তারপর
// সংশোধন শেষে মূল-কারণ, সৎ অবস্থা-বার্তা ও postmortem ছাড়া
// বন্ধ নয়। ঘটনা লুকানো বা ভুয়া সাফল্য এই মডিউলে অসম্ভব করার
// চেষ্টা করা হয়েছে:
// - সময়রেখা (timeline) append-only ও hash-শৃঙ্খলে বাঁধা; মোছা/
//   বদলানোর কোনো পথ নেই, সংশোধন নতুন ভুক্তি হিসেবে আসে।
// - শিশু-নিরাপত্তা জড়িত হলে গুরুত্ব high-এর নিচে নয়, উত্থাপন
//   শিশু-নিরাপত্তা কর্মকর্তা ছাড়া কেউ ছাড়তে পারেন না, ছাড়পত্র
//   ছাড়া সমাধান/বন্ধ নয়। শিশুর পরিচয় সংরক্ষণের ক্ষেত্রই নেই।
// - বিজ্ঞপ্তি পোর্ট অযুক্ত/ব্যর্থ হলে not_sent লেখা থাকে;
//   পোর্ট delivered নিশ্চিত না করলে sent দাবি হয় না।
// - postmortem-এ মূল-কারণ নিশ্চিত না হলে অনুমোদন নয়; লেখক/
//   commander নিজে অনুমোদন করতে পারেন না; পুনরাবৃত্তি-রোধী
//   কাজ বাকি থাকলে বন্ধ নয়। আবার খুললে অনুমোদন বাতিল হয়।
// - সাধারণ লেখা বন্ধ থাকলেও শিশু-নিরাপত্তা উত্থাপন ও ছাড়পত্র
//   চলে — নিরাপত্তার কাজ আটকে থাকে না।
import { createHash, randomBytes } from "node:crypto";
import { fail, severityMessages, statusMessages, categoryMessages,
  notificationMessages } from "./errors.js";

export const INCIDENT_ROLES = Object.freeze([
  "support", "incident_commander", "security_reviewer",
  "child_safety_officer", "super_admin"]);
export const SEVERITIES = Object.freeze(
  ["critical", "high", "medium", "low"]);
export const INCIDENT_CATEGORIES = Object.freeze([
  "outage", "data_risk", "payment_error", "security",
  "child_safety", "other"]);
export const INCIDENT_STATUSES = Object.freeze([
  "reported", "triaged", "contained", "monitoring",
  "resolved", "closed"]);
export const TRANSITIONS = Object.freeze({
  reported: Object.freeze(["triaged"]),
  triaged: Object.freeze(["contained"]),
  contained: Object.freeze(["monitoring", "resolved"]),
  monitoring: Object.freeze(["contained", "resolved"]),
  resolved: Object.freeze(["contained", "closed"]),
  closed: Object.freeze([]),
});
export const TIMELINE_KINDS = Object.freeze([
  "created", "note", "containment", "communication", "correction",
  "status_change", "severity_change", "commander_change",
  "child_safety_escalation", "child_safety_clearance",
  "status_update", "postmortem", "action"]);
const USER_TIMELINE_KINDS = Object.freeze(
  ["note", "containment", "communication", "correction"]);
const SEVERITY_RANK = { low: 0, medium: 1, high: 2, critical: 3 };

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "status", "commanderId", "reporterId", "isAdmin",
  "superAdmin", "notificationSent", "sent", "delivered",
  "postmortemApproved", "approved", "closedAt", "resolvedAt",
  "childId", "child_id", "childName", "child_name", "minorId",
  "guardianId", "guardianName", "email", "phone", "timeline",
  "hash", "prevHash", "escalation", "childSafetyCleared",
  "auditChain"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hashText = (t) => createHash("sha256").update(t).digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const SECRET_RES = [
  /main_(?:ai|sdk)_[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
  /(?:api[-_ ]?key|password|passwd|secret|token|পাসওয়ার্ড)\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
];
export function redactSecrets(text) {
  let out = String(text);
  for (const re of SECRET_RES) {
    re.lastIndex = 0; out = out.replace(re, "[গোপন ছাঁটা]");
  }
  return out;
}
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t)
    ? redactSecrets(t).slice(0, max) : null;
};
function assertNoDangerousKeys(value, depth = 0) {
  if (depth > 8) fail("VALIDATION");
  if (Array.isArray(value)) {
    for (const v of value) assertNoDangerousKeys(v, depth + 1);
    return;
  }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD");
      assertNoDangerousKeys(v, depth + 1);
    }
  }
}

export class IncidentHandlingService {
  // notificationPort: async ({event, incidentId, severity, status,
  //   recipientType}) -> {delivered:true, id?}। অযুক্ত (null) থাকলে
  //   প্রতিটি বিজ্ঞপ্তি not_sent/port_unbound লেখা থাকে। পোর্টের
  //   কাছে শিশুর তথ্য, গোপন মান বা বিবরণের লেখা যায় না।
  constructor({ now = () => Date.now(), writesEnabled = true,
    notificationPort = null, notificationTimeoutMs = 10000,
    rateLimit = { limit: 60, windowSec: 60 },
    maxIncidentRows = 5000, maxAuditRows = 5000,
    maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.notificationPort = notificationPort;
    this.notificationTimeoutMs = notificationTimeoutMs;
    this.rateLimit = rateLimit;
    this.maxIncidentRows = maxIncidentRows;
    this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.incidents = []; this.incidentsDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.hits = new Map(); this.idempotency = new Map();
    this.seq = 0;
  }
  get notificationBound() {
    return typeof this.notificationPort === "function";
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !INCIDENT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body, allow = []) {
    if (!isObj(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY)
      if (f in body && !allow.includes(f)) fail("FORBIDDEN_FIELD");
    assertNoDangerousKeys(body);
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #at() { return new Date(this.now()).toISOString(); }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, at: this.#at(), tenantId,
      actorId, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #rateCheck(a) {
    const key = `${a.tenantId}\0${a.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      const retryAfterSec = Math.max(1, Math.ceil(
        (hits[0] + this.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.hits.set(key, hits);
      this.#audit(a.tenantId, a.actorId, "incident.create", null,
        "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }
  #find(a, incidentId) {
    const inc = this.incidents.find((x) => x.id === incidentId
      && x.tenantId === a.tenantId);
    if (!inc) fail("NOT_FOUND", 404);
    return inc;
  }
  // append-only সময়রেখা: প্রতিটি ভুক্তি আগের hash-এর সঙ্গে বাঁধা।
  // বদল/মোছার পদ্ধতিই নেই; সংশোধন correction ভুক্তি হিসেবে আসে।
  #appendTimeline(inc, a, kind, note, extra = {}) {
    const prev = inc.timeline.at(-1) ?? null;
    const entry = { seq: inc.timeline.length + 1, at: this.#at(),
      kind, actorId: a.actorId, role: a.role, note,
      from: extra.from ?? null, to: extra.to ?? null,
      prevHash: prev ? prev.hash : null };
    entry.hash = hashText(JSON.stringify([inc.id, entry.seq,
      entry.at, kind, a.actorId, note, entry.from, entry.to,
      entry.prevHash]));
    inc.timeline.push(entry);
    return entry;
  }
  async #notify(inc, event, recipientType) {
    const record = { event, recipientType, status: "not_sent",
      reason: "port_unbound", deliveryRef: null, at: this.#at() };
    if (this.notificationBound) {
      let timer;
      try {
        const res = await Promise.race([
          Promise.resolve().then(() => this.notificationPort({
            event, incidentId: inc.id, severity: inc.severity,
            status: inc.status, recipientType })),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("timeout")),
              this.notificationTimeoutMs);
          }),
        ]);
        if (isObj(res) && res.delivered === true) {
          record.status = "sent"; record.reason = null;
          record.deliveryRef = typeof res.id === "string"
            && res.id.length <= 120 ? res.id : null;
        } else record.reason = "port_declined";
      } catch { record.reason = "port_failed"; }
      finally { clearTimeout(timer); }
    }
    inc.notifications.push(record);
    return { ...record, messages: notificationMessages(record.status) };
  }
  #requireCommander(a, inc) {
    if (!inc.commanderId) fail("COMMANDER_REQUIRED", 409);
    if (a.role !== "incident_commander" || a.actorId !== inc.commanderId)
      fail("NOT_COMMANDER", 403);
  }
  #childPending(inc) {
    return inc.escalation?.status === "pending";
  }

  // ---- ঘটনা খোলা ----
  async createIncident(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const title = cleanText(body.title, 160);
    const summary = cleanText(body.summary, 2000);
    if (!title || !summary) fail("VALIDATION");
    if (!INCIDENT_CATEGORIES.includes(body.category)) fail("VALIDATION");
    if (!SEVERITIES.includes(body.severity)) fail("VALIDATION");
    if (body.childSafety != null
      && typeof body.childSafety !== "boolean") fail("VALIDATION");
    const relatedIncidentId = body.relatedIncidentId ?? null;
    if (relatedIncidentId != null
      && !this.incidents.some((x) => x.id === relatedIncidentId
        && x.tenantId === a.tenantId)) fail("VALIDATION");
    const childSafety = body.category === "child_safety"
      || body.childSafety === true;
    // শিশু-নিরাপত্তায় গুরুত্বের মেঝে high — কম দিয়ে খুললেও ওঠে,
    // আর ওঠার কথা সময়রেখায় লেখা থাকে, চুপচাপ নয়।
    const severity = childSafety
      && SEVERITY_RANK[body.severity] < SEVERITY_RANK.high
      ? "high" : body.severity;
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const payloadHash = hashText(JSON.stringify([a.tenantId,
      a.actorId, title, summary, body.category, body.severity,
      childSafety, relatedIncidentId]));
    if (idem) {
      const prior = this.idempotency.get(
        `${a.tenantId}\0${a.actorId}\0${idem}`);
      if (prior) {
        if (prior.payloadHash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", 409);
        const inc = this.incidents.find((x) => x.id === prior.incidentId
          && x.tenantId === a.tenantId);
        if (inc) return { ...this.#publicIncident(inc), duplicate: true };
      }
    }
    this.#rateCheck(a);
    const inc = { id: "inc_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, reporterId: a.actorId, title, summary,
      category: body.category, severity, peakSeverity: severity,
      declaredSeverity: body.severity, status: "reported",
      commanderId: null, childSafety, relatedIncidentId,
      escalation: childSafety ? { status: "pending",
        raisedBy: a.actorId, reason: "declared_at_creation",
        clearedBy: null, clearNote: null } : null,
      timeline: [], statusUpdates: [], actions: [],
      postmortem: null, notifications: [], createdAt: this.#at() };
    this.incidents.push(inc);
    if (this.incidents.length > this.maxIncidentRows) {
      this.incidents.splice(0,
        this.incidents.length - this.maxIncidentRows);
      this.incidentsDropped += 1;
    }
    this.#appendTimeline(inc, a, "created", summary);
    if (severity !== body.severity)
      this.#appendTimeline(inc, a, "severity_change",
        "শিশু-নিরাপত্তার মেঝে অনুযায়ী গুরুত্ব high করা হলো।",
        { from: body.severity, to: severity });
    if (childSafety)
      this.#appendTimeline(inc, a, "child_safety_escalation",
        "শিশু-নিরাপত্তা উত্থাপন খোলা হলো; কর্মকর্তার ছাড়পত্র লাগবে।");
    this.#audit(a.tenantId, a.actorId, "incident.create", inc.id,
      severity);
    if (idem) {
      this.idempotency.set(`${a.tenantId}\0${a.actorId}\0${idem}`,
        { payloadHash, incidentId: inc.id });
      while (this.idempotency.size > this.maxIdempotencyEntries)
        this.idempotency.delete(this.idempotency.keys().next().value);
    }
    const notification = await this.#notify(inc, "incident.created",
      childSafety ? "child_safety_officer" : "support");
    return { ...this.#publicIncident(inc), duplicate: false,
      notification };
  }

  listIncidents(actor, { status = null, severity = null,
    category = null } = {}) {
    const a = this.#actor(actor);
    if (status != null && !INCIDENT_STATUSES.includes(status))
      fail("VALIDATION");
    if (severity != null && !SEVERITIES.includes(severity))
      fail("VALIDATION");
    if (category != null && !INCIDENT_CATEGORIES.includes(category))
      fail("VALIDATION");
    const rows = this.incidents.filter((x) => x.tenantId === a.tenantId
      && (status == null || x.status === status)
      && (severity == null || x.severity === severity)
      && (category == null || x.category === category));
    // একসঙ্গে দুটি ঘটনা হলে গুরুত্ব অনুযায়ী অগ্রাধিকার সাজানো।
    rows.sort((x, y) => SEVERITY_RANK[y.severity]
      - SEVERITY_RANK[x.severity]
      || x.createdAt.localeCompare(y.createdAt));
    return { incidents: rows.map((x) => this.#publicIncident(x)),
      total: rows.length, dropped: this.incidentsDropped,
      notificationBound: this.notificationBound };
  }
  incidentDetail(actor, incidentId) {
    const a = this.#actor(actor);
    return this.#publicIncident(this.#find(a, incidentId));
  }
  timeline(actor, incidentId) {
    const a = this.#actor(actor);
    const inc = this.#find(a, incidentId);
    return { incidentId: inc.id,
      entries: inc.timeline.map((e) => ({ ...e })),
      total: inc.timeline.length, appendOnly: true };
  }
  verifyTimeline(actor, incidentId) {
    const a = this.#actor(actor);
    const inc = this.#find(a, incidentId);
    let prevHash = null;
    for (const e of inc.timeline) {
      const expected = hashText(JSON.stringify([inc.id, e.seq, e.at,
        e.kind, e.actorId, e.note, e.from, e.to, e.prevHash]));
      if (e.prevHash !== prevHash || e.hash !== expected)
        return { incidentId: inc.id, valid: false,
          entries: inc.timeline.length, brokenAtSeq: e.seq };
      prevHash = e.hash;
    }
    return { incidentId: inc.id, valid: true,
      entries: inc.timeline.length, brokenAtSeq: null };
  }
  addTimelineEntry(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    if (!USER_TIMELINE_KINDS.includes(body.kind)) fail("VALIDATION");
    const note = cleanText(body.note, 1000);
    if (!note) fail("VALIDATION");
    if (inc.status === "closed" && body.kind !== "correction")
      fail("INVALID_TRANSITION", 409);
    const entry = this.#appendTimeline(inc, a, body.kind, note);
    this.#audit(a.tenantId, a.actorId, "incident.timeline.add",
      inc.id, body.kind);
    return { incidentId: inc.id, entry: { ...entry } };
  }

  // ---- commander ----
  assignCommander(actor, incidentId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["commanderId"]); this.#writable();
    // commanderId এখানে ইনপুট; সাধারণ নিষিদ্ধ-তালিকা থেকে আলাদা
    // করে যাচাই হয় বলে body সরাসরি পড়া হচ্ছে।
    const inc = this.#find(a, incidentId);
    if (inc.status === "closed") fail("INVALID_TRANSITION", 409);
    const commanderId = body.commanderId;
    if (!ID_RE.test(commanderId ?? "")) fail("VALIDATION");
    const reason = body.reason == null ? null
      : cleanText(body.reason, 500);
    if (body.reason != null && !reason) fail("VALIDATION");
    const selfClaim = !inc.commanderId
      && a.role === "incident_commander" && commanderId === a.actorId;
    const byAdmin = a.role === "super_admin";
    const byCurrent = inc.commanderId === a.actorId
      && a.role === "incident_commander";
    if (!selfClaim && !byAdmin && !byCurrent) fail("FORBIDDEN", 403);
    if (inc.commanderId && inc.commanderId !== commanderId && !reason)
      fail("VALIDATION");
    const from = inc.commanderId;
    inc.commanderId = commanderId;
    this.#appendTimeline(inc, a, "commander_change",
      reason ?? "দায়িত্বপ্রাপ্ত commander ঠিক করা হলো।",
      { from, to: commanderId });
    this.#audit(a.tenantId, a.actorId, "incident.commander.assign",
      inc.id, commanderId);
    return this.#publicIncident(inc);
  }

  // ---- অবস্থা-জীবনচক্র ----
  async transition(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    const to = body.to;
    if (!INCIDENT_STATUSES.includes(to)) fail("VALIDATION");
    const note = cleanText(body.note, 1000);
    if (!note) fail("VALIDATION");
    if (!TRANSITIONS[inc.status].includes(to))
      fail("INVALID_TRANSITION", 409);
    if (to === "triaged") {
      if (!inc.commanderId) {
        if (a.role !== "incident_commander")
          fail("COMMANDER_REQUIRED", 409);
        inc.commanderId = a.actorId;
        this.#appendTimeline(inc, a, "commander_change",
          "triage-এর সময় commander দায়িত্ব নিলেন।",
          { from: null, to: a.actorId });
      } else this.#requireCommander(a, inc);
    } else this.#requireCommander(a, inc);
    if (to === "resolved") {
      if (this.#childPending(inc))
        fail("CHILD_ESCALATION_PENDING", 409);
      if (inc.status === "contained"
        && SEVERITY_RANK[inc.severity] >= SEVERITY_RANK.high)
        fail("INVALID_TRANSITION", 409);
    }
    if (to === "closed") {
      if (this.#childPending(inc))
        fail("CHILD_ESCALATION_PENDING", 409);
      if (inc.postmortem?.status !== "approved")
        fail("POSTMORTEM_REQUIRED", 409);
      if (inc.actions.some((x) => x.status === "open"))
        fail("ACTIONS_OPEN", 409);
      if ((SEVERITY_RANK[inc.peakSeverity] >= SEVERITY_RANK.high
        || inc.childSafety)
        && !inc.statusUpdates.some((u) => u.visibility === "public"))
        fail("PUBLIC_UPDATE_REQUIRED", 409);
    }
    const from = inc.status;
    const reopening = from === "resolved" && to === "contained";
    inc.status = to;
    if (reopening && inc.postmortem?.status === "approved")
      inc.postmortem.status = "draft";
    this.#appendTimeline(inc, a, "status_change", note, { from, to });
    this.#audit(a.tenantId, a.actorId, "incident.transition", inc.id,
      `${from}->${to}`);
    let notification = null;
    if (to === "resolved" || to === "closed")
      notification = await this.#notify(inc,
        to === "resolved" ? "incident.resolved" : "incident.closed",
        "support");
    return { ...this.#publicIncident(inc), notification };
  }

  // ---- গুরুত্ব বদল ----
  async changeSeverity(actor, incidentId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    if (inc.status === "closed") fail("INVALID_TRANSITION", 409);
    const to = body.severity;
    if (!SEVERITIES.includes(to) || to === inc.severity)
      fail("VALIDATION");
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const raising = SEVERITY_RANK[to] > SEVERITY_RANK[inc.severity];
    if (!raising) {
      if (inc.childSafety
        && SEVERITY_RANK[to] < SEVERITY_RANK.high)
        fail("SEVERITY_FLOOR", 409);
      if (this.#childPending(inc))
        fail("CHILD_ESCALATION_PENDING", 409);
      if (inc.severity === "critical") {
        if (a.role !== "security_reviewer")
          fail("SEVERITY_DOWNGRADE_BLOCKED", 403);
      } else this.#requireCommander(a, inc);
    }
    const from = inc.severity;
    inc.severity = to;
    if (SEVERITY_RANK[to] > SEVERITY_RANK[inc.peakSeverity])
      inc.peakSeverity = to;
    this.#appendTimeline(inc, a, "severity_change", reason,
      { from, to });
    this.#audit(a.tenantId, a.actorId, "incident.severity.change",
      inc.id, `${from}->${to}`);
    const notification = raising
      ? await this.#notify(inc, "incident.severity_raised", "support")
      : null;
    return { ...this.#publicIncident(inc), notification };
  }

  // ---- শিশু-নিরাপত্তা উত্থাপন ----
  // লেখা বন্ধ থাকলেও চলে। শিশুর পরিচয় ইনপুটেই নিষিদ্ধ।
  async escalateChildSafety(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const inc = this.#find(a, incidentId);
    if (inc.status === "closed") fail("INVALID_TRANSITION", 409);
    if (this.#childPending(inc))
      fail("CHILD_ESCALATION_PENDING", 409);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    inc.childSafety = true;
    inc.escalation = { status: "pending", raisedBy: a.actorId,
      reason, clearedBy: null, clearNote: null };
    if (SEVERITY_RANK[inc.severity] < SEVERITY_RANK.high) {
      const from = inc.severity; inc.severity = "high";
      if (SEVERITY_RANK[inc.peakSeverity] < SEVERITY_RANK.high)
        inc.peakSeverity = "high";
      this.#appendTimeline(inc, a, "severity_change",
        "শিশু-নিরাপত্তার মেঝে অনুযায়ী গুরুত্ব high করা হলো।",
        { from, to: "high" });
    }
    this.#appendTimeline(inc, a, "child_safety_escalation", reason);
    this.#audit(a.tenantId, a.actorId,
      "incident.child_safety.escalate", inc.id, "pending");
    const notification = await this.#notify(inc,
      "incident.child_safety_escalated", "child_safety_officer");
    return { ...this.#publicIncident(inc), notification };
  }
  async clearChildSafety(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const inc = this.#find(a, incidentId);
    if (!this.#childPending(inc)) fail("VALIDATION");
    if (a.role !== "child_safety_officer"
      || a.actorId === inc.escalation.raisedBy)
      fail("CHILD_CLEAR_FORBIDDEN", 403);
    const note = cleanText(body.note, 1000);
    if (!note) fail("VALIDATION");
    inc.escalation.status = "cleared";
    inc.escalation.clearedBy = a.actorId;
    inc.escalation.clearNote = note;
    this.#appendTimeline(inc, a, "child_safety_clearance", note);
    this.#audit(a.tenantId, a.actorId,
      "incident.child_safety.clear", inc.id, "cleared");
    const notification = await this.#notify(inc,
      "incident.child_safety_cleared", "support");
    return { ...this.#publicIncident(inc), notification };
  }

  // ---- অবস্থা-বার্তা (কী হয়েছে, প্রভাব, করণীয় — দুই ভাষায়) ----
  async publishStatusUpdate(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    if (!["public", "internal"].includes(body.visibility))
      fail("VALIDATION");
    const fields = {};
    for (const f of ["titleBn", "titleEn", "impactBn", "impactEn",
      "nextStepBn", "nextStepEn"]) {
      fields[f] = cleanText(body[f], 1000);
      if (!fields[f]) fail("VALIDATION");
    }
    if (body.visibility === "public") {
      if (this.#childPending(inc)
        && a.role !== "child_safety_officer")
        fail("CHILD_ESCALATION_PENDING", 409);
      if (a.role !== "incident_commander" && a.role !== "support"
        && a.role !== "child_safety_officer")
        fail("FORBIDDEN", 403);
    }
    const update = { id: "upd_" + randomBytes(9).toString("base64url"),
      visibility: body.visibility, ...fields, actorId: a.actorId,
      at: this.#at() };
    inc.statusUpdates.push(update);
    this.#appendTimeline(inc, a, "status_update",
      body.visibility === "public"
        ? "ব্যবহারকারীর জন্য অবস্থা-বার্তা প্রকাশ করা হলো।"
        : "অভ্যন্তরীণ অবস্থা-বার্তা লেখা হলো।");
    this.#audit(a.tenantId, a.actorId, "incident.status_update",
      inc.id, body.visibility);
    const notification = body.visibility === "public"
      ? await this.#notify(inc, "incident.status_published",
        "subscribers") : null;
    return { incidentId: inc.id, update: { ...update }, notification };
  }
  listStatusUpdates(actor, incidentId) {
    const a = this.#actor(actor);
    const inc = this.#find(a, incidentId);
    return { incidentId: inc.id,
      updates: inc.statusUpdates.map((u) => ({ ...u })),
      total: inc.statusUpdates.length };
  }
  // জনসাধারণের অবস্থা-পৃষ্ঠা: শুধু public বার্তা; শিশু-নিরাপত্তা
  // ঘটনার শিরোনাম/শ্রেণি দেখানো হয় না, অভ্যন্তরীণ কিছুই নয়।
  publicStatus(actor) {
    const a = this.#actor(actor);
    const rows = this.incidents
      .filter((x) => x.tenantId === a.tenantId
        && x.statusUpdates.some((u) => u.visibility === "public"));
    return { incidents: rows.map((inc) => ({
      incidentId: inc.id, status: inc.status,
      statusLabel: statusMessages(inc.status),
      severity: inc.severity,
      severityLabel: severityMessages(inc.severity),
      title: inc.childSafety ? null : inc.title,
      category: inc.childSafety ? null : inc.category,
      updates: inc.statusUpdates
        .filter((u) => u.visibility === "public")
        .map((u) => ({ titleBn: u.titleBn, titleEn: u.titleEn,
          impactBn: u.impactBn, impactEn: u.impactEn,
          nextStepBn: u.nextStepBn, nextStepEn: u.nextStepEn,
          at: u.at })),
    })), total: rows.length };
  }

  // ---- postmortem ও পুনরাবৃত্তি-রোধী কাজ ----
  submitPostmortem(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    this.#requireCommander(a, inc);
    if (inc.status !== "resolved") fail("INVALID_TRANSITION", 409);
    if (!["confirmed", "suspected", "unknown"]
      .includes(body.causeConfidence)) fail("VALIDATION");
    const fields = {};
    for (const f of ["rootCause", "impact", "detection",
      "preventionSummary"]) {
      fields[f] = cleanText(body[f], 4000);
      if (!fields[f]) fail("VALIDATION");
    }
    inc.postmortem = { ...fields,
      causeConfidence: body.causeConfidence, authorId: a.actorId,
      status: "draft", approvedBy: null, at: this.#at() };
    this.#appendTimeline(inc, a, "postmortem",
      "postmortem জমা দেওয়া হলো; অনুমোদন বাকি।");
    this.#audit(a.tenantId, a.actorId, "incident.postmortem.submit",
      inc.id, body.causeConfidence);
    return this.#publicIncident(inc);
  }
  approvePostmortem(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    if (!inc.postmortem || inc.postmortem.status !== "draft")
      fail("POSTMORTEM_REQUIRED", 409);
    if (!["security_reviewer", "super_admin"].includes(a.role)
      || a.actorId === inc.postmortem.authorId
      || a.actorId === inc.commanderId)
      fail("POSTMORTEM_SELF_APPROVAL", 403);
    if (inc.postmortem.causeConfidence !== "confirmed")
      fail("POSTMORTEM_CAUSE_UNCONFIRMED", 409);
    if ((SEVERITY_RANK[inc.peakSeverity] >= SEVERITY_RANK.high
      || inc.childSafety) && inc.actions.length === 0)
      fail("ACTIONS_OPEN", 409);
    const note = body.note == null ? null : cleanText(body.note, 500);
    if (body.note != null && !note) fail("VALIDATION");
    inc.postmortem.status = "approved";
    inc.postmortem.approvedBy = a.actorId;
    this.#appendTimeline(inc, a, "postmortem",
      note ?? "postmortem অনুমোদিত হলো।");
    this.#audit(a.tenantId, a.actorId, "incident.postmortem.approve",
      inc.id, "approved");
    return this.#publicIncident(inc);
  }
  addAction(actor, incidentId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    this.#requireCommander(a, inc);
    if (inc.status === "closed") fail("INVALID_TRANSITION", 409);
    const title = cleanText(body.title, 300);
    if (!title || !ID_RE.test(body.ownerId ?? "")) fail("VALIDATION");
    const action = { id: "act_" + randomBytes(9).toString("base64url"),
      title, ownerId: body.ownerId, status: "open",
      evidenceNote: null, decidedBy: null, at: this.#at() };
    inc.actions.push(action);
    this.#appendTimeline(inc, a, "action",
      `পুনরাবৃত্তি-রোধী কাজ যোগ হলো: ${title}`);
    this.#audit(a.tenantId, a.actorId, "incident.action.add",
      inc.id, action.id);
    return { incidentId: inc.id, action: { ...action } };
  }
  #findAction(inc, actionId) {
    const action = inc.actions.find((x) => x.id === actionId);
    if (!action) fail("NOT_FOUND", 404);
    if (action.status !== "open") fail("ACTION_ALREADY_CLOSED", 409);
    return action;
  }
  completeAction(actor, incidentId, actionId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    const action = this.#findAction(inc, actionId);
    if (a.actorId !== action.ownerId
      && a.actorId !== inc.commanderId) fail("FORBIDDEN", 403);
    const evidence = cleanText(body.evidenceNote, 1000);
    if (!evidence) fail("VALIDATION");
    action.status = "done"; action.evidenceNote = evidence;
    action.decidedBy = a.actorId;
    this.#appendTimeline(inc, a, "action",
      `কাজ শেষ হলো: ${action.title}`);
    this.#audit(a.tenantId, a.actorId, "incident.action.complete",
      inc.id, action.id);
    return { incidentId: inc.id, action: { ...action } };
  }
  waiveAction(actor, incidentId, actionId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const inc = this.#find(a, incidentId);
    const action = this.#findAction(inc, actionId);
    if (!["security_reviewer", "super_admin"].includes(a.role)
      || a.actorId === action.ownerId) fail("FORBIDDEN", 403);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    action.status = "waived"; action.evidenceNote = reason;
    action.decidedBy = a.actorId;
    this.#appendTimeline(inc, a, "action",
      `কাজ মওকুফ হলো: ${action.title}`);
    this.#audit(a.tenantId, a.actorId, "incident.action.waive",
      inc.id, action.id);
    return { incidentId: inc.id, action: { ...action } };
  }

  #publicIncident(inc) {
    return { incidentId: inc.id, title: inc.title,
      summary: inc.summary, category: inc.category,
      categoryLabel: categoryMessages(inc.category),
      severity: inc.severity,
      severityLabel: severityMessages(inc.severity),
      declaredSeverity: inc.declaredSeverity,
      peakSeverity: inc.peakSeverity, status: inc.status,
      statusLabel: statusMessages(inc.status),
      reporterId: inc.reporterId, commanderId: inc.commanderId,
      childSafety: inc.childSafety,
      childSafetyEscalation: inc.escalation
        ? { ...inc.escalation } : null,
      relatedIncidentId: inc.relatedIncidentId,
      timelineCount: inc.timeline.length,
      statusUpdates: inc.statusUpdates.map((u) => ({ ...u })),
      actions: inc.actions.map((x) => ({ ...x })),
      postmortem: inc.postmortem ? { ...inc.postmortem } : null,
      notifications: inc.notifications.map((n) => ({ ...n,
        messages: notificationMessages(n.status) })),
      notificationBound: this.notificationBound,
      createdAt: inc.createdAt };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" && a.role !== "security_reviewer")
      fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows.map((r) => ({ ...r })), total: rows.length,
      dropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.incidents.filter((x) => x.tenantId === a.tenantId);
    const byStatus = Object.fromEntries(
      INCIDENT_STATUSES.map((s) => [s, 0]));
    const bySeverity = Object.fromEntries(
      SEVERITIES.map((s) => [s, 0]));
    let notificationsSent = 0, notificationsNotSent = 0;
    for (const inc of rows) {
      byStatus[inc.status] += 1; bySeverity[inc.severity] += 1;
      for (const n of inc.notifications)
        if (n.status === "sent") notificationsSent += 1;
        else notificationsNotSent += 1;
    }
    return { tenantId: a.tenantId, incidents: rows.length,
      byStatus, bySeverity,
      childSafetyPending: rows.filter((x) => this.#childPending(x)).length,
      openActions: rows.reduce((n, x) => n
        + x.actions.filter((y) => y.status === "open").length, 0),
      notificationsSent, notificationsNotSent,
      notificationBound: this.notificationBound,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
