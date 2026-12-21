# Mistake notebook (steps 321-325)

MistakeCollector + ReviewScheduler: a learner's mistakes collected
only from real recorded attempts, one entry per canonical question
(variants included) with a growing count, supportive "how this gets
fixed" guidance, graded re-practice, "learned" only after two due
correct corrections, reopening with history if the mistake returns.

- `service.js` — collector, scheduler, role/scope checks, summaries
  (learner own / guardian weak topics / teacher class patterns with
  small-cell suppression), audit hook, idempotency, rate limit.
- `routes.js` — pure handler factory for the three spec routes,
  NOT wired into the server; wiring/OpenAPI/RBAC are the
  Coordinator's. No DELETE/edit route exists.
- `screen.js` — bn/en list, detail, re-practice (answer never
  revealed before answering), weak-topic summary, honest
  empty/blocked states.
- `errors.js` — stable codes with bn/en messages.
- `migrations/` — PostgreSQL mirror with forced RLS; not yet run live.
- `tests/` — QA (mistake-notebook) and Security suites.

Ports the Coordinator must bind: `attempts`
(`listRecordedAttempts`), `guardianLinks`, `teacherScope`, optional
`auditSink`. Unbound source/guardian/teacher ports fail closed with
an honest blocked error — the notebook is never claimed empty or
up to date without its source, and mistakes are never invented.

Design: `docs/architecture/steps-0321-0325-mistake-notebook-design.md`.
QA: `docs/qa/steps-0321-0325-qa.md`.
Security: `docs/security/steps-0321-0325-security.md`.
Customers 0, revenue 0, pilot 0.
