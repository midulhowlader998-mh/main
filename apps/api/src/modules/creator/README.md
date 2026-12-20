# Creator module (publishing, earnings, honest payouts)

Creator profiles, reviewed digital publishing, membership tiers, follows,
earnings with a hold period, and payouts whose state is never overstated.
Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Model

- **Profile** — one live profile per owner, permanent never-recycled handle
  (reserved names rejected), categories/languages, `draft → active ⇄
  suspended → closed`. Drafts are invisible to others; the public view
  carries no owner id, KYC or suspension detail. Closing archives
  published/scheduled content and returns pending review to draft, but
  **never confiscates recorded earnings** — a closed/suspended creator can
  still withdraw what is available. Payout eligibility (KYC) is an ops
  decision (`not_verified | verified | rejected`, verification ref required
  to verify); a creator can never mark themselves eligible.
- **Publishing** — digital kinds only (article, video, audio,
  podcast-episode, ebook, course-lesson, digital-download, template,
  software, image-set, live-session-recording) in a fixed category
  allowlist; physical/shipping/in-person fields fail with `DIGITAL_ONLY`.
  Access is `free`, `paid` (integer minor price + ISO currency) or
  `members` (the creator's own tier, active at publish). Lifecycle:
  `draft → pending_review → published | scheduled | rejected`,
  `published ⇄ unpublished → archived`, ops `taken_down` with reason,
  creator appeal, ops restore **to unpublished** (never straight back
  live). Review is on by default (`requireReview`); the creator can never
  review/take down their own content; rejected content must be edited
  before resubmission. Scheduled content goes live only via the explicit
  `publishDueContents` transition — no silent timer claims a publish
  happened, and suspended profiles are skipped and counted. Paid/members
  bodies (`bodyRef`/`bodyText`) are returned only to owner/ops, for free
  content, or with a parent-verified `entitlementRef`/`membershipRef`; a
  client-supplied `paid` flag is never read. Editing published content
  (including price) never revokes existing buyers.
- **Membership tiers** — monthly/yearly, integer minor price, benefits
  list, `draft → active ⇄ paused → archived`. Price edits require pausing
  first, so active members keep the price they joined at; archiving stops
  new memberships and the parent app honours the paid period.
- **Follows** — follow/unfollow, idempotent, no self-follow. Counts are
  derived from rows only (no fake followers); follower identities are
  never exposed to the creator — there is deliberately no list-followers
  API.
- **No income guarantees** — profile/tier/content copy promising
  guaranteed income (English and Bangla phrases) is rejected at write
  time with `MISLEADING_CLAIM`. Summaries report recorded rows only, per
  currency, with no projected/expected earnings.

## Honest earnings and payout states

This module never collects or pays money and never reports a payout as
paid on its own word.

- **Earnings** are recorded only by the parent system/ops after a verified
  payment (`recordEarning`, source kinds: content-sale, membership, tip,
  live-session, affiliate, bonus). A creator can never credit themselves.
  Idempotent by `sourceRef`: a replayed webhook returns the original row;
  the same ref with different details is a `CONFLICT`. Platform fee
  (default 1000 bps = 10%, max 5000) is snapshotted per earning;
  `fee = floor(gross × bps / 10000)` and fee + net always sums back to
  gross. Earnings sit in `pending_hold` (default 14 days) until the
  explicit `releaseDueEarnings` transition makes them `available`.
- **Payout methods** are tokenised destinations only (`bank`,
  `mobile-banking`, `wallet` + opaque `destinationRef` + masked `last4`).
  Raw account/card/IBAN/PIN fields are rejected with
  `RAW_SECRET_REJECTED`. A method must be verified by ops/system (never
  by its owner) before it can receive a payout; the creator-facing list
  hides the destination token.
- **Payout lifecycle**: `requested → approved → processing → paid |
  failed`, plus `requested/approved → rejected | cancelled`. Requesting
  requires verified eligibility, a verified method, the minimum amount
  (default 1000 minor) and enough *available* balance (held, reserved and
  debit-covered amounts are explained in the error), and reserves earnings
  FIFO into traceable allocations. `startPayoutProcessing` records the
  licensed provider's reference — an instruction, **not** a payment; the
  creator-facing state stays `processing`. `paid` is reachable **only**
  from `processing`, only by system/ops, only with the provider's
  `confirmationRef` and an exactly matching amount/currency
  (`AMOUNT_MISMATCH` otherwise, state unchanged). Confirming from
  `requested`/`approved` is `INVALID_STATE` — no shortcut to "paid".
  Replays with the same confirmation ref are idempotent; a different ref
  on a paid payout is a `CONFLICT`. Failed/rejected/cancelled payouts
  release their reservation in full, so the money is visibly available
  again. A `processing` payout cannot be cancelled — its outcome is
  genuinely unknown until it resolves paid/failed — and
  `listStuckPayouts` reports ones older than the threshold (default 72h)
  for operators instead of auto-paying or auto-failing them.
- **Reversals** (refund/chargeback, system/ops only): the unpaid portion
  is reversed; any portion already paid out becomes an open **debit**
  against future earnings, shown as `debitMinor`/`shortfallMinor` — never
  a negative "available", never rewritten history. New earnings cover the
  debit first; only the excess is withdrawable, and a payout that covers
  a debit consumes it on confirmation. Earnings reserved by a live payout
  cannot be reversed until that payout resolves (`EARNING_RESERVED`).
- **Balances** (`balanceFor`, `summaryForCreator`) are derived from
  recorded rows only (`source: "recorded_rows_only"`), always per
  currency — amounts are never summed across currencies.

## Kill-switch

Flags: `module`, `publishing`, `memberships`, `earnings`, `payouts`,
`follows`. Disabling requires ops + actor + reason and is audit-logged.
Reads, listings, balances and audit stay available while disabled; blocked
mutations throw `MODULE_DISABLED` instead of silently succeeding. Safety
exits are gated only by `module`, so switching off new work cannot trap
people or money: unpublish/archive/withdraw-from-review, pause/archive a
tier, unfollow, close a profile, cancel a payout request, release due
earnings, reverse an earning, and resolve an in-flight payout as
paid/failed all keep working when their sub-flag is off.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains
the matching PostgreSQL schema (up/down, same statuses/allowlists/money
checks, unique handle/source-ref/provider-ref, one-live-profile and
idempotency indexes, and schema checks that `processing` needs a provider
ref and `paid` needs a confirmation ref) but it has not been applied to a
live database here. `postgres-store.js` (`PostgresCreatorStore`, Wave 16 Dev3) is the durable layer beside the synchronous service over the `packages/db` adapter: `hydrate()` restores profiles/tiers/contents/follows/earnings/methods/payouts (allocations re-embedded)/debits/audit/kill-switch flags, earning inserts dedupe on `sourceRef`, and write methods persist each record. Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. Tests use a recording fake pool (`tests/postgres-store.test.js`, 5 tests), no live PostgreSQL claimed. The parent app must wire HTTP routes, authentication
and ops roles (`actorId`/`isOps`/`isSystem` are inputs, not proof of
identity), payment collection and webhook verification before
`recordEarning`, entitlement/membership checks behind the refs, KYC and
payout-method verification, the licensed payout provider behind
`processing → paid/failed`, file/object storage behind `bodyRef`,
notifications, tax reporting and moderation staffing. Nothing here claims
a live creator marketplace, real subscribers, or paid-out earnings.

HTTP is wired (Wave 12 Dev3): `routes.js` (59 routes under `/api/v1/creator`) mounted by `server/marketplace-wiring.js`; actor comes from the session only, content review is `platform.content.moderate`, payout eligibility/approval `platform.wallet.operate`, earnings/payout execution `platform.payment.operate`, and paid bodies unlock only via host-injected `creatorDeps.entitlementFor` (none configured = locked). Proven in `server/tests/marketplace-wiring.test.js`.
