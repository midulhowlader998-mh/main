# Institution module (onboarding auto-create)

One-shot institution onboarding for **every education type**: the admin
gives type + name (+ optional EIIN) + selections once, and classes,
sections, subjects (with class/section links) and terms auto-create
atomically. Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Types and default structure

Aligned with the tenant module's kinds; non-education kinds (`shop`,
`creator_space`) are rejected (`INVALID_TYPE`).

| Type | Classes auto-created | Sections | Terms |
|---|---|---|---|
| `kindergarten` | Play, Nursery, KG | A | 3 terms |
| `primary_school` | Class 1–5 | A, B | 3 terms |
| `school` | Class 6–10 (9–10 group sections) | A, B / Science·Humanities·Business | 3 terms |
| `college` | HSC 1st/2nd Year | Science·Humanities·Business streams | 2 terms (Jul start) |
| `school_and_college` | Class 6–12 | as school + college | 3 terms |
| `madrasa` | Ebtedayee 1–5, Dakhil 6–10, Alim 1–2, Fazil 1–3, Kamil 1–2 | A (Alim: General·Science) | 2 terms |
| `university` | selected departments × Year 1–4 × Semester 1–2 | A | 2 semesters |
| `polytechnic` | selected technologies × Semester 1–8 | A, B | 2 semesters |
| `coaching` | Class 6–10 batches, SSC, HSC, Admission, Job batches | Morning·Evening (group/stream sections on exam batches) | 4 batch terms |
| `custom` | **explicit `customClasses` required** — no structure is invented | per class (default A) | 2 terms |

Subjects auto-create per class (BN+EN names, compulsory/optional).
Group/stream subjects (e.g. Physics for Science) link to that **section**;
common subjects link to the whole class. The subject catalog is
tenant-scoped and deduped by code. Templates are a starting structure the
admin edits afterwards, not an official curriculum claim.

## Onboarding API

- `previewOnboarding(input)` — dry-run: exact counts/class codes/terms
  onboarding would create; commits nothing (preview counts == onboard counts).
- `onboard({ tenantId, actor, idempotencyKey, type, name, nameBn?, eiin?,
  locale?, academicYear, ...selections })` — atomic: the whole plan is
  validated and built before any write, so a failure leaves no partial
  structure. Idempotent: same key + same payload returns the existing
  result (`duplicate: true`); same key + different payload is
  `IDEMPOTENCY_CONFLICT`; a second onboarding under a new key is
  `ALREADY_ONBOARDED`.
- Selections: `selectedClassCodes` (subset; unknown codes rejected),
  `selectedUnitCodes` (university departments / polytechnic technologies;
  default all), `sectionNames` **or** `sectionsPerClass` (1–10, A/B/C…)
  overriding section defaults, `subjectsMode: "default" | "none"`,
  `terms: { count, names, dates }` overriding the term pattern (dates must
  be ordered and non-overlapping). Entity caps: 500 classes / 2000
  sections / 10000 subject links / 12 terms.
- After onboarding: `addClass`, `addSection`, `addSubjectToClass`
  (class- or section-linked), `addTerm`, `archiveClass` (archives its
  sections; nothing is hard-deleted). Uniqueness is tenant-scoped
  (class code, section name per class case-insensitively, subject code,
  term code per year; term date overlap rejected).
- Reads: `getInstitution`, `summary`, `listClasses` (with sections +
  subjects), `getClass`, `listSubjects`, `listTerms`, `auditLog`
  (owner/admin/ops only).

## Tenant isolation

- Every record carries `tenantId`; every method takes `{ tenantId, actor }`
  where actor is `{ accountId, tenantId, role, isOps? }` from the parent
  app's auth (an input, not proof of identity).
- Cross-tenant access — read, write, or get-by-id — is `NOT_FOUND`, never
  `FORBIDDEN`: a non-member cannot learn another tenant's institution
  exists. Lists only ever return the caller's tenant rows; the same class
  code in two tenants is fine.
- Writes require tenant `owner`/`admin`; manager/member/viewer are
  read-only. Ops (`isOps`) may read for support but can never mutate a
  tenant's structure.
- `migrations/` mirrors this in PostgreSQL: composite `(tenant_id, id)`
  foreign keys make cross-tenant references impossible, and forced RLS
  policies scope every table to `app.tenant_id` as defense in depth.

## Kill-switch

Flags: `module`, `onboarding`, `structureMutation`. Disabling requires
actor + reason and is audit-logged in the switch history. Reads and
summary stay available while disabled; mutations throw `MODULE_DISABLED`
instead of silently succeeding.

## Honest limits

Storage is an in-memory reference implementation; the migration has not
been applied to a live database here. `postgres-store.js`
(`PostgresInstitutionStore`, Wave 15) persists whole onboarding
atomically plus structure mutations/archive/audit/kill-switch, and
per-tenant `hydrate(tenantId)` rebuilds an `InstitutionService`; tested
over a recording fake pool (`tests/postgres-store.test.js`, 5 tests),
NOT a live PostgreSQL. Tenant creation (subdomain, theme,
website pages are other modules' jobs) and student/teacher enrollment
sit on top of this structure.

## HTTP (Wave 12)

`routes.js` (`createInstitutionRoutes`, 14 routes under
`/api/v1/institution`) is wired in `server/education-wiring.js`:
reads `tenant.institution.read`, onboarding/structure/audit
`tenant.institution.manage` (owner/admin). Actor/tenant/role come
from the session + membership only; the onboarding idempotency
key/fingerprint are never returned. Ops read is not routed. Default subjects/terms are editable starting points, not
a verified official syllabus.
