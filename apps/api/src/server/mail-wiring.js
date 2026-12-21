/**
 * Wave 19 Dev5 — mail wired into the server: identity + notifications.
 *
 * The notifications module already owns real transports
 * (mail-config.js / mail-transports.js: SMTP + Resend from env, honest
 * MAIL_CONFIG_INVALID on half a config, providerMessageId required).
 * Until now the server never built them: identity ran with no mailer
 * (register/resend/recovery honestly answered "not_configured", and
 * nothing ever drained the identity mail queue), and notifications
 * email deliveries landed in no_provider. This module is the bridge:
 *
 *   createWiredApp({ mail: { env } })        server.js passes process.env
 *   createWiredApp({ mail: { env, fetchImpl | connectImpl } })
 *                                            test seams, passed through
 *                                            to createMailFromEnv deps
 *   (no mail option)                         unchanged legacy behaviour:
 *                                            no mailer, no readiness
 *                                            check, register says
 *                                            not_configured
 *
 * One provider serves both consumers:
 *  - identity: an IdentityMailer (verification / recovery /
 *    existing-account) over the notifications email adapter, so a
 *    send only resolves when the provider ACCEPTED it with its own
 *    message id — identity's candidate-token promotion then means
 *    what it claims. Mail is bilingual (BN first, then EN; the mailer
 *    port carries no locale) and carries the token itself plus, when
 *    APP_BASE_URL is set, the web link (#/verify?token=… /
 *    #/reset?token=… — the hash routes apps/web actually serves).
 *    Without APP_BASE_URL the token + paste instructions are the
 *    honest fallback; no link is invented.
 *  - notifications: providers { email } for NotificationService
 *    (host enqueues; HTTP enqueue stays in_app-only, destinations are
 *    still never body-supplied — comms-wiring.js).
 *
 * Honest readiness (the fake-"active"-SMTP lesson, end-to-end proof):
 * a `mail` readiness check exists exactly when the mail option was
 * given (server.js always gives it). ok is true ONLY after proof:
 * a real provider acceptance (identity or notifications send) or a
 * successful SMTP verify() probe. Configured-but-never-proven is
 * state "configured_unverified", ok:false; no provider is
 * "not_configured", ok:false; a failed send after proof flips it to
 * "send_failed", ok:false, until the next success/verify. Public
 * /health/ready still shows only { ok } (SEC-19); the detail below
 * is ops-only and contains no secret, no recipient, no token.
 *
 * Worker: identity resend/recovery mail is queued outside the
 * request (identity design 7.4) and notifications email sits in its
 * queue — somebody must drain both or "accepted" is a dead letter.
 * When a provider is configured this module runs an unref'd interval
 * worker (default 5s, overlap-guarded) draining identity jobs and
 * processing the notifications queue; app.close() stops it.
 * workerIntervalMs: 0 disables the interval (tests drive
 * app.mail.drainOnce()). No provider -> no worker, nothing pretends.
 */
import { createHash, randomUUID } from "node:crypto";
import { createMailFromEnv } from "../modules/notifications/index.js";
import { NotificationError } from "../modules/notifications/errors.js";

export const MAIL_WORKER_DEFAULT_INTERVAL_MS = 5000;

const escapeHtml = (v) => String(v).replace(/[&<>"]/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
}[c]));

/**
 * APP_BASE_URL: optional public web origin for mail links, e.g.
 * https://app.example.com (a path prefix is allowed). Credentials,
 * query and fragment are refused — a token link must never inherit
 * them. Invalid value throws MAIL_CONFIG_INVALID naming the variable,
 * same contract as mail-config.js; it is never silently ignored.
 */
export function parseAppBaseUrl(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new NotificationError("MAIL_CONFIG_INVALID",
      "mail config is incomplete/invalid (APP_BASE_URL (invalid URL)); " +
      "mail links would be wrong, so nothing is configured",
      { retryable: false, problems: ["APP_BASE_URL (invalid URL)"] });
  }
  const bad = !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash;
  if (bad) {
    throw new NotificationError("MAIL_CONFIG_INVALID",
      "mail config is incomplete/invalid (APP_BASE_URL (expected http(s) origin, " +
      "no credentials/query/fragment)); mail links would be wrong, so nothing is configured",
      { retryable: false, problems: ["APP_BASE_URL (invalid)"] });
  }
  return url.toString().replace(/\/+$/, "");
}

function identityMail(kind, { token = null, appBaseUrl = null } = {}) {
  const link = token && appBaseUrl
    ? `${appBaseUrl}/#/${kind === "recovery" ? "reset" : "verify"}?token=${encodeURIComponent(token)}`
    : null;
  const linkBn = link ? `লিংক: ${link}\n` : "";
  const linkEn = link ? `Link: ${link}\n` : "";
  if (kind === "verification") {
    return {
      subject: "ইমেইল যাচাই করুন / Verify your email",
      bodyText:
        `আপনার অ্যাকাউন্টের ইমেইল যাচাই করতে নিচের টোকেনটি ব্যবহার করুন।\n${linkBn}` +
        `টোকেন: ${token}\nটোকেনটি ২৪ ঘণ্টা পর্যন্ত কার্যকর। আপনি অ্যাকাউন্ট না খুলে থাকলে এই বার্তা উপেক্ষা করুন।\n\n` +
        `Use this token to verify your account email.\n${linkEn}` +
        `Token: ${token}\nThe token is valid for 24 hours. If you did not create an account, ignore this message.`,
    };
  }
  if (kind === "recovery") {
    return {
      subject: "পাসওয়ার্ড পুনরুদ্ধার / Password recovery",
      bodyText:
        `পাসওয়ার্ড বদলাতে নিচের টোকেনটি ব্যবহার করুন।\n${linkBn}` +
        `টোকেন: ${token}\nটোকেনটি ১ ঘণ্টা পর্যন্ত কার্যকর এবং একবারই ব্যবহার করা যাবে। আপনি অনুরোধ না করে থাকলে এই বার্তা উপেক্ষা করুন — আপনার পাসওয়ার্ড বদলাবে না।\n\n` +
        `Use this token to set a new password.\n${linkEn}` +
        `Token: ${token}\nThe token is valid for 1 hour and can be used once. If you did not request this, ignore this message — your password will not change.`,
    };
  }
  if (kind === "password_changed") {
    // Steps 21-25: after a completed recovery reset the mailbox
    // owner is told the password changed. No token, no link: the
    // notice itself must not become a credential.
    return {
      subject: "পাসওয়ার্ড বদলানো হয়েছে / Your password was changed",
      bodyText:
        "আপনার অ্যাকাউন্টের পাসওয়ার্ড পুনরুদ্ধার লিংক দিয়ে বদলানো হয়েছে এবং " +
        "সব পুরোনো সেশন বন্ধ করা হয়েছে। আপনি না করে থাকলে এখনই আবার " +
        "পাসওয়ার্ড পুনরুদ্ধার করুন এবং সহায়তায় যোগাযোগ করুন।\n\n" +
        "Your account password was changed through a recovery link and " +
        "every old session was signed out. If that was not you, request " +
        "password recovery again right away and contact support.",
    };
  }
  // existing_account: reaches the mailbox owner only, never the
  // requester (identity design 2.5); carries no token.
  return {
    subject: "আপনার অ্যাকাউন্ট আগেই আছে / You already have an account",
    bodyText:
      "এই ইমেইল দিয়ে নতুন অ্যাকাউন্ট খোলার চেষ্টা হয়েছে, কিন্তু এই ইমেইলে আগেই একটি অ্যাকাউন্ট আছে। " +
      "আপনিই চেষ্টা করে থাকলে লগইন করুন; পাসওয়ার্ড ভুলে গেলে পুনরুদ্ধারের অনুরোধ করুন। " +
      "আপনি না করে থাকলে কিছু করার দরকার নেই — আপনার অ্যাকাউন্টে কোনো বদল হয়নি।\n\n" +
      "Someone tried to register with this email, but an account already exists for it. " +
      "If that was you, sign in instead; if you forgot your password, request recovery. " +
      "If it was not you, no action is needed — nothing on your account changed.",
  };
}

/**
 * Build the server mail bundle from the createWiredApp `mail` option.
 * Returns null when the option was not given at all.
 *
 * Bundle: { configured, provider, identityMailer|null, providers,
 *           describe(), readiness(), verify(), startWorker({identity,
 *           notifications, logger}), drainOnce(), stopWorker(),
 *           workerRunning() }
 * describe()/readiness() are redacted: provider, state, proof
 * timestamps/counts and last error CODE only — never a secret,
 * recipient address, subject or token.
 */
export function createServerMail(mailOption) {
  if (mailOption === null || mailOption === undefined) return null;
  if (typeof mailOption !== "object") {
    throw new TypeError("mail must be { env, fetchImpl?, connectImpl?, appBaseUrl?, workerIntervalMs? }");
  }
  const {
    env = process.env, fetchImpl, connectImpl,
    appBaseUrl: appBaseUrlOption, workerIntervalMs = MAIL_WORKER_DEFAULT_INTERVAL_MS,
  } = mailOption;
  if (!Number.isInteger(workerIntervalMs) || workerIntervalMs < 0) {
    throw new TypeError("mail.workerIntervalMs must be a non-negative integer (0 disables the interval worker)");
  }
  const appBaseUrl = parseAppBaseUrl(appBaseUrlOption ?? env?.APP_BASE_URL);
  // Throws MAIL_CONFIG_INVALID on a named-but-incomplete provider:
  // boot fails loud instead of running with silently-dead mail.
  const mail = createMailFromEnv(env, {
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(connectImpl ? { connectImpl } : {}),
  });

  // Proof ledger: configured != working. Only a provider acceptance
  // (its own message id, enforced by providers.js) or an SMTP
  // verify() probe flips ok to true; a later failure flips it back.
  const proof = {
    provenAt: null, provenBy: null, // "send" | "verify"
    sendsAccepted: 0, sendsFailed: 0,
    lastFailureAt: null, lastFailureCode: null,
  };
  const recordAccepted = () => {
    proof.sendsAccepted += 1;
    proof.provenAt = new Date().toISOString();
    proof.provenBy = "send";
    proof.lastFailureAt = null;
    proof.lastFailureCode = null;
  };
  const recordFailed = (err) => {
    proof.sendsFailed += 1;
    proof.lastFailureAt = new Date().toISOString();
    proof.lastFailureCode = typeof err?.code === "string" ? err.code : "MAIL_SEND_FAILED";
  };

  let emailProvider = null;
  let identityMailer = null;
  let sendPasswordChangedNotice = null;
  if (mail.configured) {
    const inner = mail.emailProvider;
    emailProvider = Object.freeze({
      channel: "email",
      name: inner.name,
      configured: true,
      async send(message) {
        try {
          const result = await inner.send(message);
          recordAccepted();
          return result;
        } catch (err) {
          recordFailed(err);
          throw err;
        }
      },
    });
    const sendIdentity = async (kind, email, token) => {
      const { subject, bodyText } = identityMail(kind, { token, appBaseUrl });
      await emailProvider.send({
        destination: email,
        rendered: {
          subject, body: bodyText,
          bodyHtml: `<p>${escapeHtml(bodyText).replaceAll("\n", "<br>")}</p>`,
        },
        // Idempotency key is a hash of the token, never the token:
        // providers echo it in headers/logs, the token must not ride.
        deliveryId: token
          ? `identity-${kind}-${createHash("sha256").update(token).digest("hex").slice(0, 32)}`
          : `identity-${kind}-${randomUUID()}`,
      });
    };
    identityMailer = Object.freeze({
      sendVerificationEmail: (email, token) => sendIdentity("verification", email, token),
      sendRecoveryEmail: (email, token) => sendIdentity("recovery", email, token),
      sendExistingAccountEmail: (email) => sendIdentity("existing_account", email, null),
    });
    // Steps 21-25 recovery notice: same provider, same proof ledger.
    // A send resolves only on provider acceptance (message id), so
    // the recovery layer's notice:"accepted" is never a fake claim.
    sendPasswordChangedNotice = (email) =>
      sendIdentity("password_changed", email, null);
  }

  const describe = () => ({
    ...mail.describe(),
    appBaseUrlConfigured: appBaseUrl !== null,
    identityMailer: identityMailer !== null,
    notificationsEmailProvider: emailProvider !== null,
    sendsAccepted: proof.sendsAccepted,
    sendsFailed: proof.sendsFailed,
    provenAt: proof.provenAt,
    provenBy: proof.provenBy,
    lastFailureAt: proof.lastFailureAt,
    lastFailureCode: proof.lastFailureCode,
  });

  const readiness = () => {
    if (!mail.configured) {
      return {
        ...describe(), ok: false,
        reason: "no mail provider configured (MAIL_PROVIDER unset/none); " +
          "verification and recovery mail cannot be sent",
      };
    }
    if (proof.lastFailureAt && (!proof.provenAt || proof.lastFailureAt > proof.provenAt)) {
      return {
        ...describe(), state: "send_failed", ok: false,
        reason: `last mail send failed (${proof.lastFailureCode}); ` +
          "provider is configured but not currently accepting mail",
      };
    }
    if (!proof.provenAt) {
      return {
        ...describe(), ok: false,
        reason: "mail provider is configured but unverified: no provider " +
          "acceptance or SMTP verify probe has succeeded yet",
      };
    }
    return { ...describe(), state: "verified", ok: true };
  };

  const verify = async () => {
    const result = await mail.verify();
    if (result.verified) {
      proof.provenAt = new Date().toISOString();
      proof.provenBy = "verify";
      proof.lastFailureAt = null;
      proof.lastFailureCode = null;
    }
    return result;
  };

  // ---- queue worker -------------------------------------------------
  let timer = null;
  let draining = null;
  let targets = null;
  const drainOnce = async () => {
    if (!targets) return { identityJobs: 0, notifications: null };
    if (draining) return draining; // overlap guard: one drain at a time
    draining = (async () => {
      const identityJobs = targets.identity
        ? await targets.identity.drainMailQueue() : 0;
      const notifications = targets.notifications
        ? await targets.notifications.processQueue({ limit: 100 }) : null;
      return { identityJobs, notifications };
    })();
    try {
      return await draining;
    } finally {
      draining = null;
    }
  };
  const startWorker = ({ identity = null, notifications = null, logger = null } = {}) => {
    targets = { identity, notifications };
    if (!mail.configured || workerIntervalMs === 0 || timer) return false;
    timer = setInterval(() => {
      drainOnce().catch((err) => {
        // Queue failures surface in logs, never swallowed, never in a
        // request answer (identity design 7.4). No token/recipient:
        // transport errors are already scrubbed of secrets.
        logger?.error?.("mail queue drain failed", err);
      });
    }, workerIntervalMs);
    timer.unref?.();
    return true;
  };
  const stopWorker = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return Object.freeze({
    configured: mail.configured,
    provider: mail.provider,
    appBaseUrl,
    identityMailer,
    // Null when no provider is configured: the recovery layer then
    // honestly reports notice:"not_configured", never "sent".
    sendPasswordChangedNotice,
    providers: emailProvider ? Object.freeze({ email: emailProvider }) : Object.freeze({}),
    describe,
    readiness,
    verify,
    drainOnce,
    startWorker,
    stopWorker,
    workerRunning: () => timer !== null,
  });
}
