# Empty states (steps 361-365)

Honest empty states for every list screen: why there is nothing and
what the real next step is, in Bangla and English. Never demo data.

States are distinct and never collapsed: `empty`, `filtered_empty`,
`blocked`, `error`, `no_permission`, `loading` (plus `ready` when
real items exist). Classification order in `service.js`:
error → blocked → no_permission → loading → ready → filtered/empty.
A failed load is never shown as empty; a no-permission answer is
identical whether or not data exists behind it.

- `registry.js` — `EmptyStateRegistry` templates + validation
  (both locales mandatory, internal next-action href only, no
  digits/demo wording in copy).
- `service.js` — classification, tenant-override isolation,
  `honestPlaceholder`, admin catalog (counts/scope, no tenant ids).
- `routes.js` — factory, wired by the Coordinator
  (`wiring-steps-0341-0365.js`): `GET /api/ui/empty-states/{context}`,
  `GET /api/admin/empty-states/templates`. No write route. Host
  passes server-checked facts; query role/tenant/count are ignored.
- `screen.js` — `EmptyState` screen model: text label (not
  colour-only), role=status/alert, aria-live, aria-busy on loading,
  44px touch target, mobile wrap/cap.
- `migrations/0001_empty_states.sql` (+ down) — mirror tables with
  RLS. Not yet run against live PostgreSQL in this workspace.

Wiring (Coordinator, done): session actor, template resolution
with `listFacts:false` declared in portsBound, admin catalog
platform-admin only. Live PostgreSQL migration/RLS not proven.
