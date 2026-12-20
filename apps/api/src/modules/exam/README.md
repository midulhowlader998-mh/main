# Exam module (MCQ + CQ marking, results)

Exams with MCQ (auto-marked) and CQ / সৃজনশীল (manually marked per part
ক/খ/গ/ঘ), attempts with exam windows, honest results, merit list, stats,
tenant isolation and a kill-switch. Plain JS ESM, no dependencies,
in-memory reference store.

Run: `node --test tests/*.test.js` (14 tests)

## Honest marking rule (the hard rule)

- **MCQ** is deterministic: exact set match with `correctOptionIds` earns
  full marks, a wrong non-empty selection earns `-negativeMarkPerWrong`
  (default 0), blank earns 0 and is never penalised. No partial credit is
  invented. A total pushed below zero by negative marking is floored at 0
  and the unfloored value is disclosed as `rawTotalBeforeFloor`.
- **CQ is never auto-marked** — there is no AI/heuristic CQ score in this
  module. An answered part has score `null` until a human marker scores
  it; a blank part is 0 (nothing to mark, and a non-zero score for a blank
  part is refused). While any answered CQ part is unmarked the result is
  `status: "pending_marking"` with `total` / `percentage` / `grade` /
  `passed` all **`null`** — a partial sum never poses as a final result.
  `mcqScore` and `pendingCqParts` are still reported separately.
- Results are **computed from stored answers + marks on every read**,
  never cached, so a re-mark cannot leave a stale total. Re-marking a
  part with a different score requires a `reason`; every mark/re-mark is
  kept in `markingHistory` (marker, previous score, comment, reason).
  A student cannot mark their own CQ; MCQ cannot be manually marked.
- Merit list ranks **complete results only** (competition ranking 1,2,2,4);
  pending/in-progress attempts are listed separately, unranked. Stats are
  over complete results only; `passRate`/`mean`/`median` are `null` when
  there are no complete results (never 0% or 100% by default).

## Exams

```js
svc.createExam({
  tenantId: "tenant-a",            // required on every call, every method
  id: "exam-1",                    // optional; generated if omitted
  title: "Physics", subject: "…",  // subject optional
  startsAt: "…", endsAt: "…",      // optional window (ISO); endsAt > startsAt
  passMark: 5,                     // default 33% of total; must be ≤ total
  negativeMarkPerWrong: 0.25,      // default 0
  graceMinutes: 5,                 // submit deadline = endsAt + grace (default 0)
  maxAttempts: 1,                  // default 1 (1–20)
  questions: [
    { id: "m1", type: "mcq", prompt: "…", marks: 1,
      options: [{ id: "a", text: "ক" }, { id: "b", text: "খ" }],
      correctOptionIds: ["a"], explanation: "…" },     // explanation optional
    { id: "cq1", type: "cq", prompt: "…", marks: 10, stimulus: "উদ্দীপক…",
      parts: [{ id: "ka", label: "ক", maxMarks: 1, rubric: "…" },
              { id: "kha", label: "খ", maxMarks: 2 },
              { id: "ga", label: "গ", maxMarks: 3 },
              { id: "gha", label: "ঘ", maxMarks: 4 }] }, // parts must sum to marks
  ],
})
```

`totalMarks` is derived from the questions, never trusted from the caller.
Unknown fields are rejected everywhere. Lifecycle: `draft` →
`publishExam(tenantId, id, { by })` → `closeExam(…, { by })`.
`getExam(tenantId, id)` defaults to the **student view**: MCQ answer keys,
explanations and CQ rubrics are stripped. `{ view: "author" }` (also on
`listExams`) is refused unless the caller passes `actorId` plus a staff
`actorRole` (`author|teacher|marker|admin|ops`, exported as
`AUTHOR_VIEW_ROLES`); the host must derive both from the session/RBAC,
never from request input.

## Attempts & marking

- `startAttempt({ tenantId, examId, studentId })` — published exam, inside
  the window, attempt limit enforced; an existing open attempt is resumed,
  never duplicated.
- `submitAttempt({ tenantId, attemptId, answers, idempotencyKey })` —
  answers validated against the exam (unknown question/option/part,
  duplicates and wrong-shape answers rejected, nothing half-saved).
  Late submission (past `endsAt + graceMinutes`) is refused and the
  attempt stays `in_progress` — it is not faked as submitted. Same
  idempotency key + same answers = `duplicate`; different answers =
  conflict; submitted answers cannot be changed.
- `markCq({ tenantId, attemptId, questionId, markerId, partScores,
  comment?, reason?, expectedVersion? })` — score any subset of parts,
  each `0 … part.maxMarks`; all-or-nothing validation; optimistic
  `expectedVersion` supported.
- `getResult(tenantId, attemptId)` — staff result, honestly pending while
  CQ is unmarked. Grade bands default to BD percentages (80 A+, 70 A,
  60 A-, 50 B, 40 C, 33 D, else F; configurable via constructor
  `gradeBands`); `passed` is `total >= passMark`, independent of grade.
- `publishResults(tenantId, examId, { by })` — releases student results
  and returns honest counts (`attempts/complete/pendingMarking/inProgress`);
  publishing with pending CQ is allowed but never hidden.
  `getStudentResult(tenantId, attemptId, { studentId })` refuses with
  `RESULTS_NOT_PUBLISHED` before that, and a pending result stays pending
  after it.
- `listResults(tenantId, examId)` → `{ ranked, unranked, counts }`;
  `stats(tenantId, examId)` → counts, pass rate, mean/median/highest/lowest.

## Tenant isolation

Every method requires `tenantId`; the store keeps per-tenant buckets with
**no cross-tenant read path** — the same exam/attempt id in two tenants
is two unrelated records. The migration mirrors this with PostgreSQL
row-level security (`app.tenant_id` setting; unset = no rows, fail closed).

## Kill-switch

Flags `module`, `creation`, `attempts`, `cqMarking`, `resultPublishing`
(disabling requires actor + reason, audit history kept). Gated calls throw
`MODULE_DISABLED` — nothing silently succeeds or fakes a result. Reads of
already-published results and staff result computation are not gated by
the sub-flags; `module` gates everything except reading/changing the
switch itself, so an operator can always recover.

## Limits & honest gaps

- Storage is an in-memory reference implementation (per-tenant caps refuse
  loudly instead of dropping records).
  `migrations/0001_exam.sql` (+ `.down.sql`) is the matching PostgreSQL
  schema with CHECKs and RLS — it has **not** been applied to a live
  database here. Note the schema deliberately has **no stored result
  total column**; totals are computed from answers + marks.
  `postgres-store.js` (`PostgresExamStore`, Wave 15, migration 0003 for
  question position) persists exams/attempts with conditional submit
  and version-checked CQ marking, and per-tenant `hydrate(tenantId)`
  rebuilds an `ExamStore`; tested over a recording fake pool
  (`tests/postgres-store.test.js`, 7 tests), NOT a live PostgreSQL.
- HTTP is wired (Wave 12, `routes.js` + `server/education-wiring.js`,
  13 routes under `/api/v1/exams`): `tenant.exam.read` student view
  (drafts hidden), `tenant.exam.attempt` own attempts,
  `tenant.exam.manage` author/mark/results (delegatable teacher
  role). The host must still persist kill-switch state/history and
  set `app.tenant_id` per transaction.
- No proctoring/anti-cheating, no question bank/randomisation, no
  auto-submit of expired attempts (a parent-app job must decide that
  policy), no file/image answers (CQ responses are text ≤50,000 chars),
  and no AI CQ marking — CQ marks come from a human marker or not at all.
- Ranking is per attempt; with `maxAttempts > 1` the parent app decides
  whether a student's best or latest attempt counts for a final merit list.
