// ধাপ ৭৬১–৭৬৫ সতর্কতা সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা ও
// পথ সবাই এই চুক্তি মানে। বিদ্যমান মডিউল ছোঁয়া হয়নি।
//
// মূল নিয়ম (লিখিত, সবার কাছে একই):
// - নিয়ম ঘোষণামূলক (declarative): সংকেতের ধরন, উৎস, সতর্ক ও
//   সংকট সীমা (warning < critical, পূর্ণসংখ্যা), প্রয়োজনীয়
//   নমুনা-সংখ্যা, জানানোর মাধ্যম ও চালু/বন্ধ। সব সংকেতেই বেশি
//   মান মানে বেশি খারাপ; সীমা ছোঁয়া মানে মান >= সীমা।
// - সংকেতের মান শুধু signal port থেকে আসে; অনুরোধের দেহে মান,
//   গুরুত্ব বা অবস্থা পাঠানোই যায় না — ভুয়া সতর্কতা বানানো যায় না।
//   port অসংযুক্ত/ব্যর্থ/অমিল হলে অবস্থা সৎ `unknown`, মান null:
//   শূন্য বা "সুস্থ" সাজানো হয় না, সতর্কতা জ্বলে না, খোলা
//   সতর্কতা বন্ধও হয় না। কখনো মূল্যায়ন না হলেও `unknown`।
// - dedup: এক নিয়মে একটিই খোলা সতর্কতা। বারবার সীমা ছুঁলে একই
//   সতর্কতায় ঘটনা-সংখ্যা বাড়ে, নতুন সতর্কতা/জানানো হয় না।
//   গুরুত্ব বাড়লে (warning -> critical) একই সতর্কতা ঊর্ধ্বে ওঠে
//   ও আবার জানানোর চেষ্টা হয়। মান সীমার নিচে নামলে নিজে বন্ধ;
//   পরে আবার ছুঁলে নতুন সতর্কতা।
// - স্বীকার (ack) ও ঊর্ধ্বে তোলা (escalate, সর্বোচ্চ স্তর ৩) ও
//   হাতে বন্ধ (resolve) — সব কারণ/নথিসহ, অডিটে লেখা।
// - জানানো (notification) port অসংযুক্ত থাকলে প্রতিটি চেষ্টা সৎ
//   `not_sent`; port ব্যর্থ/প্রত্যাখ্যান করলে `failed`। প্রমাণ
//   (providerRef) ছাড়া `sent` কখনো লেখা হয় না। জানানো ব্যর্থ
//   হলেও সতর্কতা জ্বলতে থাকে — সাফল্য সাজানো হয় না।
// - জানানোর পেলোডে গোপন বা ব্যবহারকারীর তথ্য নেই: শুধু
//   সতর্কতার পরিচয়, গুরুত্ব, সংকেতের ধরন, উৎস, মান ও সীমা।
// - সময়-ভিত্তিক কিছু নেই: ক্রম বোঝাতে শুধু ক্রম-সংখ্যা (seq)।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const ALERT_ROLES = Object.freeze(
  ["ops_operator", "ops_manager", "super_admin"]);
export const SIGNAL_TYPES = Object.freeze([
  "health_failure", "error_rate_bps", "latency_ms",
  "queue_backlog", "storage_used_bps", "payment_failure_count"]);
export const SEVERITIES = Object.freeze(["warning", "critical"]);
export const ALERT_STATES = Object.freeze(
  ["firing", "acknowledged", "escalated", "resolved"]);
export const NOTIFY_CHANNELS = Object.freeze(
  ["email", "sms", "push", "webhook"]);
export const MAX_ESCALATION_LEVEL = 3;
const MAX_VALUE = 1_000_000_000_000;
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "isAdmin", "superAdmin", "value", "signalValue", "severity",
  "currentSeverity", "status", "state", "delivered", "sent", "notified",
  "providerRef", "verified", "occurrenceCount", "ackedBy",
  "escalationLevel", "version", "alertRef", "notificationState"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{1,63}$/;
const RANK = { warning: 1, critical: 2 };

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t)
    ? t : null;
};
const cleanRef = (v) =>
  typeof v === "string" && ID_RE.test(v) ? v : null;
const isValue = (v, min = 0) =>
  Number.isSafeInteger(v) && v >= min && v <= MAX_VALUE;
const cleanChannels = (v) => {
  if (v == null) return ["email"];
  if (!Array.isArray(v) || v.length < 1 || v.length > NOTIFY_CHANNELS.length)
    return null;
  if (!v.every((c) => NOTIFY_CHANNELS.includes(c))) return null;
  return new Set(v).size === v.length ? [...v] : null;
};
// সীমা ছোঁয়ার হিসাব এক জায়গায়: মান >= সীমা হলেই সেই গুরুত্ব।
export const severityFor = (value, warningThreshold, criticalThreshold) =>
  value >= criticalThreshold ? "critical"
    : value >= warningThreshold ? "warning" : null;

export class AlertingService {
  // signalPort / notificationPort অসংযুক্ত থাকলে যথাক্রমে অবস্থা
  // `unknown` ও জানানো `not_sent` — ভুয়া সুস্থ/পাঠানো কখনো নয়।
  constructor({ writesEnabled = true, signalPort = null,
    notificationPort = null, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.signalPort = signalPort;
    this.notificationPort = notificationPort;
    this.maxAuditRows = maxAuditRows;
    this.rules = new Map();        // tenant|ruleKey -> rule
    this.alerts = new Map();       // alertRef -> alert
    this.acks = [];                // append-only স্বীকার-নথি
    this.healthChecks = [];        // append-only মূল্যায়ন-নথি
    this.notifications = [];       // append-only জানানোর চেষ্টা
    this.evaluations = new Map();  // tenant|actor|idem -> result
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !ALERT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #manager(a) {
    if (a.role !== "ops_manager" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
  }
  #audit(tenantId, actorId, action, targetRef, outcome) {
    this.audit.push({ seq: ++this.seq, tenantId, actorId, action,
      targetRef, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #ref(prefix) { return prefix + randomBytes(9).toString("base64url"); }
  #ruleKey(tenantId, ruleKey) { return `${tenantId}|${ruleKey}`; }
  #rule(a, ruleKey) {
    const r = typeof ruleKey === "string"
      ? this.rules.get(this.#ruleKey(a.tenantId, ruleKey)) : null;
    if (!r) fail("NOT_FOUND", 404);
    return r;
  }
  #openAlert(rule) {
    return [...this.alerts.values()].find((x) =>
      x.tenantId === rule.tenantId && x.ruleKey === rule.ruleKey
      && x.state !== "resolved") ?? null;
  }
  #ruleView(r) {
    const open = this.#openAlert(r);
    return { ruleKey: r.ruleKey, name: r.name, signalType: r.signalType,
      sourceRef: r.sourceRef, warningThreshold: r.warningThreshold,
      criticalThreshold: r.criticalThreshold,
      requiredSamples: r.requiredSamples, channels: [...r.channels],
      enabled: r.enabled, version: r.version,
      pendingCount: r.pendingCount,
      lastOutcome: r.lastOutcome, lastValue: r.lastValue,
      openAlertRef: open?.ref ?? null };
  }
  #alertView(x) {
    const attempts = this.notifications.filter((n) => n.alertRef === x.ref);
    return { alertRef: x.ref, ruleKey: x.ruleKey,
      signalType: x.signalType, sourceRef: x.sourceRef,
      severity: x.severity, currentSeverity: x.currentSeverity,
      state: x.state, occurrenceCount: x.occurrenceCount,
      firstValue: x.firstValue, lastValue: x.lastValue,
      peakValue: x.peakValue, thresholdValue: x.thresholdValue,
      escalationLevel: x.escalationLevel, ackedBy: x.ackedBy,
      resolution: x.resolution,
      notificationAttempts: attempts.length,
      lastNotificationState: attempts.length
        ? attempts[attempts.length - 1].state : null,
      createdSeq: x.createdSeq };
  }

  // ---- নিয়ম: ঘোষণামূলক, সংস্করণসহ, শুধু ব্যবস্থাপক ----
  upsertRule(actor, ruleKey, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#manager(a);
    if (typeof ruleKey !== "string" || !KEY_RE.test(ruleKey))
      fail("VALIDATION");
    const name = cleanText(body.name, 200);
    const sourceRef = cleanRef(body.sourceRef);
    const reason = cleanText(body.reason, 500);
    const channels = cleanChannels(body.channels);
    const requiredSamples = body.requiredSamples ?? 1;
    if (!name || !sourceRef || !reason || !channels
      || !SIGNAL_TYPES.includes(body.signalType)
      || !isValue(body.warningThreshold, 1)
      || !isValue(body.criticalThreshold, 1)
      || body.warningThreshold >= body.criticalThreshold
      || !Number.isSafeInteger(requiredSamples)
      || requiredSamples < 1 || requiredSamples > 10
      || typeof body.enabled !== "boolean") fail("VALIDATION");
    const existing = this.rules.get(this.#ruleKey(a.tenantId, ruleKey));
    if (existing) {
      if (body.expectedVersion !== existing.version)
        fail("VERSION_CONFLICT", 409,
          { currentVersion: existing.version });
      // খোলা সতর্কতা থাকলে সংকেত/উৎস বদলে dedup ভাঙা যাবে না।
      if ((body.signalType !== existing.signalType
          || sourceRef !== existing.sourceRef)
        && this.#openAlert(existing)) fail("INVALID_STATE", 409);
    } else if (body.expectedVersion != null && body.expectedVersion !== 0) {
      fail("VERSION_CONFLICT", 409, { currentVersion: 0 });
    }
    if (!this.writesEnabled) {
      // kill-switch-এ শুধু নিরাপত্তা-কাজ: সীমা কড়া করা; নিয়ম
      // বন্ধ করা বা সীমা শিথিল করা সুরক্ষা দুর্বল করে, তাই নয়।
      const safe = existing && !(existing.enabled && !body.enabled)
        && body.warningThreshold <= existing.warningThreshold
        && body.criticalThreshold <= existing.criticalThreshold;
      if (!safe) fail("MODULE_DISABLED", 503);
    }
    const rule = existing ?? { tenantId: a.tenantId, ruleKey,
      version: 0, pendingCount: 0, pendingSeverity: null,
      lastOutcome: "unknown", lastValue: null, evaluating: false };
    Object.assign(rule, { name, signalType: body.signalType, sourceRef,
      warningThreshold: body.warningThreshold,
      criticalThreshold: body.criticalThreshold,
      requiredSamples, channels, enabled: body.enabled,
      version: rule.version + 1 });
    if (!body.enabled) { rule.pendingCount = 0; rule.pendingSeverity = null; }
    if (body.enabled && rule.lastOutcome === "disabled") {
      // আবার চালু হলে মূল্যায়নের আগে অবস্থা অজানা, আগের বন্ধ নয়।
      rule.lastOutcome = "unknown"; rule.lastValue = null;
    }
    this.rules.set(this.#ruleKey(a.tenantId, ruleKey), rule);
    this.#audit(a.tenantId, a.actorId,
      existing ? "rule.update" : "rule.create", ruleKey,
      `version-${rule.version}${body.enabled ? "" : "-disabled"}`);
    return { rule: this.#ruleView(rule), created: !existing };
  }
  listRules(actor) {
    const a = this.#actor(actor);
    const rules = [...this.rules.values()]
      .filter((r) => r.tenantId === a.tenantId)
      .sort((x, y) => x.ruleKey.localeCompare(y.ruleKey));
    return { rules: rules.map((r) => this.#ruleView(r)),
      total: rules.length,
      signalBound: typeof this.signalPort === "function",
      notificationBound: typeof this.notificationPort === "function" };
  }

  // ---- জানানো: প্রমাণ ছাড়া sent নয় ----
  async #notify(a, rule, alert, eventType) {
    const made = [];
    for (const channel of rule.channels) {
      const attempt = { seq: ++this.seq, tenantId: a.tenantId,
        alertRef: alert.ref, channel, eventType,
        severity: alert.severity, state: "not_sent",
        reason: "notification_unbound", providerRef: null };
      if (typeof this.notificationPort === "function") {
        try {
          const echo = await this.notificationPort({
            tenantId: a.tenantId, alertRef: alert.ref, channel,
            eventType, severity: alert.severity,
            signalType: alert.signalType, sourceRef: alert.sourceRef,
            value: alert.lastValue, threshold: alert.thresholdValue });
          const providerRef = cleanText(echo?.providerRef, 128);
          if (echo?.delivered === true && providerRef
            && (echo.alertRef == null || echo.alertRef === alert.ref)
            && (echo.channel == null || echo.channel === channel)) {
            attempt.state = "sent"; attempt.reason = null;
            attempt.providerRef = providerRef;
          } else {
            attempt.state = "failed"; attempt.reason = "provider_rejected";
          }
        } catch {
          attempt.state = "failed"; attempt.reason = "notification_error";
        }
      }
      this.notifications.push(attempt);
      made.push({ channel, state: attempt.state, reason: attempt.reason,
        providerRef: attempt.providerRef });
    }
    this.#audit(a.tenantId, a.actorId, "alert.notify", alert.ref,
      made.map((m) => `${m.channel}:${m.state}`).join(","));
    return made;
  }
  #health(rule, outcome, value) {
    const row = { seq: ++this.seq, tenantId: rule.tenantId,
      ruleKey: rule.ruleKey, outcome, value };
    this.healthChecks.push(row);
    rule.lastOutcome = outcome;
    rule.lastValue = value;
    return row;
  }

  // ---- মূল্যায়ন: মান শুধু signal port থেকে ----
  async evaluate(actor, ruleKey, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const rule = this.#rule(a, ruleKey);
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = this.evaluations.get(`${a.tenantId}|${a.actorId}|${idem}`);
      if (dup) {
        if (dup.ruleKey !== ruleKey) fail("INVALID_STATE", 409);
        return { ...dup.result, duplicate: true };
      }
    }
    if (!this.writesEnabled) fail("MODULE_DISABLED", 503);
    if (rule.evaluating) fail("INVALID_STATE", 409);
    const finish = (result) => {
      if (idem) this.evaluations.set(`${a.tenantId}|${a.actorId}|${idem}`,
        { ruleKey, result });
      return { ...result, duplicate: false };
    };
    if (!rule.enabled) {
      this.#health(rule, "disabled", null);
      this.#audit(a.tenantId, a.actorId, "rule.evaluate", ruleKey,
        "disabled");
      return finish({ ruleKey, state: "disabled", value: null,
        severity: null, alert: this.#openAlert(rule)
          ? this.#alertView(this.#openAlert(rule)) : null,
        notificationAttempts: [],
        signalBound: typeof this.signalPort === "function" });
    }
    if (typeof this.signalPort !== "function") {
      this.#health(rule, "unknown", null);
      this.#audit(a.tenantId, a.actorId, "rule.evaluate", ruleKey,
        "unknown-unbound");
      const open = this.#openAlert(rule);
      return finish({ ruleKey, state: "unknown", value: null,
        severity: null, reason: "signal_unbound",
        alert: open ? this.#alertView(open) : null,
        notificationAttempts: [], signalBound: false });
    }
    rule.evaluating = true;
    let echo;
    try {
      echo = await this.signalPort({ tenantId: a.tenantId,
        ruleKey: rule.ruleKey, signalType: rule.signalType,
        sourceRef: rule.sourceRef });
    } catch { echo = null; }
    rule.evaluating = false;
    const valid = echo && typeof echo === "object"
      && echo.verified === true && isValue(echo.value)
      && echo.signalType === rule.signalType
      && echo.sourceRef === rule.sourceRef
      && (echo.ruleKey == null || echo.ruleKey === rule.ruleKey)
      && (echo.tenantId == null || echo.tenantId === a.tenantId);
    if (!valid) {
      // অমিল সংকেতও unknown: খোলা সতর্কতা বন্ধ হয় না, নতুনও নয়।
      this.#health(rule, "unknown", null);
      this.#audit(a.tenantId, a.actorId, "rule.evaluate", ruleKey,
        "unknown-invalid");
      const open = this.#openAlert(rule);
      return finish({ ruleKey, state: "unknown", value: null,
        severity: null, reason: "signal_invalid",
        alert: open ? this.#alertView(open) : null,
        notificationAttempts: [], signalBound: true });
    }
    const value = echo.value;
    const severity = severityFor(value, rule.warningThreshold,
      rule.criticalThreshold);
    this.#health(rule, severity ?? "ok", value);
    const open = this.#openAlert(rule);
    if (!severity) {
      rule.pendingCount = 0; rule.pendingSeverity = null;
      if (open) {
        open.state = "resolved"; open.currentSeverity = null;
        open.resolution = "signal_recovered";
        open.resolvedSeq = this.seq;
        this.#audit(a.tenantId, a.actorId, "alert.resolve", open.ref,
          "signal_recovered");
      }
      this.#audit(a.tenantId, a.actorId, "rule.evaluate", ruleKey, "ok");
      return finish({ ruleKey, state: "ok", value, severity: null,
        alert: open ? this.#alertView(open) : null,
        notificationAttempts: [], signalBound: true });
    }
    if (open) {
      // dedup: একই সতর্কতা, ঘটনা বাড়ে; গুরুত্ব বাড়লেই আবার জানানো।
      open.occurrenceCount += 1;
      open.lastValue = value;
      open.peakValue = Math.max(open.peakValue, value);
      open.currentSeverity = severity;
      let attempts = [];
      if (RANK[severity] > RANK[open.severity]) {
        open.severity = severity;
        open.thresholdValue = severity === "critical"
          ? rule.criticalThreshold : rule.warningThreshold;
        open.escalationLevel = Math.min(MAX_ESCALATION_LEVEL,
          open.escalationLevel + 1);
        attempts = await this.#notify(a, rule, open, "severity_up");
      }
      this.#audit(a.tenantId, a.actorId, "rule.evaluate", ruleKey,
        `dedup-${severity}`);
      return finish({ ruleKey, state: severity, value, severity,
        alert: this.#alertView(open), notificationAttempts: attempts,
        signalBound: true });
    }
    rule.pendingCount += 1;
    if (!rule.pendingSeverity
      || RANK[severity] > RANK[rule.pendingSeverity])
      rule.pendingSeverity = severity;
    if (rule.pendingCount < rule.requiredSamples) {
      this.#audit(a.tenantId, a.actorId, "rule.evaluate", ruleKey,
        `pending-${severity}`);
      return finish({ ruleKey, state: "pending_breach", value, severity,
        pendingCount: rule.pendingCount,
        requiredSamples: rule.requiredSamples, alert: null,
        notificationAttempts: [], signalBound: true });
    }
    const alert = { ref: this.#ref("alr_"), tenantId: a.tenantId,
      ruleKey: rule.ruleKey, signalType: rule.signalType,
      sourceRef: rule.sourceRef, severity: rule.pendingSeverity,
      currentSeverity: severity, state: "firing",
      occurrenceCount: rule.pendingCount, firstValue: value,
      lastValue: value, peakValue: value,
      thresholdValue: rule.pendingSeverity === "critical"
        ? rule.criticalThreshold : rule.warningThreshold,
      escalationLevel: 0, ackedBy: null, resolution: null,
      createdSeq: ++this.seq, resolvedSeq: null, notifying: false };
    this.alerts.set(alert.ref, alert);
    rule.pendingCount = 0; rule.pendingSeverity = null;
    this.#audit(a.tenantId, a.actorId, "alert.fire", alert.ref, severity);
    const attempts = await this.#notify(a, rule, alert, "fired");
    return finish({ ruleKey, state: severity, value, severity,
      alert: this.#alertView(alert), notificationAttempts: attempts,
      signalBound: true });
  }
  async evaluateAll(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const rules = [...this.rules.values()]
      .filter((r) => r.tenantId === a.tenantId && r.enabled)
      .sort((x, y) => x.ruleKey.localeCompare(y.ruleKey));
    const results = [];
    for (const r of rules) results.push(await this.evaluate(a, r.ruleKey));
    return { results, total: results.length,
      unknown: results.filter((r) => r.state === "unknown").length,
      firing: results.filter((r) => r.alert
        && r.alert.state !== "resolved").length };
  }

  // ---- স্বীকার / ঊর্ধ্বে তোলা / হাতে বন্ধ ----
  #alert(a, alertRef) {
    const x = this.alerts.get(alertRef);
    if (!x || x.tenantId !== a.tenantId) {
      this.#audit(a.tenantId, a.actorId, "alert.read",
        typeof alertRef === "string" ? alertRef : null, "denied");
      fail("NOT_FOUND", 404);
    }
    return x;
  }
  acknowledge(actor, alertRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const note = body.note == null ? null : cleanText(body.note, 500);
    if (body.note != null && !note) fail("VALIDATION");
    const x = this.#alert(a, alertRef);
    if (x.state === "resolved") fail("INVALID_STATE", 409);
    if (x.state === "acknowledged")
      return { alert: this.#alertView(x), duplicate: true };
    x.state = "acknowledged"; x.ackedBy = a.actorId;
    this.acks.push({ seq: ++this.seq, tenantId: a.tenantId,
      alertRef: x.ref, actorId: a.actorId, note });
    this.#audit(a.tenantId, a.actorId, "alert.ack", x.ref, "acknowledged");
    return { alert: this.#alertView(x), duplicate: false };
  }
  async escalate(actor, alertRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const x = this.#alert(a, alertRef);
    if (x.state === "resolved" || x.notifying) fail("INVALID_STATE", 409);
    if (x.escalationLevel >= MAX_ESCALATION_LEVEL)
      fail("INVALID_STATE", 409);
    x.escalationLevel += 1;
    x.state = "escalated";
    this.#audit(a.tenantId, a.actorId, "alert.escalate", x.ref,
      `level-${x.escalationLevel}`);
    const rule = this.rules.get(this.#ruleKey(a.tenantId, x.ruleKey));
    x.notifying = true;
    const attempts = await this.#notify(a, rule, x, "escalated");
    x.notifying = false;
    return { alert: this.#alertView(x), notificationAttempts: attempts };
  }
  resolve(actor, alertRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const x = this.#alert(a, alertRef);
    if (x.state === "resolved")
      return { alert: this.#alertView(x), duplicate: true };
    x.state = "resolved"; x.currentSeverity = null;
    x.resolution = "manual"; x.resolvedSeq = ++this.seq;
    this.#audit(a.tenantId, a.actorId, "alert.resolve", x.ref, "manual");
    return { alert: this.#alertView(x), duplicate: false };
  }
  listAlerts(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.state != null && query.state !== ""
      && !ALERT_STATES.includes(query.state)) fail("VALIDATION");
    if (query.severity != null && query.severity !== ""
      && !SEVERITIES.includes(query.severity)) fail("VALIDATION");
    let rows = [...this.alerts.values()]
      .filter((x) => x.tenantId === a.tenantId);
    if (query.state) rows = rows.filter((x) => x.state === query.state);
    if (query.severity)
      rows = rows.filter((x) => x.severity === query.severity);
    rows.sort((x, y) => y.createdSeq - x.createdSeq);
    return { alerts: rows.map((x) => this.#alertView(x)),
      total: rows.length,
      open: rows.filter((x) => x.state !== "resolved").length,
      signalBound: typeof this.signalPort === "function",
      notificationBound: typeof this.notificationPort === "function" };
  }
  alertDetail(actor, alertRef) {
    const a = this.#actor(actor);
    const x = this.#alert(a, alertRef);
    return { alert: this.#alertView(x),
      acknowledgements: this.acks
        .filter((r) => r.alertRef === x.ref)
        .map((r) => ({ seq: r.seq, actorId: r.actorId, note: r.note })),
      notifications: this.notifications
        .filter((n) => n.alertRef === x.ref)
        .map((n) => ({ seq: n.seq, channel: n.channel,
          eventType: n.eventType, severity: n.severity, state: n.state,
          reason: n.reason, providerRef: n.providerRef })) };
  }
  health(actor) {
    const a = this.#actor(actor);
    const rules = [...this.rules.values()]
      .filter((r) => r.tenantId === a.tenantId)
      .sort((x, y) => x.ruleKey.localeCompare(y.ruleKey));
    const rows = rules.map((r) => ({ ruleKey: r.ruleKey,
      signalType: r.signalType, sourceRef: r.sourceRef,
      enabled: r.enabled, state: r.enabled ? r.lastOutcome : "disabled",
      value: r.enabled ? r.lastValue : null,
      warningThreshold: r.warningThreshold,
      criticalThreshold: r.criticalThreshold,
      openAlertRef: this.#openAlert(r)?.ref ?? null }));
    return { health: rows, total: rows.length,
      unknown: rows.filter((r) => r.state === "unknown").length,
      checks: this.healthChecks
        .filter((c) => c.tenantId === a.tenantId).length,
      signalBound: typeof this.signalPort === "function" };
  }
  summary(actor) {
    const a = this.#actor(actor);
    const rules = [...this.rules.values()]
      .filter((r) => r.tenantId === a.tenantId);
    const alerts = [...this.alerts.values()]
      .filter((x) => x.tenantId === a.tenantId);
    const notes = this.notifications
      .filter((n) => n.tenantId === a.tenantId);
    const count = (rows, key, v) => rows.filter((r) => r[key] === v).length;
    return { rules: rules.length,
      enabledRules: rules.filter((r) => r.enabled).length,
      unknownRules: rules.filter((r) => r.enabled
        && r.lastOutcome === "unknown").length,
      alerts: alerts.length,
      firing: count(alerts, "state", "firing"),
      acknowledged: count(alerts, "state", "acknowledged"),
      escalated: count(alerts, "state", "escalated"),
      resolved: count(alerts, "state", "resolved"),
      critical: alerts.filter((x) => x.severity === "critical"
        && x.state !== "resolved").length,
      notificationsSent: count(notes, "state", "sent"),
      notificationsNotSent: count(notes, "state", "not_sent"),
      notificationsFailed: count(notes, "state", "failed"),
      signalBound: typeof this.signalPort === "function",
      notificationBound: typeof this.notificationPort === "function" };
  }
  auditTrail(actor) {
    const a = this.#actor(actor); this.#manager(a);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = (r) => r.tenantId === a.tenantId;
    return { tenantId: a.tenantId,
      rules: [...this.rules.values()].filter(mine).length,
      alerts: [...this.alerts.values()].filter(mine).length,
      healthChecks: this.healthChecks.filter(mine).length,
      notifications: this.notifications.filter(mine).length,
      signalBound: typeof this.signalPort === "function",
      notificationBound: typeof this.notificationPort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
