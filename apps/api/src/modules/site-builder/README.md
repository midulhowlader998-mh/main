# Site-builder module (universal digital site foundation)

WordPress-like foundation for any digital site: sites from templates, custom
content types with typed fields, taxonomies/terms, entries with an editorial
workflow, block-based pages, menus, SEO meta, custom domains, blueprint
export/import, rendering, audit log and a kill-switch. Plain JS ESM, no
dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Templates (16, digital-only)

`blog`, `portfolio`, `company`, `landing-page`, `jobs` (remote/online only),
`directory` (online services), `classified-digital` (digital items only),
`booking` (online sessions), `membership`, `podcast`, `wiki`, `helpdesk`,
`newsletter`, `digital-store` (downloads/licences/access/subscriptions),
`online-event`, `documentation`. Each seeds content types, taxonomies, draft
pages (incl. homepage) and a main menu.

Deliberately absent — and rejected if requested as a kind: physical goods,
real estate, restaurants, hotels, dating, gambling and a public social feed.
Digital-only is enforced in three places: the template catalog has no such
kind; `digitalOnlyErrors()` rejects forbidden kinds and non-digital
`delivery-type` / `fulfilment` / `location-type` / `service-mode` /
`event-mode` values on any entry (including user-defined types); the SQL
migration repeats those checks as `CHECK` constraints. Free text is not
policed — a blog may still write about hotels.

## Model

- **Sites**: immutable slug (reserved names blocked), owner + members with
  roles `owner > admin > editor > author > viewer`, `draft → published`
  (requires a published homepage), ops `suspended`, audience minimum age
  18–60. Custom domain attach yields a DNS TXT token and stays
  `pending_dns` until an injected external checker confirms it — never
  assumed verified.
- **Content types**: up to 60 typed fields (`text`, `richtext`, `number`,
  `integer`, `boolean`, `date`, `datetime`, `url`, `email`, `select`,
  `multiselect`, `image`, `file`, `relation`, `money` as integer minor units
  + ISO currency, `rating`, `color`), required/unique/min/max/length rules,
  attached taxonomies, hierarchical flag, `requiresDigitalDelivery`. Fields
  with values cannot be removed or re-typed; types with entries cannot be
  deleted.
- **Taxonomies/terms**: flat or hierarchical, slug-unique, cycle-proof
  reparenting, deletion detaches from entries.
- **Entries**: `draft → in_review → published` (editors publish; authors edit
  only their own), scheduled publishing + `publishDue()`, archive/restore,
  revisions with restore, visibility `public` / `members` / `private`,
  per-type slug uniqueness, SEO validation, parent entries for hierarchical
  types. Public queries never leak drafts/private content or unpublished
  sites.
- **Pages/blocks**: 33 block types (hero, features, pricing, faq, form,
  content-list, podcast-player, booking-widget, membership-gate,
  helpdesk-search, wiki-nav, job-list, directory-search, classified-list,
  columns, embed, download, …) with per-block prop validation, nesting/count
  caps, no raw HTML/event handlers, https-only URLs, embed host allowlist,
  forms without password/payment fields. Menus validate page/url targets.
- **Render** (`render.js`): resolves dynamic list blocks against the public
  query, locks membership gates for non-members, emits escaped HTML for
  basic blocks and explicit placeholders for interactive blocks — no fake
  content.
- **Blueprints**: export/import whole sites; imported content always lands
  as drafts on a draft site.
- **Kill-switch**: flags `module`, `siteCreation`, `publishing`,
  `publicRendering`; disabling requires actor + reason and is audit-logged.
  Reads/exports stay available while disabled.
- **Limits**: configurable caps (sites/owner, entries, types, taxonomies,
  terms, pages).

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains the
matching PostgreSQL schema (up/down) but it has not been applied to a live
database here. The parent app must wire HTTP routes, authentication,
membership/payment checks (`isMember` is an input, not proof of payment),
media upload/storage, form submission handling, DNS lookups for domain
verification, and scheduling of `publishDue()`. Nothing here claims a live
site, verified domain or completed payment.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresSiteBuilderStore` over the `packages/db` adapter port,
persisting sites (with suspension state), taxonomies/content types/terms/pages/menus, entries with term links + revisions, audit and kill-switch history. Migration `0002_site_builder_pg_adapter.sql` adds the suspension columns and `sb_kill_switch_history` the 0001 schema lacked. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
