# Academic subjects (steps 221-225)

Each institution's own subject catalog (school, college, madrasa,
university, polytechnic, coaching and every other type — no type's
subject system is forced on another), class links carrying
compulsory/optional nature, choice group, credit hours and a
full-marks structure foundation, teacher assignments and student
optional choices. Plain JS ESM, no dependencies, in-memory reference
store; `migrations/` mirrors it in PostgreSQL (not yet run live).
Design/QA/Security: `docs/architecture|qa|security/steps-0221-0225-*.md`.

Run: `node --test tests/*.test.js` (28 tests)

## Rules

- Uniqueness scope is `(tenant, institution)`: code, Bangla name and
  English name (trim/case-folded) are unique there, including
  inactive subjects. Same code in another institution/tenant is fine.
  Both names are mandatory; codes are Latin/digits/hyphen only.
- One subject links many classes; nature, choice group, credit hours
  and marks structure live on the class link, so the same subject can
  be compulsory in one class and optional in another. Re-linking the
  same subject to the same class returns the same row. A link never
  moves class/subject — unlink + relink.
- Marks structure: `fullMarks` (default 100), optional `passMarks`,
  named components whose marks must sum to `fullMarks`. Once student
  choices exist, nature/group/marks structure lock
  (`STRUCTURE_LOCKED`); subject code locks once any link history
  exists. `assertMarksAllowed` is the guard the later marks topic
  must call — inactive subject/link refuses mark entry.
- Optional choice: compulsory needs no choice (`NOT_OPTIONAL`);
  duplicate choice returns the same row; one active choice per
  choice group per class (`OPTIONAL_GROUP_CONFLICT`); drop ends the
  row, re-choosing creates a new one. Student view = compulsory +
  chosen optionals of the class.
- No hard delete. Deactivating a used subject / unlinking a used
  link needs `acknowledgeUse`; no silent cascade — links stay but
  new links, teacher assignment, choices and marks are refused while
  inactive. History stays readable; reactivation restores the
  ordinal or appends.
- Order changes only via full-permutation reorder (`ORDER_CONFLICT`
  otherwise, nothing partial), for subjects and for class links.
- Permissions: owner/admin manage; staff reads all; teacher reads
  own taught subjects and the active catalog; student/guardian read
  the active catalog and only their own choices/view; teacher roster
  is manager/staff/assigned-teacher only; ops reads, never mutates.
  Non-manager views strip tenant/creator/version internals.
  Cross-tenant is always `NOT_FOUND`.
- Create/link are idempotent by `idempotencyKey`; edits accept
  `expectedVersion`. Every mutation writes audit; a failing host
  audit sink rolls the mutation back (`AUDIT_UNAVAILABLE`).
  Mutations are rate-limited per actor (120/min).
- Optional host ports: `classDirectory`, `enrollmentDirectory`,
  `guardianDirectory`. When wired they are enforced (class
  institution/status, enrollment, guardian-child link); without a
  guardian port a guardian cannot act for a child at all.

## HTTP

`routes.js` is a pure handler (23 routes under `/api/academic/`);
actor/tenant come from the host session argument, payload
role/tenant/status fields are dropped. Shared wiring/OpenAPI are the
Coordinator's — not live until wired.
