# Down migration / rollback (steps 186–190)

Tested path back to the previous schema; where that is impossible,
an honest restore-from-backup decision. Never a claim that a
destructive change is reversible, never an untested rollback, never
a drill on live data.

## Flow

1. **Release gate** (`evaluateReleaseGate`, developer/architect/
   platform_admin): every migration is classified `reversible`,
   `reversible_with_data_loss` or `irreversible`. No down path and
   no Architect waiver (written reason + restore decision) means no
   release. Declared data loss must match reality — new rows in a
   new table/column are lost by the down step and must be declared.
2. **Plan** (`planRollback`, architect/platform_admin): exact
   reverse order from the top of the applied stack, hash-bound.
   Data-loss or irreversible steps require a verified, encrypted
   backup taken at the current head version.
3. **Drill** (`drillRollback`, qa_engineer/platform_admin): runs on
   a `copy-`/`drill-` environment only; step order, table counts
   (against the declared losses) and the core flow are checked.
4. **Execute** (`executeRollback`, platform_admin only): requires a
   passed drill for the same plan hash, explicit data-loss
   acknowledgement, an approval bound to the plan hash from a
   *different* architect/platform_admin, and an audit record written
   before anything runs. Success is derived from post-rollback
   verification (counts + core flow + current version). A mid-way
   failure is recorded as `partial_failed` with completed/remaining
   steps and fix-forward-or-restore guidance — never as success.

Rollback can never target ledger/audit/permission/`schema_migrations`
tables and can never reintroduce a weaker permission shape. Raw SQL
is never accepted from a caller; a down step is a reviewed artifact
reference + checksum.

## Host ports (Coordinator wires; absent = honest 503)

`backupPort.getArtifact`, `drillPort.run`, `executorPort.applyDown /
restoreFromBackup / verify`, `approvalPort.verify`,
`auditPort.record`. Port error text is never stored or returned.

## API (pure handler; shared wiring/OpenAPI are the Coordinator's)

`GET /api/admin/migrations/status`,
`POST /api/admin/migrations/rollback/gate`,
`POST /api/admin/migrations/rollback/plans`,
`GET /api/admin/migrations/rollback/plans/{id}`,
`POST …/plans/{id}/drill`, `POST …/plans/{id}/execute`.
Screens: admin migration status + rollback result, bn/en, declared
data loss always shown, touch target ≥ 44px.

Tables: `migration_rollback_plans`, `migration_rollback_steps`,
`migration_rollback_runs` (RLS forced, no app-role policy).
`schema_migrations`/`migration_runs` (181–185) and
`backup_artifacts` (151–155) are referenced as text until the
Coordinator fixes migration ordering and adds FKs.
