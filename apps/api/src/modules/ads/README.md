# Ads module (digital-only ad campaigns)

Advertisers, campaigns and ads with a human review queue, integer-minor
budget caps, narrow targeting, fraud-guarded impression/click recording and
honest reporting. Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Model

- **Advertiser**: owner, name, optional contact email, `active | suspended`
  (ops suspend/reinstate with reason; suspension stops serving immediately).
- **Campaign**: `draft → pending_review → approved/rejected → active ⇄ paused
  → completed/archived`, plus ops `suspended` (reinstates to `paused`, never
  auto-resumes serving). Pricing `cpc` (pay per valid click) or `cpi` (pay
  per valid impression); the bid is the exact price per billable event.
  CPM is deliberately unsupported rather than faked with fractional minor
  units, and there is no auction or quality-score ranking — eligible ads are
  returned in deterministic creation order.
- **Ad**: headline, optional body, https-only destination URL (no embedded
  credentials), `draft → pending_review → approved/rejected ⇄ paused`,
  `suspended`, `archived`. A campaign activates only with ≥1 approved ad.
- **Review queue**: `submitForReview` submits a campaign with its
  draft/rejected ads; `listReviewQueue()` is oldest-first across campaigns
  and ads. Reviewers cannot review their own advertiser's submissions;
  rejection requires a reason. Editing approved campaign fields (other than
  budget caps) or approved ad creative sends it back to `pending_review`
  and stops serving until re-approved.
- **Budgets**: `totalBudgetMinor` and optional `dailyBudgetMinor` (UTC day),
  all money integer minor units — floats are rejected, never rounded.
  Daily ≤ total, bid ≤ total, currency immutable, budget cannot drop below
  amount already spent. A billable event that would exceed a cap is recorded
  invalid (`budget_exhausted` / `daily_budget_exhausted`), never partially
  charged; spend can never exceed the cap. Reaching the total cap completes
  the campaign automatically. A budget cap is a cap, not collected money —
  funding/payment is the parent app's job.
- **Targeting — category, language, age-band only.** Categories are a fixed
  digital-only list (education, software, online-course, ebook, saas, app,
  game, …; no real estate, gambling, dating or physical goods), languages
  are language codes, age bands are the fixed `18-24 … 55-60` set. Any other
  targeting key is rejected; sensitive attributes (gender, race/ethnicity,
  religion, health, disability, political views, sexual orientation, income,
  precise location, device fingerprint, …) fail with
  `SENSITIVE_TARGETING_FORBIDDEN`. Serving contexts are validated the same
  way, and a restricted axis never matches an unknown context value.

## Events, dedupe and fraud

`recordImpression` / `recordClick` stamp events at **server time** (client
timestamps are never trusted). Viewer/IP keys are stored only as SHA-256
hashes and never returned. Outcomes:

- **Idempotent redelivery**: same client `eventId` + same payload returns
  the original record (`duplicateDelivery: true`) and records nothing new;
  same `eventId` with a different payload is `EVENT_ID_CONFLICT`.
- **`duplicate`**: same viewer + ad + type inside the dedupe window
  (impression 30s, click 60s by default).
- **`invalid`** with a reason: `bot`, `self_traffic` (viewer is the
  advertiser owner), `advertiser_suspended`, `campaign_not_active`,
  `ad_not_approved`, `outside_schedule`, `targeting_mismatch`,
  `no_valid_impression` (a click must reference a prior valid impression by
  the same viewer on the same ad within 30 minutes), `frequency_cap`
  (per-viewer daily cap when set on the campaign), `velocity_exceeded`
  (per-viewer and per-IP impression/click rate limits per advertiser per
  minute), `budget_exhausted`, `daily_budget_exhausted`.
- **`valid`**: billable only when the type matches the pricing model, at
  exactly `bidMinor`.

Invalid and duplicate events are recorded with their reason — they are
visible in reporting, never billable, and never counted as valid traffic.
Thresholds are configurable via the `fraud` constructor option.

## Honest reporting

`campaignReport` / `advertiserReport` count **recorded events only**
(`source: "recorded_events_only"`): valid/invalid/duplicate impressions and
clicks, invalid breakdown by reason, distinct viewer hashes among valid
impressions, exact spend in minor units, per-day and per-ad breakdowns, and
optional `[from, to)` period filtering. No estimates, modelled reach or
invented conversions. CTR is `null` (not 0) when there are no valid
impressions. Spend is never summed across currencies — multi-currency
advertiser reports return `spendMinor: null` in summaries with exact
per-campaign money rows. Reports require the advertiser owner or `isOps`.

## Kill-switch

Flags: `module`, `campaignCreation`, `serving`, `eventIngestion`, `review`.
Disabling requires actor + reason and is audit-logged. With `serving` off,
`eligibleAds` returns `{ servingEnabled: false, ads: [] }` (never backfilled
with house/fake ads); with `eventIngestion` off, recording throws instead of
silently dropping events. Reads and reporting stay available while disabled.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains the
matching PostgreSQL schema (up/down, same statuses/budget/targeting checks)
but it has not been applied to a live database here. The parent app must
wire HTTP routes, authentication and reviewer/ops roles (`actorId`,
`reviewerId`, `isOps` are inputs, not proof of identity), advertiser
funding/payment collection, creative media upload, and bot detection
(`isBot` is an input signal). Nothing here claims a live ad network, real
traffic, or collected payment.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresAdsStore` over the `packages/db` adapter port,
persisting advertisers/campaigns/ads, append-only idempotent events (hash-only viewer identity), audit and current kill-switch flags (history is not stored in the existing schema). Spend stays derived from recorded billable events; no money collection is claimed. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
