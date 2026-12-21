# Practice (steps 316–320)

Low-stakes practice after a lesson: short MCQ, matching,
fill-in-the-blank and written items with immediate,
explanation-first feedback. Distinct from assessment (timed,
graded, released results) and from the question bank (authoring):
questions arrive only through the injected question-source port.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { PracticeSessionService, createPracticeRoutes } from "./index.js";
const svc = new PracticeSessionService({
  questionSource,   // required: fetchSet({tenantId, learnerId, setRef,
                    //   courseId, lessonId, count}) -> set | null
  writtenGrader,    // optional: grade({...}) -> { correct: boolean }
  guardianLinks,    // optional: isGuardianOf({tenantId, guardianId, learnerId})
  roster,           // optional: canViewLearner({tenantId, teacherId, learnerId})
  auditSink,        // optional: (row) => void, throw = rollback
});
const handle = createPracticeRoutes(svc); // host wires it; not live yet
const s = await svc.startSession(learner, { setRef: "fractions-1" });
const r = await svc.submitAnswer(learner, s.id,
  { itemId: s.nextItem.itemId, answer: "b" });
```

Routes (factory only, not wired): `POST /api/learning/practice/sessions`,
`POST /api/learning/practice/sessions/{id}/answers`,
`GET /api/learning/practice/history` (`?format=screen&locale=bn|en`
adds the HTML screen model beside the same data).

## Honest by construction

- **Keys stay server-side.** Correct options, accepted answers,
  pair mappings, model answers and explanations never reach the
  learner until that exact item is actually answered — that
  record is the authorised release for that item only. A skip
  releases nothing, so skipping through a set cannot harvest keys
  for a later session; undeclared child suitability fails closed
  for child learners. Matching rights are rotated so order leaks nothing.
- **Scores only from recorded answers.** Skip counts as skipped,
  never wrong; `scorePercent` is `null` until something is scored;
  written answers without a grader port are `pending_review`,
  never silently scored, and their explanation is withheld until
  review.
- **No farming.** Current item only (bulk/automated submission of
  future items is `OUT_OF_ORDER`), one recorded answer per item,
  a changed answer after feedback is rejected, repeated presses
  replay the record, idempotency keys are honoured.
- **Explanation or exclusion.** An item without bn+en explanation
  (or with a bad key / duplicate id) is excluded and counted; a
  set with no eligible item starts no session.
- **Unbound ports block honestly.** No question source →
  `QUESTION_SOURCE_NOT_CONFIGURED` (503); no roster/guardian port
  → the corresponding summary is 503, never waved through. The
  source port must return only sets the learner is entitled to
  and should rotate items across sessions.
- **Resume, adapt slowly.** Leaving mid-session and starting the
  same set resumes it. Difficulty level moves by one only after
  two consecutive correct/wrong answers; the next item is the
  unanswered one closest to the level; no item repeats in a
  session.

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, one-open-session and
one-answer-per-item unique indexes) but has not been run against
a live database here. Shared wiring/OpenAPI/RBAC, the real
question source (entitlement + rotation), written-answer grading,
guardian/roster verification and audit persistence are
Coordinator/host work. Practice is low-stakes by design: feedback
teaches after each item, so it must never be used as a graded
result — that is assessment's job. Customers 0, revenue 0,
pilot 0.
