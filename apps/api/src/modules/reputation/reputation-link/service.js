// Reputation-link service (steps 451-455): creator/freelancer
// reputation is computed only from recorded, host-verified source
// events (review, completed/cancelled work, dispute outcome,
// on-time/late delivery, policy violation). The caller supplies
// only a source type + reference; subject, counterpart, outcome,
// rating and occurrence come from the host source port, never the
// payload, and an unbound port is an honest 503. There is no way
// to set a score, weight or tier directly, and no stored score
// column: every summary is recomputed from counted event rows
// under a named formula version (fixed weights, decay half-life,
// repeat-pair diminishing, small-sample shrinkage), so an old
// calculation stays reproducible after a formula change. A subject
// with no counted events has score null and state "new" — never a
// sample or invented number. Repeat-pair, reciprocal and burst
// patterns are flagged out of the score until a neutral moderator
// clears them. The subject can appeal an event (suspended while
// the appeal is live, one final appeal to a different moderator);
// a changed source decision lands as an append-only correction,
// never an edit. Public views are aggregates only; the subject's
// own detail explains every row without counterpart/source ids.
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor, tenant and role come from the host
// session argument only. Existing reputation module is untouched.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const REPUTATION_EVENT_TYPES = Object.freeze([
  "review_received", "work_completed", "work_cancelled",
  "dispute_won", "dispute_lost", "delivery_on_time",
  "delivery_late", "policy_violation",
]);
export const EVENT_STATUSES = Object.freeze([
  "counted", "flagged", "suspended_appeal", "overturned",
  "rejected", "corrected",
]);
export const FLAG_REASONS = Object.freeze(
  ["pair_repeat", "reciprocal", "burst", "negative_burst"]);

// Formula versions: weights are fixed here, never caller-supplied.
// v2 exists so a formula change is a version switch with the old
// calculation still reproducible, not a silent rewrite.
const REVIEW_WEIGHT = { 1: -10, 2: -6, 3: 1, 4: 6, 5: 10 };
export const FORMULA_VERSIONS = Object.freeze({
  v1: Object.freeze({
    halfLifeDays: 180, shrinkageK: 4, scale: 50,
    weights: Object.freeze({
      work_completed: 6, work_cancelled: -8, dispute_won: 4,
      dispute_lost: -12, delivery_on_time: 3, delivery_late: -5,
      policy_violation: -25,
    }),
  }),
  v2: Object.freeze({
    halfLifeDays: 120, shrinkageK: 2, scale: 35,
    weights: Object.freeze({
      work_completed: 6, work_cancelled: -8, dispute_won: 4,
      dispute_lost: -12, delivery_on_time: 3, delivery_late: -5,
      policy_violation: -30,
    }),
  }),
});
export const APPEAL_WINDOW_DAYS = 90;
export const FINAL_APPEAL_WINDOW_DAYS = 30;

const INGESTORS = new Set(["system", "ops", "reputation_service"]);
const MODERATORS = new Set(["moderator", "reputation_moderator", "ops"]);
const VERIFIED_STATUSES = new Set(["verified", "final", "completed"]);
// Score/identity/outcome claims a caller must never supply.
const FAKE_FIELDS = [
  "score", "weight", "tier", "confidence", "rankSignal", "verified",
  "subjectId", "counterpartId", "actorId", "tenantId", "status",
  "outcome", "rating", "occurredAt", "sourceId", "formulaVersion",
  "eventCount", "completedWorkCount", "averageRating",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const DAY = 86_400_000;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;

export const EVENT_LABELS = Object.freeze({
  review_received: { bn: "রিভিউ পেয়েছেন", en: "Review received" },
  work_completed: { bn: "কাজ সম্পন্ন", en: "Work completed" },
  work_cancelled: { bn: "কাজ বাতিল", en: "Work cancelled" },
  dispute_won: { bn: "বিরোধে সিদ্ধান্ত পক্ষে", en: "Dispute decided in favour" },
  dispute_lost: { bn: "বিরোধে সিদ্ধান্ত বিপক্ষে", en: "Dispute decided against" },
  delivery_on_time: { bn: "সময়মতো সরবরাহ", en: "Delivered on time" },
  delivery_late: { bn: "দেরিতে সরবরাহ", en: "Delivered late" },
  policy_violation: { bn: "নীতিভঙ্গ", en: "Policy violation" },
});
export const STATUS_LABELS = Object.freeze({
  counted: { bn: "গণনায় আছে", en: "Counted" },
  flagged: { bn: "যাচাইয়ের অপেক্ষায়, গণনায় নেই", en: "Flagged, not counted" },
  suspended_appeal: { bn: "আপিল চলছে, গণনায় নেই", en: "Appeal live, not counted" },
  overturned: { bn: "আপিলে বাতিল", en: "Overturned on appeal" },
  rejected: { bn: "মডারেশনে বাতিল", en: "Rejected in moderation" },
  corrected: { bn: "সংশোধনীতে বাদ", en: "Removed by correction" },
});

function rejectFakeFields(input) {
  if (!input || typeof input !== "object") return;
  for (const f of FAKE_FIELDS)
    if (input[f] !== undefined) fail("VALIDATION");
}
function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqEnum(v, allowed) {
  if (typeof v !== "string" || !allowed.includes(v)) fail("VALIDATION");
  return v;
}
// A reason the subject and a moderator will read must say something.
function reqReason(v) {
  if (typeof v !== "string") fail("REASON_REQUIRED");
  const t = v.trim().replace(/\s+/g, " ");
  // eslint-disable-next-line no-control-regex
  if (t.length < 10 || t.length > 1000 || /[\u0000-\u001f\u007f]/.test(t))
    fail("REASON_REQUIRED");
  return t;
}
function weightOf(event, formula) {
  if (event.type === "review_received")
    return REVIEW_WEIGHT[event.rating] ?? 0;
  return formula.weights[event.type] ?? 0;
}

export class ReputationLinkService {
  constructor({ auditSink = null, sourcePort = null, slugPort = null,
    now = () => Date.now(), formulaVersion = "v1" } = {}) {
    if (!FORMULA_VERSIONS[formulaVersion]) fail("VALIDATION");
    this.auditSink = auditSink;
    // Host binds sourcePort.verify({tenantId, sourceType, sourceRef})
    // returning the recorded verified event or null, and
    // slugPort.resolveSlug({tenantId, slug}) for public profiles.
    // Unbound ports fail honestly (503), never guess.
    this.sourcePort = sourcePort;
    this.slugPort = slugPort;
    this.now = now;
    this.formulaVersion = formulaVersion;
    this.seq = 0;
    this.state = {
      events: [], appeals: [], corrections: [], audit: [],
      idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
    };
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? [])
      .filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Every mutation runs against a snapshot: any failure restores
  // the whole prior state — no partial writes.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    const seq = this.seq;
    const formula = this.formulaVersion;
    try { return fn(); }
    catch (e) {
      this.state = snapshot; this.seq = seq;
      this.formulaVersion = formula; throw e;
    }
  }
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    const seq = this.seq;
    const formula = this.formulaVersion;
    try { return await fn(); }
    catch (e) {
      this.state = snapshot; this.seq = seq;
      this.formulaVersion = formula; throw e;
    }
  }
  audit(a, eventId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, eventId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  isModerator(a) { return MODERATORS.has(a.role) || a.isOps; }
  requireSignedIn(a) { if (a.role === "guest") fail("FORBIDDEN"); }

  // ---- lookup -----------------------------------------------------------
  findEvent(a, id) {
    const e = this.state.events.find(
      (x) => x.tenantId === a.tenantId && x.id === id);
    if (!e) fail("NOT_FOUND"); // other tenant reads as absent
    return e;
  }
  findAppeal(a, id) {
    const ap = this.state.appeals.find(
      (x) => x.tenantId === a.tenantId && x.id === id);
    if (!ap) fail("NOT_FOUND");
    return ap;
  }
  subjectEvents(tenantId, subjectId) {
    return this.state.events.filter(
      (e) => e.tenantId === tenantId && e.subjectId === subjectId);
  }

  // ---- score computation (only from counted recorded events) ----------
  compute(tenantId, subjectId, formulaVersion = this.formulaVersion) {
    const formula = FORMULA_VERSIONS[formulaVersion];
    if (!formula) fail("VALIDATION");
    const now = this.now();
    const counted = this.subjectEvents(tenantId, subjectId)
      .filter((e) => e.status === "counted")
      .sort((x, y) => Date.parse(x.occurredAt) - Date.parse(y.occurredAt)
        || x.seq - y.seq);
    const n = counted.length;
    // Small-sample shrinkage: few events cannot produce an extreme
    // score; the factor is applied per row so explanation rows sum
    // exactly to the raw total behind the displayed score.
    const shrinkage = n === 0 ? 0 : n / (n + formula.shrinkageK);
    const perCounterpart = new Map();
    const rows = counted.map((e) => {
      const key = e.counterpartId ?? "system";
      const repeatIndex = (perCounterpart.get(key) ?? 0) + 1;
      perCounterpart.set(key, repeatIndex);
      const ageMs = Math.max(0, now - Date.parse(e.occurredAt));
      const decay = Math.pow(0.5, ageMs / (formula.halfLifeDays * DAY));
      const weight = weightOf(e, formula);
      const contribution = weight * decay / Math.sqrt(repeatIndex)
        * shrinkage;
      return { event: e, weight, decay: round4(decay), repeatIndex,
        contribution: round4(contribution) };
    });
    const raw = round4(rows.reduce((s, r) => s + r.contribution, 0));
    const distinctCounterparts = perCounterpart.size;
    const confidence = n === 0 ? 0
      : round2(1 - Math.exp(-distinctCounterparts / 8));
    const policyActive = counted.some((e) =>
      e.type === "policy_violation" &&
      now - Date.parse(e.occurredAt) < formula.halfLifeDays * DAY);
    let score = null;
    let tier = "new";
    if (n > 0) {
      score = Math.round(500 + 500 * Math.tanh(raw / formula.scale));
      if (policyActive) score = Math.min(score, 299);
      tier = policyActive || score < 400 ? "at_risk"
        : score >= 800 && confidence >= 0.5 ? "exemplary"
        : score >= 650 ? "trusted"
        : score >= 550 ? "established" : "emerging";
    }
    const reviews = counted.filter((e) => e.type === "review_received");
    return {
      formulaVersion, rows, raw, score, tier, confidence, shrinkage:
        round4(shrinkage),
      eventCount: n,
      distinctCounterparts,
      completedWorkCount: counted.filter(
        (e) => e.type === "work_completed").length,
      reviewCount: reviews.length,
      averageRating: reviews.length === 0 ? null
        : round2(reviews.reduce((s, e) => s + e.rating, 0)
          / reviews.length),
      positiveCount: rows.filter((r) => r.weight > 0).length,
      negativeCount: rows.filter((r) => r.weight < 0).length,
      policyActive,
      // Search/proposal ordering signal; null for a new subject so
      // "no history" never sorts as a bad score.
      rankSignal: score === null ? null
        : Math.round((score - 500) * confidence),
    };
  }
  summaryView(tenantId, subjectId, extra = {}) {
    const c = this.compute(tenantId, subjectId);
    return {
      ...extra,
      state: c.eventCount === 0 ? "new" : "scored",
      score: c.score, tier: c.tier, confidence: c.confidence,
      formulaVersion: c.formulaVersion,
      eventCount: c.eventCount,
      completedWorkCount: c.completedWorkCount,
      reviewCount: c.reviewCount, averageRating: c.averageRating,
      positiveCount: c.positiveCount, negativeCount: c.negativeCount,
      distinctCounterparts: c.distinctCounterparts,
      rankSignal: c.rankSignal,
    };
  }

  // ---- ingestion: only a host-verified recorded source event ---------
  async ingestEvent(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutateAsync(a, async () => {
      rejectFakeFields(input);
      if (!INGESTORS.has(a.role) && !a.isOps) fail("FORBIDDEN");
      const sourceType = reqEnum(input.sourceType, REPUTATION_EVENT_TYPES);
      const sourceRef = reqString(input.sourceRef, 200);
      if (/^https?:\/\//i.test(sourceRef)) fail("VALIDATION");
      const idempotencyKey = reqString(input.idempotencyKey, 200);
      if (idempotencyKey.length < 8) fail("VALIDATION");
      const fp = fingerprint({ sourceType, sourceRef });
      const prior = this.state.idempotency.find((x) =>
        x.tenantId === a.tenantId && x.actorId === a.userId
        && x.key === idempotencyKey);
      if (prior) {
        if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
        return { ...this.ingestorView(this.findEvent(a, prior.eventId)),
          duplicate: true };
      }
      if (!this.sourcePort?.verify)
        fail("SOURCE_VERIFICATION_UNAVAILABLE");
      let record;
      try {
        record = await this.sourcePort.verify(
          { tenantId: a.tenantId, sourceType, sourceRef });
      } catch { fail("SOURCE_VERIFICATION_UNAVAILABLE"); }
      if (record === null || record === undefined)
        fail("SOURCE_NOT_VERIFIED");
      if (typeof record !== "object" || Array.isArray(record))
        fail("SOURCE_VERIFICATION_UNAVAILABLE");
      // The proof must be for this tenant and this source type, and
      // must itself say the source is verified/final/completed.
      if ((record.tenantId !== undefined
          && record.tenantId !== a.tenantId)
        || (record.sourceType !== undefined
          && record.sourceType !== sourceType)
        || (record.outcome !== undefined
          && record.outcome !== sourceType))
        fail("SOURCE_NOT_VERIFIED");
      if (record.verified !== true
        && !VERIFIED_STATUSES.has(record.status))
        fail("SOURCE_NOT_VERIFIED");
      const sourceId = reqId(record.sourceId);
      const subjectId = reqId(record.subjectId);
      let counterpartId = null;
      if (record.counterpartId !== undefined
        && record.counterpartId !== null)
        counterpartId = reqId(record.counterpartId);
      else if (sourceType !== "policy_violation")
        fail("SOURCE_NOT_VERIFIED");
      if (counterpartId !== null && counterpartId === subjectId)
        fail("SELF_EVENT_FORBIDDEN");
      if (a.userId === subjectId || a.userId === counterpartId)
        fail("CONFLICT_OF_INTEREST");
      let rating = null;
      if (sourceType === "review_received") {
        if (!Number.isSafeInteger(record.rating)
          || record.rating < 1 || record.rating > 5)
          fail("SOURCE_NOT_VERIFIED");
        rating = record.rating;
      } else if (record.rating !== undefined
        && record.rating !== null) fail("SOURCE_NOT_VERIFIED");
      const occurredMs = Date.parse(record.occurredAt);
      if (!Number.isFinite(occurredMs)
        || occurredMs > this.now() + 5 * 60_000)
        fail("SOURCE_NOT_VERIFIED");
      if (this.state.events.some((e) => e.tenantId === a.tenantId
        && e.sourceType === sourceType && e.sourceId === sourceId))
        fail("DUPLICATE_SOURCE");

      const flags = this.detectFlags(a.tenantId, {
        subjectId, counterpartId, type: sourceType, rating });
      const prev = [...this.state.events].reverse()
        .find((e) => e.tenantId === a.tenantId);
      const event = {
        id: randomUUID(), tenantId: a.tenantId,
        seq: ++this.seq,
        sourceType, sourceId, type: sourceType,
        subjectId, counterpartId, rating,
        occurredAt: new Date(occurredMs).toISOString(),
        recordedAt: new Date(this.now()).toISOString(),
        status: flags.length ? "flagged" : "counted",
        flags, priorStatus: null, version: 1,
        prevHash: prev?.hash ?? "genesis", hash: null,
      };
      event.hash = fingerprint({
        tenantId: event.tenantId, seq: event.seq,
        sourceType, sourceId, subjectId, counterpartId, rating,
        occurredAt: event.occurredAt, prevHash: event.prevHash,
      });
      this.state.events.push(event);
      this.state.idempotency.push({
        tenantId: a.tenantId, actorId: a.userId,
        key: idempotencyKey, fingerprint: fp, eventId: event.id,
      });
      this.audit(a, event.id, "event_ingested",
        { sourceType, flags });
      return { ...this.ingestorView(event), duplicate: false };
    });
  }
  // Anti-gaming: repeat pair, reciprocal praise and bursts are
  // flagged out of the score for neutral moderation, not silently
  // counted and not silently dropped (audit keeps the row).
  detectFlags(tenantId, { subjectId, counterpartId, type, rating }) {
    const formula = FORMULA_VERSIONS[this.formulaVersion];
    const weight = weightOf({ type, rating }, formula);
    const now = this.now();
    const live = this.state.events.filter((e) =>
      e.tenantId === tenantId
      && ["counted", "flagged", "suspended_appeal"].includes(e.status));
    const flags = [];
    if (counterpartId) {
      const pair = live.filter((e) => e.subjectId === subjectId
        && e.counterpartId === counterpartId
        && now - Date.parse(e.recordedAt) < 30 * DAY);
      if (pair.length >= 2) flags.push("pair_repeat");
      if (weight > 0 && live.some((e) =>
        e.subjectId === counterpartId && e.counterpartId === subjectId
        && weightOf(e, formula) > 0
        && now - Date.parse(e.recordedAt) < 30 * DAY))
        flags.push("reciprocal");
    }
    const burst = live.filter((e) => e.subjectId === subjectId
      && Math.sign(weightOf(e, formula)) === Math.sign(weight)
      && weight !== 0
      && now - Date.parse(e.recordedAt) < DAY);
    if (burst.length >= 5)
      flags.push(weight > 0 ? "burst" : "negative_burst");
    return flags;
  }
  ingestorView(e) {
    return {
      id: e.id, seq: e.seq, type: e.type, sourceType: e.sourceType,
      sourceId: e.sourceId, subjectId: e.subjectId,
      counterpartId: e.counterpartId, rating: e.rating,
      occurredAt: e.occurredAt, recordedAt: e.recordedAt,
      status: e.status, flags: [...e.flags], version: e.version,
      hash: e.hash, prevHash: e.prevHash,
    };
  }
  verifyChain(actor) {
    const a = this.actor(actor);
    if (!this.isModerator(a) && !INGESTORS.has(a.role)) fail("FORBIDDEN");
    const rows = this.state.events
      .filter((e) => e.tenantId === a.tenantId)
      .sort((x, y) => x.seq - y.seq);
    let prevHash = "genesis";
    for (const e of rows) {
      if (e.prevHash !== prevHash) return { ok: false, atSeq: e.seq };
      const hash = fingerprint({
        tenantId: e.tenantId, seq: e.seq, sourceType: e.sourceType,
        sourceId: e.sourceId, subjectId: e.subjectId,
        counterpartId: e.counterpartId, rating: e.rating,
        occurredAt: e.occurredAt, prevHash: e.prevHash,
      });
      if (hash !== e.hash) return { ok: false, atSeq: e.seq };
      prevHash = e.hash;
    }
    return { ok: true, events: rows.length };
  }

  // ---- public summary / comparison / own detail -----------------------
  async getPublicSummary(actor, slug) {
    const a = this.actor(actor);
    if (typeof slug !== "string" || !SLUG_RE.test(slug))
      fail("VALIDATION");
    if (!this.slugPort?.resolveSlug)
      fail("SOURCE_VERIFICATION_UNAVAILABLE");
    let resolved;
    try {
      resolved = await this.slugPort.resolveSlug(
        { tenantId: a.tenantId, slug });
    } catch { fail("SOURCE_VERIFICATION_UNAVAILABLE"); }
    if (!resolved || typeof resolved !== "object") fail("NOT_FOUND");
    if (resolved.tenantId !== undefined
      && resolved.tenantId !== a.tenantId) fail("NOT_FOUND");
    const subjectId = reqId(resolved.subjectId);
    // Aggregates only: no event rows, counterpart or source identity.
    return this.summaryView(a.tenantId, subjectId, { slug });
  }
  compareSubjects(actor, subjectIds) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    if (!Array.isArray(subjectIds) || subjectIds.length < 1
      || subjectIds.length > 50) fail("VALIDATION");
    const ids = [...new Set(subjectIds.map(reqId))];
    const rows = ids.map((subjectId) =>
      this.summaryView(a.tenantId, subjectId, { subjectId }));
    rows.sort((x, y) => {
      if (x.rankSignal === null && y.rankSignal === null)
        return y.eventCount - x.eventCount;
      if (x.rankSignal === null) return 1; // new last, not "bad"
      if (y.rankSignal === null) return -1;
      return y.rankSignal - x.rankSignal
        || y.eventCount - x.eventCount;
    });
    return { subjects: rows, formulaVersion: this.formulaVersion };
  }
  getSubjectDetail(actor, subjectId, { formulaVersion } = {}) {
    const a = this.actor(actor);
    this.requireSignedIn(a);
    const sid = reqId(subjectId);
    if (a.userId !== sid && !this.isModerator(a)) fail("NOT_FOUND");
    const version = formulaVersion ?? this.formulaVersion;
    if (!FORMULA_VERSIONS[version]) fail("VALIDATION");
    const c = this.compute(a.tenantId, sid, version);
    const rowByEvent = new Map(c.rows.map((r) => [r.event.id, r]));
    const events = this.subjectEvents(a.tenantId, sid)
      .sort((x, y) => x.seq - y.seq)
      .map((e) => {
        const row = rowByEvent.get(e.id);
        const appeal = this.state.appeals.find((ap) =>
          ap.tenantId === a.tenantId && ap.eventId === e.id);
        return {
          id: e.id, type: e.type, label: EVENT_LABELS[e.type],
          rating: e.rating, occurredAt: e.occurredAt,
          status: e.status, statusLabel: STATUS_LABELS[e.status],
          flags: [...e.flags],
          // Pseudonymous counterpart ref: enough to recognise a
          // repeat pattern, never the counterpart's identity.
          counterpartRef: e.counterpartId === null ? null
            : fingerprint(`${a.tenantId}:${e.counterpartId}`)
              .slice(0, 12),
          weight: row?.weight ?? weightOf(
            e, FORMULA_VERSIONS[version]),
          decay: row?.decay ?? null,
          repeatIndex: row?.repeatIndex ?? null,
          contribution: row?.contribution ?? 0,
          appeal: appeal ? {
            id: appeal.id, status: appeal.status,
            canFinalAppeal: appeal.status === "rejected"
              && this.now() <= Date.parse(appeal.finalAppealBy),
          } : null,
          canAppeal: !appeal
            && ["counted", "flagged"].includes(e.status)
            && this.now() - Date.parse(e.recordedAt)
              <= APPEAL_WINDOW_DAYS * DAY,
        };
      });
    return {
      subjectId: sid,
      ...this.summaryView(a.tenantId, sid),
      // Requested-version figures win over the current-formula
      // summary so an old calculation is reproduced exactly.
      state: c.eventCount === 0 ? "new" : "scored",
      score: c.score, tier: c.tier, confidence: c.confidence,
      eventCount: c.eventCount,
      completedWorkCount: c.completedWorkCount,
      reviewCount: c.reviewCount, averageRating: c.averageRating,
      positiveCount: c.positiveCount,
      negativeCount: c.negativeCount,
      distinctCounterparts: c.distinctCounterparts,
      rankSignal: c.rankSignal,
      formulaVersion: version,
      currentFormulaVersion: this.formulaVersion,
      raw: c.raw, shrinkage: c.shrinkage,
      halfLifeDays: FORMULA_VERSIONS[version].halfLifeDays,
      events,
      totals: {
        contributionsSum: round4(events.reduce(
          (s, e) => s + e.contribution, 0)),
        raw: c.raw,
        matches: Math.abs(round4(events.reduce(
          (s, e) => s + e.contribution, 0)) - c.raw) < 0.001,
      },
      improvementHints: this.hints(c),
    };
  }
  hints(c) {
    const hints = [];
    if (c.eventCount === 0) hints.push({
      bn: "এখনো গণনাযোগ্য ঘটনা নেই; যাচাই করা কাজ সম্পন্ন হলে সুনাম তৈরি হবে।",
      en: "No counted events yet; verified completed work will build reputation.",
    });
    if (c.eventCount > 0 && c.distinctCounterparts < 3) hints.push({
      bn: "ভিন্ন ভিন্ন পক্ষের সঙ্গে কাজ বাড়লে আস্থার মাত্রা বাড়বে।",
      en: "Working with more distinct counterparts raises confidence.",
    });
    if (c.negativeCount > 0) hints.push({
      bn: "নেতিবাচক ঘটনার প্রভাব সময়ের সঙ্গে কমে; সময়মতো সরবরাহ তা পুষিয়ে দেয়।",
      en: "Negative events fade over time; on-time delivery offsets them.",
    });
    return hints;
  }
  getMyDetail(actor, opts = {}) {
    const a = this.actor(actor);
    return this.getSubjectDetail(a, a.userId, opts);
  }

  // ---- flag moderation / correction ------------------------------------
  moderateFlag(actor, eventId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      if (!this.isModerator(a)) fail("FORBIDDEN");
      const e = this.findEvent(a, reqId(eventId));
      if (a.userId === e.subjectId || a.userId === e.counterpartId)
        fail("CONFLICT_OF_INTEREST");
      if (e.status !== "flagged") fail("INVALID_TRANSITION");
      const decision = reqEnum(input.decision, ["clear", "reject"]);
      const reason = decision === "reject"
        ? reqReason(input.reason) : null;
      e.status = decision === "clear" ? "counted" : "rejected";
      e.version += 1;
      this.audit(a, e.id, decision === "clear"
        ? "flag_cleared" : "flag_rejected",
        { flags: e.flags, ...(reason ? { reason } : {}) });
      return this.ingestorView(e);
    });
  }
  // A changed source decision (e.g. dispute reversed upstream) is
  // an append-only correction: the original row stays, excluded.
  correctEvent(actor, eventId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      if (!INGESTORS.has(a.role) && !a.isOps) fail("FORBIDDEN");
      const e = this.findEvent(a, reqId(eventId));
      if (a.userId === e.subjectId || a.userId === e.counterpartId)
        fail("CONFLICT_OF_INTEREST");
      if (!["counted", "flagged"].includes(e.status))
        fail("INVALID_TRANSITION");
      const reason = reqReason(input.reason);
      const correctionRef = reqString(input.correctionRef, 200);
      e.status = "corrected";
      e.version += 1;
      const correction = {
        id: randomUUID(), tenantId: a.tenantId, eventId: e.id,
        correctionRef, reason, by: a.userId,
        at: new Date(this.now()).toISOString(),
      };
      this.state.corrections.push(correction);
      this.audit(a, e.id, "event_corrected", { correctionRef });
      return { event: this.ingestorView(e), correction };
    });
  }

  // ---- appeal (subject) + final appeal ----------------------------------
  appealEvent(actor, eventId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      this.requireSignedIn(a);
      const e = this.findEvent(a, reqId(eventId));
      if (a.userId !== e.subjectId) fail("NOT_FOUND");
      if (!["counted", "flagged"].includes(e.status))
        fail("INVALID_TRANSITION");
      if (this.state.appeals.some((ap) =>
        ap.tenantId === a.tenantId && ap.eventId === e.id))
        fail("DUPLICATE_APPEAL");
      if (this.now() - Date.parse(e.recordedAt)
        > APPEAL_WINDOW_DAYS * DAY) fail("APPEAL_WINDOW_CLOSED");
      const reason = reqReason(input.reason);
      const appeal = {
        id: randomUUID(), tenantId: a.tenantId, eventId: e.id,
        appellantId: a.userId, reason, status: "open",
        decidedBy: null, decisionReason: null, finalAppealBy: null,
        finalReason: null, finalDecidedBy: null,
        createdAt: new Date(this.now()).toISOString(), version: 1,
      };
      e.priorStatus = e.status;
      e.status = "suspended_appeal";
      e.version += 1;
      this.state.appeals.push(appeal);
      this.audit(a, e.id, "appeal_opened", { appealId: appeal.id });
      return this.appealView(appeal);
    });
  }
  finalAppeal(actor, appealId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      this.requireSignedIn(a);
      const ap = this.findAppeal(a, reqId(appealId));
      if (a.userId !== ap.appellantId) fail("NOT_FOUND");
      if (ap.status !== "rejected") fail("INVALID_TRANSITION");
      if (this.now() > Date.parse(ap.finalAppealBy))
        fail("APPEAL_WINDOW_CLOSED");
      ap.finalReason = reqReason(input.reason);
      ap.status = "final_open";
      ap.version += 1;
      const e = this.findEvent(a, ap.eventId);
      e.priorStatus = e.status;
      e.status = "suspended_appeal";
      e.version += 1;
      this.audit(a, e.id, "final_appeal_opened", { appealId: ap.id });
      return this.appealView(ap);
    });
  }
  decideAppeal(actor, appealId, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      rejectFakeFields(input);
      if (!this.isModerator(a)) fail("FORBIDDEN");
      const ap = this.findAppeal(a, reqId(appealId));
      const e = this.findEvent(a, ap.eventId);
      if (a.userId === e.subjectId || a.userId === e.counterpartId
        || a.userId === ap.appellantId) fail("CONFLICT_OF_INTEREST");
      const decision = reqEnum(input.decision, ["uphold", "reject"]);
      const reason = reqReason(input.reason);
      if (ap.status === "open") {
        ap.decidedBy = a.userId;
        ap.decisionReason = reason;
        if (decision === "uphold") {
          ap.status = "upheld";
          e.status = "overturned";
        } else {
          ap.status = "rejected";
          ap.finalAppealBy = new Date(
            this.now() + FINAL_APPEAL_WINDOW_DAYS * DAY).toISOString();
          e.status = e.priorStatus ?? "counted";
        }
      } else if (ap.status === "final_open") {
        // Final decision by a different moderator than the first.
        if (a.userId === ap.decidedBy) fail("CONFLICT_OF_INTEREST");
        ap.finalDecidedBy = a.userId;
        ap.decisionReason = reason;
        if (decision === "uphold") {
          ap.status = "final_upheld";
          e.status = "overturned";
        } else {
          ap.status = "final_rejected";
          e.status = e.priorStatus ?? "counted";
        }
      } else fail("INVALID_TRANSITION");
      e.priorStatus = null;
      e.version += 1;
      ap.version += 1;
      this.audit(a, e.id, "appeal_decided",
        { appealId: ap.id, decision, status: ap.status });
      return this.appealView(ap);
    });
  }
  appealView(ap) {
    return {
      id: ap.id, eventId: ap.eventId, status: ap.status,
      reason: ap.reason, decisionReason: ap.decisionReason,
      finalAppealBy: ap.finalAppealBy,
      createdAt: ap.createdAt, version: ap.version,
    };
  }
  listAppeals(actor) {
    const a = this.actor(actor);
    if (!this.isModerator(a)) fail("FORBIDDEN");
    return {
      appeals: this.state.appeals
        .filter((ap) => ap.tenantId === a.tenantId
          && ["open", "final_open"].includes(ap.status))
        .map((ap) => ({
          ...this.appealView(ap),
          event: this.ingestorView(this.findEvent(a, ap.eventId)),
        })),
    };
  }
  listFlagged(actor) {
    const a = this.actor(actor);
    if (!this.isModerator(a)) fail("FORBIDDEN");
    return {
      events: this.state.events
        .filter((e) => e.tenantId === a.tenantId
          && e.status === "flagged")
        .map((e) => this.ingestorView(e)),
    };
  }

  // ---- formula version / audit -------------------------------------------
  setFormulaVersion(actor, input = {}) {
    const a = this.actor(actor);
    return this.mutate(a, () => {
      if (a.role !== "ops" && !a.isOps) fail("FORBIDDEN");
      const version = reqEnum(input.formulaVersion,
        Object.keys(FORMULA_VERSIONS));
      const reason = reqReason(input.reason);
      const from = this.formulaVersion;
      this.formulaVersion = version;
      this.audit(a, null, "formula_version_changed",
        { from, to: version, reason });
      return { formulaVersion: version, previous: from };
    });
  }
  listAudit(actor) {
    const a = this.actor(actor);
    if (!this.isModerator(a)) fail("FORBIDDEN");
    return {
      audit: this.state.audit
        .filter((r) => r.tenantId === a.tenantId)
        .map((r) => structuredClone(r)),
    };
  }
}
