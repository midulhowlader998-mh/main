# Academic sections (steps 216-220)

Sections/branches inside a class for every institution type, with
student allocation foundation, class (primary) teacher assignment,
capacity and transfer rules with full history. Plain JS ESM, no
dependencies, in-memory reference store; `migrations/` mirrors it in
PostgreSQL (not yet run live; needs the classes migration first).
Design/QA/Security: `docs/architecture|qa|security/steps-0216-0220-*.md`.

Run: `node --test tests/*.test.js` (29 tests)

## Rules

- Uniqueness scope is `(tenant, class)`: code, Bangla name and English
  name (trim/case-folded) are unique there, including inactive
  sections. Same code in another class/tenant is fine.
- One active section per student per class (`ALREADY_ALLOCATED`).
  Transfer ends the old membership row and opens a new one under one
  `transferId`; reason is required — never a silent move. Transfers
  stay inside one class; other class/institution/tenant is
  `NOT_FOUND`.
- Capacity: full sections reject (`SECTION_FULL`), including the last
  seat under competing requests; capacity never drops below active
  members. Balanced allocation fills least-full active sections first
  and is all-or-nothing.
- At most one active primary (class) teacher per section; replacing
  ends the old row. Assistants are unlimited. A section may have no
  teacher — screens say so honestly.
- No hard delete. Deactivating with active members needs
  `acknowledgeMembers`; inactive sections take no new members,
  transfers in or teacher changes; history stays readable.
  Reactivation restores the ordinal or appends at the end.
- `classId`/`institutionId` never change; code locks once membership
  history exists (`STRUCTURE_LOCKED`). Order changes only via
  full-permutation reorder (`ORDER_CONFLICT` otherwise).
- Minors (safe default `isMinor: true`) record a guardian-notice
  intent (`pending_host_delivery`) on add/transfer/end — never
  claimed sent; delivery is the host's job.
- Create and transfer are idempotent by `idempotencyKey`; re-adding
  to the same section returns the same row. Edits accept
  `expectedVersion`.
- Permissions: owner/admin manage; teacher reads own sections and
  their member list; student reads own section; guardian reads own
  child's section (host-session `childIds` only); staff reads
  metadata; ops reads metadata/audit, never mutates. The member list
  is managers + the section's teachers only (child-data limit).
  Cross-tenant is always `NOT_FOUND`.
- Optional host port `classLookup(tenantId, classId)`: when wired,
  creation verifies the class exists, matches the institution and is
  active. The Coordinator must wire it; without it class existence is
  unproven.
- Every mutation writes audit; a failing host audit sink rolls the
  mutation back (`AUDIT_UNAVAILABLE`). Mutations are rate-limited
  per actor (120/min).

## HTTP

`routes.js` is a pure handler (16 routes under `/api/academic/`);
actor/tenant come from the host session argument, payload
role/tenant/status/childIds fields are dropped. Shared
wiring/OpenAPI are the Coordinator's — not live until wired.
