# Child safety (steps 281-285)

Child data limits, verified guardian links, teacher-child contact
rules, confidential safety reports, review queue and recorded
actions — for school, college, madrasa, university, polytechnic and
coaching alike (institution type is data). No commercial use of
child data (no export/marketing surface), no secret adult-to-child
contact path, no report deletion/suppression, no social feed.

Run: `node --test tests/*.test.js` (14 tests)

## Hard rules

- **Minimisation:** only birth *year* is stored. Exact date of
  birth, location, photo, address and contact fields are not
  accepted at all (route whitelist drops them; schema has no
  column). Birth year is never serialised — only an age band
  (`under_13` / `13_15` / `16_17` / `adult`).
- **Guardian access = verified link only.** A pending/rejected/
  revoked link and any session claim grant nothing. Guardians
  cannot approve their own link; max 4 verified guardians.
  At 18, guardian access ends immediately (fail closed) and the
  adult transition expires links.
- **No private adult-to-child contact:** `private_direct_message`
  is denied for every adult role, and the denied attempt is
  audited. Teachers use institution/guardian-copied/announcement
  channels and only for children the host session assigns them.
- **Reports cannot be suppressed:** no DELETE route, managers
  cannot transition reports, dismissal needs a reason, and
  closing/dismissing a high/critical report needs a second
  reviewer. Severity floors raise understated grooming/self-harm
  (critical) and inappropriate-behaviour (high) reports; a serious
  report without evidence is accepted and flagged, never rejected.
- **Reporter confidentiality:** reporter identity and evidence are
  safety-officer only; managers see an anonymised view; the report
  subject never sees the report; anonymous reports store no
  reporter id at all. Audit detail carries codes/counts only.
- **Honest effects:** guardian notifications are
  `pending_provider` intents (no provider wired, never claimed
  sent); suspension/content-removal/referral actions are
  `recorded_recommendation`, not claimed external effects.
- Mutations snapshot-rollback on any failure (including audit-sink
  failure); idempotency keys and `expectedVersion` guard double
  submission/editing; report filing is rate-limited (20/min).

## Surface

Pure route handler under `/api/child-safety` (see `routes.js`);
actor/tenant come from the host session argument only. Shared
wiring/OpenAPI are the Coordinator's — nothing here is claimed live
until wired. In-memory reference store; `migrations/` mirrors it in
PostgreSQL (composite tenant FKs, forced RLS) and has not been run
against a live database in this workspace. Evidence files
themselves, identity-document verification of guardians, a real
mail/SMS provider and external-authority referral are host/
Coordinator integrations, not claimed here.
