# Files module (upload metadata, scan state, signed links)

Upload lifecycle metadata for the platform: declaration validation, quota
reservation, honest virus-scan state, tenant isolation, expiring signed
download links, and a kill-switch. Plain JS ESM, zero dependencies.

**This module never stores or streams file bytes.** The host owns object
storage, the multipart/presigned-PUT transfer, and the antivirus scanner.
`initiateUpload` returns an opaque tenant-scoped `storageKey` to the host
caller only (stripped from every read view; the user filename never becomes a
path), and `redeemSignedLink` returns it again so the host can stream bytes.

## Lifecycle — honest states

```
pending_upload --completeUpload--> uploaded --scan clean--> available
      |                              |  scan infected --> quarantined (links revoked)
      |                              |  scan error -----> uploaded (blocked, rescan)
      +-- abort/expiry --> expired   +-- completion mismatch --> rejected
any state --deleteFile--> deleted (tombstone; bytesDeletion: "host_required")
scanStatus: pending -> clean | infected | error
```

- Every file starts `scanStatus: "pending"`. Only `recordScanResult` with
  `signatureVerified: true` (the host verified the scanner webhook signature
  / mTLS first) and a named scanner can move it. An unverified "clean" is
  refused (`SCAN_UNVERIFIED`), so a forged callback cannot launder a file.
- With **no scanner wired** (`scannerConfigured: false`, the default), files
  stay `pending` forever and `scanState()` / `downloadBlockedReason` say so
  plainly ("virus scan pending (no scanner configured)"). Nothing is ever
  reported clean, stored, or byte-deleted that was not proven.
- Default `requireScanClean: true`: pending/errored files cannot be linked or
  downloaded. Setting it `false` allows download while still reporting
  `scanStatus: "pending"` honestly — it never rewrites the verdict.

## Type/size validation (`validation.js`)

- **Allowlist only** (images, pdf/txt/md/csv/json, docx/xlsx/pptx, zip, mp3,
  mp4), each with allowed MIME types and a per-type size cap under a 100 MiB
  global cap. Executables, scripts and active content (html/svg/js/php/…)
  are rejected, including double-extension smuggling (`report.exe.pdf`).
- Filename: 1–255 chars, NFC, no path separators/control chars/dotfiles/
  trailing dot-or-space. Declared MIME must match the extension; size must
  be a positive integer within cap; optional SHA-256 must be 64 hex.
- Completion re-checks reality: actual size must equal the declaration,
  checksum must match if both are known, and the host must supply
  `headerBytes` for magic-byte sniffing of binary formats (text formats must
  not contain NUL). Any mismatch → `rejected`, quota released, error thrown.

## Tenant isolation

Every operation takes `tenantId`; a file in another tenant is
indistinguishable from a missing file (`FILE_NOT_FOUND`, no existence leak).
Within a tenant, `visibility: "private"` (default) is owner-only unless the
host asserts `isAdmin`; `"tenant"` is readable by same-tenant actors.
Visibility grants read only: complete/abort/delete and signed-link
issue/revoke are owner-or-admin for every visibility (`FILE_FORBIDDEN`
otherwise). `isAdmin` must come from the host session/RBAC, never the body.
Listing/search/pagination are filtered the same way.

## Quota (`quota.js`)

Per-tenant `maxStorageBytes` (1 GiB), `maxFiles` (10,000),
`maxPendingUploads` (100), overridable per tenant. Bytes are **reserved at
initiation** (parallel initiations cannot oversubscribe), committed on
completion, released on abort/expiry/rejection/delete. Reserved + stored
both count. `initiateUpload` accepts an `idempotencyKey` scoped
tenant+owner+operation (SEC-17, Wave 14): same owner + same key + same
declaration returns the same file without double-reserving; same owner
+ same key + different declaration is `IDEMPOTENCY_CONFLICT`; another
tenant member reusing the key gets their own upload. Stale pending
uploads expire (`uploadTtlSeconds`, default 1 h; `sweepExpiredUploads()`).

## Signed links (`signed-links.js`)

HMAC-SHA256 tokens `v1.<payload>.<sig>` binding fileId + tenantId + purpose
(`download`/`preview`) + iat/exp + jti (+ optional `maxDownloads`). TTL
60 s–7 days. Host-injected secret ≥ 32 chars, never stored. Verification is
constant-time; **expiry, revocation, tenant binding, live file state
(quarantine/delete/scan) and the kill-switch are re-checked on every
redemption** — a link issued while clean dies the moment the file is
quarantined or deleted. Links are revocable by jti or per-file. Redemption
returns a safe `Content-Disposition` (attachment, sanitized filename).

## Kill-switch

Flags `module`, `uploads`, `downloads`, `signedLinks`. Disabling requires an
actor and a reason; changes are audited. Reads/inspection stay available;
uploads, link issue and redemption fail loudly with `MODULE_DISABLED`.
Nothing silently succeeds while disabled.

## Pieces

`validation.js` allowlist/magic/filename · `quota.js` reservation accounting ·
`signed-links.js` HMAC links · `kill-switch.js` · `store.js` in-memory
reference store (cloned in/out) · `service.js` facade + audit log.
Migration `migrations/0001_files.sql` (+ down) mirrors the states with
tenant RLS; SQL enforces scan honesty too (`available` requires `clean`, a
verdict requires scanner + `scanned_at`). There is no content/bytea column
and no signing-secret column.

Honest limits: storage is in-memory here; object storage, byte transfer,
the real AV scanner + its webhook verification, HTTP routes/auth, and
byte deletion after `deleteFile` are the parent app's job. The down
migration drops metadata only — host bytes must be purged separately.

Run: `node --test tests/*.test.js` (17 tests)

## PostgreSQL adapter (Wave 16)

`postgres-store.js` (`PostgresFilesStore`) persists file metadata,
quota usage, issued/revoked/redeemed signed links, audit log and kill
switches over the packages/db port (migrations 0001+0002+0003+0004;
0004 records issued links so revoke-all-per-file and download caps
survive a restart): SEC-17 upload replay returns the original file,
quota reservation is one conditional update, link redemption only
increments under cap and unrevoked, and `hydrate`/`hydrateQuota`/
`hydrateSignedLinks` restore service state per tenant. Bytes still
live in host object storage. It is the durable layer beside the
synchronous service, not yet wired into the live path
(host/coordinator work), and is tested against a recording fake pool
(`tests/postgres-store.test.js`, 9 tests), NOT a live PostgreSQL.
