/**
 * Wave 19 Dev5: mail wired into the server — identity mailer +
 * notifications email provider from MAIL_* env, queue worker, and
 * honest readiness (ok only after provider proof). Real HTTP, fake
 * provider transports at the documented seams (Resend fetchImpl,
 * loopback SMTP server). No test claims delivery: provider
 * acceptance ("sent"/"queued") is all that is ever asserted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createWiredApp } from "../wiring.js";
import { NotificationService } from "../../modules/notifications/index.js";

const PASSWORD = "correct-horse-9";
const RESEND_ENV = {
  MAIL_PROVIDER: "resend",
  MAIL_FROM: "MAIN <no-reply@example.com>",
  RESEND_API_KEY: "re_test_secret",
  APP_BASE_URL: "https://app.example.com",
};

async function withApp(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

async function post(base, path, body) {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, data: json?.data, error: json?.error };
}
const register = (base, handle, email = `${handle}@example.com`) =>
  post(base, "/api/v1/auth/register", {
    email, handle, displayName: handle, password: PASSWORD,
    dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });

function fakeResend() {
  const sent = [];
  let failWith = null;
  return {
    sent,
    fail(status) { failWith = status; },
    fetchImpl: async (url, opts) => {
      sent.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
      if (failWith) {
        return { ok: false, status: failWith, statusText: "", json: async () => ({}) };
      }
      return { ok: true, status: 200, statusText: "", json: async () => ({ id: `re_${sent.length}` }) };
    },
  };
}
const tokenOf = (mail) => mail.body.text.match(/Token: (\S+)/)?.[1];

test("no mail option: legacy honesty — no mailer, no mail readiness check", async () => {
  await withApp({}, async (app, base) => {
    assert.equal(app.mail, null);
    const reg = await register(base, "noletter_a");
    assert.equal(reg.status, 202);
    assert.equal(reg.data.verificationDelivery, "not_configured");
    const ready = await (await fetch(`${base}/health/ready`)).json();
    assert.equal(ready.data.checks.mail, undefined, "no mail check claimed");
  });
});

test("mail env none: not_configured readiness fails, stray vars ignored by name", async () => {
  await withApp(
    { mail: { env: { SMTP_HOST: "smtp.example.com" }, workerIntervalMs: 0 } },
    async (app, base) => {
      assert.equal(app.mail.configured, false);
      assert.equal(app.mail.workerRunning(), false);
      const readiness = app.mail.readiness();
      assert.equal(readiness.state, "not_configured");
      assert.equal(readiness.ok, false);
      assert.deepEqual(readiness.ignoredVars, ["SMTP_HOST"]);
      const reg = await register(base, "quiet_a");
      assert.equal(reg.data.verificationDelivery, "not_configured");
      const ready = await (await fetch(`${base}/health/ready`)).json();
      assert.deepEqual(ready.data.checks.mail, { ok: false }, "public shape is ok-only");
      assert.deepEqual(await app.mail.drainOnce(),
        { identityJobs: 0, notifications: { considered: 0, sent: 0, delivered: 0, failed: 0, retried: 0, noProvider: 0, skippedKillSwitch: 0, deferredQuietHours: 0, suppressed: 0 } });
    },
  );
});

test("incomplete provider / bad APP_BASE_URL abort boot, leaking no secret", async () => {
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, mail: { env: {
      MAIL_PROVIDER: "resend", MAIL_FROM: "a@example.com",
    } } }),
    (e) => e.code === "MAIL_CONFIG_INVALID" && /RESEND_API_KEY/.test(e.message),
  );
  await assert.rejects(
    createWiredApp({ loadModuleCode: false, mail: { env: {
      ...RESEND_ENV, APP_BASE_URL: "https://user:pw@app.example.com/?x=1",
    } } }),
    (e) => e.code === "MAIL_CONFIG_INVALID" && /APP_BASE_URL/.test(e.message) &&
      !e.message.includes("pw") && !e.message.includes("re_test_secret"),
  );
});

test("resend wired end to end: identity + notifications, proof-gated readiness", async () => {
  const resend = fakeResend();
  await withApp(
    { mail: { env: RESEND_ENV, fetchImpl: resend.fetchImpl, workerIntervalMs: 0 } },
    async (app, base) => {
      // Configured is NOT verified: readiness fails until proof.
      let readiness = app.mail.readiness();
      assert.equal(readiness.state, "configured_unverified");
      assert.equal(readiness.ok, false);
      assert.equal(readiness.provider, "resend");
      assert.ok(!JSON.stringify(readiness).includes("re_test_secret"));

      // Register really mails (provider accepted -> "queued") and
      // the token in that mail really verifies the account.
      const reg = await register(base, "letter_a");
      assert.equal(reg.status, 202);
      assert.equal(reg.data.verificationDelivery, "queued");
      assert.equal(resend.sent.length, 1);
      const verifyMail = resend.sent[0];
      assert.equal(verifyMail.url, "https://api.resend.com/emails");
      assert.deepEqual(verifyMail.body.to, ["letter_a@example.com"]);
      assert.match(verifyMail.body.subject, /Verify your email/);
      assert.match(verifyMail.body.text, /ইমেইল যাচাই/, "Bangla first");
      const token = tokenOf(verifyMail);
      assert.ok(token);
      assert.ok(verifyMail.body.text.includes(
        `https://app.example.com/#/verify?token=${encodeURIComponent(token)}`));
      assert.ok(!verifyMail.headers["idempotency-key"].includes(token),
        "raw token never rides in a provider header");
      const verified = await post(base, "/api/v1/auth/verify-email", { token });
      assert.equal(verified.status, 200);
      assert.equal(verified.data.verified, true);

      // Proof recorded: readiness now ok, public shape still ok-only.
      readiness = app.mail.readiness();
      assert.equal(readiness.state, "verified");
      assert.equal(readiness.ok, true);
      assert.equal(readiness.provenBy, "send");
      assert.equal(readiness.sendsAccepted, 1);
      const ready = await (await fetch(`${base}/health/ready`)).json();
      assert.deepEqual(ready.data.checks.mail, { ok: true });

      // Duplicate registration mails the OWNER (no token), same
      // honest "queued" the fresh path reported.
      const dup = await register(base, "letter_b", "letter_a@example.com");
      assert.equal(dup.data.verificationDelivery, "queued");
      assert.equal(resend.sent.length, 2);
      assert.match(resend.sent[1].body.subject, /already have an account/);
      assert.equal(tokenOf(resend.sent[1]), undefined);

      // Recovery is queued outside the request: nothing sent until
      // the worker drains, then the mailed token resets the password.
      const rec = await post(base, "/api/v1/auth/recovery", { email: "letter_a@example.com" });
      assert.equal(rec.status, 202);
      assert.equal(rec.data.delivery, "accepted");
      assert.equal(resend.sent.length, 2, "no inline send inside the request");
      const drained = await app.mail.drainOnce();
      assert.equal(drained.identityJobs, 1);
      assert.equal(resend.sent.length, 3);
      assert.match(resend.sent[2].body.subject, /Password recovery/);
      const resetToken = tokenOf(resend.sent[2]);
      assert.ok(resend.sent[2].body.text.includes(
        `https://app.example.com/#/reset?token=${encodeURIComponent(resetToken)}`));
      const consumed = await post(base, "/api/v1/auth/recovery/consume",
        { token: resetToken, newPassword: "brand-new-password-7" });
      assert.equal(consumed.status, 200, JSON.stringify(consumed.json));
      const oldLogin = await post(base, "/api/v1/auth/login",
        { email: "letter_a@example.com", password: PASSWORD });
      assert.equal(oldLogin.status, 401);
      const newLogin = await post(base, "/api/v1/auth/login",
        { email: "letter_a@example.com", password: "brand-new-password-7" });
      assert.equal(newLogin.status, 200, JSON.stringify(newLogin.json));

      // Notifications email channel: host enqueue -> drain -> sent
      // with the provider's id, never "delivered" without a receipt.
      const enqueued = app.services.notifications.enqueue({
        tenantId: "t1", userId: "u1", templateId: "welcome",
        vars: { name: "Mail A" }, channels: ["email"],
        destinations: { email: "letter_a@example.com" },
      });
      await app.mail.drainOnce();
      const view = app.services.notifications.getNotification(enqueued.notification.id);
      assert.equal(view.deliveries[0].status, "sent");
      assert.equal(view.deliveries[0].provider, "resend");
      assert.match(view.deliveries[0].providerMessageId, /^re_\d+$/);
      assert.equal(view.deliveries[0].deliveredAt, null);

      // Provider starts failing: register honestly says "failed"
      // and readiness flips back to failing until the next success.
      resend.fail(503);
      const reg2 = await register(base, "letter_c");
      assert.equal(reg2.data.verificationDelivery, "failed");
      readiness = app.mail.readiness();
      assert.equal(readiness.state, "send_failed");
      assert.equal(readiness.ok, false);
      assert.equal(readiness.lastFailureCode, "MAIL_PROVIDER_ERROR");
      resend.fail(null);
      const reg3 = await register(base, "letter_d");
      assert.equal(reg3.data.verificationDelivery, "queued");
      assert.equal(app.mail.readiness().ok, true, "recovery of proof");
    },
  );
});

test("no APP_BASE_URL: token-only mail, no invented link", async () => {
  const resend = fakeResend();
  const { APP_BASE_URL, ...env } = RESEND_ENV;
  await withApp(
    { mail: { env, fetchImpl: resend.fetchImpl, workerIntervalMs: 0 } },
    async (app, base) => {
      assert.equal(app.mail.describe().appBaseUrlConfigured, false);
      const reg = await register(base, "nolink_a");
      assert.equal(reg.data.verificationDelivery, "queued");
      assert.ok(tokenOf(resend.sent[0]));
      assert.ok(!resend.sent[0].body.text.includes("http"), "no fabricated URL");
    },
  );
});

/** Minimal scripted loopback SMTP server capturing DATA. */
async function smtpServer() {
  const received = { data: "" };
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.write("220 fake ESMTP\r\n");
    let inData = false; let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
        if (inData) {
          if (line === ".") { inData = false; socket.write("250 Ok: queued as QID9\r\n"); }
          else received.data += `${line}\r\n`;
          continue;
        }
        if (line.startsWith("EHLO")) socket.write("250-fake\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH")) socket.write("235 ok\r\n");
        else if (line === "DATA") { inData = true; socket.write("354 go\r\n"); }
        else if (line === "QUIT") socket.write("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, received, port: server.address().port };
}

test("smtp wired: verify() probe proves readiness; register mail really sent", async () => {
  const smtp = await smtpServer();
  try {
    await withApp(
      { mail: { workerIntervalMs: 0, env: {
        MAIL_PROVIDER: "smtp", MAIL_FROM: "MAIN <no-reply@example.com>",
        SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port),
        SMTP_ALLOW_INSECURE: "true", APP_BASE_URL: "https://app.example.com",
      } } },
      async (app, base) => {
        assert.equal(app.mail.readiness().state, "configured_unverified");
        const probe = await app.mail.verify();
        assert.equal(probe.verified, true);
        assert.equal(smtp.received.data, "", "probe sends no mail");
        assert.equal(app.mail.readiness().ok, true);
        assert.equal(app.mail.readiness().provenBy, "verify");

        const reg = await register(base, "letter_e");
        assert.equal(reg.data.verificationDelivery, "queued");
        assert.match(smtp.received.data, /To: letter_e@example\.com/);
        // Body is base64 MIME; decode and verify with the real token.
        // Multipart (text+html): decode every base64 block.
        const text = smtp.received.data.split("\r\n\r\n").slice(1)
          .map((part) => Buffer.from(part.replace(/[^A-Za-z0-9+/=]/g, ""), "base64").toString("utf8"))
          .join("\n");
        const token = text.match(/Token: (\S+)/)[1];
        const verified = await post(base, "/api/v1/auth/verify-email", { token });
        assert.equal(verified.data.verified, true);
      },
    );
  } finally {
    smtp.server.close();
  }
});

test("interval worker drains recovery mail without a manual drain; close stops it", async () => {
  const resend = fakeResend();
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    mail: { env: RESEND_ENV, fetchImpl: resend.fetchImpl, workerIntervalMs: 20 },
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal(app.mail.workerRunning(), true);
    await register(base, "runner_a");
    assert.equal(resend.sent.length, 1);
    await post(base, "/api/v1/auth/recovery", { email: "runner_a@example.com" });
    const deadline = Date.now() + 5000;
    while (resend.sent.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(resend.sent.length, 2, "worker sent the queued recovery mail");
    assert.match(resend.sent[1].body.subject, /Password recovery/);
  } finally {
    await app.close();
  }
  assert.equal(app.mail.workerRunning(), false);
});

test("caller-injected mailer and email provider win over env mail", async () => {
  const resend = fakeResend();
  const identityCalls = [];
  const providerCalls = [];
  await withApp(
    {
      mail: { env: RESEND_ENV, fetchImpl: resend.fetchImpl, workerIntervalMs: 0 },
      identityDeps: { mailer: {
        sendVerificationEmail: async (email, token) => identityCalls.push(["verify", email, token]),
        sendRecoveryEmail: async (email, token) => identityCalls.push(["recovery", email, token]),
        sendExistingAccountEmail: async (email) => identityCalls.push(["existing", email]),
      } },
      notificationsDeps: { providers: { email: {
        channel: "email", name: "caller", configured: true,
        send: async (m) => { providerCalls.push(m); return { providerMessageId: "caller-1", provider: "caller" }; },
      } } },
    },
    async (app, base) => {
      const reg = await register(base, "caller_a");
      assert.equal(reg.data.verificationDelivery, "queued");
      assert.equal(identityCalls.length, 1);
      assert.equal(resend.sent.length, 0, "env provider untouched for identity");
      const enqueued = app.services.notifications.enqueue({
        tenantId: "t1", userId: "u1", templateId: "welcome",
        vars: { name: "Caller" }, channels: ["email"],
        destinations: { email: "caller_a@example.com" },
      });
      await app.mail.drainOnce();
      assert.equal(providerCalls.length, 1);
      assert.equal(resend.sent.length, 0, "env provider untouched for notifications");
      const view = app.services.notifications.getNotification(enqueued.notification.id);
      assert.equal(view.deliveries[0].providerMessageId, "caller-1");
    },
  );
});

test("injected notifications service: no_provider deliveries requeued once mail exists", async () => {
  const resend = fakeResend();
  const notifications = new NotificationService();
  const enqueued = notifications.enqueue({
    tenantId: "t1", userId: "u1", templateId: "welcome",
    vars: { name: "Queued" }, channels: ["email"],
    destinations: { email: "queued@example.com" },
  });
  await notifications.processQueue();
  assert.equal(
    notifications.getNotification(enqueued.notification.id).deliveries[0].status,
    "no_provider", "honestly not sent before a provider existed");

  await withApp(
    {
      mail: { env: RESEND_ENV, fetchImpl: resend.fetchImpl, workerIntervalMs: 0 },
      notificationsDeps: { service: notifications },
    },
    async (app) => {
      assert.equal(app.mail.requeuedNoProvider, 1);
      await app.mail.drainOnce();
      const view = notifications.getNotification(enqueued.notification.id);
      assert.equal(view.deliveries[0].status, "sent");
      assert.match(view.deliveries[0].providerMessageId, /^re_\d+$/);
    },
  );
});
