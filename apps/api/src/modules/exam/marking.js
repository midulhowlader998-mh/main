import { round2 } from "./validation.js";

/**
 * Marking rules — deterministic and honest:
 * - MCQ: exact set match with correctOptionIds earns full marks; a wrong
 *   (non-empty) selection earns -negativeMarkPerWrong; blank earns 0 and
 *   is never penalised. No partial credit is invented.
 * - CQ: NEVER auto-marked. An answered part has score `null` until a human
 *   marker scores it; a blank part (no response / whitespace only) is 0 —
 *   there is nothing to mark. Any answered-but-unmarked part makes the
 *   whole result `pending_marking` with total/percentage/grade `null`:
 *   a partial sum must never pose as a final result.
 */
export function markMcq(question, answer, negativeMarkPerWrong) {
  const selected = answer?.selectedOptionIds ?? [];
  if (selected.length === 0)
    return { questionId: question.id, type: "mcq", status: "blank", score: 0, maxMarks: question.marks, selectedOptionIds: [] };
  const correct = new Set(question.correctOptionIds);
  const isCorrect = selected.length === correct.size && selected.every((s) => correct.has(s));
  return { questionId: question.id, type: "mcq", status: isCorrect ? "correct" : "wrong",
    score: isCorrect ? question.marks : round2(-negativeMarkPerWrong),
    maxMarks: question.marks, selectedOptionIds: [...selected] };
}

/** cqMarks: { [partId]: { score, markerId, comment, at } } for this question. */
export function markCq(question, answer, cqMarks = {}) {
  const parts = question.parts.map((p) => {
    const response = answer?.partResponses?.[p.id] ?? "";
    const blank = response.trim().length === 0;
    const mark = cqMarks[p.id] ?? null;
    if (blank) return { partId: p.id, label: p.label, maxMarks: p.maxMarks,
      status: "blank", score: 0, markerId: null };
    if (!mark) return { partId: p.id, label: p.label, maxMarks: p.maxMarks,
      status: "pending", score: null, markerId: null };
    return { partId: p.id, label: p.label, maxMarks: p.maxMarks,
      status: "marked", score: mark.score, markerId: mark.markerId };
  });
  const pending = parts.some((p) => p.status === "pending");
  return { questionId: question.id, type: "cq",
    status: pending ? "pending" : "marked",
    score: pending ? null : round2(parts.reduce((a, p) => a + p.score, 0)),
    maxMarks: question.marks, parts };
}

/** Per-question breakdown for a submitted attempt. */
export function markAttempt(exam, attempt) {
  return exam.questions.map((q) => q.type === "mcq"
    ? markMcq(q, attempt.answers[q.id], exam.negativeMarkPerWrong)
    : markCq(q, attempt.answers[q.id], attempt.cqMarks[q.id] ?? {}));
}
