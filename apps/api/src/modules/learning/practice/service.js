// Practice service (steps 316-320): low-stakes practice after a
// lesson — short questions, matching, fill-in-the-blank and written
// practice with immediate, explanation-first feedback. Distinct from
// assessment (timed, graded, released results) and from the question
// bank (authoring): questions arrive only through the injected
// question-source port, which must return only sets the learner is
// entitled to and should rotate items across sessions. Unbound port
// = honest blocked, never invented questions.
// Honest by construction:
// - Answer keys and explanations stay server-side until the learner
//   has actually answered that exact item; that recorded answer is
//   the authorised release for that item only. A skip releases
//   nothing, so skipping through a set cannot harvest keys for a
//   later session.
// - Attempts/scores are derived only from recorded answers. A skip
//   is counted as skipped, never as wrong; an unscored written
//   answer is pending_review, never silently correct or wrong.
// - One recorded answer per item, current item only: bulk/automated
//   submission of future items and changing an answer after seeing
//   feedback are both rejected. Repeated presses replay the record.
// - Every item must carry a bn+en explanation or it is excluded;
//   a set with no eligible item starts no session.
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor/tenant/role/child claims come from the
// host session argument only, never the payload.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const PRACTICE_ITEM_TYPES = Object.freeze(
  ["mcq", "matching", "fill_blank", "written"]);
export const PRACTICE_OUTCOMES = Object.freeze(
  ["correct", "wrong", "skipped", "pending_review"]);
const LEARNERS = new Set(["learner", "student"]);
const ADMINS = new Set(["institution_admin", "owner"]);
const GUARDIANS = new Set(["guardian", "parent"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqId(v) {
  const id = optId(v);
  if (id === null) fail("VALIDATION");
  return id;
}
// Source-side text: invalid means the item/set is ineligible, not a
// learner-facing validation error, so these return null instead.
const srcText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t && t.length <= max ? t : null;
};
const srcId = (v) =>
  typeof v === "string" && ID_RE.test(v) ? v : null;

// Fill-blank comparison: case/space-insensitive, Bengali digits fold
// to ASCII so ৫ and 5 are the same answer.
export function normalizeTextAnswer(v) {
  return String(v ?? "")
    .replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d))
    .trim().toLowerCase().replace(/\s+/g, " ")
    .replace(/[।.!?]+$/u, "");
}

// FeedbackBuilder: outcome template + the item's own explanation.
// The template alone never claims learning; the explanation is the
// substance and is attached only on authorised release.
const TEMPLATES = {
  correct: {
    bn: "সঠিক হয়েছে। কেন সঠিক, তা নিচে দেখুন।",
    en: "Correct. See why below.",
  },
  wrong: {
    bn: "এবার হয়নি। সঠিক উত্তর ও কারণ দেখে পরের চেষ্টা করুন।",
    en: "Not this time. See the correct answer and why, then try the next one.",
  },
  skipped: {
    bn: "বাদ দেওয়া হয়েছে — ভুল বলে গণনা হয়নি। উত্তর এখন দেখানো হচ্ছে না; প্রশ্নটি পরে আবার আসতে পারে।",
    en: "Skipped — not counted as wrong. The answer is not shown now; this question may come back later.",
  },
  pending_review: {
    bn: "লিখিত উত্তর জমা হয়েছে; যাচাই বাকি। যাচাই শেষ না হলে নম্বর ধরা হবে না।",
    en: "Written answer submitted; review is pending. No score is counted until it is reviewed.",
  },
};
export class FeedbackBuilder {
  static build({ outcome, explanationBn = null, explanationEn = null,
    correctAnswer = null }) {
    const t = TEMPLATES[outcome] ?? TEMPLATES.wrong;
    // Only a real attempt (correct/wrong) releases the explanation
    // and key. Skipped and pending_review release nothing.
    const released = outcome === "correct" || outcome === "wrong";
    return {
      outcome,
      message: { bn: t.bn, en: t.en },
      // Withheld until review for written answers, so a pending
      // answer cannot be rewritten from the explanation.
      explanation: released && explanationBn
        ? { bn: explanationBn, en: explanationEn } : null,
      correctAnswer: released ? correctAnswer : null,
    };
  }
}

export class PracticeSessionService {
  constructor({
    questionSource = null, writtenGrader = null, guardianLinks = null,
    roster = null, auditSink = null, now = () => Date.now(),
  } = {}) {
    this.questionSource = questionSource;
    this.writtenGrader = writtenGrader;
    this.guardianLinks = guardianLinks;
    this.roster = roster;
    this.auditSink = auditSink;
    this.now = now;
    this.state = {
      sets: [], items: [], sessions: [], answers: [],
      audit: [], idempotency: [],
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
      isChild: actor.isChild === true,
      guardianConsent: actor.guardianConsent === true,
      ageYears: Number.isSafeInteger(actor.ageYears) &&
        actor.ageYears >= 0 && actor.ageYears <= 120
        ? actor.ageYears : null,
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
  async mutateAsync(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return await fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, session, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, sessionId: session.id,
      learnerId: session.learnerId, actorId: a.userId, role: a.role,
      action, detail, at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }
  idemReplay(a, operation, key, payload) {
    if (key === undefined || key === null) return null;
    const k = reqString(key, 200);
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.userId &&
      r.operation === operation && r.key === k);
    if (!prior) return null;
    if (prior.fingerprint !== fingerprint(payload))
      fail("IDEMPOTENCY_CONFLICT");
    return { ...structuredClone(prior.result), duplicate: true };
  }
  idemStore(a, operation, key, payload, result) {
    if (key === undefined || key === null) return;
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, operation,
      key: reqString(key, 200), fingerprint: fingerprint(payload),
      result: structuredClone(result),
    });
  }

  // ---- source item validation (server-side snapshot) ------------------
  // Returns a stored item row, or null when ineligible (missing
  // explanation, bad key, unknown type...). Keys live only here.
  snapshotItem(raw, setRow) {
    if (!raw || typeof raw !== "object") return null;
    const itemId = srcId(raw.itemId ?? raw.id);
    const type = PRACTICE_ITEM_TYPES.includes(raw.type) ? raw.type : null;
    const promptBn = srcText(raw.promptBn, 2000);
    const promptEn = srcText(raw.promptEn, 2000);
    const explanationBn = srcText(raw.explanationBn, 4000);
    const explanationEn = srcText(raw.explanationEn, 4000);
    const difficulty = Number.isSafeInteger(raw.difficulty) &&
      raw.difficulty >= 1 && raw.difficulty <= 5 ? raw.difficulty : null;
    if (!itemId || !type || !promptBn || !promptEn ||
        !explanationBn || !explanationEn || difficulty === null)
      return null;
    const row = {
      id: randomUUID(), tenantId: setRow.tenantId, setId: setRow.id,
      itemId, type, promptBn, promptEn, explanationBn, explanationEn,
      difficulty,
      topicId: srcId(raw.topicId) ?? "general",
      topicBn: srcText(raw.topicBn, 200) ?? srcId(raw.topicId) ?? "সাধারণ",
      topicEn: srcText(raw.topicEn, 200) ?? srcId(raw.topicId) ?? "General",
      options: [], correctOptionId: null, pairs: [],
      acceptedAnswers: [], modelAnswer: null,
    };
    if (type === "mcq") {
      if (!Array.isArray(raw.options) || raw.options.length < 2 ||
          raw.options.length > 8) return null;
      const seen = new Set();
      for (const o of raw.options) {
        const id = srcId(o?.id);
        const labelBn = srcText(o?.labelBn, 500);
        const labelEn = srcText(o?.labelEn, 500);
        if (!id || !labelBn || !labelEn || seen.has(id)) return null;
        seen.add(id);
        row.options.push({ id, labelBn, labelEn });
      }
      row.correctOptionId = srcId(raw.correctOptionId);
      if (!row.correctOptionId || !seen.has(row.correctOptionId))
        return null;
    } else if (type === "matching") {
      if (!Array.isArray(raw.pairs) || raw.pairs.length < 2 ||
          raw.pairs.length > 10) return null;
      const lefts = new Set(), rights = new Set();
      for (const p of raw.pairs) {
        const leftId = srcId(p?.leftId), rightId = srcId(p?.rightId);
        const leftBn = srcText(p?.leftBn, 500);
        const leftEn = srcText(p?.leftEn, 500);
        const rightBn = srcText(p?.rightBn, 500);
        const rightEn = srcText(p?.rightEn, 500);
        if (!leftId || !rightId || !leftBn || !leftEn ||
            !rightBn || !rightEn ||
            lefts.has(leftId) || rights.has(rightId)) return null;
        lefts.add(leftId); rights.add(rightId);
        row.pairs.push({ leftId, leftBn, leftEn, rightId, rightBn, rightEn });
      }
    } else if (type === "fill_blank") {
      if (!Array.isArray(raw.acceptedAnswers) ||
          raw.acceptedAnswers.length < 1 ||
          raw.acceptedAnswers.length > 10) return null;
      for (const ans of raw.acceptedAnswers) {
        const t = srcText(ans, 500);
        if (!t) return null;
        row.acceptedAnswers.push(t);
      }
    } else { // written: model answer optional, grader decides outcome
      row.modelAnswer = srcText(raw.modelAnswer, 4000);
    }
    return row;
  }

  // ---- derived state ----------------------------------------------------
  itemsOf(session) {
    return this.state.items.filter((i) =>
      i.tenantId === session.tenantId && i.setId === session.setId &&
      session.itemIds.includes(i.itemId));
  }
  answersOf(session) {
    return this.state.answers.filter((x) =>
      x.tenantId === session.tenantId && x.sessionId === session.id);
  }
  counts(session) {
    const c = { correct: 0, wrong: 0, skipped: 0, pendingReview: 0 };
    for (const x of this.answersOf(session)) {
      if (x.outcome === "pending_review") c.pendingReview += 1;
      else c[x.outcome] += 1;
    }
    return c;
  }
  // Next item: unanswered, difficulty closest to the current level
  // (slow adaptation), source order breaks ties. Never a repeat:
  // answered items are excluded and item ids were deduped at start.
  nextItem(session) {
    const answered = new Set(this.answersOf(session).map((x) => x.itemId));
    const remaining = this.itemsOf(session)
      .filter((i) => !answered.has(i.itemId));
    if (!remaining.length) return null;
    return remaining
      .map((item, idx) => ({ item, idx,
        dist: Math.abs(item.difficulty - session.difficultyLevel) }))
      .sort((x, y) => x.dist - y.dist || x.idx - y.idx)[0].item;
  }
  learnerItem(item, session) {
    if (!item) return null;
    const view = {
      itemId: item.itemId, type: item.type,
      promptBn: item.promptBn, promptEn: item.promptEn,
      difficulty: item.difficulty,
      topicId: item.topicId, topicBn: item.topicBn, topicEn: item.topicEn,
    };
    if (item.type === "mcq")
      view.options = item.options.map((o) => ({ ...o }));
    if (item.type === "matching") {
      view.lefts = item.pairs.map((p) =>
        ({ id: p.leftId, labelBn: p.leftBn, labelEn: p.leftEn }));
      // Rights rotated by a session-derived offset so source order
      // does not leak the pairing; the mapping itself never leaves.
      const rights = item.pairs.map((p) =>
        ({ id: p.rightId, labelBn: p.rightBn, labelEn: p.rightEn }));
      const shift = rights.length > 1
        ? 1 + (parseInt(fingerprint(session.id).slice(0, 4), 16) %
            (rights.length - 1))
        : 0;
      view.rights = rights.map((_, i) => rights[(i + shift) % rights.length]);
    }
    return view;
  }
  sessionView(session, extra = {}) {
    const c = this.counts(session);
    const scored = c.correct + c.wrong;
    const set = this.state.sets.find((s) =>
      s.tenantId === session.tenantId && s.id === session.setId);
    return {
      id: session.id, setRef: session.setRef,
      courseId: session.courseId, lessonId: session.lessonId,
      titleBn: set?.titleBn ?? null, titleEn: set?.titleEn ?? null,
      status: session.status,
      difficultyLevel: session.difficultyLevel,
      totalItems: session.itemIds.length,
      answeredCount: this.answersOf(session).length,
      counts: c,
      // Only from recorded, scored answers; null when none scored
      // yet — never a fabricated 0%.
      scorePercent: scored ? Math.round((c.correct / scored) * 100) : null,
      points: c.correct,
      excludedCount: session.excludedCount,
      nextItem: session.status === "in_progress"
        ? this.learnerItem(this.nextItem(session), session) : null,
      ...extra,
    };
  }
  ownSession(a, sessionId) {
    const id = reqId(sessionId);
    const session = this.state.sessions.find((s) =>
      s.tenantId === a.tenantId && s.id === id);
    // Another learner's or another tenant's session is not found,
    // not forbidden: existence itself is not disclosed.
    if (!session || session.learnerId !== a.userId) fail("NOT_FOUND");
    return session;
  }
  startingLevel(a, setRef) {
    const prior = this.state.answers.filter((x) =>
      x.tenantId === a.tenantId && x.learnerId === a.userId &&
      x.setRef === setRef &&
      (x.outcome === "correct" || x.outcome === "wrong"));
    if (prior.length < 4) return 2;
    const acc = prior.filter((x) => x.outcome === "correct").length /
      prior.length;
    return acc >= 0.8 ? 3 : acc >= 0.5 ? 2 : 1;
  }

  // ---- start / resume ---------------------------------------------------
  async startSession(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !LEARNERS.has(a.role)) fail("FORBIDDEN");
    const setRef = reqId(input.setRef);
    const courseId = optId(input.courseId);
    const lessonId = optId(input.lessonId);
    const count = input.count === undefined || input.count === null
      ? null : input.count;
    if (count !== null &&
        (!Number.isSafeInteger(count) || count < 1 || count > 50))
      fail("VALIDATION");
    const payload = { setRef, courseId, lessonId, count };
    return this.mutateAsync(a, async () => {
      const replay = this.idemReplay(
        a, "practice.start", input.idempotencyKey, payload);
      if (replay) return replay;
      // Leaving mid-session and coming back resumes the same
      // session; it never forks a second in-progress attempt.
      const open = this.state.sessions.find((s) =>
        s.tenantId === a.tenantId && s.learnerId === a.userId &&
        s.setRef === setRef && s.status === "in_progress");
      if (open) return this.sessionView(open, { resumed: true });
      if (!this.questionSource ||
          typeof this.questionSource.fetchSet !== "function")
        fail("QUESTION_SOURCE_NOT_CONFIGURED");
      let raw;
      try {
        raw = await this.questionSource.fetchSet({
          tenantId: a.tenantId, learnerId: a.userId,
          setRef, courseId, lessonId, count,
        });
      } catch { fail("QUESTION_SOURCE_UNAVAILABLE"); }
      if (raw === null || raw === undefined) fail("SET_NOT_FOUND");
      const titleBn = srcText(raw.titleBn, 200);
      const titleEn = srcText(raw.titleEn, 200);
      if (!titleBn || !titleEn || !Array.isArray(raw.items))
        fail("QUESTION_SOURCE_UNAVAILABLE");
      const suitability = ["all_ages", "guardian_required", "adults_only"]
        .includes(raw.childSuitability) ? raw.childSuitability : null;
      const minAge = Number.isSafeInteger(raw.minAge) &&
        raw.minAge >= 0 && raw.minAge <= 25 ? raw.minAge : 0;
      if (a.ageYears !== null && a.ageYears < minAge)
        fail("CHILD_NOT_SUITABLE");
      // A known age under 18 is a child claim too, even when the
      // session did not set isChild. Undeclared suitability fails
      // closed for children: the source must say who a set is for.
      const child = a.isChild ||
        (a.ageYears !== null && a.ageYears < 18);
      if (child && suitability === null) fail("CHILD_NOT_SUITABLE");
      if (suitability === "adults_only" && child)
        fail("CHILD_NOT_SUITABLE");
      if (suitability === "guardian_required" && child &&
          !a.guardianConsent) fail("CHILD_NOT_SUITABLE");
      const setRow = {
        id: randomUUID(), tenantId: a.tenantId, setRef,
        courseId: srcId(raw.courseId) ?? courseId,
        lessonId: srcId(raw.lessonId) ?? lessonId,
        titleBn, titleEn, childSuitability: suitability, minAge,
        createdBy: a.userId,
        createdAt: new Date(this.now()).toISOString(),
      };
      const seen = new Set();
      const items = [];
      let excluded = 0;
      for (const rawItem of raw.items) {
        const item = this.snapshotItem(rawItem, setRow);
        if (!item || seen.has(item.itemId)) { excluded += 1; continue; }
        seen.add(item.itemId);
        items.push(item);
      }
      const wanted = count ?? Math.min(10, items.length);
      const chosen = items.slice(0, wanted);
      if (!chosen.length)
        fail("NO_ELIGIBLE_QUESTIONS", { excluded });
      const session = {
        id: randomUUID(), tenantId: a.tenantId, learnerId: a.userId,
        setId: setRow.id, setRef,
        courseId: setRow.courseId, lessonId: setRow.lessonId,
        itemIds: chosen.map((i) => i.itemId),
        status: "in_progress",
        difficultyLevel: this.startingLevel(a, setRef),
        correctStreak: 0, wrongStreak: 0,
        excludedCount: excluded,
        startedAt: new Date(this.now()).toISOString(),
        completedAt: null,
      };
      this.state.sets.push(setRow);
      this.state.items.push(...chosen);
      this.state.sessions.push(session);
      this.audit(a, session, "session.started",
        { setRef, totalItems: chosen.length, excluded });
      const view = this.sessionView(session, { resumed: false });
      this.idemStore(a, "practice.start", input.idempotencyKey,
        payload, view);
      return view;
    });
  }

  // ---- answer -------------------------------------------------------------
  correctAnswerOf(item) {
    if (item.type === "mcq") {
      const o = item.options.find((x) => x.id === item.correctOptionId);
      return o ? { optionId: o.id, labelBn: o.labelBn, labelEn: o.labelEn }
        : null;
    }
    if (item.type === "matching")
      return { pairs: item.pairs.map((p) => ({
        leftId: p.leftId, leftBn: p.leftBn, leftEn: p.leftEn,
        rightId: p.rightId, rightBn: p.rightBn, rightEn: p.rightEn })) };
    if (item.type === "fill_blank")
      return { text: item.acceptedAnswers[0] };
    return item.modelAnswer ? { text: item.modelAnswer } : null;
  }
  // Normalised learner answer, or EMPTY_ANSWER / VALIDATION.
  normalizeAnswer(item, input) {
    if (input.skip === true) {
      if (input.answer !== undefined && input.answer !== null &&
          input.answer !== "") fail("VALIDATION");
      return { skip: true, value: null };
    }
    const ans = input.answer;
    if (ans === undefined || ans === null ||
        (typeof ans === "string" && !ans.trim())) fail("EMPTY_ANSWER");
    if (item.type === "mcq") {
      const optionId = typeof ans === "string" ? ans : ans.optionId;
      if (typeof optionId !== "string" ||
          !item.options.some((o) => o.id === optionId))
        fail("VALIDATION");
      return { skip: false, value: { optionId } };
    }
    if (item.type === "matching") {
      const pairs = ans?.pairs ?? ans;
      if (!pairs || typeof pairs !== "object" || Array.isArray(pairs))
        fail("VALIDATION");
      const leftIds = item.pairs.map((p) => p.leftId);
      const rightIds = new Set(item.pairs.map((p) => p.rightId));
      const keys = Object.keys(pairs);
      if (keys.length !== leftIds.length ||
          keys.some((k) => !leftIds.includes(k) ||
            !rightIds.has(pairs[k])) ||
          new Set(Object.values(pairs)).size !== keys.length)
        fail("VALIDATION");
      return { skip: false, value: { pairs: { ...pairs } } };
    }
    // fill_blank / written: free text, bounded.
    if (typeof ans !== "string" || ans.trim().length > 4000)
      fail("VALIDATION");
    return { skip: false, value: { text: ans.trim() } };
  }
  async grade(item, normalized, a, session) {
    if (normalized.skip) return "skipped";
    const v = normalized.value;
    if (item.type === "mcq")
      return v.optionId === item.correctOptionId ? "correct" : "wrong";
    if (item.type === "matching")
      return item.pairs.every((p) => v.pairs[p.leftId] === p.rightId)
        ? "correct" : "wrong";
    if (item.type === "fill_blank") {
      const got = normalizeTextAnswer(v.text);
      return item.acceptedAnswers
        .some((x) => normalizeTextAnswer(x) === got)
        ? "correct" : "wrong";
    }
    // Written: only a real grader port may score it. Unbound means
    // pending_review — recorded honestly, scored never.
    if (!this.writtenGrader ||
        typeof this.writtenGrader.grade !== "function")
      return "pending_review";
    let verdict;
    try {
      verdict = await this.writtenGrader.grade({
        tenantId: a.tenantId, learnerId: a.userId,
        sessionId: session.id, itemId: item.itemId,
        promptBn: item.promptBn, promptEn: item.promptEn,
        modelAnswer: item.modelAnswer, answerText: v.text,
      });
    } catch { fail("GRADER_UNAVAILABLE"); }
    if (!verdict || typeof verdict.correct !== "boolean")
      fail("GRADER_UNAVAILABLE");
    return verdict.correct ? "correct" : "wrong";
  }

  async submitAnswer(actor, sessionId, input = {}) {
    const a = this.actor(actor);
    if (a.isOps || !LEARNERS.has(a.role)) fail("FORBIDDEN");
    const itemId = reqId(input.itemId);
    const payload = { sessionId: String(sessionId), itemId,
      answer: input.answer ?? null, skip: input.skip === true };
    return this.mutateAsync(a, async () => {
      const replay = this.idemReplay(
        a, "practice.answer", input.idempotencyKey, payload);
      if (replay) return replay;
      const session = this.ownSession(a, sessionId);
      const item = this.itemsOf(session)
        .find((i) => i.itemId === itemId);
      if (!item) fail("NOT_FOUND");
      const prior = this.answersOf(session)
        .find((x) => x.itemId === itemId);
      if (prior) {
        // Repeated press: identical resubmission replays the
        // recorded feedback; a changed answer after feedback is
        // rejected, so feedback cannot be farmed into points.
        const again = this.normalizeAnswer(item, input);
        if (fingerprint(again) === fingerprint(prior.normalized))
          return this.answerResult(session, item, prior,
            { duplicate: true });
        fail("ALREADY_ANSWERED");
      }
      if (session.status !== "in_progress") fail("SESSION_COMPLETED");
      const current = this.nextItem(session);
      if (!current || current.itemId !== itemId) fail("OUT_OF_ORDER");
      const normalized = this.normalizeAnswer(item, input);
      const outcome = await this.grade(item, normalized, a, session);
      const row = {
        id: randomUUID(), tenantId: a.tenantId, sessionId: session.id,
        setRef: session.setRef, learnerId: a.userId, itemId,
        topicId: item.topicId, topicBn: item.topicBn,
        topicEn: item.topicEn, outcome, normalized,
        answeredAt: new Date(this.now()).toISOString(),
      };
      this.state.answers.push(row);
      // Slow adaptation: two in a row moves the level by one.
      if (outcome === "correct") {
        session.correctStreak += 1; session.wrongStreak = 0;
        if (session.correctStreak >= 2) {
          session.difficultyLevel =
            Math.min(5, session.difficultyLevel + 1);
          session.correctStreak = 0;
        }
      } else if (outcome === "wrong") {
        session.wrongStreak += 1; session.correctStreak = 0;
        if (session.wrongStreak >= 2) {
          session.difficultyLevel =
            Math.max(1, session.difficultyLevel - 1);
          session.wrongStreak = 0;
        }
      }
      this.audit(a, session, "answer.recorded", { itemId, outcome });
      if (!this.nextItem(session)) {
        session.status = "completed";
        session.completedAt = new Date(this.now()).toISOString();
        this.audit(a, session, "session.completed",
          { counts: this.counts(session) });
      }
      const result = this.answerResult(session, item, row,
        { duplicate: false });
      this.idemStore(a, "practice.answer", input.idempotencyKey,
        payload, result);
      return result;
    });
  }
  answerResult(session, item, row, extra) {
    return {
      sessionId: session.id, itemId: item.itemId,
      feedback: FeedbackBuilder.build({
        outcome: row.outcome,
        explanationBn: item.explanationBn,
        explanationEn: item.explanationEn,
        correctAnswer: this.correctAnswerOf(item),
      }),
      session: this.sessionView(session),
      ...extra,
    };
  }

  // ---- history / summaries ------------------------------------------------
  async history(actor, input = {}) {
    const a = this.actor(actor);
    if (a.isOps) fail("FORBIDDEN");
    const limit = input.limit === undefined || input.limit === null
      ? 20 : input.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      fail("VALIDATION");
    const targetId = input.learnerId === undefined ||
      input.learnerId === null ? a.userId : reqId(input.learnerId);
    if (targetId !== a.userId) {
      if (ADMINS.has(a.role)) {
        // Same-tenant admin aggregate; tenant scope below still binds.
      } else if (a.role === "teacher") {
        if (!this.roster ||
            typeof this.roster.canViewLearner !== "function")
          fail("ROSTER_NOT_CONFIGURED");
        let ok;
        try {
          ok = await this.roster.canViewLearner({
            tenantId: a.tenantId, teacherId: a.userId,
            learnerId: targetId });
        } catch { fail("ROSTER_NOT_CONFIGURED"); }
        if (ok !== true) fail("FORBIDDEN");
      } else if (GUARDIANS.has(a.role)) {
        if (!this.guardianLinks ||
            typeof this.guardianLinks.isGuardianOf !== "function")
          fail("GUARDIAN_LINK_NOT_CONFIGURED");
        let ok;
        try {
          ok = await this.guardianLinks.isGuardianOf({
            tenantId: a.tenantId, guardianId: a.userId,
            learnerId: targetId });
        } catch { fail("GUARDIAN_LINK_NOT_CONFIGURED"); }
        if (ok !== true) fail("FORBIDDEN");
      } else fail("FORBIDDEN");
    } else if (!LEARNERS.has(a.role) && !ADMINS.has(a.role) &&
        a.role !== "teacher" && !GUARDIANS.has(a.role)) {
      fail("FORBIDDEN");
    }
    const sessions = this.state.sessions
      .filter((s) => s.tenantId === a.tenantId &&
        s.learnerId === targetId)
      .slice(-limit).reverse();
    const all = this.state.answers.filter((x) =>
      x.tenantId === a.tenantId && x.learnerId === targetId);
    const totals = { correct: 0, wrong: 0, skipped: 0, pendingReview: 0 };
    const topics = new Map();
    for (const x of all) {
      if (x.outcome === "pending_review") totals.pendingReview += 1;
      else totals[x.outcome] += 1;
      if (x.outcome === "correct" || x.outcome === "wrong") {
        const t = topics.get(x.topicId) ?? {
          topicId: x.topicId, topicBn: x.topicBn, topicEn: x.topicEn,
          correct: 0, wrong: 0 };
        t[x.outcome] += 1;
        topics.set(x.topicId, t);
      }
    }
    const scored = totals.correct + totals.wrong;
    return {
      // Learner id echoed only to an authorised viewer of that
      // learner; summaries carry counts/topics, never keys or
      // raw written answers.
      learnerId: targetId,
      sessions: sessions.map((s) => {
        const v = this.sessionView(s);
        delete v.nextItem;
        return v;
      }),
      totals: { ...totals, answered: all.length,
        scorePercent: scored
          ? Math.round((totals.correct / scored) * 100) : null },
      weakTopics: [...topics.values()]
        .map((t) => ({ ...t,
          accuracyPercent: Math.round(
            (t.correct / (t.correct + t.wrong)) * 100) }))
        .sort((x, y) => x.accuracyPercent - y.accuracyPercent ||
          y.wrong - x.wrong),
    };
  }
}
