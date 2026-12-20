/**
 * Wave 23 Dev2: mail-proof harness logic (SEC-12 tail) against a
 * fake transport. Exit discipline: 0 accepted 1/1, 1 configured
 * but failed, 2 proof PENDING (nothing sent). No real provider is
 * contacted here; live proof is the operator running
 * tools/mail-proof.mjs with real credentials.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runMailProof, maskEmail } from "../mail-proof.js";

const execFileAsync = promisify(execFile);
const CONFIGURED_ENV = {
  MAIL_PROVIDER: "resend",
  MAIL_FROM: "MAIN <no-reply@example.com>",
  RESEND_API_KEY: "re_secret_value_123",
  MAIL_PROOF_TO: "operator@example.com",
  MAIL_PROOF_SEND: "1",
};
const fakeMail = (send) => () => ({
  configured: true, provider: "resend",
  emailProvider: { send },
});

test("no provider: exit 2 PENDING, nothing sent", async () => {
  const { exitCode, report } = await runMailProof({ env: {} });
  assert.equal(exitCode, 2);
  assert.equal(report.state, "PENDING");
  assert.equal(report.sent, 0);
  assert.match(report.detail, /still PENDING/);
});

test("configured but no MAIL_PROOF_TO / no confirmation: exit 2, no send", async () => {
  let sends = 0;
  const createMail = fakeMail(async () => {
    sends += 1;
    return { providerMessageId: "msg_1" };
  });
  const noTo = await runMailProof({
    env: { ...CONFIGURED_ENV, MAIL_PROOF_TO: "" }, createMail,
  });
  assert.equal(noTo.exitCode, 2);
  assert.match(noTo.report.detail, /MAIL_PROOF_TO/);
  const badTo = await runMailProof({
    env: { ...CONFIGURED_ENV, MAIL_PROOF_TO: "not-an-email" }, createMail,
  });
  assert.equal(badTo.exitCode, 2);
  const unconfirmed = await runMailProof({
    env: { ...CONFIGURED_ENV, MAIL_PROOF_SEND: "" }, createMail,
  });
  assert.equal(unconfirmed.exitCode, 2);
  assert.match(unconfirmed.report.detail, /MAIL_PROOF_SEND=1/);
  assert.equal(sends, 0, "pending paths must never send");
});

test("accepted: exit 0, counted 1/1, recipient masked, id recorded", async () => {
  const seen = [];
  const { exitCode, report } = await runMailProof({
    env: CONFIGURED_ENV,
    createMail: fakeMail(async (message) => {
      seen.push(message);
      return { providerMessageId: "msg_abc" };
    }),
  });
  assert.equal(exitCode, 0);
  assert.equal(report.state, "ACCEPTED");
  assert.equal(report.sent, 1);
  assert.equal(report.accepted, 1);
  assert.equal(report.providerMessageId, "msg_abc");
  assert.equal(report.to, "o***@example.com");
  assert.match(report.detail, /Acceptance is not delivery/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].destination, "operator@example.com");
  assert.ok(seen[0].deliveryId.startsWith("mail-proof-"));
  assert.ok(!JSON.stringify(report).includes("re_secret_value_123"));
  assert.ok(!JSON.stringify(report).includes("operator@example.com"));
});

test("provider failure: exit 1, counted 0/1, secret scrubbed", async () => {
  const { exitCode, report } = await runMailProof({
    env: CONFIGURED_ENV,
    createMail: fakeMail(async () => {
      const err = new Error("401 unauthorized for re_secret_value_123");
      err.code = "MAIL_PROVIDER_ERROR";
      throw err;
    }),
  });
  assert.equal(exitCode, 1);
  assert.equal(report.state, "FAILED");
  assert.equal(report.accepted, 0);
  assert.equal(report.code, "MAIL_PROVIDER_ERROR");
  assert.ok(!JSON.stringify(report).includes("re_secret_value_123"),
    "secret must never appear in the report");
});

test("acceptance without providerMessageId is failure, not proof", async () => {
  const { exitCode, report } = await runMailProof({
    env: CONFIGURED_ENV,
    createMail: fakeMail(async () => ({})),
  });
  assert.equal(exitCode, 1);
  assert.equal(report.code, "PROVIDER_BAD_RESPONSE");
  assert.equal(report.accepted, 0);
});

test("invalid config: exit 1 naming variables, never values", async () => {
  const { exitCode, report } = await runMailProof({
    env: { MAIL_PROVIDER: "resend", MAIL_FROM: "a@example.com" },
  });
  assert.equal(exitCode, 1);
  assert.equal(report.state, "CONFIG_INVALID");
  assert.match(report.detail, /RESEND_API_KEY \(missing\)/);
});

test("maskEmail masks local part", () => {
  assert.equal(maskEmail("operator@example.com"), "o***@example.com");
  assert.equal(maskEmail("nope"), "***");
});

test("CLI: no provider env exits 2 PENDING (subprocess, real entry)", async () => {
  const root = new URL("../../../../../", import.meta.url);
  await assert.rejects(
    execFileAsync(process.execPath, ["tools/mail-proof.mjs"], {
      cwd: root, env: { PATH: process.env.PATH },
    }),
    (err) => {
      assert.equal(err.code, 2);
      assert.match(err.stdout, /mail-proof: PENDING/);
      return true;
    });
});
