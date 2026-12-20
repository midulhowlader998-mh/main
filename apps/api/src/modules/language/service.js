import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { MemoryStore } from "./store.js";
import {
  CEFR_LEVELS, CARD_SKILLS, requireId, requireText, optionalText,
  requireLanguageCode, requireCefr, requireDate, diffDays, requireIntInRange,
} from "./validation.js";
import {
  initialSrs, gradeCard, normalizeGrade, isMature, isLeech, isDue,
  nextStreak, reviewXp, xpLevel,
} from "./srs.js";
import { validateFrame, renderFrame, frameSlots, checkAnswer, normalizeAnswer } from "./frames.js";

/**
 * Language learning — SRS vocabulary cards, sentence-frame drills and
 * honest progress, for any target language learned from a source
 * language (Bangla by default). Content (vocab, frames) is authored /
 * imported packs with mandatory provenance; this module contains no
 * language content of its own and never invents words or grammar.
 *
 * Boundaries:
 *  - Actor = { tenantId, userId, role? } from the host's authenticated
 *    session, never from a request body. Content and learner data are
 *    tenant-scoped; another tenant's record reads as NOT_FOUND.
 *  - Only admin/ops actors create/publish/import content. Learners see
 *    published content only.
 *  - Progress is counted from real attempts: XP pays once per card /
 *    frame per day under a daily cap, streaks move only on real
 *    activity dates, and the CEFR figure is labelled content mastery,
 *    never certified proficiency.
 */
const ADMIN_ROLES = new Set(["admin", "ops"]);
const clone = (v) => structuredClone(v);

export class LanguageService {
  constructor({
    store = new MemoryStore(),
    killSwitch = new KillSwitch(),
    clock = () => new Date(),
    idGen = randomUUID,
    rng = Math.random,
    dailyXpCap = 300,
  } = {}) {
    this.store = store;
    this.killSwitch = killSwitch;
    this.clock = clock;
    this.idGen = idGen;
    this.rng = rng;
    this.dailyXpCap = dailyXpCap;
  }

  health() {
    return { module: "language", enabled: this.killSwitch.isEnabled("module"),
      flags: this.killSwitch.snapshot().flags };
  }

  setKillSwitch(actor, flag, value, reason = null) {
    this.#actor(actor);
    this.#assertAdmin(actor);
    const rec = this.killSwitch.set(flag, value, { by: actor.userId, reason });
    this.#event(actor.tenantId, actor.userId, "kill_switch.set", "kill_switch", flag, reason);
    return rec;
  }

  // ---- guards / helpers ---------------------------------------------------

  #actor(actor) {
    if (!actor || typeof actor !== "object") fail("ACTOR_REQUIRED", "actor is required", { statusCode: 401 });
    requireId(actor.tenantId, "actor.tenantId");
    requireId(actor.userId, "actor.userId");
    return actor;
  }

  #assertAdmin(actor) {
    if (!ADMIN_ROLES.has(actor.role)) {
      fail("ADMIN_REQUIRED", "admin role required for content operations", { statusCode: 403 });
    }
  }

  #now() { return this.clock().toISOString(); }

  /** Learner-local date: host-supplied, sane against the server clock. */
  #today(value) {
    const today = value === undefined || value === null
      ? this.clock().toISOString().slice(0, 10)
      : requireDate(value);
    const serverDate = this.clock().toISOString().slice(0, 10);
    // A learner's local date may be one day ahead of UTC, never more.
    if (diffDays(serverDate, today) > 1) {
      fail("VALIDATION", "today is in the future", { field: "today", statusCode: 400 });
    }
    return today;
  }

  #event(tenantId, actorId, action, targetType, targetId, reason = null) {
    this.store.events.push({
      id: this.idGen(), tenantId, actorId, action, targetType, targetId, reason, at: this.#now(),
    });
  }

  drainEvents() {
    const out = clone(this.store.events);
    this.store.events.length = 0;
    return out;
  }

  #page(limit, offset) {
    const lim = limit === undefined ? 50 : requireIntInRange(limit, "limit", 1, 100);
    const off = offset === undefined ? 0 : requireIntInRange(offset, "offset", 0, 1_000_000);
    return { lim, off };
  }

  #enrollmentOf(tenantId, learnerId, languageCode) {
    for (const e of this.store.enrollments.values()) {
      if (e.tenantId === tenantId && e.learnerId === learnerId && e.languageCode === languageCode) return e;
    }
    return null;
  }

  #requireEnrollment(actor, languageCode) {
    const e = this.#enrollmentOf(actor.tenantId, actor.userId, languageCode);
    if (!e) fail("NOT_ENROLLED", `not enrolled in ${languageCode}`, { statusCode: 404 });
    return e;
  }

  #content(map, actor, id, label) {
    requireId(id, `${label}Id`);
    const row = map.get(id);
    if (!row || row.tenantId !== actor.tenantId) {
      fail("NOT_FOUND", `${label} not found`, { statusCode: 404 });
    }
    return row;
  }

  /** Activity dates are monotonic per enrollment: no back-dated XP farming. */
  #assertActivityDate(enrollment, today) {
    if (enrollment.lastActivityDate && diffDays(today, enrollment.lastActivityDate) > 0) {
      fail("VALIDATION", "today is before the last activity date", { field: "today", statusCode: 400 });
    }
  }

  #xpToday(enrollmentId, today) {
    let sum = 0;
    for (const a of this.store.attempts.values()) {
      if (a.enrollmentId === enrollmentId && a.date === today) sum += a.xpGranted;
    }
    return sum;
  }

  /** Grant XP under the daily cap; returns what was actually granted. */
  #grantXp(enrollment, today, wanted) {
    const granted = Math.max(0, Math.min(wanted, this.dailyXpCap - this.#xpToday(enrollment.id, today)));
    enrollment.xp += granted;
    enrollment.streakDays = nextStreak(enrollment.lastActivityDate, enrollment.streakDays, today);
    enrollment.lastActivityDate = today;
    enrollment.updatedAt = this.#now();
    return granted;
  }

  #attemptByClientId(tenantId, learnerId, clientAttemptId) {
    if (!clientAttemptId) return null;
    for (const a of this.store.attempts.values()) {
      if (a.tenantId === tenantId && a.learnerId === learnerId && a.clientAttemptId === clientAttemptId) return a;
    }
    return null;
  }

  // ---- enrollment -----------------------------------------------------------

  enroll(actor, input = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    const languageCode = requireLanguageCode(input.languageCode);
    const sourceLanguageCode = requireLanguageCode(input.sourceLanguageCode ?? "bn", "sourceLanguageCode");
    if (languageCode === sourceLanguageCode) {
      fail("VALIDATION", "target and source language must differ", { field: "languageCode", statusCode: 400 });
    }
    const existing = this.#enrollmentOf(actor.tenantId, actor.userId, languageCode);
    if (existing) return { enrollment: clone(existing), created: false };
    const enrollment = {
      id: this.idGen(), tenantId: actor.tenantId, learnerId: actor.userId,
      languageCode, sourceLanguageCode,
      dailyGoalXp: input.dailyGoalXp === undefined ? 50
        : requireIntInRange(input.dailyGoalXp, "dailyGoalXp", 10, 500),
      dailyNewLimit: input.dailyNewLimit === undefined ? 20
        : requireIntInRange(input.dailyNewLimit, "dailyNewLimit", 1, 100),
      xp: 0, streakDays: 0, lastActivityDate: null,
      createdAt: this.#now(), updatedAt: this.#now(), version: 1,
    };
    this.store.enrollments.set(enrollment.id, enrollment);
    this.#event(actor.tenantId, actor.userId, "enrollment.create", "enrollment", enrollment.id);
    return { enrollment: clone(enrollment), created: true };
  }

  updateEnrollmentSettings(actor, languageCodeInput, input = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    const enrollment = this.#requireEnrollment(actor, requireLanguageCode(languageCodeInput));
    if (input.dailyGoalXp !== undefined) {
      enrollment.dailyGoalXp = requireIntInRange(input.dailyGoalXp, "dailyGoalXp", 10, 500);
    }
    if (input.dailyNewLimit !== undefined) {
      enrollment.dailyNewLimit = requireIntInRange(input.dailyNewLimit, "dailyNewLimit", 1, 100);
    }
    enrollment.version += 1;
    enrollment.updatedAt = this.#now();
    return clone(enrollment);
  }

  listEnrollments(actor) {
    this.#actor(actor);
    return [...this.store.enrollments.values()]
      .filter((e) => e.tenantId === actor.tenantId && e.learnerId === actor.userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(clone);
  }

  // ---- content: vocab + frames (admin writes, learners read published) ----

  #validateVocab(input, defaultSource = null) {
    const skill = input.skill ?? "vocabulary";
    if (!CARD_SKILLS.includes(skill)) {
      fail("VALIDATION", `skill must be one of ${CARD_SKILLS.join(", ")}`, { field: "skill", statusCode: 400 });
    }
    return {
      languageCode: requireLanguageCode(input.languageCode),
      term: requireText(input.term, "term", { max: 200 }),
      meaningBn: requireText(input.meaningBn, "meaningBn", { max: 500 }),
      example: optionalText(input.example, "example", { max: 500 }),
      exampleBn: optionalText(input.exampleBn, "exampleBn", { max: 500 }),
      cefr: requireCefr(input.cefr),
      skill,
      // Provenance is mandatory: content is authored/imported, not invented.
      source: requireText(input.source ?? defaultSource, "source", { max: 500 }),
    };
  }

  #insertVocab(actor, data, status) {
    const row = {
      id: this.idGen(), tenantId: actor.tenantId, ...data, status,
      createdBy: actor.userId, createdAt: this.#now(), updatedAt: this.#now(), version: 1,
    };
    this.store.vocab.set(row.id, row);
    return row;
  }

  createVocab(actor, input = {}) {
    this.#actor(actor);
    this.#assertAdmin(actor);
    this.killSwitch.assertEnabled("contentImport");
    const row = this.#insertVocab(actor, this.#validateVocab(input), "draft");
    this.#event(actor.tenantId, actor.userId, "vocab.create", "vocab", row.id);
    return clone(row);
  }

  #validateFrameInput(input, defaultSource = null, defaultLanguage = null) {
    return {
      languageCode: requireLanguageCode(input.languageCode ?? defaultLanguage),
      cefr: requireCefr(input.cefr),
      source: requireText(input.source ?? defaultSource, "source", { max: 500 }),
      ...validateFrame(input),
    };
  }

  #insertFrame(actor, data, status) {
    const row = {
      id: this.idGen(), tenantId: actor.tenantId, ...data, status,
      createdBy: actor.userId, createdAt: this.#now(), updatedAt: this.#now(), version: 1,
    };
    this.store.frames.set(row.id, row);
    return row;
  }

  createFrame(actor, input = {}) {
    this.#actor(actor);
    this.#assertAdmin(actor);
    this.killSwitch.assertEnabled("contentImport");
    const row = this.#insertFrame(actor, this.#validateFrameInput(input), "draft");
    this.#event(actor.tenantId, actor.userId, "frame.create", "frame", row.id);
    return clone(row);
  }

  #setContentStatus(actor, map, id, status, label) {
    this.#actor(actor);
    this.#assertAdmin(actor);
    this.killSwitch.assertEnabled("contentImport");
    const row = this.#content(map, actor, id, label);
    if (row.status === "archived" && status === "published") {
      fail("INVALID_STATE", `archived ${label} cannot be published`, { statusCode: 409 });
    }
    row.status = status;
    row.version += 1;
    row.updatedAt = this.#now();
    this.#event(actor.tenantId, actor.userId, `${label}.${status}`, label, row.id);
    return clone(row);
  }

  publishVocab(actor, id) { return this.#setContentStatus(actor, this.store.vocab, id, "published", "vocab"); }
  archiveVocab(actor, id) { return this.#setContentStatus(actor, this.store.vocab, id, "archived", "vocab"); }
  publishFrame(actor, id) { return this.#setContentStatus(actor, this.store.frames, id, "published", "frame"); }
  archiveFrame(actor, id) { return this.#setContentStatus(actor, this.store.frames, id, "archived", "frame"); }

  #listContent(actor, map, { languageCode, cefr, status, limit, offset } = {}) {
    this.#actor(actor);
    const { lim, off } = this.#page(limit, offset);
    const lang = languageCode === undefined ? null : requireLanguageCode(languageCode);
    const level = cefr === undefined ? null : requireCefr(cefr);
    // Learners only ever see published content; drafts need admin + explicit status.
    const wanted = status === undefined ? "published" : status;
    if (wanted !== "published") this.#assertAdmin(actor);
    const rows = [...map.values()]
      .filter((r) => r.tenantId === actor.tenantId && r.status === wanted
        && (!lang || r.languageCode === lang) && (!level || r.cefr === level))
      .sort((a, b) => CEFR_LEVELS.indexOf(a.cefr) - CEFR_LEVELS.indexOf(b.cefr)
        || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return { total: rows.length, items: rows.slice(off, off + lim).map(clone) };
  }

  listVocab(actor, opts) { return this.#listContent(actor, this.store.vocab, opts); }
  listFrames(actor, opts) { return this.#listContent(actor, this.store.frames, opts); }

  /**
   * Import a content pack atomically: every entry is validated before
   * anything is inserted, so a bad entry rejects the whole pack.
   * Duplicates (same language + normalised term/pattern + CEFR, in the
   * store or inside the pack) are skipped and counted, never doubled.
   */
  importPack(actor, input = {}) {
    this.#actor(actor);
    this.#assertAdmin(actor);
    this.killSwitch.assertEnabled("contentImport");
    const languageCode = requireLanguageCode(input.languageCode);
    const source = requireText(input.source, "source", { max: 500 });
    const status = input.publish === true ? "published" : "draft";
    const vocabIn = input.vocab ?? [];
    const framesIn = input.frames ?? [];
    if (!Array.isArray(vocabIn) || !Array.isArray(framesIn)) {
      fail("VALIDATION", "vocab and frames must be arrays", { statusCode: 400 });
    }
    if (vocabIn.length + framesIn.length === 0) {
      fail("VALIDATION", "pack is empty", { statusCode: 400 });
    }
    if (vocabIn.length + framesIn.length > 5000) {
      fail("VALIDATION", "pack exceeds 5000 entries; split it", { statusCode: 400 });
    }
    // Validate everything first (atomicity), pinning the pack language.
    const vocabData = vocabIn.map((v) => {
      const d = this.#validateVocab({ ...v, languageCode }, source);
      return d;
    });
    const frameData = framesIn.map((f) => this.#validateFrameInput({ ...f, languageCode }, source, languageCode));

    const vocabKey = (d) => `${d.languageCode}|${normalizeAnswer(d.term)}|${d.cefr}`;
    const frameKey = (d) => `${d.languageCode}|${normalizeAnswer(d.pattern)}|${d.cefr}`;
    const seenVocab = new Set([...this.store.vocab.values()]
      .filter((r) => r.tenantId === actor.tenantId && r.status !== "archived").map(vocabKey));
    const seenFrames = new Set([...this.store.frames.values()]
      .filter((r) => r.tenantId === actor.tenantId && r.status !== "archived").map(frameKey));

    const result = { vocabCreated: 0, vocabSkipped: 0, framesCreated: 0, framesSkipped: 0, status };
    for (const d of vocabData) {
      if (seenVocab.has(vocabKey(d))) { result.vocabSkipped += 1; continue; }
      seenVocab.add(vocabKey(d));
      this.#insertVocab(actor, d, status);
      result.vocabCreated += 1;
    }
    for (const d of frameData) {
      if (seenFrames.has(frameKey(d))) { result.framesSkipped += 1; continue; }
      seenFrames.add(frameKey(d));
      this.#insertFrame(actor, d, status);
      result.framesCreated += 1;
    }
    this.#event(actor.tenantId, actor.userId, "pack.import", "pack", languageCode,
      `vocab ${result.vocabCreated}/${vocabData.length} frames ${result.framesCreated}/${frameData.length}`);
    return result;
  }

  // ---- SRS cards --------------------------------------------------------------

  #cardOf(actor, cardId) {
    requireId(cardId, "cardId");
    const card = this.store.cards.get(cardId);
    if (!card || card.tenantId !== actor.tenantId || card.learnerId !== actor.userId) {
      fail("NOT_FOUND", "card not found", { statusCode: 404 });
    }
    return card;
  }

  #newIntroducedToday(enrollment, today) {
    let n = 0;
    for (const c of this.store.cards.values()) {
      if (c.enrollmentId === enrollment.id && c.introducedDate === today) n += 1;
    }
    return n;
  }

  #insertCard(actor, enrollment, vocab, today) {
    const card = {
      id: this.idGen(), tenantId: actor.tenantId, learnerId: actor.userId,
      enrollmentId: enrollment.id, vocabId: vocab.id, languageCode: vocab.languageCode,
      ...initialSrs(today), introducedDate: today, suspended: false,
      createdAt: this.#now(), updatedAt: this.#now(), version: 1,
    };
    this.store.cards.set(card.id, card);
    return card;
  }

  addCard(actor, { vocabId, today: todayInput } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("reviews");
    const today = this.#today(todayInput);
    const vocab = this.#content(this.store.vocab, actor, vocabId, "vocab");
    if (vocab.status !== "published") fail("NOT_FOUND", "vocab not found", { statusCode: 404 });
    const enrollment = this.#requireEnrollment(actor, vocab.languageCode);
    for (const c of this.store.cards.values()) {
      if (c.enrollmentId === enrollment.id && c.vocabId === vocab.id) {
        return { card: clone(c), created: false };
      }
    }
    if (this.#newIntroducedToday(enrollment, today) >= enrollment.dailyNewLimit) {
      fail("DAILY_NEW_LIMIT", "daily new-card limit reached", { statusCode: 429 });
    }
    const card = this.#insertCard(actor, enrollment, vocab, today);
    return { card: clone(card), created: true };
  }

  /** Add the next published vocab (CEFR order) up to today's new limit. */
  addNextCards(actor, { languageCode: langInput, today: todayInput, count } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("reviews");
    const today = this.#today(todayInput);
    const languageCode = requireLanguageCode(langInput);
    const enrollment = this.#requireEnrollment(actor, languageCode);
    const wanted = count === undefined ? enrollment.dailyNewLimit
      : requireIntInRange(count, "count", 1, 100);
    const room = Math.min(wanted, enrollment.dailyNewLimit - this.#newIntroducedToday(enrollment, today));
    if (room <= 0) return { added: 0, cards: [], dailyNewLimitReached: true };
    const inDeck = new Set([...this.store.cards.values()]
      .filter((c) => c.enrollmentId === enrollment.id).map((c) => c.vocabId));
    const next = [...this.store.vocab.values()]
      .filter((v) => v.tenantId === actor.tenantId && v.languageCode === languageCode
        && v.status === "published" && !inDeck.has(v.id))
      .sort((a, b) => CEFR_LEVELS.indexOf(a.cefr) - CEFR_LEVELS.indexOf(b.cefr)
        || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, room);
    const cards = next.map((v) => clone(this.#insertCard(actor, enrollment, v, today)));
    return { added: cards.length, cards, dailyNewLimitReached: cards.length >= room };
  }

  /** Due cards (read — stays available while reviews are kill-switched). */
  dueQueue(actor, { languageCode: langInput, today: todayInput, limit } = {}) {
    this.#actor(actor);
    const today = this.#today(todayInput);
    const languageCode = requireLanguageCode(langInput);
    const enrollment = this.#requireEnrollment(actor, languageCode);
    const { lim } = this.#page(limit, 0);
    const due = [...this.store.cards.values()]
      .filter((c) => c.enrollmentId === enrollment.id && !c.suspended && isDue(c, today))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.createdAt.localeCompare(b.createdAt));
    return {
      totalDue: due.length,
      items: due.slice(0, lim).map((c) => {
        const v = this.store.vocab.get(c.vocabId);
        return {
          card: clone(c),
          prompt: v ? { term: v.term, example: v.example, cefr: v.cefr, skill: v.skill } : null,
          answer: v ? { meaningBn: v.meaningBn, exampleBn: v.exampleBn } : null,
        };
      }),
    };
  }

  reviewCard(actor, { cardId, grade, today: todayInput, clientAttemptId = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("reviews");
    const today = this.#today(todayInput);
    const numericGrade = normalizeGrade(grade);
    if (clientAttemptId !== null) requireId(clientAttemptId, "clientAttemptId");
    const prior = this.#attemptByClientId(actor.tenantId, actor.userId, clientAttemptId);
    if (prior) {
      if (prior.type !== "review" || prior.cardId !== cardId || prior.grade !== numericGrade) {
        fail("IDEMPOTENCY_CONFLICT", "clientAttemptId reused with a different review", { statusCode: 409 });
      }
      return clone(prior.result);
    }
    const card = this.#cardOf(actor, cardId);
    if (card.suspended) fail("CARD_SUSPENDED", "card is suspended (leech); reset it first", { statusCode: 409 });
    const enrollment = this.#requireEnrollment(actor, card.languageCode);
    this.#assertActivityDate(enrollment, today);
    if (card.lastReviewedDate && diffDays(today, card.lastReviewedDate) > 0) {
      fail("VALIDATION", "today is before this card's last review", { field: "today", statusCode: 400 });
    }
    const firstToday = card.lastReviewedDate !== today;
    Object.assign(card, gradeCard(card, numericGrade, today));
    card.version += 1;
    card.updatedAt = this.#now();
    let leech = false;
    if (isLeech(card)) { card.suspended = true; leech = true; }
    const xpGranted = this.#grantXp(enrollment, today, firstToday ? reviewXp(numericGrade) : 0);
    const result = {
      card: clone(card), grade: numericGrade, correct: numericGrade >= 3,
      xpGranted, leech, streakDays: enrollment.streakDays, totalXp: enrollment.xp,
    };
    const attempt = {
      id: this.idGen(), tenantId: actor.tenantId, learnerId: actor.userId,
      enrollmentId: enrollment.id, languageCode: card.languageCode, type: "review",
      cardId: card.id, frameId: null, clientAttemptId, date: today,
      grade: numericGrade, correct: result.correct, xpGranted,
      createdAt: this.#now(), result: clone(result),
    };
    this.store.attempts.set(attempt.id, attempt);
    return result;
  }

  /** Unsuspend a leech card and restart its schedule from scratch. */
  resetCard(actor, { cardId, today: todayInput } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("reviews");
    const today = this.#today(todayInput);
    const card = this.#cardOf(actor, cardId);
    Object.assign(card, initialSrs(today), { suspended: false, introducedDate: today });
    card.version += 1;
    card.updatedAt = this.#now();
    this.#event(actor.tenantId, actor.userId, "card.reset", "card", card.id);
    return clone(card);
  }

  // ---- sentence-frame drills --------------------------------------------------

  startDrill(actor, { frameId, today: todayInput, kind = "substitution", transformKind = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("drills");
    const today = this.#today(todayInput);
    if (!["substitution", "transform"].includes(kind)) {
      fail("VALIDATION", "kind must be substitution or transform", { field: "kind", statusCode: 400 });
    }
    const frame = this.#content(this.store.frames, actor, frameId, "frame");
    if (frame.status !== "published") fail("NOT_FOUND", "frame not found", { statusCode: 404 });
    const enrollment = this.#requireEnrollment(actor, frame.languageCode);
    this.#assertActivityDate(enrollment, today);

    const slotValues = {};
    const slotPrompts = {};
    for (const name of frameSlots(frame.pattern)) {
      const options = frame.slots[name].options;
      const pick = options[Math.min(options.length - 1, Math.floor(this.rng() * options.length))];
      slotValues[name] = pick.value;
      slotPrompts[name] = { value: pick.value, glossBn: pick.glossBn, promptBn: frame.slots[name].promptBn };
    }

    let expected;
    let prompt;
    if (kind === "substitution") {
      expected = renderFrame(frame.pattern, slotValues);
      prompt = { pattern: frame.pattern, glossBn: frame.glossBn, slots: slotPrompts };
    } else {
      const transform = transformKind
        ? frame.transforms.find((t) => t.kind === transformKind)
        : frame.transforms[0];
      if (!transform) {
        fail("NO_TRANSFORM", "frame has no such transform", { statusCode: 404 });
      }
      expected = renderFrame(transform.pattern, slotValues);
      prompt = {
        baseSentence: renderFrame(frame.pattern, slotValues),
        transformKind: transform.kind,
        instructionBn: transform.instructionBn,
        instructionEn: transform.instructionEn,
        slots: slotPrompts,
      };
    }
    const drill = {
      id: this.idGen(), tenantId: actor.tenantId, learnerId: actor.userId,
      enrollmentId: enrollment.id, frameId: frame.id, languageCode: frame.languageCode,
      kind, transformKind: kind === "transform" ? prompt.transformKind : null,
      slotValues, expected, alternatives: frame.alternatives, date: today,
      status: "open", createdAt: this.#now(),
    };
    this.store.drills.set(drill.id, drill);
    // The expected sentence never leaves the server before answering.
    return { drillId: drill.id, frameId: frame.id, kind, date: today, prompt };
  }

  submitDrill(actor, { drillId, answer, today: todayInput, clientAttemptId = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("drills");
    const today = this.#today(todayInput);
    requireText(answer, "answer", { max: 500 });
    if (clientAttemptId !== null) requireId(clientAttemptId, "clientAttemptId");
    const prior = this.#attemptByClientId(actor.tenantId, actor.userId, clientAttemptId);
    if (prior) {
      if (prior.type !== "drill" || prior.drillId !== drillId) {
        fail("IDEMPOTENCY_CONFLICT", "clientAttemptId reused with a different drill", { statusCode: 409 });
      }
      return clone(prior.result);
    }
    requireId(drillId, "drillId");
    const drill = this.store.drills.get(drillId);
    if (!drill || drill.tenantId !== actor.tenantId || drill.learnerId !== actor.userId) {
      fail("NOT_FOUND", "drill not found", { statusCode: 404 });
    }
    if (drill.status !== "open") fail("ALREADY_ANSWERED", "drill already answered", { statusCode: 409 });
    const enrollment = this.#requireEnrollment(actor, drill.languageCode);
    this.#assertActivityDate(enrollment, today);

    // Alternatives may be literal sentences or slot patterns.
    const alternatives = drill.alternatives.map((a) => {
      const slots = frameSlots(a);
      return slots.length && slots.every((s) => s in drill.slotValues)
        ? renderFrame(a, drill.slotValues) : a;
    });
    const correct = checkAnswer(drill.expected, answer, alternatives);
    drill.status = "answered";
    drill.answeredAt = this.#now();

    let firstFrameToday = true;
    for (const a of this.store.attempts.values()) {
      if (a.enrollmentId === enrollment.id && a.type === "drill"
        && a.frameId === drill.frameId && a.date === today) { firstFrameToday = false; break; }
    }
    const xpGranted = this.#grantXp(enrollment, today,
      firstFrameToday ? (correct ? 8 : 2) : 0);
    const result = {
      drillId: drill.id, frameId: drill.frameId, kind: drill.kind, correct,
      expected: drill.expected, xpGranted,
      streakDays: enrollment.streakDays, totalXp: enrollment.xp,
    };
    const attempt = {
      id: this.idGen(), tenantId: actor.tenantId, learnerId: actor.userId,
      enrollmentId: enrollment.id, languageCode: drill.languageCode, type: "drill",
      cardId: null, frameId: drill.frameId, drillId: drill.id, clientAttemptId,
      date: today, grade: null, correct, xpGranted,
      createdAt: this.#now(), result: clone(result),
    };
    this.store.attempts.set(attempt.id, attempt);
    return result;
  }

  // ---- progress (read — always available) --------------------------------------

  getProgress(actor, { languageCode: langInput, today: todayInput } = {}) {
    this.#actor(actor);
    const today = this.#today(todayInput);
    const languageCode = requireLanguageCode(langInput);
    const enrollment = this.#requireEnrollment(actor, languageCode);

    const cards = [...this.store.cards.values()].filter((c) => c.enrollmentId === enrollment.id);
    const published = [...this.store.vocab.values()]
      .filter((v) => v.tenantId === actor.tenantId && v.languageCode === languageCode && v.status === "published");
    const matureVocabIds = new Set(cards.filter((c) => isMature(c) && !c.suspended).map((c) => c.vocabId));

    const cefr = CEFR_LEVELS.map((level) => {
      const inLevel = published.filter((v) => v.cefr === level);
      const mature = inLevel.filter((v) => matureVocabIds.has(v.id)).length;
      return {
        level, published: inLevel.length, mature,
        masteryPercent: inLevel.length ? Math.round((mature / inLevel.length) * 100) : 0,
      };
    });
    // Highest level whose whole ladder up to it is >=80% mature content.
    // This is content mastery of this catalogue — not a proficiency
    // certificate, and it is null until A1 content is actually mastered.
    let cefrContentMastery = null;
    for (const row of cefr) {
      if (row.published > 0 && row.masteryPercent >= 80) cefrContentMastery = row.level;
      else break;
    }

    const attempts = [...this.store.attempts.values()].filter((a) => a.enrollmentId === enrollment.id);
    const todayAttempts = attempts.filter((a) => a.date === today);
    const summarise = (rows) => ({
      attempts: rows.length,
      correct: rows.filter((a) => a.correct).length,
      accuracyPercent: rows.length
        ? Math.round((rows.filter((a) => a.correct).length / rows.length) * 100) : null,
      xp: rows.reduce((s, a) => s + a.xpGranted, 0),
    });
    const todaySummary = summarise(todayAttempts);

    return {
      languageCode,
      sourceLanguageCode: enrollment.sourceLanguageCode,
      totalXp: enrollment.xp,
      ...xpLevel(enrollment.xp),
      streakDays: enrollment.streakDays,
      lastActivityDate: enrollment.lastActivityDate,
      today: {
        date: today, ...todaySummary,
        reviews: todayAttempts.filter((a) => a.type === "review").length,
        drills: todayAttempts.filter((a) => a.type === "drill").length,
        dailyGoalXp: enrollment.dailyGoalXp,
        goalMet: todaySummary.xp >= enrollment.dailyGoalXp,
        dailyXpCap: this.dailyXpCap,
      },
      lifetime: summarise(attempts),
      cards: {
        inDeck: cards.length,
        new: cards.filter((c) => c.reviews === 0).length,
        learning: cards.filter((c) => c.reviews > 0 && !isMature(c) && !c.suspended).length,
        mature: cards.filter((c) => isMature(c) && !c.suspended).length,
        leechSuspended: cards.filter((c) => c.suspended).length,
        dueToday: cards.filter((c) => !c.suspended && isDue(c, today)).length,
        newIntroducedToday: this.#newIntroducedToday(enrollment, today),
        dailyNewLimit: enrollment.dailyNewLimit,
      },
      catalogue: {
        publishedVocab: published.length,
        publishedFrames: [...this.store.frames.values()]
          .filter((f) => f.tenantId === actor.tenantId && f.languageCode === languageCode && f.status === "published").length,
        masteryPercent: published.length
          ? Math.round((matureVocabIds.size / published.length) * 100) : 0,
      },
      cefr,
      cefrContentMastery,
    };
  }

  listAttempts(actor, { languageCode, limit, offset } = {}) {
    this.#actor(actor);
    const { lim, off } = this.#page(limit, offset);
    const lang = languageCode === undefined ? null : requireLanguageCode(languageCode);
    const rows = [...this.store.attempts.values()]
      .filter((a) => a.tenantId === actor.tenantId && a.learnerId === actor.userId
        && (!lang || a.languageCode === lang))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    return {
      total: rows.length,
      items: rows.slice(off, off + lim).map(({ result, ...rest }) => clone(rest)),
    };
  }
}
