# Student dashboard (steps 346-350)

StudentDashboardQuery + NextLessonRecommender: courses, progress,
streak, mistake notebook, language path and the next lesson on one
screen that answers "what do I do now". Every number comes from a
bound source port; nothing is invented. Core enrollment port
unbound/failing = honest blocked (503). Optional widget port
unbound/failing/invalid = that card alone blocked with no numbers,
view marked partial. Next lesson only from the learner's own
incomplete enrollments — no ranking, no other learner, no ads.

- `service.js` — aggregation, recommender, role/scope checks,
  widget whitelists, snapshot/suggestion records, audit hook,
  rate limit.
- `routes.js` — handler factory, wired by the Coordinator
  (`wiring-steps-0341-0365.js`) under learning.
- `screen.js` — bn/en dashboard, my-courses, next-lesson card,
  honest empty/all-completed/partial states.
- `errors.js` — stable codes with bn/en messages.
- `migrations/` — PostgreSQL mirror with forced RLS; not yet run live.
- `tests/` — QA (dashboard) and Security suites.

Ports bound by the Coordinator to the real stores: `enrollments`
(core), `progress`, `streak`, `mistakes`, `languagePath`,
`guardianLinks` (verified links only), `auditSink` (tenant chain). Learner reads own dashboard only; verified
guardian reads the summary form; teacher/admin/ops are refused.

Design: `docs/architecture/steps-0346-0350-student-dashboard-design.md`.
QA: `docs/qa/steps-0346-0350-qa.md`.
Security: `docs/security/steps-0346-0350-security.md`.
Customers 0, revenue 0, pilot 0.
