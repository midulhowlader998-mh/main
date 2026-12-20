import { fail } from "./errors.js";
import { addDays, diffDays } from "./validation.js";

/**
 * Pure spaced-repetition helpers (SM-2, Wozniak) — side-effect free so
 * they can be unit-tested exhaustively. Dates are learner-local
 * YYYY-MM-DD strings; the service validates them before calling.
 *
 * Grades: 0-5, or the four-button labels again/hard/good/easy
 * (mapped to 1/3/4/5). Below 3 the card lapses: repetitions reset and
 * it is due again the same day for relearning within the session.
 * Ease factor is floored at 1.3 so intervals never collapse.
 */
export const GRADE_LABELS = Object.freeze({ again: 1, hard: 3, good: 4, easy: 5 });
export const MATURE_INTERVAL_DAYS = 21;
export const LEECH_LAPSE_THRESHOLD = 8;

export function normalizeGrade(grade) {
  if (typeof grade === "string" && grade in GRADE_LABELS) return GRADE_LABELS[grade];
  if (Number.isInteger(grade) && grade >= 0 && grade <= 5) return grade;
  fail("VALIDATION", "grade must be 0-5 or again/hard/good/easy", { field: "grade", statusCode: 400 });
}

export function initialSrs(today) {
  return {
    repetitions: 0, easeFactor: 2.5, intervalDays: 0,
    dueDate: today, lapses: 0, reviews: 0, lastGrade: null, lastReviewedDate: null,
  };
}

/** Next SRS state after grading `state` with `grade` on `today`. */
export function gradeCard(state, gradeInput, today) {
  const grade = normalizeGrade(gradeInput);
  let { repetitions, easeFactor, intervalDays, lapses } = state;
  if (grade < 3) {
    repetitions = 0;
    intervalDays = 0; // relearn today, not tomorrow
    lapses += 1;
  } else {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 6;
    else intervalDays = Math.max(1, Math.round(intervalDays * easeFactor));
    repetitions += 1;
  }
  easeFactor += 0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02);
  easeFactor = Math.round(Math.max(1.3, easeFactor) * 100) / 100;
  return {
    repetitions, easeFactor, intervalDays, lapses,
    dueDate: addDays(today, intervalDays),
    reviews: (state.reviews ?? 0) + 1,
    lastGrade: grade,
    lastReviewedDate: today,
  };
}

export const isMature = (state) => state.intervalDays >= MATURE_INTERVAL_DAYS;
export const isLeech = (state) => state.lapses >= LEECH_LAPSE_THRESHOLD;
export const isDue = (state, today) => diffDays(state.dueDate, today) >= 0;

/**
 * Streak after activity on `today`. Same day: unchanged. Yesterday: +1.
 * Older (or first activity): restart at 1.
 */
export function nextStreak(lastActivityDate, streakDays, today) {
  if (lastActivityDate === null) return 1;
  const gap = diffDays(lastActivityDate, today);
  if (gap === 0) return Math.max(1, streakDays);
  if (gap === 1) return streakDays + 1;
  return 1;
}

/** XP for a review grade. Only the first review of a card per day pays. */
export function reviewXp(gradeInput) {
  const grade = normalizeGrade(gradeInput);
  if (grade < 3) return 2; // effort, not mastery
  if (grade === 3) return 6;
  if (grade === 4) return 10;
  return 12;
}

/** XP level from lifetime XP: level n starts at 100*(n-1)^2 XP. */
export function xpLevel(totalXp) {
  const level = Math.floor(Math.sqrt(Math.max(0, totalXp) / 100)) + 1;
  const floor = 100 * (level - 1) ** 2;
  const next = 100 * level ** 2;
  return { level, xpIntoLevel: totalXp - floor, xpForNextLevel: next - floor };
}
