# Bundle (steps 476–480)

Several digital products / courses / ebooks sold as one package.
Component prices, ownership and published state come only from the
host-bound `catalogPort`; the seller proposes only the bundle total;
savings = sum of real component prices − bundle price, computed
server-side (client price/savings/allocation claims are rejected).
Allocations are derived in proportion to real component prices and
sum exactly to the bundle price. No physical kind or field; no
sales/revenue/rating/customer-count field exists (customers 0,
revenue 0, pilot 0).

- `service.js` — lifecycle with versioned snapshots, co-seller
  consent, already-owned adjustment (no double grant/charge),
  per-component entitlements and ledger lines, partial refund,
  per-component dispute hold and suspension
- `routes.js` — handler factory, not wired into the shared server;
  the Coordinator binds it plus catalog/consent/payment/entitlement/
  refund/notify ports and `can()` (entitlement port stays unbound by
  default, so purchases stay honestly pending)
- `screen.js` — bn/en bundle detail, builder summary and library,
  honest savings/empty/paused/pending states
- `migrations/0001_bundle.sql` (+ down) — tenant_id + forced RLS;
  not yet run against live PostgreSQL
- `tests/` — service, routes/screen, security, migration-content tests

Design: `docs/architecture/steps-0476-0480-bundle-design.md`.
Existing `../` shop modules are untouched.
