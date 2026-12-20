import { test } from "node:test";
import assert from "node:assert/strict";
import { ExamService, gradeFor } from "../index.js";

let clock = "2026-01-14T10:00:00.000Z";
const svc = (opts = {}) => new ExamService({ now: () => clock, ...opts });

const mcq = (id, correct = "a", marks = 1) => ({ id, type: "mcq", prompt: `Q ${id}`, marks,
  options: [{ id: "a", text: "ক" }, { id: "b", text: "খ" }, { id: "c", text: "গ" }, { id: "d", text: "ঘ" }],
  correctOptionIds: [correct], explanation: "because" });
const cq = (id = "cq1") => ({ id, type: "cq", prompt: "সৃজনশীল", marks: 10, stimulus: "উদ্দীপক",
  parts: [{ id: "ka", label: "ক", maxMarks: 1 }, { id: "kha", label: "খ", maxMarks: 2 },
    { id: "ga", label: "গ", maxMarks: 3 }, { id: "gha", label: "ঘ", maxMarks: 4, rubric: "rubric" }] });

function makeExam(s, over = {}) {
  const exam = s.createExam({ tenantId: "tenant-a", id: "exam-1", title: "Physics",
    passMark: 5, negativeMarkPerWrong: 0.25,
    questions: [mcq("m1", "a"), mcq("m2", "b"), cq()], ...over });
  s.publishExam("tenant-a", "exam-1", { by: "teacher-1" });
  return exam; // total 12
}
function submit(s, studentId, answers, over = {}) {
  const a = s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId });
  return s.submitAttempt({ tenantId: "tenant-a", attemptId: a.id, answers, ...over });
}
const fullCq = { questionId: "cq1", partResponses: { ka: "x", kha: "x", ga: "x", gha: "x" } };

test("total marks derived; student view hides answer key, explanation, rubric", () => {
  const s = svc(); const exam = makeExam(s);
  assert.equal(exam.totalMarks, 12);
  const student = s.getExam("tenant-a", "exam-1");
  assert.equal(student.questions[0].correctOptionIds, undefined);
  assert.equal(student.questions[0].explanation, undefined);
  assert.equal(student.questions[2].parts[3].rubric, undefined);
  assert.deepEqual(s.getExam("tenant-a", "exam-1", { view: "author", actorId: "teacher-1", actorRole: "teacher" }).questions[0].correctOptionIds, ["a"]);
});

test("validation: unknown fields, bad keys, CQ part sum, passMark > total rejected", () => {
  const s = svc();
  assert.throws(() => s.createExam({ tenantId: "t", title: "x", questions: [mcq("m1")], bogus: 1 }), /unknown field/);
  assert.throws(() => s.createExam({ tenantId: "t", title: "x", questions: [mcq("m1", "z")] }), /not an option/);
  const badCq = cq(); badCq.parts[0].maxMarks = 2;
  assert.throws(() => s.createExam({ tenantId: "t", title: "x", questions: [badCq] }), /must equal/);
  assert.throws(() => s.createExam({ tenantId: "t", title: "x", passMark: 99, questions: [mcq("m1")] }), /exceeds totalMarks/);
  assert.throws(() => s.createExam({ tenantId: "t", title: "x", questions: [] }), /1–500/);
});

test("MCQ marking: correct full, wrong negative, blank zero, floor at 0 disclosed", () => {
  const s = svc(); makeExam(s);
  const { result } = submit(s, "st-1", [
    { questionId: "m1", selectedOptionIds: ["a"] },
    { questionId: "m2", selectedOptionIds: ["a"] }, // wrong (correct b)
    { questionId: "cq1", partResponses: {} }]);
  assert.equal(result.status, "complete"); // blank CQ needs no marker
  assert.equal(result.mcqScore, 0.75); assert.equal(result.cqScore, 0);
  assert.equal(result.total, 0.75); assert.equal(result.passed, false);
  const blank = submit(s, "st-2", []);
  assert.equal(blank.result.mcqScore, 0); assert.equal(blank.result.total, 0);
  const floored = submit(s, "st-3", [
    { questionId: "m1", selectedOptionIds: ["b"] },
    { questionId: "m2", selectedOptionIds: ["a"] }]).result;
  assert.equal(floored.total, 0); assert.equal(floored.rawTotalBeforeFloor, -0.5);
});

test("CQ is never auto-marked: pending result has null total/grade/passed", () => {
  const s = svc(); makeExam(s);
  const { attempt, result } = submit(s, "st-1", [
    { questionId: "m1", selectedOptionIds: ["a"] }, fullCq]);
  assert.equal(result.status, "pending_marking");
  assert.equal(result.total, null); assert.equal(result.percentage, null);
  assert.equal(result.grade, null); assert.equal(result.passed, null);
  assert.equal(result.cqScore, null); assert.equal(result.mcqScore, 1);
  assert.equal(result.pendingCqParts, 4);
  // Partial marking stays pending.
  const partial = s.markCq({ tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-1", partScores: { ka: 1, kha: 2 } });
  assert.equal(partial.result.status, "pending_marking");
  assert.equal(partial.result.pendingCqParts, 2);
  const done = s.markCq({ tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-1", partScores: { ga: 3, gha: 4 } });
  assert.equal(done.result.status, "complete");
  assert.equal(done.result.total, 11); assert.equal(done.result.percentage, 91.67);
  assert.equal(done.result.grade, "A+"); assert.equal(done.result.passed, true);
});

test("CQ marking integrity: over-max, blank-part score, self-mark, MCQ manual mark refused", () => {
  const s = svc(); makeExam(s);
  const { attempt } = submit(s, "st-1", [{ questionId: "cq1", partResponses: { ka: "x" } }]);
  const base = { tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1", markerId: "teacher-1" };
  assert.throws(() => s.markCq({ ...base, partScores: { ka: 2 } }), /≤ 1/);
  assert.throws(() => s.markCq({ ...base, partScores: { kha: 1 } }), /blank/);
  assert.throws(() => s.markCq({ ...base, markerId: "st-1", partScores: { ka: 1 } }), /own CQ/);
  assert.throws(() => s.markCq({ ...base, questionId: "m1", partScores: { ka: 1 } }), /auto-marked/);
  assert.throws(() => s.markCq({ ...base, partScores: { zz: 1 } }), /unknown part/);
  // Nothing half-applied by the failed calls.
  assert.equal(s.getResult("tenant-a", attempt.id).pendingCqParts, 1);
});

test("re-mark needs a reason, keeps audit history, result recomputes (no stale total)", () => {
  const s = svc(); makeExam(s);
  const { attempt } = submit(s, "st-1", [fullCq]);
  s.markCq({ tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-1", partScores: { ka: 1, kha: 2, ga: 3, gha: 4 } });
  assert.equal(s.getResult("tenant-a", attempt.id).total, 10);
  assert.throws(() => s.markCq({ tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-2", partScores: { gha: 2 } }), /requires a reason/);
  s.markCq({ tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-2", partScores: { gha: 2 }, reason: "moderation" });
  assert.equal(s.getResult("tenant-a", attempt.id).total, 8);
  const hist = s.getAttempt("tenant-a", attempt.id).markingHistory;
  assert.equal(hist.length, 5);
  assert.equal(hist[4].previousScore, 4); assert.equal(hist[4].reason, "moderation");
  assert.throws(() => s.markCq({ tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-2", partScores: { ka: 1 }, expectedVersion: 1 }), /version/);
});

test("attempt lifecycle: draft/closed/window, resume open, limit, late submission", () => {
  clock = "2026-01-14T10:00:00.000Z";
  const s = svc();
  s.createExam({ tenantId: "tenant-a", id: "exam-1", title: "T", questions: [mcq("m1")],
    startsAt: "2026-01-14T09:00:00.000Z", endsAt: "2026-01-14T11:00:00.000Z", graceMinutes: 5 });
  assert.throws(() => s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId: "st-1" }), /published/);
  s.publishExam("tenant-a", "exam-1", { by: "teacher-1" });
  const a1 = s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId: "st-1" });
  assert.equal(s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId: "st-1" }).id, a1.id);
  clock = "2026-01-14T11:06:00.000Z"; // past endsAt + grace
  assert.throws(() => s.submitAttempt({ tenantId: "tenant-a", attemptId: a1.id, answers: [] }), /LATE|past endsAt/);
  assert.equal(s.getAttempt("tenant-a", a1.id).status, "in_progress"); // not faked as submitted
  clock = "2026-01-14T10:30:00.000Z";
  s.submitAttempt({ tenantId: "tenant-a", attemptId: a1.id, answers: [] });
  assert.throws(() => s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId: "st-1" }), /attempts/);
  assert.throws(() => s.submitAttempt({ tenantId: "tenant-a", attemptId: a1.id, answers: [] }), /already submitted/);
  clock = "2026-01-14T10:00:00.000Z";
});

test("submit idempotency: same key+answers duplicate, different answers conflict", () => {
  const s = svc(); makeExam(s);
  const a = s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId: "st-1" });
  const answers = [{ questionId: "m1", selectedOptionIds: ["a"] }];
  const first = s.submitAttempt({ tenantId: "tenant-a", attemptId: a.id, answers, idempotencyKey: "k-1" });
  const retry = s.submitAttempt({ tenantId: "tenant-a", attemptId: a.id, answers, idempotencyKey: "k-1" });
  assert.equal(first.status, "submitted"); assert.equal(retry.status, "duplicate");
  assert.throws(() => s.submitAttempt({ tenantId: "tenant-a", attemptId: a.id,
    answers: [], idempotencyKey: "k-1" }), /different answers/);
});

test("answer validation: unknown question/option, duplicates, wrong shape per type", () => {
  const s = svc(); makeExam(s);
  const a = s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId: "st-1" });
  const sub = (answers) => () => s.submitAttempt({ tenantId: "tenant-a", attemptId: a.id, answers });
  assert.throws(sub([{ questionId: "zz" }]), /unknown question/);
  assert.throws(sub([{ questionId: "m1", selectedOptionIds: ["z"] }]), /unknown option/);
  assert.throws(sub([{ questionId: "m1", selectedOptionIds: ["a", "a"] }]), /duplicate/);
  assert.throws(sub([{ questionId: "m1" }, { questionId: "m1" }]), /duplicate answer/);
  assert.throws(sub([{ questionId: "cq1", selectedOptionIds: ["a"] }]), /not allowed/);
  assert.equal(s.getAttempt("tenant-a", a.id).status, "in_progress");
});

test("results publishing: student refused before, pending stays honest after, counts disclosed", () => {
  const s = svc(); makeExam(s);
  const { attempt } = submit(s, "st-1", [fullCq]);
  assert.throws(() => s.getStudentResult("tenant-a", attempt.id, { studentId: "st-1" }), /not been published/);
  const pub = s.publishResults("tenant-a", "exam-1", { by: "teacher-1" });
  assert.deepEqual([pub.attempts, pub.complete, pub.pendingMarking], [1, 0, 1]);
  const r = s.getStudentResult("tenant-a", attempt.id, { studentId: "st-1" });
  assert.equal(r.status, "pending_marking"); assert.equal(r.total, null);
  assert.throws(() => s.getStudentResult("tenant-a", attempt.id, { studentId: "st-2" }), /not found/);
});

test("merit list ranks complete only with ties; stats honest on empty/pending", () => {
  const s = svc(); makeExam(s);
  assert.deepEqual(s.stats("tenant-a", "exam-1").passRate, null);
  assert.equal(s.stats("tenant-a", "exam-1").mean, null);
  const perfect = [{ questionId: "m1", selectedOptionIds: ["a"] },
    { questionId: "m2", selectedOptionIds: ["b"] }, { questionId: "cq1", partResponses: {} }];
  submit(s, "st-1", perfect); submit(s, "st-2", perfect); // tie at 2
  submit(s, "st-3", [{ questionId: "m1", selectedOptionIds: ["a"] },
    { questionId: "cq1", partResponses: {} }]); // 1
  submit(s, "st-4", [fullCq]); // pending, unranked
  const list = s.listResults("tenant-a", "exam-1");
  assert.deepEqual(list.ranked.map((r) => [r.studentId, r.rank]),
    [["st-1", 1], ["st-2", 1], ["st-3", 3]]);
  assert.equal(list.unranked.length, 1); assert.equal(list.unranked[0].rank, null);
  const stats = s.stats("tenant-a", "exam-1");
  assert.deepEqual([stats.attempts, stats.complete, stats.pendingMarking], [4, 3, 1]);
  assert.equal(stats.highest, 2); assert.equal(stats.median, 2);
});

test("tenant isolation: same exam id in another tenant is a different exam", () => {
  const s = svc(); makeExam(s);
  const { attempt } = submit(s, "st-1", []);
  assert.throws(() => s.getExam("tenant-b", "exam-1"), /not found/);
  assert.throws(() => s.getResult("tenant-b", attempt.id), /not found/);
  s.createExam({ tenantId: "tenant-b", id: "exam-1", title: "Other", questions: [mcq("m1")] });
  assert.equal(s.getExam("tenant-b", "exam-1", { view: "author", actorId: "teacher-9", actorRole: "author" }).title, "Other");
  assert.equal(s.listResults("tenant-b", "exam-1").counts.attempts, 0);
});

test("kill-switch: gated writes throw, published reads survive sub-flags, module gates all", () => {
  const s = svc(); makeExam(s);
  const { attempt } = submit(s, "st-1", [fullCq]);
  s.publishResults("tenant-a", "exam-1", { by: "teacher-1" });
  assert.throws(() => s.setKillSwitch("cqMarking", false, { by: "ops" }), /reason/);
  assert.throws(() => s.setKillSwitch("nope", false, { by: "ops", reason: "x" }), /unknown/);
  s.setKillSwitch("cqMarking", false, { by: "ops", reason: "marker dispute" });
  assert.throws(() => s.markCq({ tenantId: "tenant-a", attemptId: attempt.id, questionId: "cq1",
    markerId: "teacher-1", partScores: { ka: 1 } }), /disabled \(cqMarking\)/);
  // Already-published student result still readable, still honestly pending.
  assert.equal(s.getStudentResult("tenant-a", attempt.id).status, "pending_marking");
  s.setKillSwitch("creation", false, { by: "ops", reason: "incident" });
  assert.throws(() => s.createExam({ tenantId: "tenant-a", title: "x", questions: [mcq("m9")] }), /disabled \(creation\)/);
  s.setKillSwitch("resultPublishing", false, { by: "ops", reason: "incident" });
  assert.throws(() => s.publishResults("tenant-a", "exam-1", { by: "teacher-1" }), /disabled \(resultPublishing\)/);
  s.setKillSwitch("attempts", false, { by: "ops", reason: "incident" });
  assert.throws(() => s.startAttempt({ tenantId: "tenant-a", examId: "exam-1", studentId: "st-9" }), /disabled/);
  s.setKillSwitch("module", false, { by: "ops", reason: "incident" });
  assert.throws(() => s.getResult("tenant-a", attempt.id), /disabled \(module\)/);
  assert.equal(s.killSwitchSnapshot().history.length, 5);
  s.setKillSwitch("module", true, { by: "ops" }); // recovery always possible
  assert.equal(s.getResult("tenant-a", attempt.id).status, "pending_marking");
});

test("grade bands + multi-correct MCQ exact-set rule", () => {
  assert.equal(gradeFor(80), "A+"); assert.equal(gradeFor(79.99), "A");
  assert.equal(gradeFor(33), "D"); assert.equal(gradeFor(32.9), "F");
  assert.equal(gradeFor(null), null);
  const s = svc();
  s.createExam({ tenantId: "tenant-a", id: "exam-1", title: "T", questions: [
    { ...mcq("m1"), correctOptionIds: ["a", "c"], marks: 2 }] });
  s.publishExam("tenant-a", "exam-1", { by: "teacher-1" });
  assert.equal(submit(s, "st-1", [{ questionId: "m1", selectedOptionIds: ["c", "a"] }]).result.total, 2);
  assert.equal(submit(s, "st-2", [{ questionId: "m1", selectedOptionIds: ["a"] }]).result.total, 0);
});

test("author view needs a staff actor, not just the view flag (SEC-16)", () => {
  const s = svc(); makeExam(s);
  // Flag alone, student role, and missing actor all refused; key never leaks.
  assert.throws(() => s.getExam("tenant-a", "exam-1", { view: "author" }), /actor/);
  assert.throws(() => s.getExam("tenant-a", "exam-1",
    { view: "author", actorId: "st-1", actorRole: "student" }), /staff role/);
  assert.throws(() => s.listExams("tenant-a", { view: "author" }), /actor/);
  assert.throws(() => s.listExams("tenant-a",
    { view: "author", actorId: "st-1", actorRole: "member" }), /staff role/);
  const author = s.getExam("tenant-a", "exam-1",
    { view: "author", actorId: "teacher-1", actorRole: "teacher" });
  assert.deepEqual(author.questions[0].correctOptionIds, ["a"]);
  assert.equal(s.listExams("tenant-a",
    { view: "author", actorId: "m-1", actorRole: "marker" })[0]
    .questions[2].parts[3].rubric, "rubric");
  // Student view unchanged and still key-free without any actor.
  assert.equal(s.getExam("tenant-a", "exam-1").questions[0].correctOptionIds, undefined);
});
