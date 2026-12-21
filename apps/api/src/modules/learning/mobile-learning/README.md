# Mobile learning (steps 356-360)

Same learning, same data, arranged for small screens and slow
connections — not a reduced edition. Progress and completion are
real only when the bound `progressRecorder` port confirms the
source system recorded them; offline events land in a recorded
queue with fixed conflict rules and stay honestly `pending` until
confirmed. Writes require a verified device binding (token shown
once, hash only stored, rotation/revocation/lockout).

- `service.js` — home/lesson views, device binding, preferences,
  offline sync queue + conflict rules, push subscription, role and
  tenant checks, audit hook, idempotency, rate limit.
- `routes.js` — handler factory, wired by the Coordinator
  (`wiring-steps-0341-0365.js`) under learning.
- `screen.js` — bn/en home, lesson, practice, queue-status screens
  and bottom navigation; honest empty/offline/blocked states.
- `errors.js` — stable codes with bn/en messages.
- `migrations/` — PostgreSQL mirror with forced RLS; not yet run live.
- `tests/` — QA (mobile-learning) and Security suites.

Ports bound by the Coordinator: `lessonCatalog` and
`guardianLinks` to the real stores, `auditSink` to the tenant
chain. `progressRecorder`, `deviceRegistry` and `pushPort` stay
honestly unbound (pending queue / 503 — a client completion
claim is never recorded as completion). Learner reads/writes own data only;
guardian reads only a verified-linked learner's summary.

Design: `docs/architecture/steps-0356-0360-mobile-learning-design.md`.
QA: `docs/qa/steps-0356-0360-qa.md`.
Security: `docs/security/steps-0356-0360-security.md`.
Customers 0, revenue 0, pilot 0.
