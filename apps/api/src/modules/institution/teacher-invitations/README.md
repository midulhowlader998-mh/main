# Teacher invitations (steps 226-230)

Institution owner/admin invites a teacher by email or account, with
a proposed role (`teacher` / `assistant_teacher` /
`department_head`) and subject duties; only the invited person,
signed in as themselves, can accept or decline. Accepting creates
an `institution_members` row that stays restricted — no
child/student data — until identity is verified. Plain JS ESM, no
dependencies, in-memory reference store; `migrations/` mirrors it
in PostgreSQL (not yet run live). Design/QA/Security:
`docs/architecture|qa|security/steps-0226-0230-*.md`.

Run: `node --test tests/*.test.js` (27 tests)

## Rules

- Exactly one addressee (email XOR account). One pending invitation
  per person per institution (`DUPLICATE_PENDING`); already a live
  member is `ALREADY_MEMBER`; the same person may join up to 10
  institutions in a tenant. Invitations expire in 7 days.
- The link alone grants nothing: accept/decline require a session
  matching the invitee (account id, or the invited email on a
  verified-email session). The token (32 random bytes, SHA-256 hash
  stored, single-use, rotated on resend, destroyed on
  accept/decline/revoke/expire) only narrows. It is passed solely
  to the notifier port and never returned in any view or audit.
- **Honest mail:** the notifier port is an outbox enqueue. No
  notifier ⇒ `deliveryStatus: "not_sent_no_provider"` (invitation
  exists, invitee can accept in-app, nobody is told mail was sent).
  With a notifier the best claim is `"queued"`; a throwing notifier
  is `"dispatch_failed"`. Sent/delivered evidence belongs to the
  mail module (steps 76-80), never claimed here.
- Roles: owner invites any invitable role tenant-wide; admin only
  their own institution and not `department_head`. `owner`/`admin`
  themselves are never invitable here. Ops reads (email masked),
  never mutates; staff reads lists; students/guardians see nothing;
  a plain member sees only their own member row.
- Member lifecycle: `pending_verification` (restricted,
  `childDataAccess: false`) → `active` via identity evidence ref
  (or a host-verified session at accept) → `ended` (history kept,
  never hard-deleted). Even active teachers get assigned-scope
  permissions only, never blanket child access.
- Resend: pending only, max 5, ≥60s apart, rotates token, extends
  expiry. Create is idempotent by `idempotencyKey`, rate-limited
  (30 creates/hour/actor, 120 mutations/min/actor, 500 pending per
  institution). Free-text message ≤500 chars and may not contain
  links (phishing). Every mutation writes audit; a failing host
  audit sink rolls it back (`AUDIT_UNAVAILABLE`).
- Optional host ports: `institutionDirectory` (inactive/missing
  institution blocks create and accept), `subjectDirectory`
  (duties verified; without it duties are stored proposed,
  `dutiesVerified: false`).

## HTTP

`routes.js` is a pure handler (12 routes under
`/api/institution/teacher-invitations` and `/api/institution/members`);
actor/tenant come from the host session argument, payload
role/tenant/status fields are dropped. Shared wiring/OpenAPI are
the Coordinator's — not live until wired.
