# Avatars module (profile photo upload, steps 56-60)

Profile-photo path only: byte-level JPEG/PNG/WebP validation, metadata
(EXIF/GPS/XMP/text) stripping, malware-scan honesty, square variants
(96/256/512), one current photo per account, initials fallback. General
file upload is the `files` module, not this one.

**Honest blocked state:** persistent object storage, an image processor
(decode/resize/rotate), and a malware scanner are host ports and none is
configured in this repo yet. Without them uploads return
`blocked_storage_unconfigured` / `blocked_processor_unconfigured` /
`blocked_scan_pending` (HTTP 503 at the route layer) and the previous
photo stays current. Nothing is ever reported stored, processed, scanned
clean, or published that was not proven. Tests inject test doubles to
prove the flow logic; that is not live proof.

## Rules

- Types: JPEG/PNG/WebP only, verified by container structure (JPEG walk
  to EOI, PNG chunk CRCs to IEND, WebP RIFF size exact). GIF/SVG/HEIC/
  animated APNG/WebP, polyglot trailing bytes, truncated containers are
  rejected. Filename is never trusted (not even accepted); declared
  content-type must match the bytes.
- Limits: 5 MiB, 32-8000 px per side, 25 megapixels (bomb guard before
  decode), crop normalized inside the image.
- Metadata: originals are never kept. JPEG APPn/COM, PNG ancillary
  chunks, WebP EXIF/XMP are stripped byte-wise; EXIF orientation is read
  first and handed to the processor. Processor variants are re-validated
  (exact square size, metadata-free) before anything is stored.
- Scan: verdict counts only with `signatureVerified: true` + scanner
  name. Default `requireScanClean: true`; waiving it still reports
  `scanStatus: "pending"`, never "clean".
- Ownership: actor from the session argument only; body fields naming an
  owner/status/key/url are rejected. Storage keys are
  `avatars/<random-uuid>/<size>.<ext>` and never returned; public URLs
  come from the host `publicBaseUrl` or are `null`.
- Atomicity: per-account serialization, synchronous rate reservation
  (20/hour default, burst-proof), idempotency per account+key, same-photo
  dedupe, publish is one pointer swap after all variants are stored;
  failures keep the previous photo and record orphaned/deletion-pending
  keys honestly. Delete clears the pointer (initials return) and reports
  `deletionPending` if bytes could not be removed.
- Kill-switch for uploads (actor + reason, audited); reads/delete stay.

## Pieces

`image.ts` inspection/stripping · `validation.ts` input/crop/base64/
initials · `store.ts` in-memory reference store (not persistent) ·
`service.ts` flow + ports · `routes.ts` framework-agnostic handlers
(`POST/DELETE/GET /api/v1/profile/avatar`, `GET /api/v1/accounts/:id/avatar`;
multipart adaptation and shared wiring are the coordinator's) ·
`migrations/0001_avatars.sql` `media_assets` + `avatar_current` with
scan-honesty CHECKs and no original/EXIF/GPS/filename columns.

Limits: no PostgreSQL adapter yet (migration only), no real
storage/processor/scanner provider, identity `avatarUrl` not yet bound
to published variant URLs — all coordinator/provider work, listed as
blocked rather than faked.

Run: `node --test tests/*.test.ts` (30 tests)
