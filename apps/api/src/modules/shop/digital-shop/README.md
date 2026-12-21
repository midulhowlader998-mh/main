# Digital shop storefront (steps 381–385)

Digital-only shop structure: stores, settings, categories, listings
(course/book/template/plugin/service) behind seller-verification and
listing-review gates, plus purchase intents that stay `pending_payment`
until the host binds real payment + entitlement ports. No physical-goods
field exists; no sales/revenue/rating/customer-count field exists
(customers 0, revenue 0, pilot 0).

- `service.js` — rules, tenant isolation, review gate, honest pending state
- `routes.js` — wired by the Coordinator
  (`wiring-steps-0366-0390.js`, gate `tenant.resource.read`);
  reviewer names map per request from real tenant grants
  (tenant.content.moderate / tenant.audit.read, no new RBAC
  code); payment/entitlement ports stay unbound by default
- `screen.js` — bn/en storefront + settings screens, honest empty states
- `migrations/0001_digital_shop.sql` (+ down) — tenant_id + forced RLS;
  not yet run against live PostgreSQL
- `tests/` — service, routes/screen, security, migration-content tests

Design: `docs/architecture/steps-0381-0385-digital-shop-design.md`.
Existing `../` shop module (orders/escrow/refunds) is untouched.
