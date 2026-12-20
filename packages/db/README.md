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

`sslMode`: `disable` | `require` (encrypted, CA **not** verified) |
`verify-full`. `describe()` is log-safe (no password). `execSql()` runs
multi-statement SQL and is for trusted migration files only.

## Migrations

Files: `NNNN_name.sql` + optional `NNNN_name.down.sql` (the convention the
`apps/api` modules already use). An outer `BEGIN; … COMMIT;` wrapper in a file
is stripped so migration + tracking row commit atomically. Statements
PostgreSQL cannot run in a transaction (e.g. `CREATE INDEX CONCURRENTLY`)
block the run unless the file starts with `-- main:transactional=false`;
those run without a transaction and the report admits partial DDL is possible
on failure. Applied state lives in `schema_migrations(id, checksum,
applied_at, execution_ms)`; checksum drift, unknown applied ids, and
out-of-order pending migrations block before anything mutates. One session
advisory lock covers the whole run.

## Dry-run (honest)

```bash
node src/cli.js --dir <migrations> --dry-run   # needs DATABASE_URL
node src/cli.js --dir <migrations> --offline   # no DB contacted
node src/cli.js --dir <migrations>             # real run
node src/cli.js --dir <migrations> --rollback 1 [--dry-run]
```

Dry-run issues **read-only SELECTs only**: it does not create
`schema_migrations`, execute migration SQL, or insert tracking rows. The JSON
report says `mutated:false`, `appliedNow:[]`, and lists work under
`wouldApply` / `wouldRollback` / `wouldCreateTrackingTable`. Blockers
(drift etc.) make `wouldApply` empty and exit 1. `--offline` never contacts a
DB and labels `appliedState:"unknown"` instead of claiming everything is
pending. Exit codes: 0 ok, 1 blocked/failed, 2 usage.

Not proven here: no live PostgreSQL was available in this workspace, so the
runner is verified against a recording fake pool (statement-level assertions),
not a real server. First real use should be `--dry-run` against the target DB.

Run tests: `node --test tests/*.test.js`
