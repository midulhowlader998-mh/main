// Mistake notebook service (steps 321-325): MistakeCollector +
// ReviewScheduler. Mistakes come ONLY from real recorded attempts
// returned by the `attempts` source port — never caller-supplied,
// never invented. Unbound/failing source = honest blocked error,
// never a claimed-empty or stale notebook. Same canonical question
// (including variants) is one entry with a growing count; a
// correction marks "learned" only after two due, server-graded
// successes; a later recorded mistake reopens the entry with its
// history intact. There is no delete or edit path.
//
// Ports (injected by the Coordinator when wiring; unbound =
// fail-closed):
//   attempts.listRecordedAttempts(tenantId, learnerId) -> [{
//     attemptId, learnerId, courseId?, subjectId?, subjectTitleBn?,
//     subjectTitleEn?, topicId?, topicTitleBn?, topicTitleEn?,
//     questionId, variantOfQuestionId?, questionTextBn?,
//     questionTextEn?, isCorrect (boolean, recorded result),
//     givenAnswer?, correctAnswer?, explanationBn?, explanationEn?,
//     category?, recordedAt }]
//   guardianLinks.isVerifiedGuardian(tenantId, guardianId, learnerId)
//   teacherScope.listLearners(tenantId, teacherId, courseId)
//     -> [learnerId]  (teacher's own class scope only)
//   auditSink(row)    (optional hook; failure rolls back)
//
// Actor, tenant and role come from the host session argument only.
// Child-data minimisation: no names, contacts, age or device data
// anywhere; the learner's own answers appear only in the learner's
// own view; guardian/teacher views carry counts only. Review
// submissions are stored as a hash, never raw.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const MISTAKE_CATEGORIES = Object.freeze([
  "concept_gap", "calculation", "comprehension", "procedure",
  "recall", "uncategorized",
]);
export const LEARNED_STREAK = 2;
const LEARNER_ROLES = new Set(["learner", "student"]);
const GUARDIAN_ROLES = new Set(["guardian", "parent"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_SCOPE_LEARNERS = 500;
const SMALL_CELL = 3; // teacher cells below this many learners suppress

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const hashText = (s) => createHash("sha256").update(s).digest("hex");

// Grading normalisation: NFC, Bengali digits to ASCII, collapsed
// whitespace, case-folded. Deliberately conservative — near-miss
// answers are not marked correct by guessing.
export function normalizeAnswer(v) {
  return String(v ?? "")
    .normalize("NFC")
    .replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)))
    .trim().replace(/\s+/g, " ").toLowerCase();
}

function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
function optText(v, max) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max ? t : null;
}
function parseAt(v, fallbackMs) {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : fallbackMs;
}

export class MistakeNotebookService {
  constructor({
    attempts = null, guardianLinks = null, teacherScope = null,
    auditSink = null, now = () => Date.now(),
  } = {}) {
    this.attempts = attempts;
    this.guardianLinks = guardianLinks;
    this.teacherScope = teacherScope;
    this.auditSink = auditSink;
    this.now = now;
    this.state = {
      entries: [], reviews: [], sources: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards ---------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: typeof actor.role === "string" && actor.role.trim() &&
        actor.role.trim().length <= 40 ? actor.role.trim()
        : fail("VALIDATION"),
      isOps: actor.isOps === true,
    };
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Every mutation runs against a snapshot: any failure (validation,
  // port, audit sink) restores the whole prior state.
  async mutate(fn) {
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (e) {
      this.state = snapshot;
      throw e;
    }
  }
  audit(a, learnerId, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, learnerId,
      actorId: a.userId, role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }

  // ---- MistakeCollector ---------------------------------------------------
  // Sync one learner's notebook from recorded attempts. Idempotent by
  // attemptId. Rows for another learner, or with a malformed shape,
  // are skipped and counted — never guessed into mistakes.
  async syncLearner(a, learnerId) {
    if (!this.attempts?.listRecordedAttempts) fail("SOURCE_UNAVAILABLE");
    let rows;
    try {
      rows = await this.attempts.listRecordedAttempts(a.tenantId, learnerId);
    } catch { fail("SOURCE_UNAVAILABLE"); }
    if (!Array.isArray(rows)) fail("SOURCE_UNAVAILABLE");
    return this.mutate(async () => {
      const processed = new Set(this.state.sources
        .filter((s) => s.tenantId === a.tenantId && s.learnerId === learnerId)
        .map((s) => s.attemptId));
      const ordered = [...rows].sort((x, y) =>
        parseAt(x?.recordedAt, 0) - parseAt(y?.recordedAt, 0));
      let collected = 0;
      let skipped = 0;
      for (const row of ordered) {
        const valid = row && typeof row === "object" &&
          typeof row.attemptId === "string" && ID_RE.test(row.attemptId) &&
          row.learnerId === learnerId &&
          typeof row.questionId === "string" && ID_RE.test(row.questionId) &&
          typeof row.isCorrect === "boolean";
        if (!valid) { skipped += 1; continue; }
        if (processed.has(row.attemptId)) continue;
        const atMs = parseAt(row.recordedAt, this.now());
        const canonical = typeof row.variantOfQuestionId === "string" &&
          ID_RE.test(row.variantOfQuestionId)
          ? row.variantOfQuestionId : row.questionId;
        let entry = this.state.entries.find((e) =>
          e.tenantId === a.tenantId && e.learnerId === learnerId &&
          e.canonicalQuestionId === canonical);
        if (!row.isCorrect) {
          if (!entry) {
            entry = {
              id: randomUUID(), tenantId: a.tenantId, learnerId,
              canonicalQuestionId: canonical, variantQuestionIds: [],
              courseId: null, subjectId: null, subjectTitleBn: null,
              subjectTitleEn: null, topicId: null, topicTitleBn: null,
              topicTitleEn: null, questionTextBn: null, questionTextEn: null,
              category: "uncategorized", givenAnswer: null,
              correctAnswer: null, explanationBn: null, explanationEn: null,
              status: "needs_practice", occurrenceCount: 0, correctStreak: 0,
              reviewCount: 0, reviewCorrectCount: 0, reviewWrongCount: 0,
              learnedCount: 0, reopenedCount: 0,
              firstSeenAt: new Date(atMs).toISOString(),
              lastSeenAt: new Date(atMs).toISOString(),
              nextReviewAt: new Date(atMs).toISOString(), learnedAt: null,
            };
            this.state.entries.push(entry);
          }
          if (entry.status === "learned") {
            entry.status = "needs_practice";
            entry.reopenedCount += 1;
            entry.learnedAt = null;
          } else if (entry.status === "reviewing") {
            entry.status = "needs_practice";
          }
          entry.correctStreak = 0;
          entry.occurrenceCount += 1;
          entry.lastSeenAt = new Date(atMs).toISOString();
          entry.nextReviewAt = new Date(atMs).toISOString();
          if (row.questionId !== canonical &&
              !entry.variantQuestionIds.includes(row.questionId))
            entry.variantQuestionIds.push(row.questionId);
          // Latest recorded facts win; absent fields never erase a
          // previously recorded explanation or correct answer.
          entry.courseId = optId(row.courseId) ?? entry.courseId;
          entry.subjectId = optId(row.subjectId) ?? entry.subjectId;
          entry.topicId = optId(row.topicId) ?? entry.topicId;
          entry.subjectTitleBn = optText(row.subjectTitleBn, 200) ?? entry.subjectTitleBn;
          entry.subjectTitleEn = optText(row.subjectTitleEn, 200) ?? entry.subjectTitleEn;
          entry.topicTitleBn = optText(row.topicTitleBn, 200) ?? entry.topicTitleBn;
          entry.topicTitleEn = optText(row.topicTitleEn, 200) ?? entry.topicTitleEn;
          entry.questionTextBn = optText(row.questionTextBn, 1000) ?? entry.questionTextBn;
          entry.questionTextEn = optText(row.questionTextEn, 1000) ?? entry.questionTextEn;
          entry.givenAnswer = optText(row.givenAnswer, 500) ?? entry.givenAnswer;
          entry.correctAnswer = optText(row.correctAnswer, 500) ?? entry.correctAnswer;
          entry.explanationBn = optText(row.explanationBn, 2000) ?? entry.explanationBn;
          entry.explanationEn = optText(row.explanationEn, 2000) ?? entry.explanationEn;
          if (MISTAKE_CATEGORIES.includes(row.category) &&
              row.category !== "uncategorized")
            entry.category = row.category;
        } else if (entry && entry.status !== "learned") {
          // A later recorded correct answer on the same canonical
          // question is real correction evidence — same due rule as
          // a review, so rapid repeats cannot inflate "learned".
          this.applyCorrection(entry, atMs);
        }
        this.state.sources.push({
          id: randomUUID(), tenantId: a.tenantId, learnerId,
          entryId: entry ? entry.id : null, attemptId: row.attemptId,
          questionId: row.questionId, isCorrect: row.isCorrect,
          recordedAt: new Date(atMs).toISOString(),
          at: new Date(this.now()).toISOString(),
        });
        processed.add(row.attemptId);
        collected += 1;
      }
      if (collected > 0)
        this.audit(a, learnerId, "mistake.collect", { collected, skipped });
      return { collected, skippedSourceRows: skipped };
    });
  }

  // One graded success at time atMs. Returns whether it counted
  // toward "learned" (only when the entry was due).
  applyCorrection(entry, atMs) {
    const dueMs = entry.nextReviewAt ? Date.parse(entry.nextReviewAt) : 0;
    if (atMs < dueMs) return false;
    entry.correctStreak = Math.min(LEARNED_STREAK, entry.correctStreak + 1);
    if (entry.correctStreak >= LEARNED_STREAK) {
      entry.status = "learned";
      entry.learnedCount += 1;
      entry.learnedAt = new Date(atMs).toISOString();
      entry.nextReviewAt = null;
    } else {
      entry.status = "reviewing";
      entry.nextReviewAt = new Date(atMs + DAY_MS).toISOString();
    }
    return true;
  }

  entriesOf(a, learnerId) {
    return this.state.entries.filter(
      (e) => e.tenantId === a.tenantId && e.learnerId === learnerId);
  }

  entryView(entry) {
    const nowMs = this.now();
    return {
      id: entry.id,
      canonicalQuestionId: entry.canonicalQuestionId,
      variantQuestionIds: [...entry.variantQuestionIds],
      courseId: entry.courseId, subjectId: entry.subjectId,
      subjectTitleBn: entry.subjectTitleBn, subjectTitleEn: entry.subjectTitleEn,
      topicId: entry.topicId, topicTitleBn: entry.topicTitleBn,
      topicTitleEn: entry.topicTitleEn,
      questionTextBn: entry.questionTextBn, questionTextEn: entry.questionTextEn,
      category: entry.category, status: entry.status,
      occurrenceCount: entry.occurrenceCount,
      correctStreak: entry.correctStreak,
      reviewCount: entry.reviewCount,
      reviewCorrectCount: entry.reviewCorrectCount,
      reviewWrongCount: entry.reviewWrongCount,
      learnedCount: entry.learnedCount, reopenedCount: entry.reopenedCount,
      givenAnswer: entry.givenAnswer, correctAnswer: entry.correctAnswer,
      explanationBn: entry.explanationBn, explanationEn: entry.explanationEn,
      explanationMissing: !entry.explanationBn && !entry.explanationEn,
      // Supportive next step: source explanation when there is one,
      // otherwise clearly-marked general guidance — never passed
      // off as a subject explanation.
      howToFix: (!entry.explanationBn && !entry.explanationEn)
        ? { kind: "general_guidance",
            bn: "ব্যাখ্যা এখনো আসেনি। প্রশ্নটি আবার পড়ে নিজের উত্তরটি কোথায় আলাদা হলো খুঁজুন, তারপর নির্ধারিত দিনে আবার চেষ্টা করুন।",
            en: "No explanation has arrived yet. Re-read the question, find where your answer differed, then try again on the scheduled day." }
        : { kind: "source_explanation",
            bn: entry.explanationBn, en: entry.explanationEn },
      reviewable: entry.correctAnswer !== null,
      firstSeenAt: entry.firstSeenAt, lastSeenAt: entry.lastSeenAt,
      nextReviewAt: entry.nextReviewAt, learnedAt: entry.learnedAt,
      due: entry.status !== "learned" && entry.nextReviewAt !== null &&
        Date.parse(entry.nextReviewAt) <= nowMs,
    };
  }

  summarize(entries) {
    const group = (keyOf, labelOf) => {
      const map = new Map();
      for (const e of entries) {
        const key = keyOf(e);
        if (!map.has(key))
          map.set(key, {
            ...labelOf(e), openCount: 0, learnedCount: 0, occurrenceCount: 0,
          });
        const g = map.get(key);
        if (e.status === "learned") g.learnedCount += 1;
        else g.openCount += 1;
        g.occurrenceCount += e.occurrenceCount;
      }
      return [...map.values()].sort((x, y) =>
        y.openCount - x.openCount || y.occurrenceCount - x.occurrenceCount);
    };
    return {
      totalEntries: entries.length,
      openCount: entries.filter((e) => e.status !== "learned").length,
      learnedCount: entries.filter((e) => e.status === "learned").length,
      occurrenceCount: entries.reduce((n, e) => n + e.occurrenceCount, 0),
      bySubject: group(
        (e) => e.subjectId ?? "unknown",
        (e) => ({
          subjectId: e.subjectId, subjectTitleBn: e.subjectTitleBn,
          subjectTitleEn: e.subjectTitleEn,
        })),
      byTopic: group(
        (e) => `${e.subjectId ?? "unknown"}:${e.topicId ?? "unknown"}`,
        (e) => ({
          subjectId: e.subjectId, topicId: e.topicId,
          topicTitleBn: e.topicTitleBn, topicTitleEn: e.topicTitleEn,
        })),
      byCategory: group(
        (e) => e.category, (e) => ({ category: e.category })),
    };
  }

  // ---- learner notebook ---------------------------------------------------
  async getMyNotebook(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
    if (input.learnerId !== undefined && input.learnerId !== null &&
        input.learnerId !== a.userId) fail("FORBIDDEN");
    const sync = await this.syncLearner(a, a.userId);
    const entries = this.entriesOf(a, a.userId)
      .map((e) => this.entryView(e))
      .sort((x, y) => Number(y.due) - Number(x.due) ||
        String(y.lastSeenAt).localeCompare(String(x.lastSeenAt)));
    return {
      learnerId: a.userId, empty: entries.length === 0,
      totalEntries: entries.length,
      openCount: entries.filter((e) => e.status !== "learned").length,
      learnedCount: entries.filter((e) => e.status === "learned").length,
      dueCount: entries.filter((e) => e.due).length,
      skippedSourceRows: sync.skippedSourceRows, entries,
    };
  }

  // ---- ReviewScheduler: graded re-practice --------------------------------
  async review(actor, entryId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (a.isOps || !LEARNER_ROLES.has(a.role)) fail("FORBIDDEN");
    const rid = reqId(entryId);
    if (typeof input.submittedAnswer !== "string" ||
        !input.submittedAnswer.trim() || input.submittedAnswer.length > 500)
      fail("VALIDATION");
    const submittedAnswer = input.submittedAnswer.trim();
    const idempotencyKey = input.idempotencyKey === undefined ||
      input.idempotencyKey === null ? null : reqId(input.idempotencyKey);
    // Sync first so a newly recorded mistake/reopen is never graded
    // against stale state; a failing source blocks honestly.
    await this.syncLearner(a, a.userId);
    return this.mutate(async () => {
      const fp = fingerprint({ entryId: rid, submittedAnswer });
      if (idempotencyKey) {
        const prior = this.state.idempotency.find((r) =>
          r.tenantId === a.tenantId && r.actorId === a.userId &&
          r.operation === "mistake.review" && r.key === idempotencyKey);
        if (prior) {
          if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
          return structuredClone(prior.result);
        }
      }
      // Own entries only; another learner's (or tenant's) entry is
      // indistinguishable from absent — existence is not revealed.
      const entry = this.state.entries.find((e) =>
        e.tenantId === a.tenantId && e.learnerId === a.userId && e.id === rid);
      if (!entry) fail("NOT_FOUND");
      if (!entry.correctAnswer) fail("REVIEW_UNGRADED");
      const atMs = this.now();
      const isCorrect = normalizeAnswer(submittedAnswer) ===
        normalizeAnswer(entry.correctAnswer);
      let countedTowardLearned = false;
      entry.reviewCount += 1;
      if (isCorrect) {
        entry.reviewCorrectCount += 1;
        countedTowardLearned = entry.status === "learned"
          ? false : this.applyCorrection(entry, atMs);
      } else {
        // A wrong re-practice is real evidence either way: the
        // streak breaks and the entry returns to practice.
        entry.reviewWrongCount += 1;
        entry.correctStreak = 0;
        if (entry.status === "learned") {
          entry.reopenedCount += 1;
          entry.learnedAt = null;
        }
        entry.status = "needs_practice";
        entry.nextReviewAt = new Date(atMs).toISOString();
      }
      this.state.reviews.push({
        id: randomUUID(), tenantId: a.tenantId, learnerId: a.userId,
        entryId: entry.id, submittedAnswerHash: hashText(submittedAnswer),
        isCorrect, countedTowardLearned, statusAfter: entry.status,
        at: new Date(atMs).toISOString(),
      });
      this.audit(a, a.userId, "mistake.review", {
        entryId: entry.id, isCorrect, countedTowardLearned,
        statusAfter: entry.status,
      });
      const result = {
        entryId: entry.id, isCorrect, countedTowardLearned,
        status: entry.status, correctStreak: entry.correctStreak,
        nextReviewAt: entry.nextReviewAt,
        explanationBn: entry.explanationBn,
        explanationEn: entry.explanationEn,
        explanationMissing: !entry.explanationBn && !entry.explanationEn,
      // Supportive next step: source explanation when there is one,
      // otherwise clearly-marked general guidance — never passed
      // off as a subject explanation.
      howToFix: (!entry.explanationBn && !entry.explanationEn)
        ? { kind: "general_guidance",
            bn: "ব্যাখ্যা এখনো আসেনি। প্রশ্নটি আবার পড়ে নিজের উত্তরটি কোথায় আলাদা হলো খুঁজুন, তারপর নির্ধারিত দিনে আবার চেষ্টা করুন।",
            en: "No explanation has arrived yet. Re-read the question, find where your answer differed, then try again on the scheduled day." }
        : { kind: "source_explanation",
            bn: entry.explanationBn, en: entry.explanationEn },
      reviewable: entry.correctAnswer !== null,
        entry: this.entryView(entry),
      };
      if (idempotencyKey)
        this.state.idempotency.push({
          tenantId: a.tenantId, actorId: a.userId,
          operation: "mistake.review", key: idempotencyKey,
          fingerprint: fp, result: structuredClone(result),
        });
      return result;
    });
  }

  // ---- summaries by role ----------------------------------------------------
  async getSummary(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (a.isOps) fail("FORBIDDEN");
    if (LEARNER_ROLES.has(a.role)) {
      if (input.learnerId !== undefined && input.learnerId !== null &&
          input.learnerId !== a.userId) fail("FORBIDDEN");
      const sync = await this.syncLearner(a, a.userId);
      return {
        scope: "own", learnerId: a.userId,
        skippedSourceRows: sync.skippedSourceRows,
        ...this.summarize(this.entriesOf(a, a.userId)),
      };
    }
    if (GUARDIAN_ROLES.has(a.role)) {
      const learnerId = reqId(input.learnerId);
      if (!this.guardianLinks?.isVerifiedGuardian)
        fail("GUARDIAN_LINK_UNAVAILABLE");
      let ok;
      try {
        ok = await this.guardianLinks.isVerifiedGuardian(
          a.tenantId, a.userId, learnerId);
      } catch { fail("GUARDIAN_LINK_UNAVAILABLE"); }
      if (ok !== true) fail("FORBIDDEN");
      const sync = await this.syncLearner(a, learnerId);
      await this.mutate(async () =>
        this.audit(a, learnerId, "mistake.summary.guardian", {}));
      // Weak-topic counts only — no entries, no answers.
      return {
        scope: "guardian", learnerId,
        skippedSourceRows: sync.skippedSourceRows,
        ...this.summarize(this.entriesOf(a, learnerId)),
      };
    }
    if (a.role === "teacher") {
      const courseId = reqId(input.courseId);
      if (!this.teacherScope?.listLearners) fail("TEACHER_SCOPE_UNAVAILABLE");
      let learnerIds;
      try {
        learnerIds = await this.teacherScope.listLearners(
          a.tenantId, a.userId, courseId);
      } catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
      if (!Array.isArray(learnerIds)) fail("TEACHER_SCOPE_UNAVAILABLE");
      const scope = [...new Set(learnerIds.filter(
        (id) => typeof id === "string" && ID_RE.test(id)))]
        .slice(0, MAX_SCOPE_LEARNERS);
      let skippedSourceRows = 0;
      for (const learnerId of scope) {
        const sync = await this.syncLearner(a, learnerId);
        skippedSourceRows += sync.skippedSourceRows;
      }
      await this.mutate(async () =>
        this.audit(a, null, "mistake.summary.teacher",
          { courseId, learnersInScope: scope.length }));
      const entries = scope.flatMap((id) => this.entriesOf(a, id))
        .filter((e) => e.courseId === courseId);
      const learnersWithOpen = new Set(entries
        .filter((e) => e.status !== "learned").map((e) => e.learnerId)).size;
      // Aggregate pattern only. Cells (and totals) covering fewer
      // than SMALL_CELL learners are suppressed so a small class
      // cannot be used to identify one learner's mistakes.
      const cell = (rows, label) => {
        const distinct = new Set(rows.map((e) => e.learnerId)).size;
        if (distinct > 0 && distinct < SMALL_CELL) return null;
        return {
          ...label,
          openCount: rows.filter((e) => e.status !== "learned").length,
          learnedCount: rows.filter((e) => e.status === "learned").length,
          occurrenceCount: rows.reduce((n, e) => n + e.occurrenceCount, 0),
          learnerCount: distinct,
        };
      };
      const byKey = (keyOf, labelOf) => {
        const map = new Map();
        for (const e of entries) {
          const k = keyOf(e);
          if (!map.has(k)) map.set(k, { label: labelOf(e), rows: [] });
          map.get(k).rows.push(e);
        }
        const cells = [...map.values()].map((g) => cell(g.rows, g.label));
        return {
          cells: cells.filter(Boolean).sort((x, y) =>
            y.openCount - x.openCount),
          suppressed: cells.filter((c) => c === null).length,
        };
      };
      const categories = byKey((e) => e.category, (e) => ({ category: e.category }));
      const topics = byKey(
        (e) => `${e.subjectId ?? "unknown"}:${e.topicId ?? "unknown"}`,
        (e) => ({
          subjectId: e.subjectId, topicId: e.topicId,
          topicTitleBn: e.topicTitleBn, topicTitleEn: e.topicTitleEn,
        }));
      const suppressedTotals = learnersWithOpen > 0 &&
        learnersWithOpen < SMALL_CELL;
      return {
        scope: "teacher", courseId, learnersInScope: scope.length,
        skippedSourceRows,
        suppressed: suppressedTotals,
        totalEntries: suppressedTotals ? null : entries.length,
        openCount: suppressedTotals ? null
          : entries.filter((e) => e.status !== "learned").length,
        learnedCount: suppressedTotals ? null
          : entries.filter((e) => e.status === "learned").length,
        byCategory: categories.cells, byTopic: topics.cells,
        suppressedCells: categories.suppressed + topics.suppressed,
      };
    }
    fail("FORBIDDEN");
  }
}
