# Website draft (steps 231-235)

An institution's public-site draft for every institution type
(kindergarten → university/polytechnic/coaching/custom): 8 default
pages with honest empty bodies, theme choice (tokens only), real
institution facts with source/sync time, preview (authenticated or
short-lived hashed token), and pre-publish review. The draft is never
public — only an ops-approved immutable snapshot is served. Plain JS
ESM, no dependencies, in-memory reference store; `migrations/` mirrors
it in PostgreSQL (not yet run live). Design/QA/Security:
`docs/architecture|qa|security/steps-0231-0235-*.md`.

Run: `node --test tests/*.test.js` (24 tests)

## Rules

- One draft per `(tenant, institution)`; create and publish-request
  are idempotent by `idempotencyKey`; edits accept `expectedVersion`
  (two editors cannot silently overwrite each other). No hard delete;
  unpublish keeps draft and history.
- Facts (name/contact/classes/subjects) carry `source` + `syncedAt`
  and are separate from editable page text; empty facts stay empty —
  no invented teachers, results or claims. Placeholder text
  (lorem/TODO/XXX) blocks publishing.
- Theme switch or retirement never touches text/facts; preview falls
  back with a warning. Retired/unknown themes cannot be selected.
- Publish: owner/admin requests (snapshot frozen, edits locked),
  only ops approves/rejects; the requester can never approve.
  Checklist blocks on missing name/contact, empty home page,
  unavailable theme, placeholder text, consent-less minor photos.
- Media: own-tenant only, https, png/jpeg/webp, ≤5MB, alt text
  required; photos of minors need a consent reference.
- Page text is plain text: raw HTML/script/event handlers/
  `javascript:` are rejected; screens escape everything.
- Preview tokens: random, stored as SHA-256 hash only, ≤30 min,
  revocable, bound to draft version (edits kill old links).
- Permissions: owner/admin manage + request publish; editor/staff
  edit pages; teacher reads/previews; student/guardian see nothing
  (`NOT_FOUND`); ops reads and reviews, never edits. Cross-tenant is
  always `NOT_FOUND`. Every mutation audits; a failing host audit
  sink rolls the change back. Rate limits: 120 mutations/actor/min,
  30 preview-token attempts/caller/min.

## HTTP

`routes.js` is a pure handler (21 routes under `/api/site/`); actor/
tenant come from the host session argument, payload role/tenant/status
fields are dropped. Shared wiring/OpenAPI are the Coordinator's — not
live until wired. Real media upload, consent-document verification,
facts sync from institution/class/subject modules and domain/DNS are
host/Coordinator work.
