// ধাপ ৭১৭–৭২০ অ্যাক্সেসিবিলিটি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই চুক্তি।
// প্রতিবেদন অপরিবর্তনীয় ও স্থির যাচাই মাত্র (deviceVerified: false);
// প্রকাশ-গেট সর্বশেষ প্রতিবেদনের critical ফলাফলে আটকায়, কাজ সমাধানের
// দাবিতে নয় — প্রমাণ নতুন অডিট। ছাড় শুধু কর্মীদের, critical-এ নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  SUBJECT_TYPES, SEVERITIES, scanDeclarative, validateElements, runAudit,
} from "./rules.js";

export const ACCESSIBILITY_ROLES = Object.freeze([
  "super_admin", "reviewer", "tenant_admin", "member",
]);
export const TASK_STATES = Object.freeze([
  "open", "in_progress", "resolved", "waived",
]);
export const FONT_SCALES = Object.freeze([1, 1.25, 1.5, 2]);
export const DEFAULT_PREFERENCES = Object.freeze({
  reducedMotion: false, fontScale: 1, highContrast: false,
  announcements: true, focusHighlight: true,
});
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "ownerId", "owner_id", "status", "state", "approved",
  "published", "publishable", "gate", "gateOk", "critical", "findings",
  "checks", "passed", "failed", "staticOnly", "deviceVerified",
  "screenReaderVerified", "keyboardVerified", "live", "isAdmin",
  "superAdmin", "auditChain", "writesEnabled", "killSwitch",
  "createdBy", "waivedBy", "resolvedBy"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[<>\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class AccessibilityChecksService {
  constructor({ writesEnabled = true, killSwitch = null,
    maxReportsPerTenant = 500, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.maxReportsPerTenant = maxReportsPerTenant;
    this.maxAuditRows = maxAuditRows;
    this.reports = new Map();       // reportId -> record
    this.tasks = new Map();         // taskId -> record
    this.preferences = new Map();   // tenantId\0actorId -> prefs
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !ACCESSIBILITY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
  }
  #staff(actor) {
    return actor.role === "super_admin" || actor.role === "reviewer";
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try {
        return this.killSwitch.isEnabled("accessibility_checks") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #subject(body) {
    if (!SUBJECT_TYPES.includes(body.subjectType)
      || !SLUG_RE.test(body.subjectId ?? "")
      || !VERSION_RE.test(body.subjectVersion ?? ""))
      fail("VALIDATION");
    return { subjectType: body.subjectType, subjectId: body.subjectId,
      subjectVersion: body.subjectVersion };
  }
  #reportView(rec) {
    return structuredClone({
      reportId: rec.reportId, tenantId: rec.tenantId,
      subjectType: rec.subjectType, subjectId: rec.subjectId,
      subjectVersion: rec.subjectVersion, createdBy: rec.createdBy,
      checks: rec.result.checks, passed: rec.result.passed,
      failed: rec.result.failed, bySeverity: rec.result.bySeverity,
      findings: rec.result.findings,
      publishable: rec.result.publishable,
      declarationHash: rec.declarationHash, elementCount: rec.elementCount,
      staticOnly: true, deviceVerified: false,
      screenReaderVerified: false, keyboardVerified: false, live: false,
    });
  }
  #visibleReport(actor, reportId) {
    const rec = this.reports.get(reportId);
    // অন্য প্রতিষ্ঠানের প্রতিবেদন নেই বলেই উত্তর, অস্তিত্বও ফাঁস নয়।
    if (!rec || (!this.#staff(actor) && rec.tenantId !== actor.tenantId))
      fail("NOT_FOUND", 404);
    return rec;
  }
  #taskView(rec) { return structuredClone(rec); }
  #visibleTask(actor, taskId) {
    const rec = this.tasks.get(taskId);
    if (!rec || (!this.#staff(actor) && rec.tenantId !== actor.tenantId))
      fail("NOT_FOUND", 404);
    return rec;
  }

  // ---- অডিট: ঘোষণা থেকে অপরিবর্তনীয় প্রতিবেদন ও সংশোধন কাজ ----
  createAudit(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["subjectType", "subjectId", "subjectVersion",
      "elements", "idempotencyKey"]);
    this.#writable();
    const subject = this.#subject(body);
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    scanDeclarative(body.elements, "elements");
    const errors = validateElements(body.elements);
    if (errors.length) fail("INVALID_ELEMENT", 422, { errors });
    const hash = digest({ subject, elements: body.elements });
    const idemKey = body.idempotencyKey
      ? `${actor.tenantId}\0${actor.actorId}\0${body.idempotencyKey}` : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return this.#reportView(this.reports.get(prior.reportId));
    }
    const own = [...this.reports.values()]
      .filter((r) => r.tenantId === actor.tenantId).length;
    if (own >= this.maxReportsPerTenant) fail("LIMIT_REACHED", 409);
    const result = runAudit(body.elements);
    const reportId = `a11y-${++this.seq}`;
    const rec = { reportId, tenantId: actor.tenantId, ...subject,
      createdBy: actor.actorId, result, declarationHash: hash,
      elementCount: body.elements.length, seq: this.seq };
    this.reports.set(reportId, rec);
    for (const f of result.findings) {
      const taskId = `task-${++this.seq}`;
      this.tasks.set(taskId, {
        taskId, reportId, tenantId: actor.tenantId,
        subjectType: subject.subjectType, subjectId: subject.subjectId,
        subjectVersion: subject.subjectVersion,
        ruleId: f.ruleId, wcag: f.wcag, elementId: f.elementId,
        severity: f.severity, messages: f.messages,
        status: "open", assigneeId: null, revision: 1,
        resolutionNote: null, waiveReason: null, waivedBy: null,
      });
    }
    if (idemKey)
      this.idempotency.set(idemKey, { hash, reportId });
    this.#audit(actor, "accessibility.audit_created", reportId);
    return this.#reportView(rec);
  }
  listReports(actor, filter = {}) {
    this.#actor(actor);
    let rows = [...this.reports.values()]
      .filter((r) => this.#staff(actor) || r.tenantId === actor.tenantId);
    if (filter.subjectType !== undefined) {
      if (!SUBJECT_TYPES.includes(filter.subjectType)) fail("VALIDATION");
      rows = rows.filter((r) => r.subjectType === filter.subjectType);
    }
    if (filter.subjectId !== undefined)
      rows = rows.filter((r) => r.subjectId === filter.subjectId);
    rows.sort((a, b) => b.seq - a.seq);
    return { reports: rows.map((r) => this.#reportView(r)),
      total: rows.length, staticOnly: true, deviceVerified: false };
  }
  getReport(actor, reportId) {
    this.#actor(actor);
    return this.#reportView(this.#visibleReport(actor, reportId));
  }

  // ---- প্রকাশ-গেট: সর্বশেষ প্রতিবেদনের critical-এ আটকায় ----
  publishGate(actor, query = {}) {
    this.#actor(actor);
    const subject = this.#subject(query);
    const rows = [...this.reports.values()]
      .filter((r) => r.subjectType === subject.subjectType
        && r.subjectId === subject.subjectId
        && r.subjectVersion === subject.subjectVersion
        && (this.#staff(actor) || r.tenantId === actor.tenantId))
      .sort((a, b) => b.seq - a.seq);
    if (!rows.length)
      return { ...subject, publishable: false, code: "NO_REPORT",
        reportId: null, critical: null, major: null, minor: null,
        staticOnly: true, deviceVerified: false, live: false };
    const latest = rows[0];
    const { critical, major, minor } = latest.result.bySeverity;
    return { ...subject, publishable: critical === 0,
      code: critical === 0 ? "GATE_PASSED" : "GATE_FAILED",
      reportId: latest.reportId, critical, major, minor,
      checks: latest.result.checks, passed: latest.result.passed,
      staticOnly: true, deviceVerified: false,
      screenReaderVerified: false, keyboardVerified: false, live: false };
  }
  assertPublishable(actor, query = {}) {
    const gate = this.publishGate(actor, query);
    if (!gate.publishable)
      fail(gate.code, 422, { reportId: gate.reportId,
        critical: gate.critical });
    return gate;
  }

  // ---- সংশোধন কাজ ----
  listTasks(actor, filter = {}) {
    this.#actor(actor);
    let rows = [...this.tasks.values()]
      .filter((t) => this.#staff(actor) || t.tenantId === actor.tenantId);
    if (filter.status !== undefined) {
      if (!TASK_STATES.includes(filter.status)) fail("VALIDATION");
      rows = rows.filter((t) => t.status === filter.status);
    }
    if (filter.severity !== undefined) {
      if (!SEVERITIES.includes(filter.severity)) fail("VALIDATION");
      rows = rows.filter((t) => t.severity === filter.severity);
    }
    if (filter.reportId !== undefined)
      rows = rows.filter((t) => t.reportId === filter.reportId);
    return { tasks: rows.map((t) => this.#taskView(t)),
      total: rows.length };
  }
  getTask(actor, taskId) {
    this.#actor(actor);
    return this.#taskView(this.#visibleTask(actor, taskId));
  }
  #taskChange(actor, taskId, body, allowed, apply) {
    this.#body(body, [...allowed, "expectedRevision"]);
    const rec = this.#visibleTask(actor, taskId);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    apply(rec);
    rec.revision++;
    return this.#taskView(rec);
  }
  assignTask(actor, taskId, body = {}) {
    this.#role(actor, "tenant_admin");
    return this.#taskChange(actor, taskId, body, ["assigneeId"], (rec) => {
      this.#writable();
      if (!["open", "in_progress"].includes(rec.status))
        fail("INVALID_STATE", 409);
      if (!ID_RE.test(body.assigneeId ?? "")) fail("VALIDATION");
      rec.assigneeId = body.assigneeId;
      this.#audit(actor, "accessibility.task_assigned", taskId);
    });
  }
  startTask(actor, taskId, body = {}) {
    this.#role(actor, "tenant_admin");
    return this.#taskChange(actor, taskId, body, [], (rec) => {
      this.#writable();
      if (rec.status !== "open") fail("INVALID_STATE", 409);
      rec.status = "in_progress";
      this.#audit(actor, "accessibility.task_started", taskId);
    });
  }
  resolveTask(actor, taskId, body = {}) {
    this.#role(actor, "tenant_admin");
    // সমাধান নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে। তবে গেট খোলে না —
    // ঠিক হয়েছে কিনা প্রমাণ করবে নতুন অডিট।
    return this.#taskChange(actor, taskId, body, ["note"], (rec) => {
      if (!["open", "in_progress"].includes(rec.status))
        fail("INVALID_STATE", 409);
      if (!isText(body.note, 3, 500)) fail("REASON_REQUIRED");
      rec.status = "resolved"; rec.resolutionNote = body.note.trim();
      this.#audit(actor, "accessibility.task_resolved", taskId);
    });
  }
  reopenTask(actor, taskId, body = {}) {
    this.#role(actor, "tenant_admin");
    return this.#taskChange(actor, taskId, body, [], (rec) => {
      if (!["resolved", "waived"].includes(rec.status))
        fail("INVALID_STATE", 409);
      rec.status = "open"; rec.resolutionNote = null;
      rec.waiveReason = null; rec.waivedBy = null;
      this.#audit(actor, "accessibility.task_reopened", taskId);
    });
  }
  waiveTask(actor, taskId, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    return this.#taskChange(actor, taskId, body, ["reason"], (rec) => {
      this.#writable();
      const report = this.reports.get(rec.reportId);
      if (report?.createdBy === actor.actorId) fail("SELF_WAIVE", 403);
      if (rec.severity === "critical") fail("WAIVE_CRITICAL", 422);
      if (!["open", "in_progress"].includes(rec.status))
        fail("INVALID_STATE", 409);
      if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
      rec.status = "waived"; rec.waiveReason = body.reason.trim();
      rec.waivedBy = actor.actorId;
      this.#audit(actor, "accessibility.task_waived", taskId);
    });
  }

  // ---- নিজের পছন্দ: শুধু নিজের, অন্যের পড়ার পথই নেই ----
  getPreferences(actor) {
    this.#actor(actor);
    const own = this.preferences.get(
      `${actor.tenantId}\0${actor.actorId}`);
    return { preferences: { ...DEFAULT_PREFERENCES, ...(own ?? {}) },
      isDefault: !own };
  }
  setPreferences(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reducedMotion", "fontScale", "highContrast",
      "announcements", "focusHighlight"]);
    // নিজের পছন্দ ব্যবহারকারীর প্রয়োজন: লেখা বন্ধ থাকলেও চলে।
    const next = { ...this.getPreferences(actor).preferences };
    for (const f of ["reducedMotion", "highContrast", "announcements",
      "focusHighlight"])
      if (body[f] !== undefined) {
        if (typeof body[f] !== "boolean") fail("VALIDATION");
        next[f] = body[f];
      }
    if (body.fontScale !== undefined) {
      if (!FONT_SCALES.includes(body.fontScale)) fail("VALIDATION");
      next.fontScale = body.fontScale;
    }
    this.preferences.set(`${actor.tenantId}\0${actor.actorId}`, next);
    this.#audit(actor, "accessibility.preferences_set", actor.actorId);
    return { preferences: { ...next }, isDefault: false };
  }

  screenData(actor) {
    this.#actor(actor);
    const reports = this.listReports(actor).reports.slice(0, 20);
    const tasks = this.listTasks(actor).tasks.slice(0, 50);
    return { role: actor.role, actorId: actor.actorId, reports, tasks,
      preferences: this.getPreferences(actor).preferences,
      writesFrozen: this.#frozen(), auditChain: false,
      staticOnly: true, deviceVerified: false };
  }
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const bySeverity = { critical: 0, major: 0, minor: 0 };
    for (const r of this.reports.values())
      for (const s of SEVERITIES) bySeverity[s] += r.result.bySeverity[s];
    const tasksByStatus = {};
    for (const s of TASK_STATES) tasksByStatus[s] = 0;
    for (const t of this.tasks.values()) tasksByStatus[t.status]++;
    return { reports: this.reports.size, tasks: this.tasks.size,
      bySeverity, tasksByStatus,
      preferences: this.preferences.size,
      writesFrozen: this.#frozen(), auditChain: false,
      staticOnly: true, deviceVerified: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
