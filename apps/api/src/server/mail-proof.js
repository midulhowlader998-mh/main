/**
 * Wave 23 Dev2 — mail provider proof harness logic (SEC-12 tail).
 * Mail wiring has been honest since Wave 19 (configured != verified,
 * readiness green only after a provider acceptance), but there was
 * no one-command way for an operator to PRODUCE that acceptance
 * against a real provider and count it. tools/mail-proof.mjs is
 * that command; this module is its testable logic.
 *
 * Contract (mirrors tools/pg-proof.mjs exit discipline):
 *  - exit 0: probe sent to the operator's OWN address
 *    (MAIL_PROOF_TO) and the provider ACCEPTED it with its own
 *    message id. Report counts 1/1 accepted. Acceptance is not
 *    delivery — the report says to check the inbox; only a
 *    provider delivery receipt proves delivery.
 *  - exit 1: a provider is configured but the probe failed
 *    (config invalid, transport error, or acceptance without a
 *    providerMessageId). The named failure is the result.
 *  - exit 2: proof PENDING — no provider configured, no
 *    MAIL_PROOF_TO, or the send was not explicitly confirmed
 *    (MAIL_PROOF_SEND=1). Nothing was sent and nothing is claimed.
 * Sending real mail always needs the explicit confirmation, so a
 * stray invocation in CI can never mail anyone. Secrets
 * (SMTP_PASS / RESEND_API_KEY values) are scrubbed from every
 * message this module produces, and the recipient is masked.
 */
import { randomUUID } from "node:crypto";
import { createMailFromEnv } from "../modules/notifications/index.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Mask the local part: proof reports never carry a full address. */
export function maskEmail(address) {
  const [local, domain] = String(address).split("@");
  if (!domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

function scrubSecrets(text, env) {
  let out = String(text);
  for (const name of ["SMTP_PASS", "RESEND_API_KEY"]) {
    const value = env?.[name];
    if (typeof value === "string" && value.length >= 4) {
      out = out.split(value).join("<redacted>");
    }
  }
  return out;
}

/**
 * Run the proof. `createMail` is the test seam (fake transport);
 * production uses createMailFromEnv over the real env. Returns
 * { exitCode, report } and logs counted lines via `log`.
 */
export async function runMailProof({
  env = process.env, createMail = null, log = () => {},
  now = () => new Date(),
} = {}) {
  const finish = (exitCode, report) => {
    log(`mail-proof: ${report.state} — ${report.detail}`);
    return { exitCode, report };
  };
  const pending = (detail) => finish(2, {
    state: "PENDING", ok: false, sent: 0, accepted: 0, detail,
  });

  let mail;
  try {
    mail = (createMail ?? ((e) => createMailFromEnv(e)))(env);
  } catch (err) {
    // Named-but-incomplete provider: config error names variables,
    // never values (mail-config.js), scrubbed again here.
    return finish(1, {
      state: "CONFIG_INVALID", ok: false, sent: 0, accepted: 0,
      code: err?.code ?? "MAIL_CONFIG_INVALID",
      detail: scrubSecrets(err?.message ?? err, env),
    });
  }
  if (!mail.configured) {
    return pending(
      "no mail provider configured (MAIL_PROVIDER unset/none); " +
      "live mail proof is still PENDING. Set MAIL_PROVIDER=smtp|resend " +
      "+ MAIL_FROM + provider credentials, MAIL_PROOF_TO to your own " +
      "inbox, and MAIL_PROOF_SEND=1.");
  }
  const to = typeof env.MAIL_PROOF_TO === "string"
    ? env.MAIL_PROOF_TO.trim() : "";
  if (!to || !EMAIL.test(to)) {
    return pending(
      `provider ${mail.provider} is configured but MAIL_PROOF_TO ` +
      `is ${to ? "not a valid address" : "unset"}; the probe only ` +
      `ever goes to the operator's own inbox. Live mail proof is ` +
      `still PENDING — nothing was sent.`);
  }
  if (env.MAIL_PROOF_SEND !== "1") {
    return pending(
      `provider ${mail.provider} configured, probe target ` +
      `${maskEmail(to)}; set MAIL_PROOF_SEND=1 to actually send ` +
      `one probe mail. Nothing was sent; proof still PENDING.`);
  }

  const deliveryId = `mail-proof-${randomUUID()}`;
  const startedAt = now();
  try {
    const result = await mail.emailProvider.send({
      destination: to,
      rendered: {
        subject: "MAIN mail proof / মেইল প্রমাণ",
        body:
          "এটি MAIN mail-proof probe: provider এই বার্তা গ্রহণ করেছে কিনা " +
          "যাচাইয়ের জন্য পাঠানো হয়েছে।\n" +
          "This is a MAIN mail-proof probe verifying provider acceptance.\n" +
          `deliveryId: ${deliveryId}\n` +
          `sentAt: ${startedAt.toISOString()}`,
        bodyHtml:
          "<p>MAIN mail-proof probe verifying provider acceptance.</p>" +
          `<p>deliveryId: ${deliveryId}<br>sentAt: ${startedAt.toISOString()}</p>`,
      },
      deliveryId,
    });
    // providers.js already refuses acceptance without an id; count
    // it here too so the report never rests on a bare resolve.
    if (typeof result?.providerMessageId !== "string" ||
        !result.providerMessageId.trim()) {
      return finish(1, {
        state: "FAILED", ok: false, sent: 1, accepted: 0,
        provider: mail.provider, to: maskEmail(to),
        code: "PROVIDER_BAD_RESPONSE",
        detail: "provider resolved without a providerMessageId; " +
          "treating as not accepted (0/1)",
      });
    }
    return finish(0, {
      state: "ACCEPTED", ok: true, sent: 1, accepted: 1,
      provider: mail.provider, to: maskEmail(to),
      providerMessageId: result.providerMessageId,
      deliveryId,
      detail:
        `provider ${mail.provider} accepted 1/1 probe to ` +
        `${maskEmail(to)} (providerMessageId recorded). ` +
        `Acceptance is not delivery: confirm it arrived in that ` +
        `inbox (and not spam) to close the proof.`,
    });
  } catch (err) {
    return finish(1, {
      state: "FAILED", ok: false, sent: 1, accepted: 0,
      provider: mail.provider, to: maskEmail(to),
      code: err?.code ?? "MAIL_SEND_FAILED",
      detail: scrubSecrets(
        `provider ${mail.provider} did not accept the probe ` +
        `(0/1): ${err?.message ?? err}`, env),
    });
  }
}
