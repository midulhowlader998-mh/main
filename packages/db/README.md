# @main/db

PostgreSQL adapter + migration runner. Zero runtime dependencies: inject a
pg-compatible pool, or the adapter lazily imports `pg` on first use. A missing
driver, missing `DATABASE_URL`, or unreachable server is a typed error —
never a fake "connected/applied/healthy".

## Adapter

```js
import { createPostgresAdapter } from "@main/db";
const db = createPostgresAdapter({ env: process.env }); // DATABASE_URL
await db.query("SELECT * FROM t WHERE id = $1", [id]);  // single stmt, $n must match params
await db.transaction(async (tx) => { /* BEGIN/COMMIT, ROLLBACK on throw */ });
await db.withTenant(tenantId, async (tx) => { /* sets app.tenant_id for RLS */ });
await db.healthCheck(); // { ok:true, latencyMs } only if SELECT 1 answered
```

`sslMode` (SEC-09): unset defaults to `verify-full` for a remote host
and `disable` only for loopback/socket hosts; an explicit `disable`
for a non-loopback host is refused, so credentials never cross a
network in plaintext. `require` encrypts but does **not** verify the
CA (MITM possible; `describeConfig()` flags it with `sslWarning`) —
prefer `verify-full`. `describe()` is log-safe (no password). `execSql()` runs
multi-statement SQL and is for trusted migration files only.

## Migrations

Files: `NNNN_name.sql` + optional `NNNN_name.down.sql` (the convention the
`apps/api` modules already use). An outer `BEGIN; … COMMIT;` wrapper in a file
— including after leading `--` header comments, which is how every module
file is shaped — is stripped so migration + tracking row commit atomically.
Every module ships its own `0001_*.sql`, so run each directory with a scope
(`--scope <module>` / `{ scope }`): tracking rows are stored as
`<module>/0001_x` in the one shared `schema_migrations` table, other scopes'
rows are not blockers, and drift/unknown rows inside the scope still block.
A blocked run mutates nothing, not even creating the tracking table; a real
rollback takes the advisory lock before reading applied state. Statements
PostgreSQL cannot run in a transaction (e.g. `CREATE INDEX CONCURRENTLY`)
block the run unless the file starts with `-- main:transactional=false`;
those run without a transaction and the report admits partial DDL is possible
on failure. Applied state lives in `schema_migrations(id, checksum,
applied_at, execution_ms)`; checksum drift, unknown applied ids, and
out-of-order pending migrations block before anything mutates. One session
advisory lock covers the whole run.

## Roles + grants (Wave 21, SEC-13)

`migrations/0001_db_roles_grants.sql` (+ down) is the platform
migration: apply it **after** all module migrations, as the
migration owner / superuser (creating the `BYPASSRLS` role needs
superuser; a provider that refuses fails the migration honestly):

```bash
node src/cli.js --dir packages/db/migrations --scope platform
```

It creates NOLOGIN group roles `main_migrator` (schema CREATE),
`main_app` (DML, `NOBYPASSRLS` — RLS policies scope every row;
audit tables append-only, no `schema_migrations` access) and
`main_service` (DML + `BYPASSRLS` for cross-tenant hydrate/sweeps
and deny-all tables), revokes everything from `PUBLIC`, and sets
default privileges so future tables from the same migration owner
inherit the contract. No password is ever in the migration: ops
creates login users from the secret store and grants membership
(`GRANT main_app TO main_app_login;`). `BYPASSRLS` is not inherited
through membership — the service connection must `SET ROLE
main_service`. The same migration creates `rate_limit_buckets`
(SHA-256 bucket keys) for the server's shared rate-limit store.
Re-running is idempotent; rollback revokes grants and drops the
roles (fails while login users are still members — deliberate) and
never restores `PUBLIC` privileges. Not yet proven on a real
server: apply + cross-tenant denial as `main_app` is part of
`docs/db/migration-apply-proof-plan.md`.

## Dry-run (honest)

```bash
node src/cli.js --dir <migrations> --scope <module> --dry-run  # needs DATABASE_URL
node src/cli.js --dir <migrations> --scope <module> --offline  # no DB contacted
node src/cli.js --dir <migrations> --scope <module>            # real run
node src/cli.js --dir <migrations> --scope <module> --rollback 1 [--dry-run]
```

Dry-run issues **read-only SELECTs only**: it does not create
`schema_migrations`, execute migration SQL, or insert tracking rows. The JSON
report says `mutated:false`, `appliedNow:[]`, and lists work under
`wouldApply` / `wouldRollback` / `wouldCreateTrackingTable`. Blockers
(drift etc.) make `wouldApply` empty and exit 1. `--offline` never contacts a
DB and labels `appliedState:"unknown"` instead of claiming everything is
pending. Exit codes: 0 ok, 1 blocked/failed, 2 usage.

Not proven here: no live PostgreSQL was available in this workspace (no
server binary, no `pg` driver, nothing on 5432/5433), so the runner is
verified against a recording fake pool (statement-level assertions, including
loading and scoped-applying all 39 real module migration sets), not a real
server. The ordered real-server proof — dry-run, apply, catalog counts,
idempotent rerun, failure/drift/lock/rollback injection, RLS smoke — is
`docs/db/migration-apply-proof-plan.md`. First real use should be `--dry-run`
against a disposable DB, never an unverified one.

Run tests: `node --test tests/*.test.js`
