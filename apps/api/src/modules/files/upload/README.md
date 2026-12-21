# Files / upload layer (steps 81–85)

Context-scoped upload sessions on top of the existing `FilesService`
(metadata, quota, scan state) and a host-injected storage adapter.
Plain JS ESM, zero dependencies. This layer owns only `files/upload/`;
it does not edit the shared files module (file verification, steps
86–90, is a parallel topic — interface only).

## Honest states

- **No storage configured → uploads are blocked.** `start` fails with
  `503 STORAGE_NOT_CONFIGURED` before any record is created. Nothing is
  ever reported stored that was not stored. `BlockedStorage` is the
  default; `InMemoryStorage` is tests/dev only and its `status()` says
  `durable:false` plainly.
- A completed upload is `completed_pending_verification` and
  `usable:false` until the verification topic releases the file
  (`FilesService` view `downloadable`). This layer never releases a
  file itself.
- Cancel / expiry / failure discards partial bytes in storage and
  aborts the metadata record; the session state says which happened.
- Completion is proven by the stored bytes' own size, SHA-256 and
  header (from `storage.finalize()`), re-checked by `FilesService`
  (magic bytes, declared checksum) — not by client assertion.

## Contexts (`contexts.js`)

`profile_photo` (images, 5 MiB) · `document` (25 MiB) · `attachment`
(25 MiB) · `course_material` (100 MiB, per-type caps still apply) ·
`media` (50 MiB). Callers pick a context; they cannot raise its limits.
The existing allowlist/blocklist (executables, html/svg/js, double
extensions, traversal filenames) still applies underneath.

## Flow (`service.js`)

`start` (context + storage + concurrency ≤5/owner + idempotency) →
`writeChunk` (progress, chunk ≤8 MiB, bytes beyond the declaration
terminate the session) → `complete` / `cancel`; `get` / `listMine` /
`sweepExpired`. Sessions are owner-only and tenant-scoped: another
tenant's or owner's upload is `UPLOAD_NOT_FOUND`. `storageKey` never
leaves the service. Same filename twice = two distinct uploads.

## Screen & API (`screen.js`, `routes.js`)

BN/EN picker + progress view models mirroring API truth (blocked,
empty, uploading, pending-verification, failed…), ≥44px touch targets.
Pure route handler (`POST /uploads`, `.../chunks|complete|cancel`,
`GET /uploads[/:id|/contexts|/storage-status]`); actor comes from the
host session only — body tenant/owner/admin fields are ignored.
**Not wired into shared server/OpenAPI yet** (coordinator follow-up).

## Migration

`migrations/0001_upload_sessions.sql` (+down): session table with
progress/state checks and tenant RLS. Not applied to a live
PostgreSQL yet — honest limit, coordinator sequencing required.

Run: `node --test tests/*.test.js`
