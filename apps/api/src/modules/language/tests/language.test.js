import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LanguageService, KillSwitch, initialSrs, gradeCard, nextStreak, xpLevel,
  validateFrame, renderFrame, checkAnswer, normalizeAnswer,
} from "../index.js";

const TODAY = "2026-12-20";

function harness(opts = {}) {
  let now = new Date("2026-12-20T04:00:00Z");
  let seq = 0;
  const svc = new LanguageService({
    clock: () => new Date(now),
    idGen: () => `id-${++seq}`,
    rng: () => 0, // deterministic: always first filler option
    ...opts,
  });
  const actor = (userId, over = {}) => ({ tenantId: "t1", userId, ...over });
  const admin = actor("admin", { role: "admin" });
  return {
    svc, actor, admin,
    advanceDays: (d) => { now = new Date(now.getTime() + d * 86_400_000); },
  };
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};

const vocab = (term, over = {}) => ({
  term, meaningBn: `${term}-অর্থ`, cefr: "A1", ...over,
});
const frame = (over = {}) => ({
  pattern: "I want {object}.",
  glossBn: "আমি {object} চাই।",
  cefr: "A1",
  slots: {
    object: {
      promptBn: "কী চাও?",
      options: [
        { value: "water", glossBn: "পানি" },
        { value: "tea", glossBn: "চা" },
      ],
    },
  },
  transforms: [{
    kind: "question", pattern: "Do you want {object}?",
    instructionBn: "প্রশ্ন করো", instructionEn: "Make it a question",
  }],
  ...over,
});

function seeded(opts = {}) {
  const h = harness(opts);
  h.svc.importPack(h.admin, {
    languageCode: "en", source: "test-pack v1", publish: true,
    vocab: [vocab("water"), vocab("tea"), vocab("book"), vocab("school", { cefr: "A2" })],
    frames: [frame()],
  });
  h.svc.enroll(h.actor("u1"), { languageCode: "en" });
  return h;
}

// ---- pure SRS ---------------------------------------------------------------

test("SM-2: intervals 1 -> 6 -> ease-multiplied, ease floored at 1.3", () => {
  let s = initialSrs(TODAY);
  s = gradeCard(s, "good", TODAY);
  assert.equal(s.intervalDays, 1);
  assert.equal(s.dueDate, "2026-12-21");
  s = gradeCard(s, "good", "2026-12-21");
  assert.equal(s.intervalDays, 6);
  s = gradeCard(s, "good", "2026-12-27");
  assert.equal(s.intervalDays, 15); // round(6 * 2.5)
  assert.equal(s.repetitions, 3);
  let hard = initialSrs(TODAY);
  for (let i = 0; i < 10; i++) hard = gradeCard(hard, 0, TODAY);
  assert.equal(hard.easeFactor, 1.3);
});

test("SM-2: lapse resets repetitions, due same day, lapses counted", () => {
  let s = gradeCard(initialSrs(TODAY), "easy", TODAY);
  s = gradeCard(s, "again", "2026-12-21");
  assert.equal(s.repetitions, 0);
  assert.equal(s.intervalDays, 0);
  assert.equal(s.dueDate, "2026-12-21");
  assert.equal(s.lapses, 1);
  assert.equal(code(() => gradeCard(s, 6, TODAY)), "VALIDATION");
  assert.equal(code(() => gradeCard(s, "great", TODAY)), "VALIDATION");
});

test("streak + xp level maths", () => {
  assert.equal(nextStreak(null, 0, TODAY), 1);
  assert.equal(nextStreak(TODAY, 5, TODAY), 5);
  assert.equal(nextStreak("2026-12-19", 5, TODAY), 6);
  assert.equal(nextStreak("2026-12-10", 5, TODAY), 1);
  assert.deepEqual(xpLevel(0), { level: 1, xpIntoLevel: 0, xpForNextLevel: 100 });
  assert.equal(xpLevel(100).level, 2);
  assert.equal(xpLevel(400).level, 3);
});

// ---- pure frames --------------------------------------------------------------

test("frame validation: slots, options, transforms, duplicates", () => {
  const ok = validateFrame(frame());
  assert.equal(renderFrame(ok.pattern, { object: "tea" }), "I want tea.");
  assert.equal(code(() => validateFrame(frame({ pattern: "Hello." }))), "VALIDATION");
  assert.equal(code(() => validateFrame(frame({
    slots: { object: { options: [{ value: "water" }] } },
  }))), "VALIDATION"); // needs >=2 options
  assert.equal(code(() => validateFrame(frame({
    slots: { object: { options: [{ value: "water" }, { value: "Water!" }] } },
  }))), "VALIDATION"); // duplicate after normalisation
  assert.equal(code(() => validateFrame(frame({
    transforms: [{ kind: "question", pattern: "Do you want {thing}?" }],
  }))), "VALIDATION"); // undeclared slot
  assert.equal(code(() => validateFrame(frame({
    transforms: [{ kind: "magic", pattern: "I want {object}?" }],
  }))), "VALIDATION");
});

test("answer checking ignores case/punctuation/spacing, not different words", () => {
  assert.equal(normalizeAnswer("  I   WANT water!! "), "i want water");
  assert.ok(checkAnswer("I want water.", "i want water"));
  assert.ok(!checkAnswer("I want water.", "I want tea"));
  assert.ok(!checkAnswer("I want water.", ""));
  assert.ok(checkAnswer("I want water.", "Water, please", ["Water please."]));
});

// ---- enrollment + content boundaries -------------------------------------------

test("enroll: defaults bn source, deduped, same-language refused", () => {
  const { svc, actor } = harness();
  const a = svc.enroll(actor("u1"), { languageCode: "en-GB" });
  assert.equal(a.created, true);
  assert.equal(a.enrollment.sourceLanguageCode, "bn");
  assert.equal(a.enrollment.languageCode, "en-GB");
  assert.equal(svc.enroll(actor("u1"), { languageCode: "en-GB" }).created, false);
  assert.equal(code(() => svc.enroll(actor("u1"), { languageCode: "bn" })), "VALIDATION");
  assert.equal(code(() => svc.enroll(actor("u1"), { languageCode: "english!" })), "VALIDATION");
  assert.equal(svc.listEnrollments(actor("u1")).length, 1);
  assert.equal(svc.listEnrollments(actor("u2")).length, 0);
});

test("content: admin only, provenance mandatory, learners see published only", () => {
  const { svc, actor, admin } = harness();
  assert.equal(code(() => svc.createVocab(actor("u1"), {
    languageCode: "en", ...vocab("water"), source: "pack",
  })), "ADMIN_REQUIRED");
  assert.equal(code(() => svc.createVocab(admin, {
    languageCode: "en", ...vocab("water"),
  })), "VALIDATION"); // no source
  const draft = svc.createVocab(admin, { languageCode: "en", ...vocab("water"), source: "pack" });
  assert.equal(draft.status, "draft");
  assert.equal(svc.listVocab(actor("u1"), { languageCode: "en" }).total, 0);
  assert.equal(code(() => svc.listVocab(actor("u1"), { status: "draft" })), "ADMIN_REQUIRED");
  assert.equal(svc.listVocab(admin, { status: "draft" }).total, 1);
  svc.publishVocab(admin, draft.id);
  assert.equal(svc.listVocab(actor("u1"), { languageCode: "en" }).total, 1);
  svc.archiveVocab(admin, draft.id);
  assert.equal(code(() => svc.publishVocab(admin, draft.id)), "INVALID_STATE");
});

test("importPack: atomic validation, dedupe counted, draft by default", () => {
  const { svc, actor, admin } = harness();
  const bad = {
    languageCode: "en", source: "pack",
    vocab: [vocab("water"), vocab("tea", { cefr: "Z9" })], frames: [],
  };
  assert.equal(code(() => svc.importPack(admin, bad)), "VALIDATION");
  assert.equal(svc.listVocab(admin, { status: "draft" }).total, 0); // nothing inserted

  const pack = {
    languageCode: "en", source: "pack",
    vocab: [vocab("water"), vocab("Water"), vocab("tea")], frames: [frame(), frame()],
  };
  const r1 = svc.importPack(admin, pack);
  assert.deepEqual(
    [r1.vocabCreated, r1.vocabSkipped, r1.framesCreated, r1.framesSkipped, r1.status],
    [2, 1, 1, 1, "draft"]);
  assert.equal(svc.listVocab(actor("u1"), {}).total, 0); // drafts hidden
  const r2 = svc.importPack(admin, { ...pack, publish: true });
  assert.deepEqual([r2.vocabCreated, r2.vocabSkipped, r2.framesCreated], [0, 3, 0]);
  assert.equal(code(() => svc.importPack(admin, {
    languageCode: "en", source: "p", vocab: [], frames: [],
  })), "VALIDATION");
});

test("tenant isolation: other tenant's content/cards read as NOT_FOUND", () => {
  const { svc, actor } = seeded();
  const other = { tenantId: "t2", userId: "u1" };
  const [v] = svc.listVocab(actor("u1"), { languageCode: "en" }).items;
  assert.equal(svc.listVocab(other, { languageCode: "en" }).total, 0);
  svc.enroll(other, { languageCode: "en" });
  assert.equal(code(() => svc.addCard(other, { vocabId: v.id, today: TODAY })), "NOT_FOUND");
  const { card } = svc.addCard(actor("u1"), { vocabId: v.id, today: TODAY });
  assert.equal(code(() => svc.reviewCard(actor("u2"), {
    cardId: card.id, grade: "good", today: TODAY,
  })), "NOT_FOUND"); // another learner's card
});

// ---- SRS flow -------------------------------------------------------------------

test("addNextCards respects daily new limit and CEFR order; addCard dedupes", () => {
  const { svc, actor } = seeded();
  svc.updateEnrollmentSettings(actor("u1"), "en", { dailyNewLimit: 2 });
  const r = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY });
  assert.equal(r.added, 2);
  assert.equal(r.dailyNewLimitReached, true);
  assert.equal(svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY }).added, 0);
  const again = svc.addCard(actor("u1"), { vocabId: r.cards[0].vocabId, today: TODAY });
  assert.equal(again.created, false);
  const [third] = svc.listVocab(actor("u1"), { languageCode: "en" }).items
    .filter((v) => !r.cards.some((c) => c.vocabId === v.id));
  assert.equal(code(() => svc.addCard(actor("u1"), { vocabId: third.id, today: TODAY })),
    "DAILY_NEW_LIMIT");
});

test("due queue + review scheduling + XP once per card per day", () => {
  const { svc, actor } = seeded();
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 2 });
  const due = svc.dueQueue(actor("u1"), { languageCode: "en", today: TODAY });
  assert.equal(due.totalDue, 2);
  assert.ok(due.items[0].prompt.term);
  assert.ok(due.items[0].answer.meaningBn);

  const r1 = svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "good", today: TODAY });
  assert.equal(r1.xpGranted, 10);
  assert.equal(r1.card.dueDate, "2026-12-21");
  assert.equal(r1.streakDays, 1);
  // Same card again today (early review): schedule moves, XP does not farm.
  const r2 = svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "easy", today: TODAY });
  assert.equal(r2.xpGranted, 0);
  assert.equal(r2.totalXp, 10);
  // Not due tomorrow's queue until its date; the other card still is.
  const dueTomorrow = svc.dueQueue(actor("u1"), { languageCode: "en", today: "2026-12-21" });
  assert.equal(dueTomorrow.totalDue, 1); // only the unreviewed card; card1 is due 2026-12-26
});

test("review idempotency: replay returns original, conflict refused", () => {
  const { svc, actor } = seeded();
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 1 });
  const input = { cardId: cards[0].id, grade: "good", today: TODAY, clientAttemptId: "a-1" };
  const r1 = svc.reviewCard(actor("u1"), input);
  const r2 = svc.reviewCard(actor("u1"), input);
  assert.deepEqual(r2, r1);
  assert.equal(svc.getProgress(actor("u1"), { languageCode: "en", today: TODAY }).totalXp, 10);
  assert.equal(code(() => svc.reviewCard(actor("u1"), { ...input, grade: "easy" })),
    "IDEMPOTENCY_CONFLICT");
});

test("leech: 8 lapses suspend the card; reset restarts it", () => {
  const { svc, actor } = seeded();
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 1 });
  let r;
  for (let i = 0; i < 8; i++) {
    r = svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "again", today: TODAY });
  }
  assert.equal(r.leech, true);
  assert.equal(r.card.suspended, true);
  assert.equal(svc.dueQueue(actor("u1"), { languageCode: "en", today: TODAY }).totalDue, 0);
  assert.equal(code(() => svc.reviewCard(actor("u1"), {
    cardId: cards[0].id, grade: "good", today: TODAY,
  })), "CARD_SUSPENDED");
  const reset = svc.resetCard(actor("u1"), { cardId: cards[0].id, today: TODAY });
  assert.equal(reset.suspended, false);
  assert.equal(reset.lapses, 0);
  assert.equal(svc.dueQueue(actor("u1"), { languageCode: "en", today: TODAY }).totalDue, 1);
});

test("activity dates: future and back-dated attempts refused", () => {
  const { svc, actor, advanceDays } = seeded();
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 1 });
  assert.equal(code(() => svc.reviewCard(actor("u1"), {
    cardId: cards[0].id, grade: "good", today: "2026-12-25",
  })), "VALIDATION"); // >1 day ahead of server clock
  svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "good", today: TODAY });
  advanceDays(2);
  svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "good", today: "2026-12-22" });
  assert.equal(code(() => svc.reviewCard(actor("u1"), {
    cardId: cards[0].id, grade: "good", today: TODAY,
  })), "VALIDATION"); // back-dating after later activity
});

// ---- drills -----------------------------------------------------------------------

test("substitution drill: prompt hides expected, answer checked, XP once per frame/day", () => {
  const { svc, actor } = seeded();
  const [f] = svc.listFrames(actor("u1"), { languageCode: "en" }).items;
  const d1 = svc.startDrill(actor("u1"), { frameId: f.id, today: TODAY });
  assert.equal(d1.prompt.pattern, "I want {object}.");
  assert.equal(d1.prompt.slots.object.value, "water"); // rng = first option
  assert.equal(d1.prompt.expected, undefined);
  const r1 = svc.submitDrill(actor("u1"), {
    drillId: d1.drillId, answer: "i want water", today: TODAY, clientAttemptId: "d-1",
  });
  assert.equal(r1.correct, true);
  assert.equal(r1.expected, "I want water.");
  assert.equal(r1.xpGranted, 8);
  // Idempotent replay, then a fresh drill same frame/day pays no more XP.
  assert.deepEqual(svc.submitDrill(actor("u1"), {
    drillId: d1.drillId, answer: "i want water", today: TODAY, clientAttemptId: "d-1",
  }), r1);
  assert.equal(code(() => svc.submitDrill(actor("u1"), {
    drillId: d1.drillId, answer: "I want water.", today: TODAY,
  })), "ALREADY_ANSWERED");
  const d2 = svc.startDrill(actor("u1"), { frameId: f.id, today: TODAY });
  const r2 = svc.submitDrill(actor("u1"), { drillId: d2.drillId, answer: "I want water.", today: TODAY });
  assert.equal(r2.correct, true);
  assert.equal(r2.xpGranted, 0);
});

test("transform drill: base sentence shown, transformed answer checked", () => {
  const { svc, actor } = seeded();
  const [f] = svc.listFrames(actor("u1"), { languageCode: "en" }).items;
  const d = svc.startDrill(actor("u1"), {
    frameId: f.id, today: TODAY, kind: "transform", transformKind: "question",
  });
  assert.equal(d.prompt.baseSentence, "I want water.");
  assert.equal(d.prompt.instructionBn, "প্রশ্ন করো");
  const wrong = svc.submitDrill(actor("u1"), { drillId: d.drillId, answer: "I want water.", today: TODAY });
  assert.equal(wrong.correct, false);
  assert.equal(wrong.expected, "Do you want water?");
  assert.equal(wrong.xpGranted, 2); // effort XP, first attempt of the day
  assert.equal(code(() => svc.startDrill(actor("u1"), {
    frameId: f.id, today: TODAY, kind: "transform", transformKind: "past",
  })), "NO_TRANSFORM");
});

test("drill requires enrollment + published frame; other learner cannot answer", () => {
  const { svc, actor, admin } = seeded();
  const [f] = svc.listFrames(actor("u1"), { languageCode: "en" }).items;
  assert.equal(code(() => svc.startDrill(actor("u9"), { frameId: f.id, today: TODAY })), "NOT_ENROLLED");
  const draft = svc.createFrame(admin, { languageCode: "en", source: "pack", ...frame({ pattern: "I need {object}." }) });
  assert.equal(code(() => svc.startDrill(actor("u1"), { frameId: draft.id, today: TODAY })), "NOT_FOUND");
  const d = svc.startDrill(actor("u1"), { frameId: f.id, today: TODAY });
  assert.equal(code(() => svc.submitDrill(actor("u2"), {
    drillId: d.drillId, answer: "I want water.", today: TODAY,
  })), "NOT_FOUND");
});

// ---- progress -----------------------------------------------------------------------

test("progress: counted from attempts, goal, streak across days, honest CEFR", () => {
  const { svc, actor, advanceDays } = seeded();
  svc.updateEnrollmentSettings(actor("u1"), "en", { dailyGoalXp: 10 });
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 2 });
  svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "good", today: TODAY });
  svc.reviewCard(actor("u1"), { cardId: cards[1].id, grade: "again", today: TODAY });
  let p = svc.getProgress(actor("u1"), { languageCode: "en", today: TODAY });
  assert.equal(p.totalXp, 12);
  assert.equal(p.today.goalMet, true);
  assert.equal(p.today.reviews, 2);
  assert.equal(p.today.accuracyPercent, 50);
  assert.equal(p.streakDays, 1);
  assert.equal(p.catalogue.publishedVocab, 4);
  assert.equal(p.catalogue.masteryPercent, 0); // nothing mature yet
  assert.equal(p.cefrContentMastery, null); // never claimed without mastery
  assert.equal(p.cards.dueToday, 1); // lapsed card due again today

  advanceDays(1);
  svc.reviewCard(actor("u1"), { cardId: cards[1].id, grade: "good", today: "2026-12-21" });
  p = svc.getProgress(actor("u1"), { languageCode: "en", today: "2026-12-21" });
  assert.equal(p.streakDays, 2);
  assert.equal(p.lifetime.attempts, 3);
});

test("progress: mature cards drive catalogue + CEFR content mastery", () => {
  const { svc, actor, admin, advanceDays } = harness();
  svc.importPack(admin, {
    languageCode: "en", source: "pack", publish: true,
    vocab: [vocab("water")], frames: [],
  });
  svc.enroll(actor("u1"), { languageCode: "en" });
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 1 });
  // good, good, good -> intervals 1, 6, 15; one more -> 38 (mature >= 21)
  let date = TODAY;
  for (const next of ["2026-12-21", "2026-12-27", "2027-01-11"]) {
    svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "good", today: date });
    advanceDays(Math.round((Date.parse(next) - Date.parse(date)) / 86_400_000));
    date = next;
  }
  svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "good", today: date });
  const p = svc.getProgress(actor("u1"), { languageCode: "en", today: date });
  assert.equal(p.cards.mature, 1);
  assert.equal(p.catalogue.masteryPercent, 100);
  assert.equal(p.cefrContentMastery, "A1");
  assert.equal(p.cefr[1].published, 0);
});

test("daily XP cap: learning continues, XP stops at the cap", () => {
  const { svc, actor } = seeded({ dailyXpCap: 15 });
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 3 });
  assert.equal(svc.reviewCard(actor("u1"), { cardId: cards[0].id, grade: "easy", today: TODAY }).xpGranted, 12);
  assert.equal(svc.reviewCard(actor("u1"), { cardId: cards[1].id, grade: "easy", today: TODAY }).xpGranted, 3);
  const r = svc.reviewCard(actor("u1"), { cardId: cards[2].id, grade: "easy", today: TODAY });
  assert.equal(r.xpGranted, 0);
  assert.equal(r.correct, true); // attempt still recorded honestly
  assert.equal(svc.listAttempts(actor("u1"), {}).total, 3);
});

// ---- kill-switch -----------------------------------------------------------------------

test("kill-switch: flags gate mutations, reads stay, reason + admin required", () => {
  const { svc, actor, admin } = seeded();
  const { cards } = svc.addNextCards(actor("u1"), { languageCode: "en", today: TODAY, count: 1 });
  const [f] = svc.listFrames(actor("u1"), { languageCode: "en" }).items;

  assert.equal(code(() => svc.setKillSwitch(actor("u1"), "reviews", false, "x")), "ADMIN_REQUIRED");
  assert.equal(code(() => svc.setKillSwitch(admin, "reviews", false)), "REASON_REQUIRED");
  assert.equal(code(() => svc.setKillSwitch(admin, "nope", false, "x")), "UNKNOWN_FLAG");

  svc.setKillSwitch(admin, "reviews", false, "incident");
  assert.equal(code(() => svc.reviewCard(actor("u1"), {
    cardId: cards[0].id, grade: "good", today: TODAY,
  })), "MODULE_DISABLED");
  // Drills still work; progress + due queue (reads) still work.
  const d = svc.startDrill(actor("u1"), { frameId: f.id, today: TODAY });
  assert.ok(d.drillId);
  assert.equal(svc.dueQueue(actor("u1"), { languageCode: "en", today: TODAY }).totalDue, 1);
  assert.equal(svc.getProgress(actor("u1"), { languageCode: "en", today: TODAY }).totalXp, 0);

  svc.setKillSwitch(admin, "module", false, "maintenance");
  assert.equal(code(() => svc.startDrill(actor("u1"), { frameId: f.id, today: TODAY })), "MODULE_DISABLED");
  assert.equal(code(() => svc.enroll(actor("u2"), { languageCode: "en" })), "MODULE_DISABLED");
  assert.equal(code(() => svc.importPack(admin, {
    languageCode: "en", source: "p", vocab: [vocab("new")], frames: [],
  })), "MODULE_DISABLED");
  assert.equal(svc.health().enabled, false);
  assert.equal(svc.listVocab(actor("u1"), { languageCode: "en" }).total, 4); // read stays

  svc.setKillSwitch(admin, "module", true);
  svc.setKillSwitch(admin, "reviews", true);
  assert.equal(svc.reviewCard(actor("u1"), {
    cardId: cards[0].id, grade: "good", today: TODAY,
  }).xpGranted, 10);
  const snap = svc.killSwitch.snapshot();
  assert.equal(snap.history.length, 4);
  assert.equal(snap.history[0].reason, "incident");
});

test("kill-switch constructor flags + unknown flag refused", () => {
  const ks = new KillSwitch({ flags: { drills: false } });
  assert.equal(ks.isEnabled("drills"), false);
  assert.equal(ks.isEnabled("reviews"), true);
  assert.equal(code(() => new KillSwitch({ flags: { bogus: true } })), "UNKNOWN_FLAG");
  const off = new LanguageService({ killSwitch: new KillSwitch({ enabled: false }) });
  assert.equal(off.health().enabled, false);
  assert.equal(code(() => off.enroll({ tenantId: "t1", userId: "u1" }, { languageCode: "en" })),
    "MODULE_DISABLED");
});

test("events drain: content + kill-switch actions audited", () => {
  const { svc, admin } = seeded();
  svc.setKillSwitch(admin, "drills", false, "test");
  const events = svc.drainEvents();
  assert.ok(events.some((e) => e.action === "pack.import"));
  assert.ok(events.some((e) => e.action === "kill_switch.set" && e.reason === "test"));
  assert.equal(svc.drainEvents().length, 0);
});
