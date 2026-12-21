// Fraud prevention (steps 511-515): rule-based, explainable risk
// evaluation for fake accounts, card testing, coupon abuse, self-dealing
// reputation inflation and mass registration.
//
// Architect decisions (step 511), enforced in code below:
// - Signals are honest and minimal: an enumerated code, a coarse bucket
//   (low|elevated|high) and a declared trusted source. No raw IP, email,
//   phone, card data, device fingerprint, precise location or content is
//   accepted or stored; the subject is kept only as a tenant-scoped
//   SHA-256 hash. A missing signal is unknown, never treated as risk,
//   and "no signals" is never claimed as proof of honesty. There is no
//   ML/black-box score: weights + thresholds are versioned rules and
//   every assessment snapshots the rule version and thresholds used.
// - No automated punishment: the strongest automated outcome is a
//   reversible, action-specific hold_for_review (or a step-up
//   challenge). This module has no ban, account-closure, fund-seizure,
//   reputation-deduction or permanent-block outcome at all -- not for
//   the evaluator, not for a reviewer. A hold needs human review and
//   the subject always has an appeal path decided by a different
//   reviewer than the one who upheld it.
// - Fairness guards: weak signals alone (shared network density, new
//   account) can at most trigger a challenge, never a hold -- a family
//   or an institution behind one network is not one abuser. Payment
//   failures during a provider outage and shared-network density on a
//   known institution network are excluded, and the exclusion is
//   recorded rather than silently dropped.
// - Tenant isolation: tenant comes only from the host actor. A
//   tenant-scoped reviewer/subject touching another tenant's record
//   gets the same NOT_FOUND as a missing record. platform_admin is
//   global by role, and every global queue/read/review is audited.
// - Fail behaviour is explicit: invalid input is rejected, audit-port
//   failure blocks the state change (no unaudited hold/release/rule
//   change), and a full record store refuses new evaluations instead
//   of dropping pending reviews. Nothing fails open silently and no
//   fake success is returned.
// - Reference state is per-process in memory; shared wiring, a real
//   database and signal producers are the Coordinator's / host's.
//   Customers 0, revenue 0, pilot 0: no real fraud prevented is claimed.
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const ACTIONS = Object.freeze(["registration", "payment_attempt",
  "coupon_redemption", "purchase", "payout_request", "reputation_event"]);
export const SUBJECT_TYPES = Object.freeze(
  ["account", "buyer", "seller", "registration_attempt"]);
export const BUCKETS = Object.freeze(["low", "elevated", "high"]);
const BUCKET_FACTOR = Object.freeze({ low: 1, elevated: 2, high: 3 });

// Signal catalogue: code -> allowed trusted sources + default weight.
// A signal from any other source is rejected (provenance, not vibes).
export const SIGNAL_CATALOGUE = Object.freeze({
  mass_registration_velocity: { sources: ["registration"], weight: 30 },
  payment_failure_velocity: { sources: ["payments"], weight: 30 },
  coupon_redemption_velocity: { sources: ["coupons"], weight: 25 },
  self_dealing_pattern: { sources: ["ledger", "reputation"], weight: 35 },
  reputation_ring_pattern: { sources: ["reputation"], weight: 30 },
  refund_chargeback_pattern: { sources: ["payments", "ledger"], weight: 25 },
  repeated_challenge_failure: { sources: ["challenge"], weight: 20 },
  contact_pattern_risk: { sources: ["contact_verification"], weight: 15 },
  new_account_high_value_action: { sources: ["registration", "ledger"], weight: 10 },
  shared_network_density: { sources: ["network_aggregate"], weight: 5 },
});
export const SIGNAL_CODES = Object.freeze(Object.keys(SIGNAL_CATALOGUE));
// Weak/contextual signals: together they may challenge, never hold.
export const WEAK_SIGNALS = Object.freeze(
  ["shared_network_density", "new_account_high_value_action"]);

export const DECISIONS = Object.freeze(
  ["allow", "step_up_challenge", "hold_for_review"]);
export const REVIEW_OUTCOMES = Object.freeze(
  ["release", "uphold_hold", "escalate"]);
export const REASON_CODES = Object.freeze(["evidence_confirmed",
  "insufficient_evidence", "subject_verified", "provider_outage",
  "shared_network_explained", "duplicate_or_error", "needs_specialist"]);

const AUDIT_MESSAGES = {
  "fraud.evaluated": ["ঝুঁকি মূল্যায়ন হয়েছে", "risk evaluation recorded"],
  "fraud.challenge_passed": ["অতিরিক্ত যাচাই সম্পন্ন", "step-up challenge passed"],
  "fraud.challenge_failed": ["অতিরিক্ত যাচাই সম্পন্ন হয়নি, পর্যালোচনায় গেছে",
    "step-up challenge not passed; sent to review"],
  "fraud.reviewed": ["পর্যালোচনার সিদ্ধান্ত হয়েছে", "review decision recorded"],
  "fraud.appeal_opened": ["আপিল খোলা হয়েছে", "appeal opened"],
  "fraud.appeal_decided": ["আপিলের সিদ্ধান্ত হয়েছে", "appeal decision recorded"],
  "fraud.rules_changed": ["ঝুঁকির নিয়ম বদলেছে", "risk rules changed"],
  "fraud.queue_read": ["পর্যালোচনার তালিকা দেখা হয়েছে", "review queue read"],
  "fraud.signals_purged": ["পুরোনো সংকেতের বিবরণ মুছা হয়েছে",
    "old signal detail purged"],
};

const hash = (v) => createHash("sha256").update(String(v)).digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const PII_RE = /[^\s@]+@[^\s@]+\.[^\s@]+|(?:\+?\d[\s-]?){9,}\d/;

function rejectExtra(obj, allowed) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) fail("VALIDATION_FAILED", { field: k });
  }
}
function cleanNote(note) {
  if (note === undefined || note === null) return null;
  if (typeof note !== "string" || note.length > 280 || PII_RE.test(note)) {
    fail("VALIDATION_FAILED", { field: "note" });
  }
  return note.trim() || null;
}

export function defaultRules() {
  return {
    version: 1,
    challengeThreshold: 30,
    holdThreshold: 60,
    weights: Object.fromEntries(
      Object.entries(SIGNAL_CATALOGUE).map(([k, v]) => [k, v.weight])),
  };
}

export class FraudPreventionService {
  #records = new Map(); #idem = new Map(); #audit = [];
  #rules = defaultRules(); #now; #auditPort; #maxRecords; #seq = 0;

  constructor({ now = Date.now, auditPort = null, maxRecords = 10_000 } = {}) {
    this.#now = now; this.#auditPort = auditPort;
    this.#maxRecords = maxRecords;
  }

  get recordCount() { return this.#records.size; }
  get auditLog() { return this.#audit.map((e) => ({ ...e, messages: { ...e.messages } })); }

  #subjectHash(tenantId, subjectRef) { return hash(`${tenantId}:${subjectRef}`); }

  async #recordAudit(entry) {
    const [bn, en] = AUDIT_MESSAGES[entry.action] ?? ["", ""];
    const full = { ...entry, messages: { bn, en },
      at: new Date(this.#now()).toISOString() };
    // Audit before commit: an unauditable state change must not happen.
    if (this.#auditPort) {
      try { await this.#auditPort.record({ ...full }); }
      catch { fail("SERVICE_UNAVAILABLE"); }
    }
    this.#audit.push(full);
    return full;
  }

  #requireInternal(actor) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (actor.role !== "internal_service" && actor.role !== "platform_admin") {
      fail("FORBIDDEN");
    }
    if (!actor.tenantId) fail("VALIDATION_FAILED", { field: "tenant" });
  }
  #requireReviewer(actor) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (actor.role !== "risk_reviewer" && actor.role !== "platform_admin") {
      fail("FORBIDDEN");
    }
    if (actor.role === "risk_reviewer" && !actor.tenantId) {
      fail("VALIDATION_FAILED", { field: "tenant" });
    }
  }
  // Cross-tenant access is indistinguishable from a missing record.
  #visible(actor, id) {
    const r = this.#records.get(id);
    if (!r) fail("NOT_FOUND");
    if (actor.role !== "platform_admin" && r.tenantId !== actor.tenantId) {
      fail("NOT_FOUND");
    }
    return r;
  }

  #validateSignals(signals) {
    if (signals === undefined) return [];
    if (!Array.isArray(signals) || signals.length > SIGNAL_CODES.length) {
      fail("VALIDATION_FAILED", { field: "signals" });
    }
    const byCode = new Map();
    for (const s of signals) {
      if (!isObj(s)) fail("VALIDATION_FAILED", { field: "signals" });
      rejectExtra(s, ["code", "bucket", "source"]);
      const spec = SIGNAL_CATALOGUE[s.code];
      if (!spec || !BUCKETS.includes(s.bucket) ||
          !spec.sources.includes(s.source)) {
        fail("VALIDATION_FAILED", { field: "signals" });
      }
      // Duplicate code: keep the strongest bucket, never double-count.
      const prev = byCode.get(s.code);
      if (!prev || BUCKET_FACTOR[s.bucket] > BUCKET_FACTOR[prev.bucket]) {
        byCode.set(s.code, { code: s.code, bucket: s.bucket, source: s.source });
      }
    }
    return [...byCode.values()];
  }

  /**
   * Internal evaluation only (host service / platform admin with a
   * tenant context); end users cannot probe thresholds. Body carries
   * no tenant/role/score -- those are never read from input.
   */
  async evaluate(actor, input = {}) {
    this.#requireInternal(actor);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["subjectRef", "subjectType", "actionType",
      "signals", "context", "idempotencyKey"]);
    const { subjectRef, subjectType, actionType, idempotencyKey } = input;
    if (typeof subjectRef !== "string" || !subjectRef.trim() ||
        subjectRef.length > 128 || PII_RE.test(subjectRef)) {
      fail("VALIDATION_FAILED", { field: "subjectRef" });
    }
    if (!SUBJECT_TYPES.includes(subjectType)) {
      fail("VALIDATION_FAILED", { field: "subjectType" });
    }
    if (!ACTIONS.includes(actionType)) {
      fail("VALIDATION_FAILED", { field: "actionType" });
    }
    if (typeof idempotencyKey !== "string" || !idempotencyKey.trim() ||
        idempotencyKey.length > 128) {
      fail("VALIDATION_FAILED", { field: "idempotencyKey" });
    }
    const context = input.context ?? {};
    if (!isObj(context)) fail("VALIDATION_FAILED", { field: "context" });
    rejectExtra(context, ["providerOutage", "sharedInstitutionNetwork"]);
    for (const k of Object.keys(context)) {
      if (typeof context[k] !== "boolean") {
        fail("VALIDATION_FAILED", { field: `context.${k}` });
      }
    }
    const signals = this.#validateSignals(input.signals);
    const tenantId = actor.tenantId;
    const fingerprint = hash(JSON.stringify(
      { subjectRef, subjectType, actionType, signals, context }));
    const idemKey = `${tenantId}:${idempotencyKey}`;
    const prior = this.#idem.get(idemKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("STATE_CONFLICT");
      return { ...this.#publicResult(this.#records.get(prior.id)), replayed: true };
    }
    if (this.#records.size >= this.#maxRecords) fail("SERVICE_UNAVAILABLE");

    const excluded = [];
    const counted = signals.filter((s) => {
      if (s.code === "payment_failure_velocity" && context.providerOutage) {
        excluded.push({ code: s.code, reason: "provider_outage" }); return false;
      }
      if (s.code === "shared_network_density" &&
          context.sharedInstitutionNetwork) {
        excluded.push({ code: s.code, reason: "shared_network_explained" });
        return false;
      }
      return true;
    });
    const score = Math.min(100, counted.reduce(
      (sum, s) => sum + this.#rules.weights[s.code] * BUCKET_FACTOR[s.bucket], 0));
    const weakOnly = counted.length > 0 &&
      counted.every((s) => WEAK_SIGNALS.includes(s.code));
    let decision = "allow";
    if (score >= this.#rules.holdThreshold && !weakOnly) {
      decision = "hold_for_review";
    } else if (score >= this.#rules.challengeThreshold) {
      decision = "step_up_challenge";
    }
    const record = {
      id: `risk-${++this.#seq}`, tenantId,
      subjectHash: this.#subjectHash(tenantId, subjectRef.trim()),
      subjectType, actionType, decision,
      status: decision === "allow" ? "closed_allow"
        : decision === "step_up_challenge" ? "challenge_required"
        : "pending_review",
      score, signals: counted, excludedSignals: excluded,
      reasonCodes: counted.map((s) => s.code),
      ruleVersion: this.#rules.version,
      thresholds: { challenge: this.#rules.challengeThreshold,
        hold: this.#rules.holdThreshold },
      weakOnlyGuardApplied: weakOnly && score >= this.#rules.holdThreshold,
      review: null, appeal: null, signalsPurged: false,
      createdAt: new Date(this.#now()).toISOString(),
    };
    await this.#recordAudit({ action: "fraud.evaluated",
      assessmentId: record.id, tenantId, actorId: actor.accountId,
      decision, ruleVersion: record.ruleVersion });
    this.#records.set(record.id, record);
    this.#idem.set(idemKey, { id: record.id, fingerprint });
    return this.#publicResult(record);
  }

  // Internal result: decision + coarse reason codes only, no raw
  // subject, no other tenant's data. Score stays reviewer-side.
  #publicResult(r) {
    return { assessmentId: r.id, decision: r.decision, status: r.status,
      reasonCodes: [...r.reasonCodes],
      excludedSignals: r.excludedSignals.map((e) => ({ ...e })),
      ruleVersion: r.ruleVersion,
      appealAvailable: ["pending_review", "upheld_hold", "escalated"]
        .includes(r.status) };
  }

  /** Host reports the step-up outcome; failure goes to human review. */
  async challengeResult(actor, id, input = {}) {
    this.#requireInternal(actor);
    const r = this.#visible(actor, id);
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["outcome"]);
    if (!["passed", "failed"].includes(input.outcome)) {
      fail("VALIDATION_FAILED", { field: "outcome" });
    }
    if (r.status !== "challenge_required") fail("STATE_CONFLICT");
    await this.#recordAudit({
      action: input.outcome === "passed"
        ? "fraud.challenge_passed" : "fraud.challenge_failed",
      assessmentId: r.id, tenantId: r.tenantId, actorId: actor.accountId });
    r.status = input.outcome === "passed" ? "released" : "pending_review";
    return this.#publicResult(r);
  }

  async queue(actor, { status = null, limit = 50 } = {}) {
    this.#requireReviewer(actor);
    if (status !== null && typeof status !== "string") {
      fail("VALIDATION_FAILED", { field: "status" });
    }
    const cap = Math.min(100, Math.max(1,
      Number.isInteger(limit) ? limit : 50));
    const rows = [...this.#records.values()]
      .filter((r) => actor.role === "platform_admin" ||
        r.tenantId === actor.tenantId)
      .filter((r) => status === null || r.status === status)
      .slice(0, cap)
      .map((r) => this.#reviewerView(r));
    await this.#recordAudit({ action: "fraud.queue_read",
      tenantId: actor.tenantId ?? null, actorId: actor.accountId,
      count: rows.length });
    return { items: rows, count: rows.length };
  }

  #reviewerView(r) {
    return { assessmentId: r.id, tenantId: r.tenantId,
      subjectHashPrefix: r.subjectHash.slice(0, 12),
      subjectType: r.subjectType, actionType: r.actionType,
      decision: r.decision, status: r.status, score: r.score,
      signals: r.signals.map((s) => ({ ...s })),
      excludedSignals: r.excludedSignals.map((e) => ({ ...e })),
      reasonCodes: [...r.reasonCodes], ruleVersion: r.ruleVersion,
      thresholds: { ...r.thresholds },
      weakOnlyGuardApplied: r.weakOnlyGuardApplied,
      review: r.review ? { ...r.review } : null,
      appeal: r.appeal ? { ...r.appeal } : null,
      signalsPurged: r.signalsPurged, createdAt: r.createdAt };
  }

  async explain(actor, id) {
    this.#requireReviewer(actor);
    return this.#reviewerView(this.#visible(actor, id));
  }

  /** Subject's own view: generic state + appeal path, nothing else. */
  subjectView(actor, id) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    const r = this.#records.get(id);
    if (!r || r.tenantId !== actor.tenantId ||
        r.subjectHash !== this.#subjectHash(r.tenantId, actor.accountId)) {
      fail("NOT_FOUND");
    }
    return { assessmentId: r.id, status: r.status,
      appealAvailable: ["pending_review", "upheld_hold", "escalated"]
        .includes(r.status),
      appealStatus: r.appeal?.status ?? null };
  }

  #validateDecisionInput(input, { outcomes, evidenceFrom = null }) {
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["outcome", "reasonCode", "evidenceCodes", "note"]);
    if (!outcomes.includes(input.outcome)) {
      fail("VALIDATION_FAILED", { field: "outcome" });
    }
    if (!REASON_CODES.includes(input.reasonCode)) {
      fail("VALIDATION_FAILED", { field: "reasonCode" });
    }
    const evidence = input.evidenceCodes ?? [];
    if (!Array.isArray(evidence) || evidence.length > SIGNAL_CODES.length ||
        evidence.some((e) => !SIGNAL_CODES.includes(e) &&
          e !== "reviewer_observed")) {
      fail("VALIDATION_FAILED", { field: "evidenceCodes" });
    }
    // Upholding a hold needs stated evidence, not a bare assertion.
    if (input.outcome === "uphold_hold" && evidence.length === 0) {
      fail("VALIDATION_FAILED", { field: "evidenceCodes" });
    }
    if (evidenceFrom && evidence.some((e) => e !== "reviewer_observed" &&
        !evidenceFrom.includes(e))) {
      fail("VALIDATION_FAILED", { field: "evidenceCodes" });
    }
    return { outcome: input.outcome, reasonCode: input.reasonCode,
      evidenceCodes: [...evidence], note: cleanNote(input.note) };
  }

  async review(actor, id, input = {}) {
    this.#requireReviewer(actor);
    const r = this.#visible(actor, id);
    if (r.subjectHash === this.#subjectHash(r.tenantId, actor.accountId)) {
      fail("FORBIDDEN"); // never review your own case
    }
    if (r.status !== "pending_review") fail("STATE_CONFLICT");
    const d = this.#validateDecisionInput(input,
      { outcomes: REVIEW_OUTCOMES, evidenceFrom: r.reasonCodes });
    await this.#recordAudit({ action: "fraud.reviewed",
      assessmentId: r.id, tenantId: r.tenantId, actorId: actor.accountId,
      outcome: d.outcome, reasonCode: d.reasonCode });
    r.review = { ...d, reviewerId: actor.accountId,
      at: new Date(this.#now()).toISOString() };
    r.status = d.outcome === "release" ? "released"
      : d.outcome === "uphold_hold" ? "upheld_hold" : "escalated";
    return this.#reviewerView(r);
  }

  /** Spec endpoint: release is a review outcome, never a bare flip. */
  async release(actor, id, input = {}) {
    return this.review(actor, id, { ...input, outcome: "release" });
  }

  async appeal(actor, id, input = {}) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    const r = this.#records.get(id);
    if (!r || r.tenantId !== actor.tenantId ||
        r.subjectHash !== this.#subjectHash(r.tenantId, actor.accountId)) {
      fail("NOT_FOUND");
    }
    if (!isObj(input)) fail("VALIDATION_FAILED");
    rejectExtra(input, ["reasonCode", "note"]);
    if (!REASON_CODES.includes(input.reasonCode)) {
      fail("VALIDATION_FAILED", { field: "reasonCode" });
    }
    const note = cleanNote(input.note);
    if (r.appeal?.status === "open") {
      return { ...this.subjectView(actor, id), replayed: true };
    }
    if (!["pending_review", "upheld_hold", "escalated"].includes(r.status)) {
      fail("STATE_CONFLICT");
    }
    await this.#recordAudit({ action: "fraud.appeal_opened",
      assessmentId: r.id, tenantId: r.tenantId,
      actorHash: r.subjectHash,
      reasonCode: input.reasonCode });
    r.appeal = { status: "open", reasonCode: input.reasonCode, note,
      at: new Date(this.#now()).toISOString(), decidedBy: null };
    return this.subjectView(actor, id);
  }

  async decideAppeal(actor, id, input = {}) {
    this.#requireReviewer(actor);
    const r = this.#visible(actor, id);
    if (r.appeal?.status !== "open") fail("STATE_CONFLICT");
    if (r.subjectHash === this.#subjectHash(r.tenantId, actor.accountId)) {
      fail("FORBIDDEN");
    }
    // The reviewer who upheld the hold cannot judge the appeal.
    if (r.review && r.review.reviewerId === actor.accountId) fail("FORBIDDEN");
    const d = this.#validateDecisionInput(input,
      { outcomes: ["release", "uphold_hold"], evidenceFrom: r.reasonCodes });
    await this.#recordAudit({ action: "fraud.appeal_decided",
      assessmentId: r.id, tenantId: r.tenantId, actorId: actor.accountId,
      outcome: d.outcome, reasonCode: d.reasonCode });
    r.appeal = { ...r.appeal, status: "decided", outcome: d.outcome,
      decidedBy: actor.accountId, decisionReasonCode: d.reasonCode,
      evidenceCodes: d.evidenceCodes, note: d.note };
    r.status = d.outcome === "release" ? "released" : "appeal_upheld";
    return this.#reviewerView(r);
  }

  getRules(actor) {
    this.#requireReviewer(actor);
    return { ...this.#rules, weights: { ...this.#rules.weights },
      weakSignals: [...WEAK_SIGNALS],
      automatedOutcomes: [...DECISIONS],
      note: "no automated ban/closure/seizure outcome exists" };
  }

  async patchRules(actor, patch = {}) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    if (!isObj(patch)) fail("VALIDATION_FAILED");
    // Any attempt to add a punishment outcome is an unknown field.
    rejectExtra(patch, ["challengeThreshold", "holdThreshold",
      "weights", "expectedVersion"]);
    if (patch.expectedVersion !== undefined &&
        patch.expectedVersion !== this.#rules.version) {
      fail("VERSION_CONFLICT");
    }
    const next = { ...this.#rules, weights: { ...this.#rules.weights } };
    for (const k of ["challengeThreshold", "holdThreshold"]) {
      if (patch[k] !== undefined) {
        if (!Number.isInteger(patch[k]) || patch[k] < 5 || patch[k] > 100) {
          fail("VALIDATION_FAILED", { field: k });
        }
        next[k] = patch[k];
      }
    }
    if (patch.weights !== undefined) {
      if (!isObj(patch.weights)) fail("VALIDATION_FAILED", { field: "weights" });
      for (const [code, w] of Object.entries(patch.weights)) {
        if (!SIGNAL_CATALOGUE[code] || !Number.isInteger(w) ||
            w < 0 || w > 50) {
          fail("VALIDATION_FAILED", { field: `weights.${code}` });
        }
        // Weak/contextual signals stay weak by rule, not by goodwill.
        if (WEAK_SIGNALS.includes(code) && w > 10) {
          fail("VALIDATION_FAILED", { field: `weights.${code}` });
        }
        next.weights[code] = w;
      }
    }
    if (next.challengeThreshold >= next.holdThreshold) {
      fail("VALIDATION_FAILED", { field: "holdThreshold" });
    }
    next.version = this.#rules.version + 1;
    await this.#recordAudit({ action: "fraud.rules_changed",
      tenantId: actor.tenantId ?? null, actorId: actor.accountId,
      version: next.version,
      changed: Object.keys(patch).filter((k) => k !== "expectedVersion") });
    this.#rules = next;
    return this.getRules(actor);
  }

  /**
   * Retention: strip signal detail from closed records created before
   * the host-supplied cutoff; decision/rule-version/reason codes stay
   * so old decisions remain explainable in aggregate. Open cases are
   * never purged. Returns an honest count.
   */
  async purgeSignalDetail(actor, cutoffIso) {
    if (!actor?.accountId) fail("UNAUTHENTICATED");
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    const cutoff = Date.parse(cutoffIso);
    if (!Number.isFinite(cutoff)) fail("VALIDATION_FAILED", { field: "cutoff" });
    const targets = [...this.#records.values()].filter((r) =>
      !r.signalsPurged && Date.parse(r.createdAt) < cutoff &&
      ["closed_allow", "released", "appeal_upheld"]
        .includes(r.status) && r.appeal?.status !== "open");
    await this.#recordAudit({ action: "fraud.signals_purged",
      tenantId: actor.tenantId ?? null, actorId: actor.accountId,
      count: targets.length });
    for (const r of targets) { r.signals = []; r.signalsPurged = true; }
    return { purged: targets.length };
  }
}
