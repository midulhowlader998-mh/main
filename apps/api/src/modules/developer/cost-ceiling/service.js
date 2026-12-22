// ধাপ ৬৩৬–৬৪০ খরচের ছাদ সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা ও
// পথ সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া হয়নি।
//
// মূল নিয়ম (লিখিত, সবার কাছে একই):
// - ছাদ তিন স্তরে বসতে পারে: ভাড়াটে (tenant), API চাবি (api_key),
//   মডেল (model)। প্রতিটি ছাদ একটি মুদ্রার; মুদ্রা মেশানো হয় না,
//   রূপান্তরের ভুয়া হার নেই। সব অঙ্ক পূর্ণসংখ্যা minor এককে।
// - ডাকের আগে আনুমানিক সর্বোচ্চ খরচ সংরক্ষণ (reserve) বাধ্যতামূলক।
//   প্রযোজ্য প্রতিটি ছাদে (নিষ্পত্ত খরচ + ধরে-রাখা সংরক্ষণ +
//   নতুন আনুমানিক) ছাদের মধ্যে থাকলেই সংরক্ষণ হয়; নইলে ডাক
//   শুরুতেই থামে (hard stop) ও কোনো খরচ লেখা হয় না। ভাড়াটের
//   ছাদই না থাকলে fail-closed: সংরক্ষণ হয় না।
// - আসল খরচ শুধু সরবরাহকারীর ব্যবহার-প্রমাণ (provider echo) থেকে
//   নিষ্পত্ত (settle) হয়; দেহে আসল খরচ পাঠানোই যায় না। echo
//   অসংযুক্ত/অমিল হলে সৎ ত্রুটি, খাতায় ভুক্তি শূন্য, সংরক্ষণ
//   ধরে থাকে — ভুয়া খরচ/বিলিং/paid কখনো নয়। echo-র খরচ
//   সংরক্ষিত সর্বোচ্চের বেশি হলে নিষ্পত্তি থামে ও যাচাই লাগে;
//   ছাদ পেরোনোকে সফল দেখানো হয় না।
// - ছাদ তৈরি বা বাড়ানো four-eyes (প্রস্তাবক ≠ অনুমোদনকারী);
//   ছাদ কমানো নিরাপত্তা-কাজ বলে একক কর্মীতেই সঙ্গে সঙ্গে কার্যকর,
//   kill-switch-এও চলে। কমানোর পর আগের সংরক্ষণ নিষ্পত্ত/ছাড়
//   হতে পারে, কিন্তু নতুন সংরক্ষণ জায়গা না হওয়া পর্যন্ত বন্ধ।
// - সতর্কতার স্তর (শতাংশ) ছাদের সঙ্গেই থাকে; প্রতিশ্রুত খরচ
//   (নিষ্পত্ত + ধরে-রাখা) স্তর ছুঁলে সতর্কতা-ঘটনা লেখা হয়।
// - খাতার প্রতিটি সংখ্যা আসল ভুক্তি/সংরক্ষণ গুনে আসে। সময়-ভিত্তিক
//   মেয়াদ বা স্বয়ংক্রিয় পুনঃস্থাপন নেই: ছাদ ক্রমপুঞ্জিত, সংরক্ষণ
//   ছাড়/নিষ্পত্তি না হওয়া পর্যন্ত ধরে থাকে (ক্রম-সংখ্যাই ক্রম)।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const COST_ROLES = Object.freeze(
  ["developer", "cost_manager", "super_admin"]);
export const SCOPE_TYPES = Object.freeze(["tenant", "api_key", "model"]);
export const RESERVATION_STATES = Object.freeze(
  ["reserved", "settled", "released"]);
export const PROPOSAL_STATES = Object.freeze(
  ["pending", "approved", "rejected", "withdrawn", "applied"]);
export const DEFAULT_ALERT_THRESHOLDS = Object.freeze([80, 100]);
const MAX_MINOR = 1_000_000_000_000;
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "isAdmin", "superAdmin", "verified", "paid", "paidMinor", "billed",
  "billedMinor", "actualMinor", "spentMinor", "usedMinor", "committedMinor",
  "remainingMinor", "providerRef", "status", "version", "approverId",
  "proposerId", "inputUnits", "outputUnits", "units"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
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
// স্তর ছোঁয়ার হিসাব BigInt-এ: প্রতিশ্রুত × ১০০ >= ছাদ × স্তর।
export const thresholdCrossed = (committedMinor, capMinor, threshold) =>
  capMinor === 0 ? committedMinor > 0
    : BigInt(committedMinor) * 100n >= BigInt(capMinor) * BigInt(threshold);

export class CostCeilingService {
  // providerUsagePort অসংযুক্ত থাকলে নিষ্পত্তি সৎ ৫০৩ ও খাতা শূন্য;
  // সংরক্ষণ তবু ছাদ ধরে রাখে, ভুয়া খরচ কখনো লেখা হয় না।
  constructor({ writesEnabled = true, providerUsagePort = null,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.providerUsagePort = providerUsagePort;
    this.maxAuditRows = maxAuditRows;
    this.proposals = new Map();    // proposalRef -> record
    this.caps = new Map();         // tenant|currency|scope|ref -> cap
    this.reservations = new Map(); // reservationRef -> record
    this.ledger = new Map();       // entryRef -> usage record
    this.alertEvents = [];         // append-only সতর্কতা-ঘটনা
    this.alerted = new Map();      // capKey -> Set(threshold)
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !COST_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #staff(a) {
    if (a.role !== "cost_manager" && a.role !== "super_admin")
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
  #capKey(tenantId, currency, scopeType, scopeRef) {
    return `${tenantId}|${currency}|${scopeType}|${scopeRef}`;
  }
  #cap(tenantId, currency, scopeType, scopeRef) {
    return this.caps.get(
      this.#capKey(tenantId, currency, scopeType, scopeRef)) ?? null;
  }
  // ছাদের প্রতিশ্রুত খরচ: নিষ্পত্ত খাতা + ধরে-রাখা সংরক্ষণ, মুদ্রা ধরে।
  #committed(cap) {
    const match = (r) => r.tenantId === cap.tenantId
      && r.currency === cap.currency
      && (cap.scopeType === "tenant"
        || (cap.scopeType === "api_key" && r.keyRef === cap.scopeRef)
        || (cap.scopeType === "model" && r.modelRef === cap.scopeRef));
    let settledMinor = 0, reservedMinor = 0;
    for (const e of this.ledger.values())
      if (match(e)) settledMinor += e.actualMinor;
    for (const r of this.reservations.values())
      if (r.state === "reserved" && match(r)) reservedMinor += r.estimatedMinor;
    return { settledMinor, reservedMinor,
      committedMinor: settledMinor + reservedMinor };
  }
  #capView(cap) {
    const c = this.#committed(cap);
    const crossed = cap.alertThresholds.filter(
      (t) => thresholdCrossed(c.committedMinor, cap.capMinor, t));
    return { scopeType: cap.scopeType, scopeRef: cap.scopeRef,
      currency: cap.currency, capMinor: cap.capMinor,
      alertThresholds: [...cap.alertThresholds], version: cap.version,
      settledMinor: c.settledMinor, reservedMinor: c.reservedMinor,
      committedMinor: c.committedMinor,
      remainingMinor: Math.max(0, cap.capMinor - c.committedMinor),
      overCapMinor: Math.max(0, c.committedMinor - cap.capMinor),
      percentBps: cap.capMinor === 0
        ? (c.committedMinor > 0 ? 10000 : 0)
        : Number((BigInt(c.committedMinor) * 10000n) / BigInt(cap.capMinor)),
      crossedThresholds: crossed,
      alertState: crossed.length ? Math.max(...crossed) : null };
  }
  // স্তর নতুন করে ছুঁলে ঘটনা লেখা; নিচে নামলে আবার ছোঁয়ার জন্য খোলা।
  #evaluateAlerts(cap, actorId) {
    const key = this.#capKey(cap.tenantId, cap.currency,
      cap.scopeType, cap.scopeRef);
    const seen = this.alerted.get(key) ?? new Set();
    const view = this.#capView(cap);
    for (const t of cap.alertThresholds) {
      const crossed = view.crossedThresholds.includes(t);
      if (crossed && !seen.has(t)) {
        seen.add(t);
        this.alertEvents.push({ seq: ++this.seq, tenantId: cap.tenantId,
          currency: cap.currency, scopeType: cap.scopeType,
          scopeRef: cap.scopeRef, threshold: t,
          committedMinor: view.committedMinor, capMinor: cap.capMinor });
        this.#audit(cap.tenantId, actorId, "cap.alert", cap.scopeRef,
          `threshold-${t}`);
      } else if (!crossed) seen.delete(t);
    }
    this.alerted.set(key, seen);
  }
  #visibleCaps(a) {
    return [...this.caps.values()].filter((c) => c.tenantId === a.tenantId
      && (a.role !== "developer" || c.scopeType !== "api_key"));
  }

  // ---- ছাদ বসানো/বদল: বাড়ানো four-eyes, কমানো সঙ্গে সঙ্গে ----
  proposeCap(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#staff(a);
    const { scopeType, currency, capMinor } = body;
    if (!SCOPE_TYPES.includes(scopeType)) fail("VALIDATION");
    if (!CURRENCY_RE.test(currency ?? "") || !isMinor(capMinor))
      fail("VALIDATION");
    let scopeRef;
    if (scopeType === "tenant") {
      if (body.scopeRef != null && body.scopeRef !== a.tenantId)
        fail("VALIDATION"); // অন্য ভাড়াটের ছাদ বসানো যায় না
      scopeRef = a.tenantId;
    } else {
      scopeRef = cleanRef(body.scopeRef);
      if (!scopeRef) fail("VALIDATION");
    }
    const alertThresholds = cleanThresholds(body.alertThresholds);
    if (!alertThresholds) fail("VALIDATION");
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
        cap: dup.status === "applied" || dup.status === "approved"
          ? this.#capView(this.#cap(a.tenantId, dup.currency,
            dup.scopeType, dup.scopeRef)) : null };
    }
    const current = this.#cap(a.tenantId, currency, scopeType, scopeRef);
    // সতর্কতা দুর্বল করা (পুরোনো স্তরের সমান/নিচে নতুন স্তর নেই)
    // ছাদ বাড়ানোর মতোই four-eyes; তবে জরুরি কমানো আটকায় না —
    // কমানো সঙ্গে সঙ্গে কার্যকর হয়, পুরোনো স্তরই থেকে যায়।
    const thresholdsWeaker = current != null
      && current.alertThresholds.some(
        (t) => !alertThresholds.some((n) => n <= t));
    const isIncrease = !current || capMinor > current.capMinor
      || (capMinor === current.capMinor && thresholdsWeaker);
    const retainThresholds = current != null
      && capMinor < current.capMinor && thresholdsWeaker;
    if (isIncrease) this.#writable(); // কমানো kill-switch-এও চলবে
    const ref = this.#ref("cap_");
    const proposal = { ref, tenantId: a.tenantId, scopeType, scopeRef,
      currency, capMinor, alertThresholds, reason,
      proposerId: a.actorId, approverId: null,
      basedOnVersion: current?.version ?? 0,
      status: isIncrease ? "pending" : "applied",
      idempotencyKey: idem, createdSeq: ++this.seq };
    this.proposals.set(ref, proposal);
    if (!isIncrease) {
      // কমানো/সমান: নিরাপত্তা-কাজ, একক কর্মীতেই কার্যকর।
      const effectiveThresholds = retainThresholds
        ? [...current.alertThresholds] : alertThresholds;
      const cap = { ...current, capMinor,
        alertThresholds: effectiveThresholds,
        version: current.version + 1, proposerId: a.actorId,
        approverId: a.actorId, proposalRef: ref };
      this.caps.set(this.#capKey(a.tenantId, currency, scopeType, scopeRef), cap);
      proposal.approverId = a.actorId;
      proposal.alertThresholds = effectiveThresholds;
      this.#audit(a.tenantId, a.actorId, "cap.lower", ref,
        `version-${cap.version}`);
      this.#evaluateAlerts(cap, a.actorId);
      return { proposalRef: ref, status: "applied", duplicate: false,
        thresholdsRetained: retainThresholds, cap: this.#capView(cap) };
    }
    this.#audit(a.tenantId, a.actorId, "cap.propose", ref, "pending");
    return { proposalRef: ref, status: "pending", duplicate: false,
      basedOnVersion: proposal.basedOnVersion,
      currentCapMinor: current?.capMinor ?? null };
  }
  #proposal(a, proposalRef) {
    const p = this.proposals.get(proposalRef);
    if (!p || p.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    return p;
  }
  approveCap(actor, proposalRef) {
    const a = this.#actor(actor); this.#writable(); this.#staff(a);
    const p = this.#proposal(a, proposalRef);
    if (p.status !== "pending") fail("INVALID_STATE", 409);
    if (p.proposerId === a.actorId) fail("FOUR_EYES_REQUIRED", 403);
    const current = this.#cap(a.tenantId, p.currency, p.scopeType, p.scopeRef);
    if (p.basedOnVersion !== (current?.version ?? 0))
      fail("INVALID_STATE", 409); // মাঝে ছাদ বদলেছে; পুরোনো প্রস্তাব অচল
    const cap = { tenantId: a.tenantId, scopeType: p.scopeType,
      scopeRef: p.scopeRef, currency: p.currency, capMinor: p.capMinor,
      alertThresholds: [...p.alertThresholds],
      version: (current?.version ?? 0) + 1,
      proposerId: p.proposerId, approverId: a.actorId, proposalRef: p.ref };
    this.caps.set(
      this.#capKey(a.tenantId, p.currency, p.scopeType, p.scopeRef), cap);
    p.status = "approved"; p.approverId = a.actorId;
    this.#audit(a.tenantId, a.actorId, "cap.approve", p.ref,
      `version-${cap.version}`);
    this.#evaluateAlerts(cap, a.actorId);
    return { proposalRef: p.ref, status: "approved", cap: this.#capView(cap) };
  }
  rejectCap(actor, proposalRef) {
    const a = this.#actor(actor); this.#staff(a);
    const p = this.#proposal(a, proposalRef);
    if (p.status !== "pending") fail("INVALID_STATE", 409);
    p.status = p.proposerId === a.actorId ? "withdrawn" : "rejected";
    p.approverId = a.actorId;
    this.#audit(a.tenantId, a.actorId, "cap.reject", p.ref, p.status);
    return { proposalRef: p.ref, status: p.status };
  }
  listCaps(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    let caps = this.#visibleCaps(a);
    if (query.currency) caps = caps.filter((c) => c.currency === query.currency);
    caps.sort((x, y) => x.currency.localeCompare(y.currency)
      || x.scopeType.localeCompare(y.scopeType)
      || x.scopeRef.localeCompare(y.scopeRef));
    const staff = a.role !== "developer";
    return { caps: caps.map((c) => this.#capView(c)), total: caps.length,
      pendingProposals: staff ? [...this.proposals.values()]
        .filter((p) => p.tenantId === a.tenantId && p.status === "pending")
        .map((p) => ({ proposalRef: p.ref, scopeType: p.scopeType,
          scopeRef: p.scopeRef, currency: p.currency,
          capMinor: p.capMinor, alertThresholds: [...p.alertThresholds],
          basedOnVersion: p.basedOnVersion,
          proposedByMe: p.proposerId === a.actorId })) : [],
      providerBound: typeof this.providerUsagePort === "function" };
  }

  // ---- সংরক্ষণ: ছাদে জায়গা না থাকলে ডাক শুরুতেই থামে ----
  #reservationView(r) {
    return { reservationRef: r.ref, state: r.state, currency: r.currency,
      keyRef: r.keyRef, modelRef: r.modelRef,
      estimatedMinor: r.estimatedMinor, actualMinor: r.actualMinor,
      providerRef: r.providerRef };
  }
  reserve(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const { currency, estimatedMinor } = body;
    const keyRef = cleanRef(body.keyRef);
    const modelRef = cleanRef(body.modelRef);
    // চাবি ও মডেল বাধ্যতামূলক: বাদ দিয়ে স্তর-ছাদ এড়ানো যাবে না।
    if (!CURRENCY_RE.test(currency ?? "") || !isMinor(estimatedMinor, 1)
      || !keyRef || !modelRef) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = [...this.reservations.values()].find((r) =>
        r.tenantId === a.tenantId && r.createdBy === a.actorId
        && r.idempotencyKey === idem);
      if (dup) {
        if (dup.currency !== currency || dup.keyRef !== keyRef
          || dup.modelRef !== modelRef
          || dup.estimatedMinor !== estimatedMinor) fail("INVALID_STATE", 409);
        return { ...this.#reservationView(dup), duplicate: true };
      }
    }
    this.#writable();
    const tenantCap = this.#cap(a.tenantId, currency, "tenant", a.tenantId);
    if (!tenantCap) {
      this.#audit(a.tenantId, a.actorId, "reservation.reserve", keyRef,
        "no_cap");
      fail("CAP_NOT_CONFIGURED", 409);
    }
    const applicable = [tenantCap,
      this.#cap(a.tenantId, currency, "api_key", keyRef),
      this.#cap(a.tenantId, currency, "model", modelRef)]
      .filter(Boolean);
    // যাচাই ও ধরে-রাখা একই ধাপে (একক প্রক্রিয়ায় পরমাণু-সদৃশ);
    // জীবন্ত DB-তে সারি-তালা/serializable লাগবে — নকশায় লেখা।
    for (const cap of applicable) {
      const c = this.#committed(cap);
      if (c.committedMinor + estimatedMinor > cap.capMinor) {
        this.#audit(a.tenantId, a.actorId, "reservation.reserve", keyRef,
          "cap_exceeded");
        fail("CAP_EXCEEDED", 409, { scopeType: cap.scopeType,
          scopeRef: cap.scopeRef, currency, capMinor: cap.capMinor,
          committedMinor: c.committedMinor,
          remainingMinor: Math.max(0, cap.capMinor - c.committedMinor),
          estimatedMinor });
      }
    }
    const ref = this.#ref("res_");
    const reservation = { ref, tenantId: a.tenantId, createdBy: a.actorId,
      currency, keyRef, modelRef, estimatedMinor, state: "reserved",
      actualMinor: null, providerRef: null, idempotencyKey: idem,
      createdSeq: ++this.seq };
    this.reservations.set(ref, reservation);
    this.#audit(a.tenantId, a.actorId, "reservation.reserve", ref, "reserved");
    for (const cap of applicable) this.#evaluateAlerts(cap, a.actorId);
    return { ...this.#reservationView(reservation), duplicate: false,
      capChecks: applicable.map((cap) => this.#capView(cap)) };
  }
  #reservation(a, reservationRef) {
    const r = this.reservations.get(reservationRef);
    if (!r || r.tenantId !== a.tenantId
      || (a.role === "developer" && r.createdBy !== a.actorId)) {
      this.#audit(a.tenantId, a.actorId, "reservation.read",
        reservationRef ?? null, "denied");
      fail("NOT_FOUND", 404);
    }
    return r;
  }
  #applicableCaps(r) {
    return [this.#cap(r.tenantId, r.currency, "tenant", r.tenantId),
      this.#cap(r.tenantId, r.currency, "api_key", r.keyRef),
      this.#cap(r.tenantId, r.currency, "model", r.modelRef)].filter(Boolean);
  }

  // ---- নিষ্পত্তি: আসল খরচ শুধু provider echo থেকে ----
  #ledgerView(e) {
    return { entryRef: e.ref, reservationRef: e.reservationRef,
      currency: e.currency, keyRef: e.keyRef, modelRef: e.modelRef,
      estimatedMinor: e.estimatedMinor, actualMinor: e.actualMinor,
      providerRef: e.providerRef, inputUnits: e.inputUnits,
      outputUnits: e.outputUnits };
  }
  async settle(actor, reservationRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const r = this.#reservation(a, reservationRef);
    if (r.state === "settled") {
      const entry = [...this.ledger.values()]
        .find((e) => e.reservationRef === r.ref);
      return { ...this.#ledgerView(entry), duplicate: true };
    }
    if (r.state !== "reserved" || r.settling) fail("INVALID_STATE", 409);
    if (typeof this.providerUsagePort !== "function") {
      this.#audit(a.tenantId, a.actorId, "reservation.settle", r.ref,
        "unbound");
      fail("PROVIDER_UNBOUND", 503); // খাতা শূন্য, সংরক্ষণ ধরে থাকে
    }
    // নিষ্পত্তি চলাকালীন দ্বিতীয় settle/release ঢুকতে পারে না:
    // একই সংরক্ষণে দ্বৈত খাতা-ভুক্তি রোধে in-flight পাহারা।
    r.settling = true;
    let echo;
    try {
      echo = await this.providerUsagePort({ tenantId: a.tenantId,
        reservationRef: r.ref, keyRef: r.keyRef, modelRef: r.modelRef,
        currency: r.currency, estimatedMinor: r.estimatedMinor,
        idempotencyKey: r.ref });
    } catch {
      r.settling = false;
      this.#audit(a.tenantId, a.actorId, "reservation.settle", r.ref,
        "unbound");
      fail("PROVIDER_UNBOUND", 503);
    }
    const providerRef = cleanText(echo?.providerRef, 128);
    const unitsOk = (v) => v == null || isMinor(v);
    if (!echo || typeof echo !== "object" || echo.verified !== true
      || echo.reservationRef !== r.ref || echo.currency !== r.currency
      || !isMinor(echo.actualMinor) || !providerRef
      || (echo.keyRef != null && echo.keyRef !== r.keyRef)
      || (echo.modelRef != null && echo.modelRef !== r.modelRef)
      || (echo.tenantId != null && echo.tenantId !== a.tenantId)
      || !unitsOk(echo.inputUnits) || !unitsOk(echo.outputUnits)) {
      r.settling = false;
      this.#audit(a.tenantId, a.actorId, "reservation.settle", r.ref,
        "echo_invalid");
      fail("PROVIDER_ECHO_INVALID", 409);
    }
    if (echo.actualMinor > r.estimatedMinor) {
      r.settling = false;
      this.#audit(a.tenantId, a.actorId, "reservation.settle", r.ref,
        "actual_exceeds_reservation");
      fail("ACTUAL_EXCEEDS_RESERVATION", 409,
        { estimatedMinor: r.estimatedMinor, actualMinor: echo.actualMinor,
          currency: r.currency });
    }
    const ref = this.#ref("use_");
    const entry = { ref, tenantId: a.tenantId, reservationRef: r.ref,
      createdBy: r.createdBy, currency: r.currency, keyRef: r.keyRef,
      modelRef: r.modelRef, estimatedMinor: r.estimatedMinor,
      actualMinor: echo.actualMinor, providerRef,
      inputUnits: echo.inputUnits ?? null,
      outputUnits: echo.outputUnits ?? null, createdSeq: ++this.seq };
    this.ledger.set(ref, entry);
    r.state = "settled"; r.settling = false;
    r.actualMinor = echo.actualMinor;
    r.providerRef = providerRef;
    this.#audit(a.tenantId, a.actorId, "reservation.settle", r.ref, "settled");
    for (const cap of this.#applicableCaps(r)) this.#evaluateAlerts(cap, a.actorId);
    return { ...this.#ledgerView(entry), duplicate: false };
  }
  release(actor, reservationRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const r = this.#reservation(a, reservationRef);
    if (r.state === "released")
      return { ...this.#reservationView(r), duplicate: true };
    if (r.state !== "reserved" || r.settling) fail("INVALID_STATE", 409);
    r.state = "released"; // খরচ লেখা হয় না; ডাক হয়নি বলেই ছাড়
    this.#audit(a.tenantId, a.actorId, "reservation.release", r.ref,
      "released");
    for (const cap of this.#applicableCaps(r)) this.#evaluateAlerts(cap, a.actorId);
    return { ...this.#reservationView(r), duplicate: false };
  }
  listReservations(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.state != null && query.state !== ""
      && !RESERVATION_STATES.includes(query.state)) fail("VALIDATION");
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    let rows = [...this.reservations.values()].filter((r) =>
      r.tenantId === a.tenantId
      && (a.role !== "developer" || r.createdBy === a.actorId));
    if (query.state) rows = rows.filter((r) => r.state === query.state);
    if (query.currency) rows = rows.filter((r) => r.currency === query.currency);
    rows.sort((x, y) => y.createdSeq - x.createdSeq);
    return { reservations: rows.map((r) => this.#reservationView(r)),
      total: rows.length };
  }
  listLedger(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    let rows = [...this.ledger.values()].filter((e) =>
      e.tenantId === a.tenantId
      && (a.role !== "developer" || e.createdBy === a.actorId));
    if (query.currency) rows = rows.filter((e) => e.currency === query.currency);
    rows.sort((x, y) => y.createdSeq - x.createdSeq);
    return { entries: rows.map((e) => this.#ledgerView(e)),
      total: rows.length };
  }
  alerts(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    let caps = this.#visibleCaps(a);
    if (query.currency) caps = caps.filter((c) => c.currency === query.currency);
    const rows = [];
    for (const cap of caps) {
      const view = this.#capView(cap);
      for (const t of cap.alertThresholds)
        rows.push({ scopeType: cap.scopeType, scopeRef: cap.scopeRef,
          currency: cap.currency, threshold: t,
          crossed: view.crossedThresholds.includes(t),
          committedMinor: view.committedMinor, capMinor: cap.capMinor,
          remainingMinor: view.remainingMinor, percentBps: view.percentBps });
    }
    const visible = new Set(caps.map((c) =>
      `${c.currency}|${c.scopeType}|${c.scopeRef}`));
    const events = this.alertEvents.filter((e) => e.tenantId === a.tenantId
      && visible.has(`${e.currency}|${e.scopeType}|${e.scopeRef}`)
      && (!query.currency || e.currency === query.currency));
    return { alerts: rows, events, total: rows.length,
      crossedCount: rows.filter((r) => r.crossed).length };
  }
  summary(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    const own = (r) => r.tenantId === a.tenantId
      && (a.role !== "developer" || r.createdBy === a.actorId);
    const currencies = [...new Set([
      ...this.#visibleCaps(a).map((c) => c.currency),
      ...[...this.ledger.values()].filter(own).map((e) => e.currency),
      ...[...this.reservations.values()].filter(own).map((r) => r.currency),
    ])].filter((c) => !query.currency || c === query.currency).sort();
    return { summaries: currencies.map((currency) => {
      const entries = [...this.ledger.values()]
        .filter((e) => own(e) && e.currency === currency);
      const reservations = [...this.reservations.values()]
        .filter((r) => own(r) && r.currency === currency);
      return { currency,
        settledMinor: entries.reduce((s, e) => s + e.actualMinor, 0),
        reservedMinor: reservations.filter((r) => r.state === "reserved")
          .reduce((s, r) => s + r.estimatedMinor, 0),
        ledgerEntries: entries.length,
        reservationsReserved:
          reservations.filter((r) => r.state === "reserved").length,
        reservationsSettled:
          reservations.filter((r) => r.state === "settled").length,
        reservationsReleased:
          reservations.filter((r) => r.state === "released").length,
        caps: this.#visibleCaps(a).filter((c) => c.currency === currency)
          .map((c) => this.#capView(c)) };
    }), providerBound: typeof this.providerUsagePort === "function" };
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
      caps: [...this.caps.values()].filter(mine).length,
      reservations: [...this.reservations.values()].filter(mine).length,
      ledgerEntries: [...this.ledger.values()].filter(mine).length,
      alertEvents: this.alertEvents.filter(mine).length,
      providerBound: typeof this.providerUsagePort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
