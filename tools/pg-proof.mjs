#!/usr/bin/env node
/**
 * Wave 22 Dev1 — one-command live PostgreSQL proof.
 *
 *   DATABASE_URL=postgres://user:pass@host:5432/main_proof \
 *   PG_PROOF_DISPOSABLE=1 node tools/pg-proof.mjs [--allow-nonempty]
 *                                                [--no-reapply]
 *
 * Operator requirements (nothing here is faked if they are unmet —
 * the run fails naming the step):
 *  - a DISPOSABLE database: the harness applies all 100 module
 *    scopes + platform scope, writes proof rows, rolls everything
 *    back and re-applies. PG_PROOF_DISPOSABLE=1 is the explicit
 *    acknowledgement; a non-empty database is refused unless
 *    --allow-nonempty is passed consciously.
 *  - the DATABASE_URL login can CREATE ROLE ... BYPASSRLS and
 *    SET ROLE main_app (a superuser; the docker postgres image's
 *    default user qualifies). Managed PostgreSQL that refuses
 *    BYPASSRLS fails the platform migration honestly.
 *  - the `pg` driver installed (root package.json pins it).
 *
 * Exit codes: 0 = every step proven on the live server,
 * 1 = a proof step failed (report names it), 2 = usage / no
 * DATABASE_URL / disposable not acknowledged (live proof still
 * pending — never reported as success).
 * The DATABASE_URL itself is never printed.
 */
import { fileURLToPath } from "node:url";
import { createPostgresAdapter } from "../packages/db/src/index.js";
import { runPgProof } from "../packages/db/src/pg-proof.js";
import { IdentityService } from "../apps/api/src/modules/identity/service.ts";
import { PostgresIdentityRepository }
  from "../apps/api/src/modules/identity/postgres-repository.ts";
import { createPostgresRateLimitStore }
  from "../apps/api/src/server/rate-limit.js";

const args = process.argv.slice(2);
const known = new Set(["--allow-nonempty", "--no-reapply", "--help"]);
const unknown = args.filter((a) => !known.has(a));
if (unknown.length > 0 || args.includes("--help")) {
  console.error(
    "usage: DATABASE_URL=postgres://... PG_PROOF_DISPOSABLE=1 " +
    "node tools/pg-proof.mjs [--allow-nonempty] [--no-reapply]");
  if (unknown.length > 0) console.error(`unknown argument: ${unknown[0]}`);
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error(
    "pg-proof: DATABASE_URL is not set — live PostgreSQL proof is " +
    "still PENDING. Point DATABASE_URL at a disposable database " +
    "(superuser login) and set PG_PROOF_DISPOSABLE=1.");
  process.exit(2);
}
if (process.env.PG_PROOF_DISPOSABLE !== "1") {
  console.error(
    "pg-proof: refusing to run. This applies + rolls back every " +
    "migration; set PG_PROOF_DISPOSABLE=1 only for a disposable " +
    "database you are willing to wipe.");
  process.exit(2);
}

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const report = await runPgProof({
  rootDir,
  live: true,
  allowNonempty: args.includes("--allow-nonempty"),
  reapply: !args.includes("--no-reapply"),
  createAdapter: () => createPostgresAdapter({ env: process.env }),
  // Cap 3 so 5 logins prove pruning with few scrypt rounds.
  createIdentity: (adapter) => new IdentityService({
    repo: new PostgresIdentityRepository(adapter),
    config: { maxSessionsPerAccount: 3 },
  }),
  createRateLimitStore: (adapter) => createPostgresRateLimitStore(adapter),
  log: (line) => console.log(line),
});
console.log(JSON.stringify(report, null, 2));
console.log(report.ok
  ? `pg-proof: PASS ${report.steps.length}/${report.steps.length} steps, ` +
    `${report.counts.applied}/${report.counts.migrations} migrations applied, ` +
    `${report.counts.rolledBack} rolled back, ` +
    `${report.counts.reapplied ?? 0} re-applied`
  : `pg-proof: FAIL — ${report.error}`);
process.exit(report.ok ? 0 : 1);
