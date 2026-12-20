/**
 * Pure learning-science helpers: SM-2 spaced repetition, streaks, ranking.
 * Kept side-effect free so they can be unit-tested exhaustively and reused
 * by the language-learning surfaces later.
 */

import { addDays, diffDays } from "./validation.ts";

export interface SrsState {
  repetitions: number;
  easeFactor: number;
  intervalDays: number;
  dueDate: string;
}

export const SRS_INITIAL: Omit<SrsState, "dueDate"> = {
  repetitions: 0,
  easeFactor: 2.5,
  intervalDays: 0,
};

/**
 * SM-2 (Wozniak). Grade 0–5; below 3 the card is relearned tomorrow and the
 * repetition count resets. Ease factor is floored at 1.3 so intervals never
 * collapse. Dates are learner-local YYYY-MM-DD strings.
 */
export function gradeSrsCard(state: SrsState, grade: number, today: string): SrsState {
  if (!Number.isInteger(grade) || grade < 0 || grade > 5) {
    throw new RangeError("grade must be an integer between 0 and 5");
  }
  let { repetitions, easeFactor, intervalDays } = state;
  if (grade < 3) {
    repetitions = 0;
    intervalDays = 1;
  } else {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 6;
    else intervalDays = Math.max(1, Math.round(intervalDays * easeFactor));
    repetitions += 1;
  }
  easeFactor = easeFactor + (0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02));
  if (easeFactor < 1.3) easeFactor = 1.3;
  // Round to 2 decimals so stored values stay stable/comparable.
  easeFactor = Math.round(easeFactor * 100) / 100;
  return { repetitions, easeFactor, intervalDays, dueDate: addDays(today, intervalDays) };
}

/**
 * Streak after activity on `today`. Same day: unchanged. Yesterday: +1.
 * Older (or first activity): restart at 1. A future date is a caller bug and
 * is rejected by the service before this is called.
 */
export function nextStreak(lastActivityDate: string | null, streakDays: number, today: string): number {
  if (lastActivityDate === null) return 1;
  const gap = diffDays(lastActivityDate, today);
  if (gap === 0) return Math.max(1, streakDays);
  if (gap === 1) return streakDays + 1;
  return 1;
}

export interface RankedLearner {
  learnerId: string;
  xp: number;
  streakDays: number;
  rank: number;
}

/**
 * Competition ranking ("1224"): equal XP shares a rank. Input order is the
 * tiebreak for display only (callers pass earliest-activity first).
 * Only learnerId is exposed — display names/photos are the parent app's
 * decision, which keeps child-safety control outside this module.
 */
export function rankLearners(
  rows: Array<{ learnerId: string; xp: number; streakDays: number }>,
): RankedLearner[] {
  const sorted = [...rows].sort((a, b) => b.xp - a.xp);
  const out: RankedLearner[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const rank = i > 0 && sorted[i].xp === sorted[i - 1].xp ? out[i - 1].rank : i + 1;
    out.push({ learnerId: sorted[i].learnerId, xp: sorted[i].xp, streakDays: sorted[i].streakDays, rank });
  }
  return out;
}
