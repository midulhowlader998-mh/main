# Institution exam (steps 261-265)

Institution-run exams: creation, subject + full-marks distribution,
question-paper link (opaque ref, managers only), candidate list,
evaluator-only mark entry with append-only history, and the
draft → running → marking → completed flow. School, college, madrasa,
university, polytechnic and coaching share one shape; the institution
type is data, not a hard-coded structure. This is separate from the
online MCQ/CQ attempt module beside it (`../`), and from results
(steps 266-270), which consume completed marks.

Run: `node --test tests/*.test.js` (16 tests)

## Hard rules

- **Only the assigned evaluator teacher enters marks** for a subject.
  Managers (owner/admin) run the structure but cannot invent a score;
  changing who marks means reassigning the evaluator (audited).
- **A mark never exceeds the full marks** (server-side, `MARK_ABOVE_FULL`);
  absent is `absent: true` with `score: null`, never a fake 0.
- **Changing a mark requires a reason** and appends to mark history
  (previous value kept). Same-value resubmission is a counted duplicate.
- **Completion requires every candidate × subject** to have a mark or
  an absence (`INCOMPLETE_MARKS` with the missing count). Completed
  exams are immutable.
- **Question-paper ref is managers-only** — never in teacher, student,
  guardian, staff or ops views, screens, audit detail or errors.
- **Students/guardians see only their own** candidacy, and marks only
  after completion (`marksVisible: false` before, honestly).
- Full marks/names freeze once the exam leaves draft, so entered marks
  can never sit above a shrunk full mark. Candidates may join in draft
  or running, never once marking begins.
- Batches are atomic, mutations snapshot-rollback on any failure
  (including audit-sink failure), idempotency keys and optimistic
  `expectedVersion` guard double submission / double editing.

## Surface

Pure route handler under `/api/institution-exams` (see `routes.js`);
actor/tenant come from the host session argument only. Shared
wiring/OpenAPI are the Coordinator's — nothing here is claimed live
until wired. In-memory reference store; `migrations/` mirrors it in
PostgreSQL (composite tenant FKs, forced RLS) and has not been run
against a live database in this workspace.
