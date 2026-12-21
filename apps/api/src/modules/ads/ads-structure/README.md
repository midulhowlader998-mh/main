# Ads structure (steps 516–520)

Clearly labelled advertising: campaign creation, approval gate,
budget caps, adult-only category/language/age-band targeting,
honest impression/click counting and recorded-events-only reporting.
Plain JS ESM, no dependencies, in-memory reference store. This is a
new sub-module beside the existing ads module; nothing existing was
changed, and shared wiring/OpenAPI remain the Coordinator's.

- **Always labelled**: every serve response carries `isAd: true`,
  the mandatory label `{bn: "বিজ্ঞাপন", en: "Advertisement"}` and the
  advertiser's name. No unlabelled path, no house/fake backfill —
  an empty slot is an honest empty result and never breaks the page.
- **Children never targeted, never served**: age bands start at 18
  (younger bands / child audience rejected), `child_learning`,
  `exam_session`, `checkout` and `login` are ad-free placements that
  campaigns cannot even select, and a child/unknown-audience viewer
  is served nothing. Sensitive targeting attributes are rejected
  and never stored; advertisers receive counts only, never personal
  data.
- **No fake impressions/clicks**: serving reserves a one-time,
  expiring, hash-stored token bound to tenant+viewer+campaign;
  an impression counts only on confirmation by the same viewer,
  once; a click counts only against a confirmed valid impression,
  once. Duplicates/invalid events are recorded with reasons and are
  never billable. Reports count recorded events only; CTR is `null`
  with no valid impressions; no reach estimates or conversions.
- **Payment port honestly unbound**: budgets are integer-minor caps,
  not collected money. Funding goes through an injected payment
  port; with none bound, funding and campaign start fail
  `PAYMENT_NOT_BOUND` (503). Spend never exceeds funded amount or
  budget cap; an event that would exceed either is recorded
  invalid, never partially charged.
- **Approval gate**: `draft → pending_review → approved/rejected →
  active ⇄ paused → ended`, plus reviewer suspension. Reviewers
  cannot approve their own campaign; rejection needs a reason code;
  editing approved creative re-enters review and stops serving.
- **Tenant isolation**: tenant/role/audience come only from the host
  actor. Cross-tenant access is the same `NOT_FOUND` as a missing
  record; `platform_admin` report reads are audited (bn/en). Viewer
  identity is a tenant-scoped SHA-256 hash, never returned.
- Viewer controls: hide an advertiser, report an ad. Serving
  kill-switch returns honest empty slots.

Routes: `POST /ads/campaigns`, `GET /ads/campaigns`,
`POST /ads/campaigns/:id/submit|fund|start|pause|end`,
`PATCH /ads/campaigns/:id/creative`,
`GET /ads/campaigns/:id/report`, `GET /ads/serve`,
`POST /ads/impressions`, `POST /ads/click`, `POST /ads/hide`,
`POST /ads/report-ad`, `GET /admin/ads/queue`,
`POST /admin/ads/:id/approve|reject|suspend`,
`POST /admin/ads/serving`.

Honest limits: **not wired** into shared routing/OpenAPI/PROGRESS
(Coordinator). Reference state is per-process in memory; SQL in
`migrations/0001` (`ad_structure_*` tables, FORCE RLS) has NOT been
run against a live PostgreSQL here. The payment collector, bot
detection signal and audience declaration are the host's. Customers
0, revenue 0, pilot 0 — no real advertising or income is claimed.

Run: `node --test tests/*.test.js`
