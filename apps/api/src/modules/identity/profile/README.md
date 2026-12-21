# Profile (steps 51–55)

Display name, bio, language preference and per-field visibility
(`public` | `members` | `private`), public preview, display-name
change limits, optimistic concurrency for two-device edits, admin
view with audit, and a read-only avatar interface for the
photo-upload topic (steps 56–60). Design:
`docs/architecture/steps-0051-0055-profile-design.md`.

## Shape

- `service.ts` — `ProfileService`: own/public/member/admin/preview
  reads and allowlist PATCH. Hidden fields are absent from answers.
- `memory-store.ts` / `postgres-store.ts` — `ProfileStore` port;
  `commitUpdate` is the atomic boundary (status + version +
  name-limit re-checked inside the lock/transaction). Migration
  `../migrations/0009_profile_visibility.sql`.
- `routes.ts` — framework-agnostic route table with declared rate
  limits. **Not wired yet**: the coordinator replaces the old
  profile handlers with these (never mount both), supplies
  `sharesTenant` + the avatar port, maps `platform.user.read`, and
  mounts `screen.ts` in the web app. Until then this layer is not
  on the live path and must not be claimed as such.
- `screen.ts` — bn/en card + edit-form render; edit control only
  when the API view says `canEdit`; bio is escaped plain text.

## Honest limits

- No live PostgreSQL proof in this workspace (fake-pool SQL shape
  only). No photo upload here — `ProfileAvatarPort` is interface
  only until steps 56–60 land; without it the legacy `avatar_url`
  column is the fallback, and no photo means initials.
- Locale visibility defaults to `private` (was public in the old
  layer); bio/avatar default `public` as before.
- Validation-failed requests do not spend the in-module update
  budget; the host IP/account buckets are the brake there and still
  need wiring proof.
- Email/phone/date-of-birth are not in this layer at all.
