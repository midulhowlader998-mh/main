import { round2 } from "./validation.js";
import { markAttempt } from "./marking.js";

/** Default Bangladesh grade bands by percentage (configurable per service). */
export const DEFAULT_GRADE_BANDS = Object.freeze([
  { minPercentage: 80, grade: "A+" }, { minPercentage: 70, grade: "A" },
  { minPercentage: 60, grade: "A-" }, { minPercentage: 50, grade: "B" },
  { minPercentage: 40, grade: "C" }, { minPercentage: 33, grade: "D" },
  { minPercentage: 0, grade: "F" },
]);

export function gradeFor(percentage, bands = DEFAULT_GRADE_BANDS) {
  if (percentage === null) return null;
  const sorted = [...bands].sort((a, b) => b.minPercentage - a.minPercentage);
  return sorted.find((b) => percentage >= b.minPercentage)?.grade ?? null;
}

/**
 * Compute a result from stored answers + CQ marks. Nothing is cached, so a
 * re-mark can never leave a stale total behind. Incomplete marking yields
 * status "pending_marking" and null total/percentage/grade/passed — never
 * a partial sum dressed up as final. MCQ/CQ subtotals are still reported
 * separately (cqScore null while any CQ part is pending).
 */
export function computeResult(exam, attempt, { gradeBands = DEFAULT_GRADE_BANDS } = {}) {
  const base = { tenantId: exam.tenantId, examId: exam.id, attemptId: attempt.id,
    studentId: attempt.studentId, attemptNo: attempt.attemptNo,
    totalMarks: exam.totalMarks, passMark: exam.passMark,
    resultsPublished: exam.resultsPublished };
  if (attempt.status !== "submitted")
    return { ...base, status: "in_progress", breakdown: null, mcqScore: null,
      cqScore: null, total: null, percentage: null, grade: null, passed: null,
      pendingCqParts: null };
  const breakdown = markAttempt(exam, attempt);
  const mcq = breakdown.filter((b) => b.type === "mcq");
  const cq = breakdown.filter((b) => b.type === "cq");
  const mcqScore = round2(mcq.reduce((a, b) => a + b.score, 0));
  const pendingCqParts = cq.reduce((a, b) => a + b.parts.filter((p) => p.status === "pending").length, 0);
  const cqScore = pendingCqParts > 0 ? null : round2(cq.reduce((a, b) => a + b.score, 0));
  if (pendingCqParts > 0)
    return { ...base, status: "pending_marking", breakdown, mcqScore, cqScore,
      total: null, percentage: null, grade: null, passed: null, pendingCqParts };
  // Negative marking can push a total below zero; floor at 0, and say so.
  const rawTotal = round2(mcqScore + cqScore);
  const total = Math.max(0, rawTotal);
  const percentage = round2((total / exam.totalMarks) * 100);
  return { ...base, status: "complete", breakdown, mcqScore, cqScore, total,
    ...(rawTotal < 0 ? { rawTotalBeforeFloor: rawTotal } : {}),
    percentage, grade: gradeFor(percentage, gradeBands),
    passed: total >= exam.passMark, pendingCqParts: 0 };
}

/**
 * Merit list over COMPLETE results only, competition ranking (1,2,2,4).
 * Pending/in-progress attempts are listed separately, unranked — ranking a
 * student whose CQ is unmarked would be a fabricated position.
 */
export function rankResults(results) {
  const complete = results.filter((r) => r.status === "complete")
    .sort((a, b) => b.total - a.total || a.attemptId.localeCompare(b.attemptId));
  const ranked = complete.map((r, i) => ({
    ...r, rank: i > 0 && complete[i - 1].total === r.total ? null : i + 1,
  }));
  for (let i = 1; i < ranked.length; i++)
    if (ranked[i].rank === null) ranked[i].rank = ranked[i - 1].rank;
  const unranked = results.filter((r) => r.status !== "complete")
    .map((r) => ({ ...r, rank: null }));
  return { ranked, unranked };
}

/** Stats over complete results only; rates/means are null on a zero denominator. */
export function examStats(exam, results) {
  const complete = results.filter((r) => r.status === "complete");
  const totals = complete.map((r) => r.total).sort((a, b) => a - b);
  const passed = complete.filter((r) => r.passed).length;
  const median = totals.length === 0 ? null
    : totals.length % 2 ? totals[(totals.length - 1) / 2]
    : round2((totals[totals.length / 2 - 1] + totals[totals.length / 2]) / 2);
  return { tenantId: exam.tenantId, examId: exam.id, totalMarks: exam.totalMarks,
    attempts: results.length,
    inProgress: results.filter((r) => r.status === "in_progress").length,
    pendingMarking: results.filter((r) => r.status === "pending_marking").length,
    complete: complete.length, passed, failed: complete.length - passed,
    passRate: complete.length === 0 ? null : round2((passed / complete.length) * 100),
    mean: complete.length === 0 ? null : round2(totals.reduce((a, b) => a + b, 0) / complete.length),
    median, highest: totals.length ? totals[totals.length - 1] : null,
    lowest: totals.length ? totals[0] : null };
}
