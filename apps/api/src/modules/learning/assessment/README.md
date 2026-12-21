# Course assessment (steps 306–310)

Course-based quiz/exam/written assessment: questions (MCQ, true/false,
written with rubric), timed attempts with autosave, server-side
scoring, pass rule, retake policy (best/latest), manual result
release, question void with recalculation, and guardian view of
released results. Fills the gaps beside it: the learning core's plain
MCQ quiz has no timed attempt, autosave, written marking, result
hold, void/recalc or retake policy; the exam module is
institution-bound, not course-bound; the question bank holds no
attempts or scores.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js` (18 tests)

```js
import { AssessmentService } from "./index.js";
const svc = new AssessmentService({ courseAccess }); // host wires enrollment
const asm = svc.createAssessment(teacher, { courseId: "course-1",
  titleBn: "…", titleEn: "Mid assessment", passPercent: 50,
  maxAttempts: 2, timeLimitSec: 600 });
svc.addQuestion(teacher, asm.id, { type: "mcq", promptBn: "…", promptEn: "…",
  marks: 2, negativeMarks: 0.5,
  options: [{ id: "a", textBn: "ক", textEn: "A" }, { id: "b", textBn: "খ", textEn: "B" }],
  correctOptionIds: ["b"] });
svc.publishAssessment(teacher, asm.id);
const attempt = await svc.startAttempt(learner, asm.id); // no answer key inside
svc.saveAnswers(learner, attempt.attemptId, { answers: [/* … */] });
const result = svc.submitAttempt(learner, attempt.attemptId, { answers: [/* … */] });
```

## Honest by construction

- **The answer key never reaches learners.** Correct options, model
  answer, rubric and explanations are absent from learner, guardian,
  other-teacher and ops views, screens, audit detail and errors;
  `showAnswers` can reveal MCQ keys only after submit/release.
- **Scores are computed on the server** from stored answers + marks +
  void state on every read; body `score/passed/percent/role/tenantId`
  are dropped by route whitelists. Every total carries a per-question
  breakdown; negative marking floors at 0 with the raw total disclosed.
- **Attempt and time limits run on the server clock.** An open attempt
  resumes instead of duplicating; past deadline+grace it settles as
  `expired` on autosaved answers — never faked as submitted. Answers
  freeze at submit; same idempotency key replays, different data
  conflicts; an empty paper is a real zero.
- **Written answers are never auto-marked.** While marking is pending
  the total/percent/passed are `null`. Blank written earns 0 only;
  nobody marks their own script; re-marking needs a reason and keeps
  append-only history.
- **Unreleased results stay hidden** (`resultRelease: "manual"`),
  including in the submit response; guardians see only linked
  learners' released results. Published questions are frozen — a
  wrong question is voided with a reason and every result recalculates.
- **Enrollment is verified through the host `courseAccess` port**;
  without it attempts do not start (`ACCESS_UNAVAILABLE`) instead of
  faking access. Mutations snapshot-rollback (audit failure included),
  `expectedVersion` guards double editing, tenant isolation everywhere.

Pure route handler under `/api/learning` (see `routes.js`); actor and
tenant come from the host session argument only. Shared
wiring/OpenAPI are the Coordinator's — nothing here is claimed live
until wired. `migrations/` mirrors the store in PostgreSQL (composite
tenant FKs, forced RLS, down file) and has not been run against a
live database in this workspace.
