# Academic routine (steps 236-240)

Class/section lesson order with subject and teacher allocation, room
or online room, conflict detection, draft → publish with version
history, revision/revert, and date-specific substitute teachers.
Plain JS ESM, no dependencies, in-memory reference store;
`migrations/` mirrors it in PostgreSQL (not yet run live).
Design/QA/Security: `docs/architecture|qa|security/steps-0236-0240-*.md`.

Run: `node --test tests/*.test.js` (22 tests)

## Rules

- Conflict = same day + overlapping clock time (not just same period
  number) for the same teacher, same section (class-wide slot counts
  against its sections), or same room/online room. Drafts may hold
  conflicts and incomplete periods (no subject/teacher/room yet);
  publish is blocked (`ROUTINE_CONFLICT` / `INCOMPLETE_SLOT` /
  `EMPTY_ROUTINE`) until clean. No force flag exists.
- Published routines are locked. `revise` opens a draft while the
  published snapshot keeps serving students/teachers; publishing again
  increments `publishedVersion` and keeps history. `revert` copies an
  old version back into a draft for review — it never publishes
  directly.
- Substitute teachers are date-specific, published-only, cannot be the
  original teacher, and are conflict-checked against the substitute's
  own periods and other substitutions that date. Cancelling keeps
  history.
- Permissions: owner/admin manage; staff/ops read all, never mutate;
  teacher reads only own published periods (incl. substitutions);
  student/guardian read only their own class/section published periods
  (host-session `classIds`/`sectionIds` claims). Drafts and other
  sections are `NOT_FOUND` to them — child schedules stay member-only.
  Cross-tenant is always `NOT_FOUND`.
- Teacher–subject–class match is enforced when the host provides an
  `assignmentChecker` port (checked on slot write and again on
  publish); without it that check is honestly not performed.
- Create/slot-add are idempotent by `idempotencyKey`; edits accept
  `expectedVersion`. Publish/substitution write pending notification
  outbox intents — delivery is the host's job, never claimed sent.
- Every mutation writes audit; a failing host audit sink rolls the
  mutation back (`AUDIT_UNAVAILABLE`). Mutations are rate-limited per
  actor (120/min).

## HTTP

`routes.js` is a pure handler (16 routes under `/api/academic/`);
actor/tenant come from the host session argument, payload
role/tenant/status fields are dropped. Shared wiring/OpenAPI are the
Coordinator's — not live until wired. `academic/index.js` re-export is
also Coordinator work (disjoint-topic rule).
