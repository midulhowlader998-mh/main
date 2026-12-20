import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { gradeSrsCard, nextStreak, rankLearners, SRS_INITIAL } from "../srs.ts";
import { assertTransition, COURSE_TRANSITIONS } from "../state-machines.ts";
import {
  addDays,
  diffDays,
  parsePagination,
  percentOf,
  requireDate,
  requireSlug,
} from "../validation.ts";

describe("validation helpers", () => {
  test("slug rules", () => {
    assert.equal(requireSlug("  English-Basics "), "english-basics");
    for (const bad of ["ab", "-abc", "a--b", "a_b", "admin", "x".repeat(81), 42, null]) {
      assert.throws(() => requireSlug(bad), /./, String(bad));
    }
  });

  test("dates must be real calendar dates", () => {
    assert.equal(requireDate("2026-02-28", "d"), "2026-02-28");
    assert.throws(() => requireDate("2026-02-30", "d"));
    assert.throws(() => requireDate("20-12-2026", "d"));
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(diffDays("2026-12-18", "2026-12-20"), 2);
  });

  test("pagination is capped; percent is zero-safe", () => {
    assert.deepEqual(parsePagination({}), { limit: 20, offset: 0 });
    assert.throws(() => parsePagination({ limit: 101 }));
    assert.throws(() => parsePagination({ offset: -1 }));
    assert.equal(percentOf(0, 0), 0);
    assert.equal(percentOf(1, 3), 33);
    assert.equal(percentOf(5, 4), 100);
  });
});

describe("SM-2 spaced repetition", () => {
  test("good grades stretch intervals 1 -> 6 -> ease-multiplied", () => {
    let s = { ...SRS_INITIAL, dueDate: "2026-12-20" };
    s = gradeSrsCard(s, 5, "2026-12-20");
    assert.equal(s.intervalDays, 1);
    assert.equal(s.dueDate, "2026-12-21");
    s = gradeSrsCard(s, 5, "2026-12-21");
    assert.equal(s.intervalDays, 6);
    const easeBefore = s.easeFactor;
    s = gradeSrsCard(s, 5, "2026-12-27");
    assert.equal(s.intervalDays, Math.round(6 * easeBefore));
    assert.equal(s.repetitions, 3);
  });

  test("a failing grade resets repetitions and relearns tomorrow", () => {
    let s = { repetitions: 4, easeFactor: 2.6, intervalDays: 40, dueDate: "2026-12-20" };
    s = gradeSrsCard(s, 1, "2026-12-20");
    assert.equal(s.repetitions, 0);
    assert.equal(s.intervalDays, 1);
    assert.ok(s.easeFactor >= 1.3);
  });

  test("ease factor never drops below 1.3", () => {
    let s = { ...SRS_INITIAL, dueDate: "2026-12-20" };
    for (let i = 0; i < 20; i += 1) s = gradeSrsCard(s, 0, "2026-12-20");
    assert.equal(s.easeFactor, 1.3);
    assert.throws(() => gradeSrsCard(s, 6, "2026-12-20"), RangeError);
  });
});

describe("streaks and ranking", () => {
  test("streak: first day, same day, next day, gap", () => {
    assert.equal(nextStreak(null, 0, "2026-12-20"), 1);
    assert.equal(nextStreak("2026-12-20", 3, "2026-12-20"), 3);
    assert.equal(nextStreak("2026-12-19", 3, "2026-12-20"), 4);
    assert.equal(nextStreak("2026-12-10", 9, "2026-12-20"), 1);
  });

  test("competition ranking shares ranks on ties", () => {
    const ranked = rankLearners([
      { learnerId: "a", xp: 100, streakDays: 1 },
      { learnerId: "b", xp: 80, streakDays: 1 },
      { learnerId: "c", xp: 80, streakDays: 5 },
      { learnerId: "d", xp: 10, streakDays: 1 },
    ]);
    assert.deepEqual(ranked.map((r) => [r.learnerId, r.rank]), [["a", 1], ["b", 2], ["c", 2], ["d", 4]]);
  });
});

describe("state machines", () => {
  test("illegal course transitions throw; same-state is a no-op", () => {
    assert.doesNotThrow(() => assertTransition(COURSE_TRANSITIONS, "draft", "draft", "Course"));
    assert.doesNotThrow(() => assertTransition(COURSE_TRANSITIONS, "in_review", "published", "Course"));
    assert.throws(
      () => assertTransition(COURSE_TRANSITIONS, "published", "draft", "Course"),
      (err: unknown) => (err as { code?: string }).code === "INVALID_TRANSITION",
    );
    assert.throws(() => assertTransition(COURSE_TRANSITIONS, "archived", "draft", "Course"));
  });
});
