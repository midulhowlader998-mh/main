# Creator profile (steps 406–410)

Public creator identity inside the creator module: bn/en name,
headline and bio, skills, slug with redirect + quarantine, published
works / review summary / completed-order count only from host ports,
and a verification badge only via an ops decision confirmed by the
host verification port. No follow graph, follower count, income,
email, phone or payout data exists here — such fields are rejected,
never stored or shown. Child accounts cannot hold a creator profile;
child viewers get no external links and no adults-only works.

Files: `errors.js` (bn/en codes), `service.js` (in-memory reference
store, tenant-scoped, audit with rollback), `routes.js` (pure handler
factory — shared wiring is the Coordinator's), `screen.js` (bn/en
public + edit screens), `migrations/` (prefixed `creator_profile_*`
tables with FORCE RLS; not yet run live), `tests/`.

Design: `docs/architecture/steps-0406-0410-creator-profile-design.md`.
QA: `docs/qa/steps-0406-0410-qa.md`.
Security: `docs/security/steps-0406-0410-security.md`.
Customers 0, revenue 0, pilot 0 — empty states are the honest form.
