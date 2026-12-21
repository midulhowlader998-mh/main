# Communication notice (steps 256-260)

Institution notices with a server-resolved target audience
(all / role / class / section, optional role filter on class/section),
draft → publish → withdraw, urgent marking, attachments by verified
file reference, expiry, and read receipts. Plain JS ESM, no
dependencies, in-memory reference store; `migrations/` mirrors it in
PostgreSQL (not yet run live).
Design/QA/Security: `docs/architecture|qa|security/steps-0256-0260-*.md`.

Run: `node --test tests/*.test.js` (20 tests)

## Rules

- Audience descriptors are resolved on the server against host-session
  claims (guardian = child's classes/sections, teacher = taught
  classes); the client never expands the audience. One class's notice
  is `NOT_FOUND` to another class, and students/guardians never see
  the target list.
- Authors: owner/admin/staff/teacher. Staff cannot target
  institution-wide or leadership audiences; teachers only their own
  classes/sections and never urgent. Publishing always needs an
  owner/admin, and a teacher/staff draft cannot be published by its
  own author account (responsible review before it reaches children).
  No automated content classifier exists or is claimed.
- Published text is locked — withdraw and issue a new notice.
  Withdrawn notices vanish for the audience (dead link) but history
  and read receipts stay for managers. Double publish is a 409.
  Drafts can be discarded; published notices never hard-delete.
- At least one complete language (bn or en title+body); screens fall
  back to the language that exists. Body is plain text, HTML-escaped.
- Attachments are file references with an allowlist (pdf/png/jpeg/
  webp/txt, extension must match mime, ≤5 MB, ≤5 files); executables,
  HTML and SVG are rejected. Existence/tenant/scan proof is the host
  `attachmentChecker` port; class/section existence is the host
  `audienceChecker` port, re-checked at publish. Without the ports
  those checks are honestly not performed.
- Read receipts: only someone actually in the audience can mark read,
  twice is one row. Author sees aggregate counts; the individual
  who-read list is manager/ops only. Publish writes a pending
  notification outbox intent — delivery is the host's job, never
  claimed sent.
- Create is idempotent by `idempotencyKey`; edits accept
  `expectedVersion`. Every mutation writes audit; a failing host
  audit sink rolls the mutation back (`AUDIT_UNAVAILABLE`).
  Mutations are rate-limited per actor (120/min).

## HTTP

`routes.js` is a pure handler (12 routes under
`/api/communication/`); actor/tenant come from the host session
argument, payload role/tenant/status fields are dropped. Shared
wiring/OpenAPI are the Coordinator's — not live until wired.
