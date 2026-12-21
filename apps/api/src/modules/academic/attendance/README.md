# Academic attendance (steps 241-245)

Student attendance per class/section and teacher attendance per
institution, absence reasons, correction history with separate
approval, guardian notification outbox intents, and role-scoped
reports. Plain JS ESM, no dependencies, in-memory reference store;
`migrations/` mirrors it in PostgreSQL (not yet run live).
Design/QA/Security: `docs/architecture|qa|security/steps-0241-0245-*.md`.
The older top-level `modules/attendance/` is untouched; merging or
retiring it is the Coordinator's decision.

Run: `node --test tests/*.test.js` (17 tests)

## Rules

- Statuses: `present`, `absent`, `late`, `on_leave`. Absence and
  leave require a reason — in the service and in the DB check.
- One submission per (institution, kind, class, section, date,
  period); resubmission is `SESSION_ALREADY_RECORDED`, never a silent
  overwrite, and there is no force flag or edit/delete route.
  `idempotencyKey` replays the exact same submission
  (`duplicate: true`); different data under one key conflicts.
- Corrections keep history: request (old → new status, reason) then
  an owner/admin decision; the requester cannot approve their own
  correction, and only one correction may be pending per record.
- Permissions: owner/admin write both kinds; a teacher writes only
  student attendance for their own class/section (host-session
  `classIds`/`sectionIds`) — never teacher attendance, never another
  teacher's class. Staff/ops read, never mutate. Student reads only
  own records; guardian only their children's (`childStudentIds`).
  Cross-tenant is always `NOT_FOUND`.
- Roster completeness and closed days are enforced when the host
  provides `rosterChecker` / `calendarChecker` ports (missing roster
  members are named so a new admission is never silently dropped);
  without them those checks are honestly not performed. Future dates
  are invalid; teachers may backdate 7 days, managers 366.
- Absence writes a pending guardian outbox intent
  (`guardian_absence`, or `guardian_long_absence` at a 3+ day streak);
  delivery is the host's job, never claimed sent. Reports flag
  long absence (≥3 consecutive absent dates) per person.
- Every mutation writes audit with counts only (no reasons/names); a
  failing host audit sink rolls the mutation back
  (`AUDIT_UNAVAILABLE`). Mutations are rate-limited per actor
  (120/min).

## HTTP

`routes.js` is a pure handler (9 routes under
`/api/academic/attendance/`); actor/tenant come from the host session
argument, payload role/tenant/status/force fields are dropped.
Shared wiring/OpenAPI are the Coordinator's — not live until wired.
`academic/index.js` re-export is also Coordinator work
(disjoint-topic rule).
