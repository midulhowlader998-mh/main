# Portfolio items (steps 456–460)

Work samples a freelancer/creator shows before a buyer picks a proposal.
Standalone submodule beside the portfolio core: imports nothing from
existing modules, no shared files touched. Plain JS ESM, no
dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Model

- **Item** — bn/en title, description and own role (at least one
  language each), category, skills, `public|private` visibility, source
  (`personal|external|platform_completed`), owner order.
  `draft → published ⇄ hidden`, `moderation_hidden` (moderator only),
  `archived`. Public list: only `published + public` + unflagged.
- **Rights declaration** — required on every item: basis
  (`own_work|licensed|client_work_with_permission|collaborative`),
  explicit consent, permission note unless solely own work. The note is
  owner/moderator-only; the public sees only the basis label.
- **Verified badge** — `verified_platform_work` comes only from the
  host `verifiedWorkPort` confirming the completed work belongs to this
  tenant and owner. Unbound port → the platform-completed claim fails
  `503`; external/personal work is labelled self-declared. Self-set
  badge/rating/earnings fields are rejected; no amounts are stored.
- **Client privacy** — a client name is stored/shown only with client
  consent; confidential platform work needs port consent to publish.
- **Media** — only through `filePort.inspectFile` (kind/mime allowlist,
  size cap, clean scan, metadata stripped, content hash). Unbound →
  `503`, nothing accepted. Public views carry no raw file ref or direct
  link; `getMediaAccess` re-checks visibility per request, so
  hidden/draft/private/moderation-hidden media 404s by direct path too.
  Removing media never leaves a broken image on the public screen.
- **Duplicates** — same sample again for the same owner → `409`. Same
  media hash under another owner in the tenant → rights-review flag,
  publish blocked (published item pulled to hidden) until a moderator
  clears it with a reason; the other owner is never revealed.
- **Reports** — anyone except the owner; one open report per reporter;
  evidence hashes snapshot at report time; editing pauses while a
  report is open (hide/archive stay open as safety exits). Moderators
  dismiss or hide; restore lands on `hidden`, never silently published.
- **Privacy/tenant** — every access checks tenant; cross-tenant item,
  list, media, report and audit are `404`/empty. Contact details are
  never stored and are scanned out of all text. Audit is append-only
  with bn/en messages and no item text. Notifications are outbox
  `pending_host_delivery`, never claimed sent.

## Honest limits

In-memory reference implementation; `migrations/` holds the matching
PostgreSQL schema with row-level tenant isolation, not applied to any
live database here. The host must wire the route factory, session
tenant/actor/moderator role, file storage/scanning behind `filePort`,
and completed-work records behind `verifiedWorkPort`. Customers 0,
revenue 0, pilot 0 — no sample, badge or figure is fabricated.
