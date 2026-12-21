# Backup — platform/backup (steps 151–155)

Verifiable, encrypted backups of the database snapshot + file store,
with honest failure records. Spec: `docs/quality-schedule-parts/chunks/steps-0143-0165.md` steps 151–155.
Design/QA/Security: `docs/architecture|qa|security/steps-0151-0155-*.md`.

## Invariants
1. Stored ≠ successful. A run is `awaiting_verification` after storing;
   only a passed integrity verification (stored-bytes SHA-256 →
   AES-256-GCM decrypt → manifest re-check of database + every file)
   makes it `verified`. The screen shows awaiting as a warning.
2. Encrypted, key apart. AES-256-GCM (AAD = run id); the key comes
   from the host `keyPort` (secret vault), only `keyId` is recorded.
   Key material never enters the artifact, manifest, response, audit
   entry or migration. The manifest itself is inside the ciphertext.
3. Failure is never silent: every failed run/verification writes an
   audit entry and raises an alert (`alertPort` + in-service list).

## Honest blocked state (no fake success)
The host must wire three ports; until then this module is blocked,
not successful:
- `sourcePort.snapshot()` → `{database:{content}, files:[{path,content}],
  expectedFileCount?, expectedTotalBytes?}` — a declared expectation
  that reality does not match is a partial snapshot = failure.
- `storagePort` → `put/get/delete(key, bytes)` — real backup storage.
  No local-disk fallback pretends to be storage.
- `keyPort.getKey(keyId?)` → `{keyId, key}` (32 bytes) from the vault.
Missing any of them: `run()` records a failed run, raises an alert
and throws 503 (`BACKUP_SOURCE/STORAGE/KEY_NOT_CONFIGURED`).
There is no real database dump, object storage, vault, scheduler or
alert sink wired in this workspace yet — Coordinator/host work.
Restore is steps 156–160, not here; a backup is never used as live data.

## Surface
- `POST /api/admin/backup/run`, `GET /api/admin/backup/runs`,
  `POST /api/admin/backup/{id}/verify` (pure handler in `routes.js`;
  shared wiring/OpenAPI/PROGRESS are the Coordinator's).
- Only `platform_admin`; the host's `system` actor may run+verify via
  `runScheduled()` (no screen). Every other role: 403. Actor comes
  from the host session; body/query role or tenantId is ignored.
- Deliberately NO download and NO delete route for anyone.
  `pruneRun()` is host-only and refuses the last verified backup and
  any unverified backup, so pruning can never make restore impossible.
- Responses carry metadata only: no storage location, no content,
  no key material. Rate limits: run 5/min, verify 20/min per actor
  (in-process; a shared limiter is Coordinator work).

## State
Reference in-process state mirrors `backup_runs`, `backup_artifacts`,
`backup_verification` (`migrations/0001_backup.sql`, RLS FORCE,
service-role only, no key/content columns). The migration has NOT
been run against a live PostgreSQL in this workspace.
Customers 0, revenue 0, pilot 0.
