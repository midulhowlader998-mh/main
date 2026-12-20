# Freelance module (digital services only)

Gigs, proposals, contracts, sequential escrow milestones and disputes for
work delivered entirely online. Plain JS ESM, no dependencies, in-memory
reference store.

Run: `node --test tests/*.test.js`

## Model

- **Gig** — two kinds share one flow. `service`: a freelancer lists a digital
  service, `amountMinor` is the starting price, a client proposes a concrete
  job at ≥ that price, and the gig stays `published` after a hire (many
  clients). `request`: a client posts digital work, `amountMinor` is the
  budget cap, a freelancer proposes at ≤ that budget, and accepting one
  proposal `filled`s the gig and openly rejects the other live proposals
  (`rejectionReason: "gig_filled"`). Lifecycle:
  `draft → published ⇄ paused → filled/closed/expired → archived`. Editing
  needs `draft`/`paused`; currency cannot change under live proposals.
  Public `listGigs` returns published, unexpired gigs only, filterable by
  kind/category/skill/language/currency/max amount/text — no fake listings.
- **Digital only, enforced.** Category is a fixed allowlist of 24 online
  services (software, design, writing, marketing, video, data/AI, remote
  tutoring/consulting, …); real estate, delivery, physical goods and on-site
  trades have no category and are rejected. `deliveryMode` is fixed to
  `digital`; shipping/address/location/on-site/in-person fields fail with
  `DIGITAL_ONLY` on gigs, proposals, deliverables and dispute evidence.
- **Proposal** — cover letter, fixed price (integer minor units, gig
  currency), delivery days, revisions, and a **milestone plan whose amounts
  sum exactly to the proposal amount** (no rounding, ever). One live
  proposal per proposer per gig; no proposing on your own gig; expiry is
  capped by the gig's expiry. `submitted → accepted/rejected/withdrawn/expired`.
  The gig owner sees all proposals on their gig; others see only their own.
- **Contract** — created by accepting a proposal; client/freelancer derive
  from gig kind and always differ. Platform fee (default 1000 bps = 10%,
  max 5000) is snapshotted onto the contract. `active ⇄ disputed →
  completed` (outcome `completed` / `completed_with_refund` /
  `completed_all_refunded`) or `cancelled` by mutual agreement: one party
  requests with a reason, the other accepts or declines; a funded milestone
  is refunded to the client in full, unfunded ones cancel.
- **Milestone** — sequential escrow: only the earliest unfinished milestone
  can be funded, so a client never locks more than the current step needs.
  `pending_funding → funded → in_progress → submitted ⇄ revision_requested
  → approved`, plus `disputed → resolved_*` and `cancelled`. Submission
  needs a digital deliverable (https URL or file reference) and a note.
  Revisions are capped at the contract's `revisionsIncluded`
  (`REVISION_LIMIT` → approve or dispute). If the client neither approves,
  requests a revision, nor disputes within the review window (default 7
  days), the freelancer may **claim** auto-approval — an explicit
  transition, never a silent timer payment.
- **Dispute** — either party, on a milestone with money in escrow
  (`funded`/`in_progress`/`submitted`/`revision_requested`), with a fixed
  reason list. Opening freezes the milestone and contract (`disputed`);
  approval, funding and cancellation are blocked until it ends. Both parties
  add evidence (note + optional https URL/file ref); only ops review/resolve,
  and a contract party can never review or resolve their own dispute even
  with `isOps`. Withdrawing restores the milestone to its exact prior
  status. Resolution is `release_to_freelancer`, `refund_to_client`, or
  `split` with `freelancerShareBps` 1–9999.

## Honest money

This module never collects or pays money. `fundMilestone` records an
external `escrowRef` from the parent payment system (unique per milestone,
amount must equal the milestone exactly). Releases, refunds and fees are
append-only ledger **instructions** with `status: "recorded"` for the parent
app (payments/wallet) to execute — never reported as paid. Splits are exact
integer minor units: fee = `floor(gross × bps / 10000)` on the freelancer's
share only (never on a client refund), dispute remainder goes to the client,
and net + fee + refund always sums back to the escrowed amount.
`summaryForUser` counts recorded rows only (`source: "recorded_rows_only"`)
and never sums amounts across currencies.

## Kill-switch

Flags: `module`, `gigCreation`, `proposals`, `contracts`, `milestones`,
`disputes`. Disabling requires actor + reason and is audit-logged. Reads,
listings, ledger and audit stay available while disabled; blocked mutations
throw `MODULE_DISABLED` instead of silently succeeding. Safety exits —
pause/close a gig, withdraw a proposal or dispute, mutual cancel, adding
dispute evidence — are gated only by `module`, so switching off new work
cannot trap people in existing work.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains the
matching PostgreSQL schema (up/down, same statuses/category allowlist/money
checks, one-live-proposal and one-live-dispute partial unique indexes) but
it has not been applied to a live database here. `postgres-store.js`
(`PostgresFreelanceStore`, Wave 15 Dev1) is the durable layer beside the
synchronous service over the `packages/db` adapter: `hydrate()` restores
gigs/proposals/contracts/milestones/disputes (evidence re-embedded)/
ledger/audit/kill-switch flags, and write methods persist each record. Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. Tests use a recording fake pool
(`tests/postgres-store.test.js`, 5 tests), no live PostgreSQL claimed. The parent app must wire
HTTP routes, authentication and ops roles (`actorId`/`isOps` are inputs, not
proof of identity), escrow collection and ledger execution via
payments/wallet, file storage behind `deliverableFileRef`, notifications,
identity/age verification, tax/KYC and dispute staffing. Fixed-price only —
hourly billing is deliberately unsupported rather than faked. Nothing here
claims a live marketplace, real escrow, or paid-out earnings.

HTTP is wired (Wave 12 Dev3): `routes.js` (44 routes under `/api/v1/freelance`) mounted by `server/marketplace-wiring.js`; actor comes from the session only, dispute review is `platform.content.moderate`, dispute money resolution is `platform.billing.refund`, and milestones fund only through host-injected `freelanceDeps.verifyEscrow` (none configured = 503, milestone stays `pending_funding`). Proven in `server/tests/marketplace-wiring.test.js`.
