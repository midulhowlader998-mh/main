# Reputation module (portable trust)

One reputation per subject, portable across every surface (commerce,
learning, community, creator, developer, general). Dependency-free plain
JS ESM, like the developer module. Parent app wires HTTP/auth and passes
`actorRole` from the authenticated session — never from the request body.

## What is real here

- **Append-only hash-chained ledger** (`ledger.js`): every event gets a
  sequence number and `hash = sha256(canonical(entry incl. prevHash))`.
  Entries are frozen; there is no update/delete API. Corrections are new
  entries (`event_reversed`, `event_rejected`, `sanction_lifted`,
  `event_cleared`) that change how an earlier entry counts. `verifyChain`
  detects edits, deletions, insertions and reordering. Idempotency keys make
  retries safe and conflicting reuse an error.
- **Score** (`score.js`): 0–1000, neutral 500, `500 + 500·tanh(raw/50)`.
  Fixed per-type weights (never caller-supplied, so nobody can mint trust);
  review weight from the 1–5 rating. Contributions decay with a 180-day
  half-life, repeat contributions from one actor diminish as `1/√n`,
  verification counts once, an active sanction caps the score at 299.
  Returns tier (`new|emerging|established|trusted|exemplary|at_risk`),
  confidence from distinct-actor volume, per-context breakdown and counts.
- **Anti-gaming** (`anti-gaming.js`): self-review/endorsement/transaction
  rejected; duplicate actor+subject+type+reference rejected; peer events
  must reference a real interaction; velocity limits (actor/day,
  actor→subject/day) rejected; reciprocal praise, 3-cycles and positive
  bursts are **flagged** — appended for audit but excluded from the score
  until a moderator (not a party to the event) clears them.
- **Disputes** (`disputes.js`): `open → under_review → upheld|rejected|
  withdrawn`, loser may appeal once → `final_upheld|final_rejected`.
  Subject-only opening, 90-day window, one active dispute per event, no
  self-adjudication, reasons required. The event is suspended from the
  score while a dispute is live, excluded for good if upheld, restored if
  rejected. Every step is also written to the ledger.
- **Badges** (`badges.js`): derived from ledger+score, never hand-granted.
  Verification/first-transaction are permanent; the rest revoke when
  criteria stop holding, so a badge always means "true now".
- **Privacy + portability** (`privacy.js`): visibility
  `public|members|private` (default members), badge hiding, per-context
  visibility. Public views are aggregates only — actor ids and raw events
  are never exposed. With explicit opt-in, the subject can export a signed,
  expiring portable credential (HMAC-SHA256, aggregates only) that another
  surface can verify offline with `verifyCredential`. Verification fails
  closed: a missing/short secret verifies nothing, `exp` is mandatory, the
  token must have exactly two parts, and callers may bind
  `expectedSubject`/`expectedIssuer`/`expectedAudience`.
- **Kill-switch**: `setEnabled(false, {by, reason})` stops all writes and
  credential issuance; score/profile reads keep working so surfaces degrade
  to read-only trust instead of breaking.
- **Explanation** (`explanation.js`, `presentation.js`, steps 61-65):
  `getExplanation(subjectId, {viewerId, viewerRole})` gives the subject
  (or ops/moderator) every ledger row with bn/en labels, weight, decay,
  repeat divisor, contribution, status (counted / flagged / disputed /
  rejected / reversed / lifted) and appeal guidance; row contributions
  sum to the displayed raw score (`totals.matches`). The subject sees a
  pseudonymous `actorRef`, never actor ids, reference ids or metadata.
  An empty ledger says 500 is the neutral start, not an earned score.
- **Defamation/appeal safeguards** (steps 61-65): one dispute per event
  ever (no suspend/withdraw/reopen cycle), meaningful reasons
  (10-1000 chars) for disputes/decisions/appeals, appeal within 30 days
  to a different final adjudicator, negative-burst (brigading) and
  retaliatory-negative flagging, moderation only of flagged events and
  only once, bookkeeping entries cannot be forged via `recordEvent`,
  target-subject/type integrity, server-assigned timestamps
  (backdating refused; historical import is explicit + system/ops),
  flat-scalar metadata with PII-shaped keys refused. `actorRole`, when
  supplied to moderation/dispute-decision/kill-switch calls, is
  enforced in the service; `routes.js` (reputation-owned, not yet
  mounted by shared wiring) always supplies it. Migration 0002 adds
  RLS deny-all, one-dispute-per-event and reason checks in SQL.

## Honest limits

Storage is an in-memory reference implementation (Maps/array); the
migration in `migrations/` is the production shape — swap the store keeping
the same transitions, and serialize appends (the hash chain needs a single
writer or a locked `seq` allocation). Ring detection covers reciprocal
pairs and 3-cycles within a window, not large coordinated farms — that
needs graph analysis over the full ledger plus account-age/IP/device
signals owned by identity, which this module deliberately does not fake.
Weights, half-life and limits are defaults to tune with real data, not
proven optima. The credential is HMAC (shared secret), not asymmetric
signing; move to Ed25519 if third parties must verify without the secret.

Run: `node --test tests/*.test.js`

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresReputationStore` over the `packages/db` adapter port,
persisting the append-only hash-chained ledger (hydrate verifies the chain and refuses a broken one), disputes, badges, privacy settings and module state. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
