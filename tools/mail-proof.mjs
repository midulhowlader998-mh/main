#!/usr/bin/env node
/**
 * Wave 23 Dev2 — one-command live mail proof (SEC-12 tail).
 *
 *   MAIL_PROVIDER=smtp|resend MAIL_FROM=... <provider credentials>
 *   MAIL_PROOF_TO=<your own inbox>
 *   MAIL_PROOF_SEND=1 node tools/mail-proof.mjs
 *
 * Sends exactly ONE probe to MAIL_PROOF_TO through the real
 * provider transport (notifications mail-config/mail-transports)
 * and counts provider acceptance (its own message id). Acceptance
 * is not delivery: confirm arrival in that inbox to close proof.
 *
 * Exit codes: 0 = provider accepted 1/1, 1 = configured but the
 * probe failed (report names it), 2 = proof PENDING (no provider /
 * no MAIL_PROOF_TO / MAIL_PROOF_SEND not set — nothing sent, never
 * reported as success). Secrets are never printed; the recipient
 * is masked in the report.
 */
import { runMailProof } from "../apps/api/src/server/mail-proof.js";

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== "--help");
if (unknown.length > 0 || args.includes("--help")) {
  console.error(
    "usage: MAIL_PROVIDER=smtp|resend MAIL_FROM=<addr> " +
    "[SMTP_*|RESEND_API_KEY] MAIL_PROOF_TO=<your inbox> " +
    "MAIL_PROOF_SEND=1 node tools/mail-proof.mjs");
  if (unknown.length > 0) console.error(`unknown argument: ${unknown[0]}`);
  process.exit(2);
}

const { exitCode, report } = await runMailProof({
  env: process.env,
  log: (line) => console.log(line),
});
console.log(JSON.stringify(report, null, 2));
process.exit(exitCode);
