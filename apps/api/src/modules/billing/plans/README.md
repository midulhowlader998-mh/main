# Billing plan (steps 101–105)

Plan catalog: bilingual name, server-side prices, feature limits
(seats / storageBytes / apiCallsPerMonth, `null` = unlimited) and
role entitlements, plus tenant plan-change requests.

- `platform_admin` creates/publishes/deactivates plans (never deletes);
  `tenant_owner` requests a change for their own tenant; `member` reads.
- Price/limits/usage/tenant always come from server/session/host ports —
  client-sent amounts are ignored. A change is `pending_payment` until
  the host confirms a verified provider proof matching the snapshot
  amount+currency exactly. Payment unavailable (default) → honest 503.
- Downgrades below current usage are blocked; unknown usage fails closed.
- Subscriptions hold a snapshot: later plan edits bump `revision` and
  never rewrite a tenant's terms. PATCH needs `expectedVersion` (409 on
  a concurrent edit).
- Routes are a pure handler (`routes.js`); shared wiring/OpenAPI/PROGRESS
  are the Coordinator's. Migration is static-reviewed only, not run on
  live PostgreSQL. No money is held or taken here; no customers/revenue.

Tests: `node --test apps/api/src/modules/billing/plans/tests/*.test.js`
Design/QA/Security: `docs/{architecture,qa,security}/steps-0101-0105-*`.
