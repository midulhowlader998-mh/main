# Portfolio module (projects, CV, public site)

A person's professional identity page: profile, projects, CV entries and
skill claims, published as a public site from an immutable snapshot.
Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Model

- **Portfolio** — one active portfolio per owner; immutable-after-first-
  publish slug (reserved names blocked, slugs never reused even after
  archiving, so a public link cannot be re-registered by an impersonator).
  Display name, headline, bio, location, avatar file ref, https links
  (fixed kinds), theme (`minimal|classic|modern|academic|creative`) and
  ordered visible/hidden sections (`about|projects|cv|skills|contact`).
  Lifecycle: `draft → published ⇄ unpublished`, ops `suspended`,
  `archived ⇄ draft`. Completeness is counted from present fields only.
- **Project** — title/slug (unique per portfolio, auto-derived with
  suffixing), summary, description, role, skills, https live/repo URLs,
  media (https URL xor file ref, alt text required), real calendar dates
  (`end ≥ start`, `current` excludes an end date), featured, sort order,
  `public|private` visibility. `draft → published → draft`, `archived`.
  Publishing a project requires a summary and at least one skill.
- **CV entry** — `experience|education|certification|award|publication|
  language|volunteering|course`; organization, dates, highlights, level
  (required for languages), credential id/https URL, certification-only
  expiry date. Same lifecycle/visibility as projects.
- **Skill claim** — unique normalised name, level
  (`beginner|intermediate|advanced|expert`), years 0–60, visibility.

## Honest provenance

Everything an owner writes is `self_reported`, and owners are rejected if
they try to set verified fields. `platform_verified` requires an ops
verifier, `institution_confirmed` an institution actor; both require a
non-owner actor and an evidence reference, and the SQL migration repeats
the rule as a `CHECK` (`verified_by <> owner_id`). Editing a verified
item's substance (title, dates, credential, level, …) resets it to
`self_reported`; cosmetic edits (sort order, visibility) do not.
Verification can be revoked by ops/institution with a reason, never by
the owner. Rendered pages and CV exports label every item's provenance.

## Site publish (snapshot, not live rows)

`publishSite` requires a headline, a bio of ≥40 characters and at least
one published public project or CV entry in a visible section. It freezes
an immutable snapshot — visible sections only, published+public items
only, contact fields only where the owner opted in — with a publish
version and the SHA-256 of its canonical content. Later edits, drafts,
private items and contact changes never leak into the public site or
public CV until the owner republishes; republishing identical content is
a no-op (`unchanged: true`), not a fake new version. `previewSite` shows
the would-be snapshot and whether unpublished changes exist.
`unpublishSite`, archiving and ops suspension take the site offline
immediately; restoring a suspension lands on `unpublished`, so an old
snapshot never silently goes live again. Public reads of a
draft/unpublished/suspended/archived slug return `NOT_FOUND` — existence
is not leaked. `listPublicPortfolios` reads snapshots only (skill/text/
theme filters, paginated) and never exposes contact details.

Contact email/phone are **private by default**; `showEmail`/`showPhone`
are explicit per-field opt-ins and still only take public effect on
republish.

## CV export & rendering

`exportCv` (owner) returns structured JSON from recorded entries —
published items including private ones, drafts only with
`includeDrafts: true`. `exportPublicCv(slug)` reads the published
snapshot only. `renderCvText` renders plain text with provenance labels;
no PDF is generated or claimed. `renderPublicSiteHtml` renders a
standalone page from a snapshot with all owner text HTML-escaped and
non-https links dropped — no raw HTML, scripts or event handlers.

## Reports & moderation

Anyone except the owner can report a portfolio (fixed reason list, one
open report per reporter). Only ops resolve (`dismiss|suspend`); the
owner can never resolve a report on their own portfolio, even with
`isOps`. Reporters can withdraw their own report. Every mutation is
audit-logged (owner/ops readable).

## Kill-switch

Flags: `module`, `profileCreation`, `projects`, `cv`, `publishing`,
`verification`, `reports`. Disabling requires actor + reason and is
history-logged. Reads, public sites, CV export and audit stay available
while disabled; blocked mutations throw `MODULE_DISABLED` instead of
silently succeeding. Safety exits — unpublish site/project/CV entry,
archive, hide contact, remove a skill, withdraw a report — are gated
only by `module`, so switching off new work cannot trap a person with a
public page they want taken down. (Showing contact is the opposite of a
safety exit and is gated by `publishing`.)

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains
the matching PostgreSQL schema (up/down, same statuses, provenance and
contact checks, one-active-portfolio and one-open-report partial unique
indexes, snapshot table) but it has not been applied to a live database
here. `postgres-store.js` (`PostgresPortfolioStore`, Wave 16 Dev3) is the durable layer beside the synchronous service over the `packages/db` adapter: `hydrate()` restores portfolios (latest immutable publish snapshot + history re-attached)/projects/CV/skills/reports/audit/idempotency/kill-switch flags (migration 0002 adds the last two tables), and write methods persist each record. Not yet wired into the live service; tests use a recording fake pool (`tests/postgres-store.test.js`, 5 tests), no live PostgreSQL claimed. The parent app must wire HTTP routes, authentication and ops/
institution roles (`actorId`/`isOps`/`institutionId` are inputs, not
proof of identity), file storage behind `avatarFileRef`/`media.fileRef`,
DNS/hosting/TLS for the public site, notifications, and real identity/
credential checking behind `evidenceRef`. Nothing here claims a live
website, a verified identity, or a generated PDF.

HTTP is wired (Wave 12 Dev3): `routes.js` (41 routes under `/api/v1/portfolio`) mounted by `server/marketplace-wiring.js`; actor comes from the session only, verify/report/suspend are `platform.content.moderate`, and `institution_confirmed` provenance needs host-injected `portfolioDeps.institutionFor` (none configured = fails closed). Proven in `server/tests/marketplace-wiring.test.js`.
