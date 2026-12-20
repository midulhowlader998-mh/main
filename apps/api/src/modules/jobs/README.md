# Jobs module (remote job board)

Remote-only job board: employers with ops verification, job postings,
applications with a hiring pipeline, saved jobs and scam/abuse reports.
Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Model

- **Employer** — registered by an owner (unique slug, https website,
  contact email kept private), with team members in roles
  `owner` (exactly one) / `admin` / `recruiter` / `viewer`. Owner/admin
  manage profile, members and verification; recruiters post jobs and review
  applications; viewers can do neither. Ownership transfer demotes the old
  owner to admin. Public employer views never expose contact email or the
  member list.
- **Employer verification (anti-scam core)** —
  `unverified → pending → verified / rejected`, plus `suspended`.
  An employer may register and draft jobs unverified, but **only a verified,
  non-suspended employer whose verification has not expired** (default TTL
  365 days) can publish, be publicly listed with jobs, or accept
  applications. Evidence is 1–5 opaque file references held by the parent
  app; document numbers (NID, trade-licence number, tax id, bank account…)
  are rejected with `SENSITIVE_DATA` and never stored. Only ops review, and
  nobody can verify/suspend/unsuspend their own employer even with `isOps`.
  Rejection requires a reason and can be re-submitted. Suspending an
  employer immediately pauses all its published jobs; unsuspending restores
  `verified` only if verification is still current, and jobs stay paused
  until deliberately republished.
- **Job** — remote only, enforced: category is a fixed allowlist of 26
  online roles (on-site trades/delivery/physical services have no category),
  `workMode` is fixed to `remote`, and hybrid/on-site/office-address/
  relocation fields fail with `REMOTE_ONLY`. Legitimate remote constraints
  are kept: eligible countries (empty = worldwide), timezone overlap,
  languages, skills. Salary is an optional range in integer minor units
  (both bounds + currency + period, or none; floats rejected, never
  rounded). Lifecycle: `draft → published ⇄ paused → filled/closed/expired
  → archived`; editing needs `draft`/`paused`, and screening questions
  freeze once applications exist. Drafts are invisible to the public.
  `listJobs` returns only published, in-deadline jobs of currently verified
  employers, filterable by category/type/level/skill/language/country/
  currency/min-salary/text with bounded pagination — no fake listings,
  empty is empty. `expireJobs` is an explicit ops sweep (never a silent
  timer): past-deadline jobs stop accepting applications, existing
  applications stay live.
- **Application** — cover letter, exactly one resume form (uploaded-file
  ref or https URL), optional portfolio URL, one answer per screening
  question, optional expected salary. One live application per applicant
  per job; re-applying is allowed after withdrawal, never after rejection
  or hiring; employer members cannot apply to their own jobs. Pipeline is
  forward-only: `submitted → screening → shortlisted → interview → offer →
  hired` (some forward skips allowed, `hired` only from `offer`, and never
  beyond the job's `openings`). Rejection requires a reason from a fixed
  list — applicants are never silently dropped. Only the applicant can
  withdraw.
- **Privacy** — an application is visible only to the applicant, the
  employer's owner/admin/recruiter members, and ops. Employer internal
  notes and history actor ids are stripped from the applicant's view.
  Application counts and summaries are computed from recorded rows only
  (`source: "recorded_rows_only"`).
- **Saved jobs** — save/unsave/list per user; only published jobs can be
  saved, saving is idempotent.
- **Reports** — anyone except the employer's own members can report a job
  or employer (`scam_or_fraud`, `asks_for_money`, `fake_employer`, …); one
  open report per reporter per target. Ops review (never their own
  employer) and can resolve with action `close_job` or `suspend_employer`
  (which pauses all its jobs), or dismiss. Asking applicants for money is
  a reportable scam here, never a feature: this module collects no fees
  from applicants and pays no salaries.

## Kill-switch

Flags: `module`, `employerRegistration`, `verification`, `jobPosting`,
`applications`, `reports`. Disabling requires actor + reason and is
audit-logged. Reads, listings and audit stay available while disabled;
blocked mutations throw `MODULE_DISABLED` instead of silently succeeding.
Safety exits — pause/close a job, withdraw an application, unsave, removing
a member, ops suspending an employer and resolving reports — are gated only
by `module`, so switching off new work cannot trap people in existing work
or block scam takedowns.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains the
matching PostgreSQL schema (up/down, same statuses/category allowlist/salary
checks, one-owner, one-live-application and one-open-report partial unique
indexes) but it has not been applied to a live database here. `postgres-store.js` (`PostgresJobsStore`, Wave 16 Dev3) is the durable layer beside the synchronous service over the `packages/db` adapter: `hydrate()` restores employers (members re-embedded)/jobs/applications (internal notes re-embedded)/saved jobs/reports/audit/kill-switch flags (migration 0002 adds the kill-switch table), and write methods persist each record. Not yet wired into the live service; tests use a recording fake pool (`tests/postgres-store.test.js`, 5 tests), no live PostgreSQL claimed. The parent app
must wire HTTP routes, authentication and ops roles (`actorId`/`isOps` are
inputs, not proof of identity), file storage and malware scanning behind
resume/evidence refs, notifications, identity checks behind employer
verification evidence, and any interview scheduling or offer-letter flow
(the pipeline records state only). Nothing here claims a live job board,
real employers, or real hires.

HTTP is wired (Wave 12 Dev3): `routes.js` (38 routes under `/api/v1/jobs`) mounted by `server/marketplace-wiring.js`; actor comes from the session only, employer verification/suspension/report review are `platform.content.moderate`, and the public board lists published jobs of currently verified employers only. Proven in `server/tests/marketplace-wiring.test.js`.
