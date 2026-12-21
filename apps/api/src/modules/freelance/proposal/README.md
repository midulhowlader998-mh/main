# Proposal submodule (steps 436-440)

Standalone beside the freelance core — imports nothing from existing
modules, touches no shared files, not yet wired into the server (the
coordinator mounts `createProposalRoutes`).

Run: `node --test tests/*.test.js`

- **Flow:** submit (cover bn/en, total, milestones summing exactly to the
  total, delivery plan, revisions, opaque portfolio proof refs) →
  discussion / counter-offer as a separate event → accept only after a
  verified escrow hold → immutable contract snapshot; remaining live
  proposals on a single-hire job close openly as `rejected/gig_filled`.
- **No fake acceptance:** no escrow port, a failed hold, or a hold for the
  wrong amount leaves the proposal live and creates no contract. A
  withdraw/revise during the hold wins; the hold is flagged for host
  reconciliation. Concurrent accepts on one job: one proceeds, escrow is
  called once.
- **Privacy:** only the proposer and job owner see terms; everyone else
  gets `NOT_FOUND`. Contact details are never stored, and cover,
  milestone, discussion and counter text is scanned for outside-contact
  routes (email, phone incl. Bangla digits, URLs/domains, handles,
  messaging apps, simple obfuscation) before hiring. Proof refs are
  opaque ids only, verified through the host portfolio port or labelled
  `unverified_no_port`; reputation is `null` without a reputation port.
- **Spam/rate limits:** one live proposal per proposer per job, live cap,
  submission and discussion caps, identical-cover-across-jobs spam block,
  idempotency keys scoped to tenant+actor.
- **Tenant isolation:** every record and lookup is tenant-bound;
  cross-tenant access is `NOT_FOUND`/empty. Audit is append-only with
  bn/en messages and never carries cover or contact text. Notifications
  are outbox rows `pending_host_delivery`, never claimed sent.
- **Honest limits:** in-memory reference store; `migrations/` holds the
  matching PostgreSQL schema (prefixed `freelance_proposal*`, FORCE RLS,
  milestone-sum constraint trigger, one-live/one-accepted partial unique
  indexes) but it has not been applied to a live database. Job, escrow,
  reputation and portfolio truth comes from host ports; sockpuppet
  accounts proposing on their owner's job cannot be detected here beyond
  the own-job block — that needs host identity signals. Customers 0,
  revenue 0, pilot 0: tests use fixtures, no real contract is claimed.
