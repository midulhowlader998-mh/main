# Fraud prevention (steps 511–515)

Rule-based, explainable risk evaluation for fake accounts, card
testing, coupon abuse, self-dealing reputation inflation and mass
registration — with honest signals, privacy minimisation, and **no
automated punishment**.

- Signals are minimal and provenance-bound: enumerated code + coarse
  bucket (`low|elevated|high`) + declared trusted source. Raw IP,
  email, phone, card data, device fingerprint, precise location and
  content are rejected as extra fields and have no storage column.
  The subject is kept only as a tenant-scoped SHA-256 hash. A missing
  signal is unknown, never risk; no signals is never claimed as proof
  of honesty. No ML/black-box score: versioned weights/thresholds,
  snapshotted onto every assessment so old decisions stay explainable.
- Strongest automated outcome is a reversible, action-specific
  `hold_for_review` (or `step_up_challenge`). There is no ban,
  account-closure, fund-seizure, reputation-deduction or permanent
  outcome anywhere in the module — not for the evaluator, not for a
  reviewer, not addable through rule patching, not representable in
  the SQL enums. Holds require human review; upholding requires
  stated evidence; the subject can appeal, decided by a different
  reviewer than the one who upheld/escalated.
- Fairness guards: weak signals alone (shared-network density, new
  account) can at most challenge, never hold, and their weights are
  capped by rule. Payment-failure signals during a provider outage
  and shared-network density on a known institution network are
  excluded, with the exclusion recorded.
- Tenant isolation: tenant/role only from the host actor; body fields
  for tenant/role/score are rejected. Tenant-scoped reviewers and
  subjects touching another tenant's record get the same `NOT_FOUND`
  as a missing record. `platform_admin` is global and every queue
  read is audited (bn/en audit messages, no raw subject).
- End users cannot call evaluation or read rules (no threshold
  probing); the subject view/screen shows only generic state and the
  appeal path — no score, weights, thresholds or signal detail.
- Explicit failure: invalid input rejected, audit-port failure blocks
  the state change, a full record store refuses new evaluations
  instead of dropping pending reviews, idempotent evaluation/appeal.
- Retention: `purgeSignalDetail` strips signal detail from closed
  records before a host-supplied cutoff; open cases are never purged
  and decision/rule-version/reason codes remain.

Routes: `POST /internal/risk/evaluate`,
`POST /internal/risk/:id/challenge-result`, `GET /admin/risk/queue`,
`POST /admin/risk/:id/release`, `POST /admin/risk/:id/review`,
`POST /admin/risk/:id/appeal-decision`, `GET|PATCH /admin/risk/rules`,
`GET /risk/assessments/:id`, `POST /risk/assessments/:id/appeal`.

Honest limits: **not wired** into shared routing/OpenAPI/PROGRESS
(Coordinator). Signal producers (registration/payments/coupons/
ledger/reputation aggregates) are the host's — this module judges
declared buckets, it does not collect raw behaviour and cannot verify
a producer's honesty. Reference state is per-process in memory; SQL
in `migrations/0001` (`risk_signals`, `risk_assessments`, `risk_rules`,
`risk_actions`, `risk_reviews`, FORCE RLS) has NOT been run against a
live PostgreSQL here. Customers 0, revenue 0, pilot 0 — no real fraud
prevented is claimed.

Run: `node --test tests/*.test.js`
