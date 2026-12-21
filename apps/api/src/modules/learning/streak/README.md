# Learning streak (steps 326-330)

StreakCalculator + EncouragementService: the streak derives only
from recorded, verifier-confirmed meaningful activity events, in
the learner's explicit timezone (profile, else the documented
Asia/Dhaka default, echoed in every view). Opening a screen never
counts; no backdating; freeze only per the schedule rule with
audit. One calculator feeds the dashboard card, practice calendar
and encouragement slot.

- `service.js` — events, calculator, encouragement, role/scope
  checks, snapshots, freeze materialisation, audit hook,
  idempotency, rate limit.
- `routes.js` — pure handler factory, NOT wired into the server;
  wiring/OpenAPI/RBAC are the Coordinator's.
- `screen.js` — bn/en streak card, calendar, encouragement, honest
  empty/blocked states.
- `errors.js` — stable codes with bn/en messages.
- `migrations/` — PostgreSQL mirror with forced RLS; not yet run live.
- `tests/` — QA (streak) and Security suites.

Ports the Coordinator must bind: `activityVerifier`,
`guardianLinks`, `teacherScope`, optional `learnerProfiles`,
optional `auditSink`. Weekly goal (1-7, default 5) and declared
holiday/rest pauses (max 14 days, never backdated) are learner-set.
Unbound verifier/guardian/teacher ports fail closed with an honest blocked
error — never a guessed success. Learner reads own streak only;
guardian reads only a verified-linked learner's.

Design: `docs/architecture/steps-0326-0330-streak-design.md`.
QA: `docs/qa/steps-0326-0330-qa.md`.
Security: `docs/security/steps-0326-0330-security.md`.
Customers 0, revenue 0, pilot 0.
