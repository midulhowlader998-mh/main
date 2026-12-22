// ধাপ ৭৬৬–৭৭০ খরচ নিয়ন্ত্রণ সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা ও
// পথ সবাই এই চুক্তি মানে। বিদ্যমান মডিউল ছোঁয়া হয়নি; প্যাটার্ন হিসেবে
// developer/cost-ceiling ও platform/alerting শুধু পড়া হয়েছে।
//
// মূল নিয়ম (লিখিত, সবার কাছে একই):
// - বাজেট দুই অক্ষে: ভাড়াটে (প্রতিষ্ঠান) × বিভাগ/সেবা
//   (compute/storage/database/bandwidth/ai/external_service/messaging
//   ও serviceRef), প্রতিটি একটি মুদ্রার; মুদ্রা মেশানো বা রূপান্তরের
//   ভুয়া হার নেই। সব অঙ্ক পূর্ণসংখ্যা minor এককে। সময়-ভিত্তিক মেয়াদ
//   বা স্বয়ংক্রিয় পুনঃস্থাপন নেই: বাজেট ক্রমপুঞ্জিত, ক্রম-সংখ্যাই ক্রম
//   (কোনো তারিখ/সময় ক্ষেত্র নেই)।
// - আসল খরচ শুধু usage port-এর যাচাইকৃত প্রমাণ থেকে আসে; দেহে
//   খরচ/ব্যবহার পাঠানোই যায় না। port অসংযুক্ত/ব্যর্থ/অমিল হলে
//   অবস্থা সৎ `unknown`, খরচ null — শূন্য বা "বাজেটের মধ্যে" সাজানো
//   হয় না, সতর্কতা জ্বলেও না, খোলা সতর্কতা বন্ধও হয় না। কখনো
//   মূল্যায়ন না হওয়া বাজেটের অবস্থাও `unknown`। সারাংশে অজানা
//   বাজেট আলাদা গোনা হয়; জানা খরচের যোগফল আংশিক হলে
//   `complete:false` — অজানাকে শূন্য ধরে যোগ হয় না।
// - বাজেট তৈরি/বাড়ানো, সতর্কতার স্তর দুর্বল করা বা সীমা-কাজ
//   (pause/throttle) শিথিল করা four-eyes (প্রস্তাবক ≠ অনুমোদনকারী);
//   বাজেট কমানো/কড়া করা নিরাপত্তা-কাজ বলে একক কর্মীতেই সঙ্গে সঙ্গে
//   কার্যকর, kill-switch-এও চলে (দুর্বল স্তর/কাজ তখন পুরোনোটাই থাকে)।
// - সতর্কতার শতাংশ-স্তর বাজেটের সঙ্গে; জানা খরচ স্তর ছুঁলে একটিই
//   খোলা সতর্কতা (dedup), বারবার ছুঁলে ঘটনা-সংখ্যা বাড়ে, গুরুত্ব
//   বাড়লে আবার জানানো হয়। জানানো notification port অসংযুক্ত হলে
//   `not_sent`, প্রমাণ (providerRef) ছাড়া `sent` নয়।
// - সীমা-কাজ throttle/pause শুধু enforcement port-এর যাচাইকৃত
//   প্রমাণে `applied`; port অসংযুক্ত হলে সৎ `not_applied` —
//   থামানো/ধীর করা হয়েছে বলে দাবি কখনো নয়।
// - কম ব্যবহার (<১০%) শুধু পর্যালোচনার প্রার্থী (waste candidate),
//   প্রমাণিত অপচয় নয়। গ্রাহকের মূল্য/আয়ের পূর্বাভাস এখানে নেই।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const COST_CONTROL_ROLES = Object.freeze(
  ["ops_operator", "ops_manager", "super_admin"]);
export const COST_CATEGORIES = Object.freeze([
  "compute", "storage", "database", "bandwidth", "ai",
  "external_service", "messaging"]);
export const CAP_ACTIONS = Object.freeze(
  ["alert_only", "throttle_expensive", "pause_expensive"]);
export const ALERT_STATES = Object.freeze(
  ["firing", "acknowledged", "resolved"]);
export const NOTIFY_CHANNELS = Object.freeze(
  ["email", "sms", "push", "webhook"]);
export const DEFAULT_ALERT_THRESHOLDS = Object.freeze([80, 100]);
export const LOW_UTILIZATION_BPS = 1000;
const MAX_MINOR = 1_000_000_000_000;
const ACTION_RANK = { alert_only: 0, throttle_expensive: 1,
  pause_expensive: 2 };
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "isAdmin", "superAdmin", "verified", "paid", "paidMinor",
  "billed", "billedMinor", "spentMinor", "actualMinor", "usedMinor",
  "usageUnits", "providerRef", "status", "state", "severity",
  "delivered", "sent", "notified", "applied", "enforced", "version",
  "approverId", "proposerId", "remainingMinor", "overBudgetMinor",
  "utilizationBps", "crossedThresholds", "occurrenceCount", "ackedBy",
  "alertRef", "budgetRef", "proposalRef", "notificationState"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t)
    ? t : null;
};
const cleanRef = (v) =>
  typeof v === "string" && ID_RE.test(v) ? v : null;
const isMinor = (v, min = 0) =>
  Number.isSafeInteger(v) && v >= min && v <= MAX_MINOR;
const cleanThresholds = (v) => {
  if (v == null) return [...DEFAULT_ALERT_THRESHOLDS];
  if (!Array.isArray(v) || v.length < 1 || v.length > 10) return null;
  if (!v.every((t) => Number.isSafeInteger(t) && t >= 1 && t <= 100))
    return null;
  const uniq = [...new Set(v)].sort((x, y) => x - y);
  return uniq.length === v.length ? uniq : null;
};
const cleanChannels = (v) => {
  if (v == null) return ["email"];
  if (!Array.isArray(v) || v.length < 1 || v.length > NOTIFY_CHANNELS.length)
    return null;
  if (!v.every((c) => NOTIFY_CHANNELS.includes(c))) return null;
  return new Set(v).size === v.length ? [...v] : null;
};
// স্তর ছোঁয়ার হিসাব BigInt-এ: খরচ × ১০০ >= বাজেট × স্তর।
export const thresholdCrossed = (spentMinor, capMinor, threshold) =>
  capMinor === 0 ? spentMinor > 0
    : BigInt(spentMinor) * 100n >= BigInt(capMinor) * BigInt(threshold);
export const utilizationBps = (spentMinor, capMinor) =>
  spentMinor == null ? null
    : capMinor === 0 ? (spentMinor > 0 ? 10000 : 0)
    : Number((BigInt(spentMinor) * 10000n) / BigInt(capMinor));

export class CostControlService {
  // usagePort অসংযুক্ত থাকলে অবস্থা `unknown` ও খরচ null;
  // notificationPort অসংযুক্ত হলে জানানো `not_sent`;
  // enforcementPort অসংযুক্ত হলে সীমা-কাজ `not_applied`।
  constructor({ writesEnabled = true, usagePort = null,
    notificationPort = null, enforcementPort = null,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.usagePort = usagePort;
    this.notificationPort = notificationPort;
    this.enforcementPort = enforcementPort;
    this.maxAuditRows = maxAuditRows;
    this.proposals = new Map();   // proposalRef -> record
    this.budgets = new Map();     // budgetRef -> budget
    this.alerts = new Map();      // alertRef -> alert
    this.evaluations = [];        // append-only মূল্যায়ন-নথি
    this.notifications = [];      // append-only জানানোর চেষ্টা
    this.evalIdem = new Map();    // tenant|actor|idem -> {budgetRef,result}
    this.inFlight = new Set();    // budgetRef মূল্যায়ন চলছে
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !COST_CONTROL_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #staff(a) {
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
  #budgetByKey(tenantId, category, serviceRef, currency) {
    return [...this.budgets.values()].find((b) =>
      b.tenantId === tenantId && b.category === category
      && b.serviceRef === serviceRef && b.currency === currency) ?? null;
  }
  #budget(a, budgetRef) {
    const b = typeof budgetRef === "string"
      ? this.budgets.get(budgetRef) : null;
    if (!b || b.tenantId !== a.tenantId) {
      this.#audit(a.tenantId, a.actorId, "budget.read",
        budgetRef ?? null, "denied");
      fail("NOT_FOUND", 404);
    }
    return b;
  }
  #openAlert(budgetRef) {
    return [...this.alerts.values()].find((x) =>
      x.budgetRef === budgetRef && x.state !== "resolved") ?? null;
  }
  #budgetView(b) {
    const known = b.lastSpentMinor != null;
    const crossed = known ? b.alertThresholds.filter(
      (t) => thresholdCrossed(b.lastSpentMinor, b.capMinor, t)) : null;
    const open = this.#openAlert(b.ref);
    return { budgetRef: b.ref, category: b.category,
      serviceRef: b.serviceRef, currency: b.currency,
      capMinor: b.capMinor, alertThresholds: [...b.alertThresholds],
      capAction: b.capAction, channels: [...b.channels],
      version: b.version, usageState: b.lastOutcome,
      spentMinor: b.lastSpentMinor, providerRef: b.lastProviderRef,
      usageUnits: b.lastUsageUnits,
      remainingMinor: known
        ? Math.max(0, b.capMinor - b.lastSpentMinor) : null,
      overBudgetMinor: known
        ? Math.max(0, b.lastSpentMinor - b.capMinor) : null,
      utilizationBps: utilizationBps(b.lastSpentMinor, b.capMinor),
      crossedThresholds: crossed,
      alertState: open ? Math.max(...(crossed?.length ? crossed : [0]))
        || open.crossedThreshold : null,
      openAlertRef: open?.ref ?? null,
      lowUtilizationCandidate: known && b.capMinor > 0
        && utilizationBps(b.lastSpentMinor, b.capMinor)
          < LOW_UTILIZATION_BPS };
  }
  #alertView(x) {
    return { alertRef: x.ref, budgetRef: x.budgetRef,
      category: x.category, serviceRef: x.serviceRef,
      currency: x.currency, severity: x.severity, state: x.state,
      occurrenceCount: x.occurrenceCount,
      firstSpentMinor: x.firstSpentMinor, lastSpentMinor: x.lastSpentMinor,
      peakSpentMinor: x.peakSpentMinor, capMinor: x.capMinor,
      crossedThreshold: x.crossedThreshold, ackedBy: x.ackedBy,
      resolution: x.resolution,
      lastNotificationState: this.notifications
        .filter((n) => n.alertRef === x.ref).at(-1)?.state ?? null };
  }

  // ---- বাজেট বসানো/বদল: বাড়ানো four-eyes, কমানো সঙ্গে সঙ্গে ----
  proposeBudget(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#staff(a);
    const { category, currency, capMinor } = body;
    const serviceRef = cleanRef(body.serviceRef);
    if (!COST_CATEGORIES.includes(category) || !serviceRef
      || !CURRENCY_RE.test(currency ?? "") || !isMinor(capMinor))
      fail("VALIDATION");
    const alertThresholds = cleanThresholds(body.alertThresholds);
    const channels = cleanChannels(body.channels);
    const capAction = body.capAction ?? "alert_only";
    if (!alertThresholds || !channels || !CAP_ACTIONS.includes(capAction))
      fail("VALIDATION");
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = [...this.proposals.values()].find((p) =>
        p.tenantId === a.tenantId && p.proposerId === a.actorId
        && p.idempotencyKey === idem);
      if (dup) return { proposalRef: dup.ref, status: dup.status,
        duplicate: true,
        budget: dup.budgetRef
          ? this.#budgetView(this.budgets.get(dup.budgetRef)) : null };
    }
    const current = this.#budgetByKey(a.tenantId, category, serviceRef,
      currency);
    // স্তর দুর্বল করা বা সীমা-কাজ শিথিল করা বাজেট বাড়ানোর মতোই
    // four-eyes; তবে জরুরি কমানো আটকায় না — কমানো সঙ্গে সঙ্গে
    // কার্যকর হয়, পুরোনো স্তর/কাজই থেকে যায়।
    const thresholdsWeaker = current != null
      && current.alertThresholds.some(
        (t) => !alertThresholds.some((n) => n <= t));
    const actionWeaker = current != null
      && ACTION_RANK[capAction] < ACTION_RANK[current.capAction];
    const channelsWeaker = current != null
      && current.channels.some((c) => !channels.includes(c));
    const isIncrease = !current || capMinor > current.capMinor
      || (capMinor === current.capMinor
        && (thresholdsWeaker || actionWeaker || channelsWeaker));
    const retain = current != null && capMinor < current.capMinor
      && (thresholdsWeaker || actionWeaker || channelsWeaker);
    if (isIncrease) this.#writable(); // কমানো kill-switch-এও চলবে
    const ref = this.#ref("budp_");
    const proposal = { ref, tenantId: a.tenantId, category, serviceRef,
      currency, capMinor, alertThresholds, capAction, channels, reason,
      proposerId: a.actorId, approverId: null,
      basedOnVersion: current?.version ?? 0,
      budgetRef: current?.ref ?? null,
      status: isIncrease ? "pending" : "applied",
      idempotencyKey: idem, createdSeq: ++this.seq };
    this.proposals.set(ref, proposal);
    if (!isIncrease) {
      const budget = { ...current, capMinor,
        alertThresholds: retain && thresholdsWeaker
          ? [...current.alertThresholds] : alertThresholds,
        capAction: retain && actionWeaker ? current.capAction : capAction,
        channels: retain && channelsWeaker
          ? [...current.channels] : channels,
        version: current.version + 1,
        proposerId: a.actorId, approverId: a.actorId, proposalRef: ref };
      this.budgets.set(budget.ref, budget);
      proposal.approverId = a.actorId;
      proposal.alertThresholds = budget.alertThresholds;
      proposal.capAction = budget.capAction;
      proposal.channels = budget.channels;
      this.#audit(a.tenantId, a.actorId, "budget.lower", ref,
        `version-${budget.version}`);
      return { proposalRef: ref, status: "applied", duplicate: false,
        protectionsRetained: retain, budget: this.#budgetView(budget) };
    }
    this.#audit(a.tenantId, a.actorId, "budget.propose", ref, "pending");
    return { proposalRef: ref, status: "pending", duplicate: false,
      basedOnVersion: proposal.basedOnVersion,
      currentCapMinor: current?.capMinor ?? null };
  }
  #proposal(a, proposalRef) {
    const p = this.proposals.get(proposalRef);
    if (!p || p.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    return p;
  }
  approveBudget(actor, proposalRef) {
    const a = this.#actor(actor); this.#writable(); this.#staff(a);
    const p = this.#proposal(a, proposalRef);
    if (p.status !== "pending") fail("INVALID_STATE", 409);
    if (p.proposerId === a.actorId) fail("FOUR_EYES_REQUIRED", 403);
    const current = this.#budgetByKey(a.tenantId, p.category,
      p.serviceRef, p.currency);
    if (p.basedOnVersion !== (current?.version ?? 0))
      fail("VERSION_CONFLICT", 409,
        { currentVersion: current?.version ?? 0 });
    const budget = current
      ? { ...current, capMinor: p.capMinor,
          alertThresholds: [...p.alertThresholds],
          capAction: p.capAction, channels: [...p.channels],
          version: current.version + 1, proposerId: p.proposerId,
          approverId: a.actorId, proposalRef: p.ref }
      : { ref: this.#ref("bud_"), tenantId: a.tenantId,
          category: p.category, serviceRef: p.serviceRef,
          currency: p.currency, capMinor: p.capMinor,
          alertThresholds: [...p.alertThresholds],
          capAction: p.capAction, channels: [...p.channels],
          version: 1, proposerId: p.proposerId, approverId: a.actorId,
          proposalRef: p.ref, lastOutcome: "unknown",
          lastSpentMinor: null, lastProviderRef: null,
          lastUsageUnits: null };
    this.budgets.set(budget.ref, budget);
    p.status = "approved"; p.approverId = a.actorId;
    p.budgetRef = budget.ref;
    this.#audit(a.tenantId, a.actorId, "budget.approve", p.ref,
      `version-${budget.version}`);
    return { proposalRef: p.ref, status: "approved",
      budget: this.#budgetView(budget) };
  }
  rejectBudget(actor, proposalRef) {
    const a = this.#actor(actor); this.#staff(a);
    const p = this.#proposal(a, proposalRef);
    if (p.status !== "pending") fail("INVALID_STATE", 409);
    p.status = p.proposerId === a.actorId ? "withdrawn" : "rejected";
    p.approverId = a.actorId;
    this.#audit(a.tenantId, a.actorId, "budget.reject", p.ref, p.status);
    return { proposalRef: p.ref, status: p.status };
  }
  listBudgets(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.category != null && query.category !== ""
      && !COST_CATEGORIES.includes(query.category)) fail("VALIDATION");
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    let rows = [...this.budgets.values()]
      .filter((b) => b.tenantId === a.tenantId);
    if (query.category) rows = rows.filter((b) => b.category === query.category);
    if (query.currency) rows = rows.filter((b) => b.currency === query.currency);
    rows.sort((x, y) => x.currency.localeCompare(y.currency)
      || x.category.localeCompare(y.category)
      || x.serviceRef.localeCompare(y.serviceRef));
    const staff = a.role !== "ops_operator";
    return { budgets: rows.map((b) => this.#budgetView(b)),
      total: rows.length,
      unknownCount: rows.filter((b) => b.lastSpentMinor == null).length,
      pendingProposals: staff ? [...this.proposals.values()]
        .filter((p) => p.tenantId === a.tenantId && p.status === "pending")
        .map((p) => ({ proposalRef: p.ref, category: p.category,
          serviceRef: p.serviceRef, currency: p.currency,
          capMinor: p.capMinor, alertThresholds: [...p.alertThresholds],
          capAction: p.capAction, basedOnVersion: p.basedOnVersion,
          proposedByMe: p.proposerId === a.actorId })) : [],
      usageBound: typeof this.usagePort === "function",
      notificationBound: typeof this.notificationPort === "function",
      enforcementBound: typeof this.enforcementPort === "function" };
  }

  // ---- জানানো: প্রমাণ ছাড়া sent নয় ----
  async #notify(a, budget, alert, eventType) {
    const results = [];
    for (const channel of budget.channels) {
      let state = "not_sent", reason = "notification_unbound";
      let providerRef = null;
      if (typeof this.notificationPort === "function") {
        try {
          const echo = await this.notificationPort({
            tenantId: a.tenantId, alertRef: alert.ref, channel,
            eventType, severity: alert.severity, category: alert.category,
            serviceRef: alert.serviceRef, currency: alert.currency,
            spentMinor: alert.lastSpentMinor, capMinor: alert.capMinor,
            crossedThreshold: alert.crossedThreshold });
          const ref = cleanText(echo?.providerRef, 128);
          if (echo?.delivered === true && ref
            && echo.alertRef === alert.ref && echo.channel === channel) {
            state = "sent"; reason = null; providerRef = ref;
          } else { state = "failed"; reason = "notification_unproven"; }
        } catch { state = "failed"; reason = "notification_failed"; }
      }
      const row = { seq: ++this.seq, tenantId: a.tenantId,
        alertRef: alert.ref, channel, eventType,
        severity: alert.severity, state, reason, providerRef };
      this.notifications.push(row);
      results.push({ channel, state, reason, providerRef });
      this.#audit(a.tenantId, a.actorId, "alert.notify", alert.ref,
        `${channel}:${state}`);
    }
    return results;
  }
  // ---- সীমা-কাজ: প্রমাণ ছাড়া applied নয় ----
  async #enforce(a, budget, spentMinor) {
    if (budget.capAction === "alert_only")
      return { requested: "alert_only", state: "alert_only",
        reason: null, providerRef: null };
    if (!(spentMinor >= budget.capMinor && budget.capMinor >= 0
      && (budget.capMinor > 0 || spentMinor > 0)))
      return { requested: budget.capAction, state: "not_required",
        reason: null, providerRef: null };
    if (typeof this.enforcementPort !== "function") {
      this.#audit(a.tenantId, a.actorId, "budget.enforce", budget.ref,
        "not_applied");
      return { requested: budget.capAction, state: "not_applied",
        reason: "enforcement_unbound", providerRef: null };
    }
    try {
      const echo = await this.enforcementPort({ tenantId: a.tenantId,
        budgetRef: budget.ref, category: budget.category,
        serviceRef: budget.serviceRef, currency: budget.currency,
        capAction: budget.capAction, spentMinor,
        capMinor: budget.capMinor, idempotencyKey: budget.ref });
      const ref = cleanText(echo?.providerRef, 128);
      if (echo?.verified === true && echo.applied === true && ref
        && echo.budgetRef === budget.ref
        && echo.capAction === budget.capAction) {
        this.#audit(a.tenantId, a.actorId, "budget.enforce", budget.ref,
          "applied");
        return { requested: budget.capAction, state: "applied",
          reason: null, providerRef: ref };
      }
    } catch { /* নিচে সৎ not_applied */ }
    this.#audit(a.tenantId, a.actorId, "budget.enforce", budget.ref,
      "not_applied");
    return { requested: budget.capAction, state: "not_applied",
      reason: "enforcement_unproven", providerRef: null };
  }

  // ---- মূল্যায়ন: খরচ শুধু usage port থেকে, নইলে সৎ unknown ----
  async evaluate(actor, budgetRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const budget = this.#budget(a, budgetRef);
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = this.evalIdem.get(`${a.tenantId}|${a.actorId}|${idem}`);
      if (dup) {
        if (dup.budgetRef !== budget.ref) fail("INVALID_STATE", 409);
        return { ...dup.result, duplicate: true };
      }
    }
    this.#writable();
    if (this.inFlight.has(budget.ref)) fail("INVALID_STATE", 409);
    this.inFlight.add(budget.ref);
    try {
      const result = await this.#evaluateOnce(a, budget);
      if (idem) this.evalIdem.set(`${a.tenantId}|${a.actorId}|${idem}`,
        { budgetRef: budget.ref, result });
      return { ...result, duplicate: false };
    } finally { this.inFlight.delete(budget.ref); }
  }
  async #evaluateOnce(a, budget) {
    let echo = null, unknownReason = null;
    if (typeof this.usagePort !== "function") unknownReason = "usage_unbound";
    else {
      try {
        echo = await this.usagePort({ tenantId: a.tenantId,
          budgetRef: budget.ref, category: budget.category,
          serviceRef: budget.serviceRef, currency: budget.currency,
          idempotencyKey: budget.ref });
      } catch { unknownReason = "usage_failed"; }
    }
    const providerRef = cleanText(echo?.providerRef, 128);
    if (!unknownReason && (!echo || typeof echo !== "object"
      || echo.verified !== true || echo.category !== budget.category
      || echo.serviceRef !== budget.serviceRef
      || echo.currency !== budget.currency
      || (echo.tenantId != null && echo.tenantId !== a.tenantId)
      || (echo.budgetRef != null && echo.budgetRef !== budget.ref)
      || !isMinor(echo.spentMinor) || !providerRef
      || (echo.usageUnits != null && !isMinor(echo.usageUnits))))
      unknownReason = "usage_echo_invalid";
    if (unknownReason) {
      // অজানা মানে শূন্য নয়: আগের জানা মানও বর্তমান বলে চলে না,
      // খোলা সতর্কতা বন্ধ হয় না, নতুন সতর্কতাও জ্বলে না।
      budget.lastOutcome = "unknown";
      budget.lastSpentMinor = null;
      budget.lastProviderRef = null;
      budget.lastUsageUnits = null;
      this.evaluations.push({ seq: ++this.seq, tenantId: a.tenantId,
        budgetRef: budget.ref, outcome: "unknown", spentMinor: null,
        providerRef: null, reason: unknownReason });
      this.#audit(a.tenantId, a.actorId, "budget.evaluate", budget.ref,
        `unknown:${unknownReason}`);
      const open = this.#openAlert(budget.ref);
      return { budgetRef: budget.ref, state: "unknown",
        spentMinor: null, capMinor: budget.capMinor,
        currency: budget.currency, reason: unknownReason,
        crossedThresholds: null, utilizationBps: null,
        remainingMinor: null, overBudgetMinor: null,
        alert: open ? this.#alertView(open) : null,
        notifications: [],
        enforcement: { requested: budget.capAction,
          state: "not_applied", reason: "usage_unknown",
          providerRef: null },
        budget: this.#budgetView(budget) };
    }
    const spentMinor = echo.spentMinor;
    const crossed = budget.alertThresholds.filter(
      (t) => thresholdCrossed(spentMinor, budget.capMinor, t));
    const overCap = budget.capMinor === 0
      ? spentMinor > 0 : spentMinor >= budget.capMinor;
    const severity = crossed.length === 0 ? null
      : (overCap || Math.max(...crossed) >= 100) ? "critical" : "warning";
    const outcome = severity ?? "ok";
    budget.lastOutcome = outcome;
    budget.lastSpentMinor = spentMinor;
    budget.lastProviderRef = providerRef;
    budget.lastUsageUnits = echo.usageUnits ?? null;
    this.evaluations.push({ seq: ++this.seq, tenantId: a.tenantId,
      budgetRef: budget.ref, outcome, spentMinor, providerRef,
      reason: null });
    let alert = this.#openAlert(budget.ref);
    let notifications = [];
    if (severity) {
      const crossedThreshold = Math.max(...crossed);
      if (!alert) {
        alert = { ref: this.#ref("calert_"), tenantId: a.tenantId,
          budgetRef: budget.ref, category: budget.category,
          serviceRef: budget.serviceRef, currency: budget.currency,
          severity, state: "firing", occurrenceCount: 1,
          firstSpentMinor: spentMinor, lastSpentMinor: spentMinor,
          peakSpentMinor: spentMinor, capMinor: budget.capMinor,
          crossedThreshold, ackedBy: null, resolution: null,
          createdSeq: ++this.seq };
        this.alerts.set(alert.ref, alert);
        this.#audit(a.tenantId, a.actorId, "alert.fire", alert.ref,
          severity);
        notifications = await this.#notify(a, budget, alert, "fired");
      } else {
        const severityUp = severity === "critical"
          && alert.severity === "warning";
        alert.occurrenceCount += 1;
        alert.lastSpentMinor = spentMinor;
        alert.peakSpentMinor = Math.max(alert.peakSpentMinor, spentMinor);
        alert.capMinor = budget.capMinor;
        alert.crossedThreshold = Math.max(alert.crossedThreshold,
          crossedThreshold);
        if (severityUp) alert.severity = "critical";
        this.#audit(a.tenantId, a.actorId, "alert.dedup", alert.ref,
          `occurrence-${alert.occurrenceCount}`);
        if (severityUp)
          notifications = await this.#notify(a, budget, alert,
            "severity_up");
      }
    } else if (alert) {
      alert.state = "resolved";
      alert.resolution = "usage_recovered";
      alert.lastSpentMinor = spentMinor;
      this.#audit(a.tenantId, a.actorId, "alert.resolve", alert.ref,
        "usage_recovered");
    }
    const enforcement = await this.#enforce(a, budget, spentMinor);
    this.#audit(a.tenantId, a.actorId, "budget.evaluate", budget.ref,
      outcome);
    return { budgetRef: budget.ref, state: outcome, spentMinor,
      capMinor: budget.capMinor, currency: budget.currency, reason: null,
      crossedThresholds: crossed,
      utilizationBps: utilizationBps(spentMinor, budget.capMinor),
      remainingMinor: Math.max(0, budget.capMinor - spentMinor),
      overBudgetMinor: Math.max(0, spentMinor - budget.capMinor),
      providerRef, usageUnits: budget.lastUsageUnits,
      alert: alert ? this.#alertView(alert) : null,
      notifications, enforcement, budget: this.#budgetView(budget) };
  }
  async evaluateAll(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const rows = [...this.budgets.values()]
      .filter((b) => b.tenantId === a.tenantId)
      .sort((x, y) => x.category.localeCompare(y.category)
        || x.serviceRef.localeCompare(y.serviceRef));
    const results = [];
    for (const b of rows) results.push(await this.evaluate(a, b.ref, {}));
    const count = (s) => results.filter((r) => r.state === s).length;
    return { total: results.length, unknownCount: count("unknown"),
      okCount: count("ok"), warningCount: count("warning"),
      criticalCount: count("critical"),
      results: results.map((r) => ({ budgetRef: r.budgetRef,
        state: r.state, spentMinor: r.spentMinor, reason: r.reason })) };
  }

  // ---- সতর্কতা: স্বীকার ও হাতে বন্ধ ----
  #alert(a, alertRef) {
    const x = typeof alertRef === "string" ? this.alerts.get(alertRef) : null;
    if (!x || x.tenantId !== a.tenantId) {
      this.#audit(a.tenantId, a.actorId, "alert.read",
        alertRef ?? null, "denied");
      fail("NOT_FOUND", 404);
    }
    return x;
  }
  listAlerts(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.state != null && query.state !== ""
      && !ALERT_STATES.includes(query.state)) fail("VALIDATION");
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    let rows = [...this.alerts.values()]
      .filter((x) => x.tenantId === a.tenantId);
    if (query.state) rows = rows.filter((x) => x.state === query.state);
    if (query.currency) rows = rows.filter((x) => x.currency === query.currency);
    rows.sort((x, y) => y.createdSeq - x.createdSeq);
    return { alerts: rows.map((x) => this.#alertView(x)),
      total: rows.length,
      openCount: rows.filter((x) => x.state !== "resolved").length,
      usageBound: typeof this.usagePort === "function",
      notificationBound: typeof this.notificationPort === "function" };
  }
  alertDetail(actor, alertRef) {
    const a = this.#actor(actor);
    return { alert: this.#alertView(this.#alert(a, alertRef)) };
  }
  acknowledge(actor, alertRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const note = body.note == null ? null : cleanText(body.note, 500);
    if (body.note != null && !note) fail("VALIDATION");
    const x = this.#alert(a, alertRef);
    if (x.state === "acknowledged")
      return { alert: this.#alertView(x), duplicate: true };
    if (x.state !== "firing") fail("INVALID_STATE", 409);
    x.state = "acknowledged"; x.ackedBy = a.actorId;
    this.#audit(a.tenantId, a.actorId, "alert.ack", x.ref,
      note ? "noted" : "acknowledged");
    return { alert: this.#alertView(x), duplicate: false };
  }
  resolve(actor, alertRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const x = this.#alert(a, alertRef);
    if (x.state === "resolved")
      return { alert: this.#alertView(x), duplicate: true };
    x.state = "resolved"; x.resolution = "manual";
    this.#audit(a.tenantId, a.actorId, "alert.resolve", x.ref, "manual");
    return { alert: this.#alertView(x), duplicate: false };
  }

  // ---- সারাংশ: অজানা আলাদা, আংশিক যোগফল আংশিক বলেই ----
  summary(actor) {
    const a = this.#actor(actor);
    const rows = [...this.budgets.values()]
      .filter((b) => b.tenantId === a.tenantId);
    const groups = new Map();
    for (const b of rows) {
      const key = `${b.currency}|${b.category}`;
      const g = groups.get(key) ?? { currency: b.currency,
        category: b.category, budgets: 0, knownCount: 0, unknownCount: 0,
        capMinor: 0, spentMinorKnown: 0, openAlerts: 0 };
      g.budgets += 1;
      g.capMinor += b.capMinor;
      if (b.lastSpentMinor == null) g.unknownCount += 1;
      else { g.knownCount += 1; g.spentMinorKnown += b.lastSpentMinor; }
      if (this.#openAlert(b.ref)) g.openAlerts += 1;
      groups.set(key, g);
    }
    const byCategory = [...groups.values()]
      .sort((x, y) => x.currency.localeCompare(y.currency)
        || x.category.localeCompare(y.category))
      .map((g) => ({ ...g, complete: g.unknownCount === 0,
        spentMinorKnown: g.knownCount === 0 ? null : g.spentMinorKnown,
        spentMinor: g.knownCount === 0 ? null : g.spentMinorKnown }));
    const alerts = [...this.alerts.values()]
      .filter((x) => x.tenantId === a.tenantId);
    return { budgets: rows.length,
      unknownCount: rows.filter((b) => b.lastSpentMinor == null).length,
      knownCount: rows.filter((b) => b.lastSpentMinor != null).length,
      byCategory,
      lowUtilizationCandidates: rows
        .filter((b) => this.#budgetView(b).lowUtilizationCandidate)
        .map((b) => b.ref),
      alertsOpen: alerts.filter((x) => x.state !== "resolved").length,
      alertsResolved: alerts.filter((x) => x.state === "resolved").length,
      notificationsSent: this.notifications.filter((n) =>
        n.tenantId === a.tenantId && n.state === "sent").length,
      notificationsNotSent: this.notifications.filter((n) =>
        n.tenantId === a.tenantId && n.state === "not_sent").length,
      usageBound: typeof this.usagePort === "function",
      notificationBound: typeof this.notificationPort === "function",
      enforcementBound: typeof this.enforcementPort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
  auditTrail(actor) {
    const a = this.#actor(actor); this.#staff(a);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = (r) => r.tenantId === a.tenantId;
    return { tenantId: a.tenantId,
      budgets: [...this.budgets.values()].filter(mine).length,
      proposals: [...this.proposals.values()].filter(mine).length,
      alerts: [...this.alerts.values()].filter(mine).length,
      evaluations: this.evaluations.filter(mine).length,
      notifications: this.notifications.filter(mine).length,
      usageBound: typeof this.usagePort === "function",
      notificationBound: typeof this.notificationPort === "function",
      enforcementBound: typeof this.enforcementPort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
