# Question bank (steps 271-275)

Subject/chapter questions with type (MCQ, true/false, short answer,
creative) and difficulty, secret answer keys and explanations,
review before publishable, source/licence provenance, duplicate
detection, exam selection, and append-only version/audit history.
School, college, madrasa, university, polytechnic and coaching share
one shape; institution applicability is data, not a hard-coded form.
Separate from the online MCQ/CQ attempt module and the institution
exam module beside it.

Run: `node --test tests/*.test.js` (16 tests)

## Hard rules

- **The answer key never reaches students.** `isCorrect`, model
  answer, explanation and licence permission refs are absent from
  student/guardian/staff/ops views, screens, audit detail and
  errors; search never matches answer text (no oracle leak).
- **draft → reviewed → publishable**, each step by someone other
  than the author. Review confirms child-appropriate language and
  requires an explanation; publish (manager only) requires source,
  a cleared licence and the image present when one is required.
- **Copyright without proven permission cannot publish**: licence
  `unknown`/`restricted` blocks, `licensed` needs a permission ref.
- **Exactly one correct option** for MCQ/true-false
  (`NO_CORRECT_ANSWER` / `MULTIPLE_CORRECT_ANSWERS`); duplicate
  stems in a subject and duplicate options are rejected.
- **A used question is never edited or deleted** — correction is a
  revised copy that supersedes it, or retirement with a reason, so
  exam history never breaks. There is no hard-delete path.
- Another teacher's draft is private (review queue excepted);
  students see publishable questions only; the exam-selection list
  is teacher/manager only (it is exam-paper material).
- Batches are atomic, mutations snapshot-rollback on any failure
  (including audit-sink failure), idempotency keys and optimistic
  `expectedVersion` guard double submission / double editing.

## Surface

Pure route handler under `/api/question-bank` (see `routes.js`);
actor/tenant come from the host session argument only. Shared
wiring/OpenAPI are the Coordinator's — nothing here is claimed live
until wired. In-memory reference store; `migrations/` mirrors it in
PostgreSQL (composite tenant FKs, forced RLS, one-correct partial
unique index) and has not been run against a live database in this
workspace.
