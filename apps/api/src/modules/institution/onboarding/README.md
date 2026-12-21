# Institution onboarding wizard (steps 206–210)

Stepwise institution onboarding for **every education type**
(kindergarten, primary school, school, college, school-and-college,
madrasa, university, polytechnic, coaching, custom): profile →
subdomain claim → type-specific structure → administrator →
draft website → complete → ops-approved publication. Plain JS ESM,
no dependencies. Structure creation reuses the parent module's
`InstitutionService` through a port (real class/section/subject/
term counts); this module owns the wizard state.

Run: `node --test tests/*.test.js` (26 tests)

## Rules that never bend

- **Incomplete is not public.** All five mandatory steps must pass
  before `complete`; publication is a separate ops approval (never
  self-approval). Public read of an unpublished institution is
  `NOT_FOUND` — existence is not leaked.
- **EIIN is a claim, not a fact.** Stored `unverified`; only a
  host-supplied `verificationPort` can mark it `verified`.
  Unverified EIIN is hidden from the public view, and the public
  view labels verification state explicitly. A published/verified
  EIIN cannot be claimed by another institution.
- **Subdomain unique + reserved-free.** Reserved words, hyphen
  tokens and leet/look-alike folds (`0fficial`, `off-icial`) are
  blocked; second claim conflicts. Pre-completion rename releases
  the old name; post-completion rename is ops-approved and the old
  name stays **held** forever so nobody inherits its trust.
- **Admin designation grants nothing until accepted** by that
  account. Ownership transfer likewise needs acceptance; the old
  owner keeps responsibility until then, then loses access.
- **Type change after structure** invalidates structure + website
  (port `resetStructure`; unavailable reset is an honest 409,
  never a silent keep of the old structure under a new type).
- **Child safety:** types that may hold minors need
  `childSafetyAcknowledged` before publication. No student data
  is collected during onboarding.
- Same institution name is allowed (warning flag when name+type+
  district match); names are not unique, subdomains are.

## Mechanics

- Resume: progress/next step are server-computed from stored step
  state; out-of-order steps return `STEP_OUT_OF_ORDER` with the
  missing list. Each step validates fully before any write, so a
  failed step leaves the previous state untouched.
- Idempotent create (key + payload fingerprint), fingerprint-
  idempotent structure commit (double submit builds once),
  `expectedVersion` optimistic lock (`VERSION_CONFLICT`).
- Structure port failure = `STRUCTURE_FAILED`, no partial counts
  recorded, retry allowed; port error text never reaches the
  caller. `subdomainPort` (real tenant availability) and
  `verificationPort` are host-supplied; absent/failing ports give
  specific 503s, never fake success.
- Draft website: 8 pages (home/about/admissions/academics/
  teachers/notices/results/contact), titles only, `hasContent:
  false` — no invented teachers/results/notices.
- Audit is hash-chained (`verifyAuditChain`); full EIIN never
  enters audit detail. Create rate limit 5/hour/account, claim
  attempts 20/hour/account.
- Actor comes from the host session only; body
  role/owner/status/verified/isPublic are ignored. Cross-account
  access is `NOT_FOUND`. Ops can read and approve, never edit or
  create a draft.

## Honest limits

In-memory reference store; `migrations/0001` mirrors the model in
PostgreSQL (publication-before-completion CHECK, verified-EIIN
partial unique index, forced RLS) but has not been applied to a
live database here. Routes are pure handlers — shared wiring,
OpenAPI, real tenant/subdomain provisioning, EIIN verification
provider and DNS are the Coordinator's/host's; nothing here is
claimed live until wired. Counts in tests come from the real
`InstitutionService` templates (e.g. school 5 classes/12 sections,
madrasa 17/19, university 1 department = 8 classes).
