# Learning module (`apps/api/src/modules/learning`)

Developer 3 slice of the MAIN all-in-one platform: the learning core —
courses, lessons, enrollment, progress/XP/streaks, quizzes, certificates,
learning paths, course reviews, spaced-repetition (SM-2) cards and a course
leaderboard. Built to `docs/architecture/` (module boundaries, `/api/v1/`
contracts, tenant isolation, kill-switch) and volume 02 of the developer
docs (state machines in one place, bilingual errors, provenance, no fake
success).

Zero runtime dependencies. TypeScript with erasable syntax only, so it runs
and tests on Node ≥ 22.6 type-stripping without a build step; when the parent
app adds its own `tsconfig`, enable `allowImportingTsExtensions` (imports use
explicit `.ts` extensions) or let the bundler resolve them.

## Run the tests

```bash
cd apps/api/src/modules/learning
npm test          # node --test "tests/*.test.ts"  (42 tests)
```

## Wire it into the API app (parent/integrator job — shared files)

```ts
import {
  LearningService,
  createInMemoryRepository, // replace with the PostgreSQL repository
  createLearningDispatcher,
} from "./modules/learning/index.ts";

const learning = new LearningService(createInMemoryRepository(), {
  enabled: true, // kill-switch
  entitlements: {
    // MUST come from billing/payments: return true only for a verified,
    // settled entitlement. Without this port every priced course correctly
    // refuses enrollment with PAYMENT_REQUIRED — nothing is ever fake-paid.
    hasAccess: async (tenantId, learnerId, courseId) => false,
  },
});
const dispatchLearning = createLearningDispatcher(learning);
// In the HTTP layer: build `actor` from the identity session
// ({ accountId, tenantId, roles }), pass method/path/query/body/headers,
// render { status, body }. Periodically relay learning.drainEvents()
// into the audit module (append-only outbox).
```

Routes: 31 endpoints under `/api/v1/learning/…`, each declaring its
permission in `LEARNING_ROUTES`; the permission → roles map is
`LEARNING_PERMISSIONS` (seed RBAC from it). Only `GET …/health` and
`POST …/certificates/verify` are public. Success envelope
`{ requestId, data }`; error envelope
`{ requestId, error: { code, messageBn, messageEn, field } }`.
Idempotency keys are accepted in the body (`idempotencyKey`) or the
`Idempotency-Key` header on enroll / quiz attempt / certificate issue.

## Guarantees enforced in code (and pinned by tests)

- Tenant isolation: another tenant's record reads as `NOT_FOUND`, never
  `FORBIDDEN` — existence does not leak across tenants.
- Unpublished courses/quizzes/paths are invisible to learners; locked
  lesson `contentRef` is stripped until enrollment (free previews stay open).
- State machines in `state-machines.ts` only: course
  `draft → in_review → published → archived` (no skipping), enrollment,
  quiz, path, certificate. Publish gates require real lessons / published
  prerequisites / published path courses.
- Completion is real: all active lessons **and** a passing quiz when the
  course has a published quiz. Certificates issue only after that, carry a
  serial + one-time verification code (only its SHA-256 hash is stored),
  verify publicly without leaking whether serial or code was wrong, and can
  be revoked by admin/ops.
- Quiz answers/explanations never leave the server before an attempt;
  every question requires a `source` (provenance — answers are not invented).
- Money is integer minor units; float prices are rejected. Lists are always
  paginated (limit ≤ 100). Edits use `expectedVersionNo` optimistic
  concurrency. Re-completing a lesson / re-passing a quiz grants no extra XP.
- Every write appends an audit/outbox event (`drainEvents()`); quiz answers
  and secrets are never put in event summaries.
- Kill-switch: `enabled: false` makes every operation return
  `MODULE_DISABLED` (503) except `health()`.

## PostgreSQL mapping (for the data layer)

Tables, all prefixed `learning_`, every row with `tenant_id`, `status`,
`version_no`, `created_at`, `updated_at`, `created_by`, RLS on `tenant_id`:
`learning_courses`, `learning_lessons`, `learning_enrollments`,
`learning_quizzes`, `learning_quiz_attempts`, `learning_certificates`,
`learning_paths`, `learning_course_reviews`, `learning_srs_cards`,
`learning_idempotency_keys`, `learning_events` (outbox).
Unique constraints to mirror in DDL: `(tenant_id, slug)` on courses/paths
where not archived, `(course_id, slug)` and `(course_id, position)` on
active lessons, `(tenant_id, learner_id, course_id)` on enrollments,
`(course_id, learner_id)` on reviews, `serial` on certificates,
`(tenant_id, actor_id, operation, key)` on idempotency keys.
`postgres-store.ts` (`PostgresLearningStore`, Wave 15) is the durable layer
beside the synchronous service: per-tenant `hydrate(tenantId)` into a
`LearningRepository`, insert/save-versioned writes (conditional UPDATE,
stale writer -> CONFLICT), idempotency + outbox event persistence, all in
the tenant RLS context; tested over a recording fake pool
(`tests/postgres-store.test.ts`, 8 tests), NOT a live PostgreSQL. Wiring
every service mutation through it is host/coordinator work. DDL is in `migrations/0001_learning.sql` (+ `.down.sql`), including
RLS policies keyed on the `app.tenant_id` setting — written but **not yet
run against a live PostgreSQL** (none available in this workspace), so the
first integrator must apply it to a scratch database and fix anything that
surfaces before trusting it.

## Honest gaps — NOT done / not proven

- **Storage is in-memory** (`createInMemoryRepository`): real logic, no
  durability, no cross-process sharing. Production needs the PostgreSQL
  repository above; until then this must not serve real learners.
- **No auth/session**: the dispatcher trusts the `actor` the parent app
  builds from the identity module. Rate limiting is also the parent's job
  (especially `certificates/verify` and quiz attempts).
- **No payments**: priced enrollment depends entirely on the
  `EntitlementPort`; with no port wired, priced courses refuse enrollment.
- Institution structure (classes/sections/routine/attendance/fees/admission,
  volume-02 L01–L12), books, language packs and the AI-teacher bridge are
  separate slices, not in this module. Lesson media lives in the files
  module (`contentRef` only).
- Leaderboard returns `learnerId` only — display names/photos and any
  child-safety presentation rules are the parent app's decision.
- Type-checking with `tsc` has not been run (no shared tsconfig yet);
  tests run on Node's type-stripping, which does not type-check.
