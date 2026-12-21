# Reputation link (steps 451–455)

Creator/freelancer reputation computed **only from recorded,
host-verified source events**: review received, work
completed/cancelled, dispute won/lost, on-time/late delivery,
policy violation. Disjoint submodule beside the existing
reputation module, which is read-only for this work and untouched.

## What is real here

- **Verified ingestion only** (`service.js`): the caller (system /
  ops / reputation service role) supplies `sourceType`,
  `sourceRef`, `idempotencyKey`. Subject, counterpart, rating and
  occurrence come from the host `sourcePort.verify(...)` proof,
  which must itself say verified/final/completed for this tenant
  and type. Unbound port → honest 503; unknown source → rejected;
  self-events and party-ingestion rejected; payload score/weight/
  tier/subject/rating/outcome claims rejected loudly. One recorded
  event per source, forever; idempotent replay returns the row.
- **No fake score**: there is no score-setting route and no stored
  score column. Summaries recompute from counted rows under a
  named formula version (`v1` current, `v2` defined): fixed
  weights, 180-day decay half-life (v1), repeat-pair `1/√n`
  diminishing, small-sample shrinkage `n/(n+4)` so few events
  cannot look extreme. No counted events → `score: null`,
  state `new`, never a sample number. Formula switch is ops-only
  with a reason and audit; own/moderator detail can recompute
  under an older version and rows sum to the raw total.
- **Anti-gaming**: third event from the same pair inside the
  window, reciprocal praise, and positive/negative bursts are
  flagged out of the score until a neutral moderator (never a
  party) clears or rejects them with a reason.
- **Appeal & correction**: the subject may appeal an event inside
  the appeal window; it is suspended from the score while live.
  A moderator upholds (event overturned) or rejects (restored);
  one final appeal then goes to a different moderator. A changed
  upstream decision lands as an append-only correction that
  excludes the original row — history is never edited. Events are
  hash-chained per tenant (`verifyChain`).
- **Views**: public profile summary by slug (`slugPort`) and
  proposal comparison / search rank signal are aggregates only —
  new subjects rank as `null`, last, never as a bad score. Own
  detail explains every event (bn/en label, weight, decay,
  repeat index, contribution, status, appeal state, hints) with
  a pseudonymous counterpart ref; counterpart/source ids never
  appear. Screens (`screen.js`) render summary, comparison and
  own detail bn/en with an honest new state and ≥44px targets.
- **Tenant isolation & audit**: every row carries `tenantId`;
  other-tenant reads are `NOT_FOUND`/empty. Every mutation is
  snapshot-rollback, rate-limited, and audited; audit-sink failure
  rolls the whole change back. Errors are stable codes with bn/en
  messages carrying no row data.

## Honest limits

Customers 0, revenue 0, pilot 0 — no sample events or scores are
seeded anywhere. In-memory reference store; `migrations/` is the
PostgreSQL shape (prefixed `reputation_link_*`, FORCE RLS,
composite tenant FKs, no score column) and has **not** run against
a live PostgreSQL. Route factory is not mounted in shared wiring
(Coordinator), and the source/slug ports are not host-bound yet,
so ingestion and public slug reads honestly return 503 until then.
Ring detection covers pair/reciprocal/burst patterns only, not
large coordinated farms. If reputation is ever used in escrow or
payout risk checks, that use must be written in policy — this
module never secretly holds money.

Run: `node --test tests/*.test.js`
