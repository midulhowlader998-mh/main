# Academic classes (steps 211-215)

Class lifecycle for every institution type — kindergarten level,
school grade, college year, madrasa jamaat, university semester
cohort, polytechnic semester, coaching batch, custom — with naming,
ordering, active/inactive state, capacity, homeroom teacher and a
membership foundation (student/teacher/guardian). Plain JS ESM, no
dependencies, in-memory reference store; `migrations/` mirrors it in
PostgreSQL (not yet run live). Design/QA/Security:
`docs/architecture|qa|security/steps-0211-0215-*.md`.

Run: `node --test tests/*.test.js` (27 tests)

## Rules

- Uniqueness scope is `(tenant, institution, academicYear)`: code,
  Bangla name and English name (trim/case-folded) are unique there,
  including inactive classes. Same code in another year/tenant is fine.
- `kind` must match the institution type's meaning of a class; it
  defaults per type. Order changes only via full-permutation reorder
  (`ORDER_CONFLICT` otherwise, nothing partial).
- No hard delete. Deactivating with active members needs
  `acknowledgeMembers`; inactive classes take no new members or
  teacher change, history stays readable. Reactivation restores the
  ordinal or appends after the last active class.
- Once any membership exists, code/kind/type/year are locked
  (`STRUCTURE_LOCKED`); name, capacity (never below active students)
  and homeroom teacher stay editable. Capacity counts students only.
- Create is idempotent by `idempotencyKey`; re-adding an active member
  returns the same row. Edits accept `expectedVersion`.
- Permissions: owner/admin manage; teacher reads own classes
  (homeroom or teacher membership); student/guardian read only their
  own membership classes and never the member list; staff reads all;
  ops reads, never mutates. Cross-tenant is always `NOT_FOUND`.
- Every mutation writes audit; a failing host audit sink rolls the
  mutation back (`AUDIT_UNAVAILABLE`). Mutations are rate-limited
  per actor (120/min).

## HTTP

`routes.js` is a pure handler (13 routes under `/api/academic/`);
actor/tenant come from the host session argument, payload
role/tenant/status fields are dropped. Shared wiring/OpenAPI are the
Coordinator's — not live until wired. Institution onboarding classes
(`institution_classes`) are a separate layer; merging the two is
Coordinator work.
