# Learning progress (steps 301-305)

ProgressCalculator + ProgressQuery: progress derived only from
recorded events against the current course structure. One calculator
feeds the dashboard card, course chapter list, lesson completion mark
and summaries.

- `service.js` — events, calculator, role/scope checks, snapshots,
  recalculation jobs, audit hook, idempotency, rate limit.
- `routes.js` — pure handler factory, NOT wired into the server;
  wiring/OpenAPI/RBAC are the Coordinator's.
- `screen.js` — bn/en dashboard card, chapter list, lesson mark,
  honest empty/blocked states.
- `errors.js` — stable codes with bn/en messages.
- `migrations/` — PostgreSQL mirror with forced RLS; not yet run live.
- `tests/` — QA (progress) and Security suites.

Ports the Coordinator must bind: `structure`, `enrollments`,
`guardianLinks`, `teacherScope`, optional `completionVerifier`,
optional `auditSink`. Unbound guardian/teacher/structure/enrollment
ports fail closed with an honest blocked error — never a guessed
success. Self-reported completion raises `percent` only;
`verifiedPercent` rises only from verifier-confirmed or
teacher-marked (own class scope) completion.

Design: `docs/architecture/steps-0301-0305-progress-design.md`.
QA: `docs/qa/steps-0301-0305-qa.md`.
Security: `docs/security/steps-0301-0305-security.md`.
Customers 0, revenue 0, pilot 0.
