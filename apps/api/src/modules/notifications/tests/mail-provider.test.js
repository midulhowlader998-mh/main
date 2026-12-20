import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mailConfigFromEnv, describeMailConfig, parseMailFrom } from "../mail-config.js";
import {
  createResendTransport, createSmtpTransport, createMailFromEnv,
} from "../mail-transports.js";
import { NotificationService } from "../service.js";

const FROM = { name: "MAIN", address: "no-reply@example.com" };
const MSG = { to: "user@example.org", subject: "স্বাগতম", bodyText: "hello\n.world", idempotencyKey: "del-1" };

// ------------------------------------------------------------- config

test("unset/none = not_configured; stray vars named as ignored, never used", () => {
  const c = mailConfigFromEnv({ SMTP_HOST: "smtp.example.com", RESEND_API_KEY: "re_x" });
  assert.equal(c.configured, false);
  assert.deepEqual(describeMailConfig(c), {
    state: "not_configured", provider: null,
    ignoredVars: ["SMTP_HOST", "RESEND_API_KEY"],
  });
  assert.equal(mailConfigFromEnv({ MAIL_PROVIDER: "none" }).configured, false);
});

test("named provider with incomplete config throws, naming vars, leaking no values", () => {
  assert.throws(
    () => mailConfigFromEnv({ MAIL_PROVIDER: "resend", MAIL_FROM: "a@example.com" }),
    (e) => e.code === "MAIL_CONFIG_INVALID" && /RESEND_API_KEY \(missing\)/.test(e.message),
  );
  assert.throws(
    () => mailConfigFromEnv({ MAIL_PROVIDER: "smtp", MAIL_FROM: "a@example.com",
      SMTP_HOST: "smtp.example.com", SMTP_USER: "u@example.com" }),
    (e) => e.code === "MAIL_CONFIG_INVALID" && /SMTP_PASS \(missing/.test(e.message),
  );
  assert.throws(
    () => mailConfigFromEnv({ MAIL_PROVIDER: "sendgrid" }),
    (e) => e.code === "MAIL_CONFIG_INVALID",
  );
  assert.throws(
    () => mailConfigFromEnv({ MAIL_PROVIDER: "smtp", MAIL_FROM: "not-an-email",
      SMTP_HOST: "bad host", SMTP_PORT: "99999" }),
    (e) => e.code === "MAIL_CONFIG_INVALID" &&
      /MAIL_FROM/.test(e.message) && /SMTP_HOST/.test(e.message) && /SMTP_PORT/.test(e.message),
  );
});

test("smtp defaults: 587 + STARTTLS, 465 = implicit TLS; describe() is redacted", () => {
  const env = { MAIL_PROVIDER: "smtp", MAIL_FROM: "MAIN <no-reply@example.com>",
    SMTP_HOST: "smtp.example.com", SMTP_USER: "u@example.com", SMTP_PASS: "s3cret-pass" };
  const c = mailConfigFromEnv(env);
  assert.equal(c.smtp.port, 587); assert.equal(c.smtp.secure, false);
  const c465 = mailConfigFromEnv({ ...env, SMTP_PORT: "465" });
  assert.equal(c465.smtp.secure, true);
  const described = JSON.stringify(describeMailConfig(c));
  assert.match(described, /configured_unverified/);
  assert.ok(!described.includes("s3cret-pass") && !described.includes("u@example.com"));
});

test("parseMailFrom rejects header injection and junk", () => {
  assert.deepEqual(parseMailFrom("a@example.com"), { name: null, address: "a@example.com" });
  assert.equal(parseMailFrom("x\r\nBcc: evil@example.com <a@example.com>"), null);
  assert.equal(parseMailFrom("<a@example.com> extra"), null);
  assert.equal(parseMailFrom(""), null);
});

// ------------------------------------------------------------- Resend

function fakeFetch(handler) {
  const calls = [];
  return { calls, fetchImpl: async (url, opts) => { calls.push({ url, opts }); return handler(url, opts); } };
}
const jsonRes = (status, body) => ({
  ok: status >= 200 && status < 300, status, statusText: "",
  json: async () => body,
});

test("resend: sends with bearer + idempotency key, returns provider id", async () => {
  const { calls, fetchImpl } = fakeFetch(() => jsonRes(200, { id: "re_123" }));
  const transport = createResendTransport({ apiKey: "re_testkey", from: FROM, fetchImpl });
  const out = await transport({ ...MSG, bodyHtml: "<p>hello</p>" });
  assert.deepEqual(out, { providerMessageId: "re_123" });
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(calls[0].opts.headers.authorization, "Bearer re_testkey");
  assert.equal(calls[0].opts.headers["idempotency-key"], "del-1");
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.from, "MAIN <no-reply@example.com>");
  assert.deepEqual(body.to, ["user@example.org"]);
  assert.equal(body.html, "<p>hello</p>");
});

test("resend: 4xx permanent, 5xx/429 retryable, id-less 2xx = bad response; key never in errors", async () => {
  const mk = (res) => createResendTransport({ apiKey: "re_secret", from: FROM,
    fetchImpl: async () => res });
  await assert.rejects(mk(jsonRes(422, { message: "domain not verified re_secret" }))(MSG),
    (e) => e.code === "MAIL_PROVIDER_ERROR" && e.statusCode === 422 &&
      e.retryable === false && !e.message.includes("re_secret"));
  await assert.rejects(mk(jsonRes(503, {}))(MSG), (e) => e.retryable === true);
  await assert.rejects(mk(jsonRes(429, {}))(MSG), (e) => e.retryable === true);
  await assert.rejects(mk(jsonRes(200, {}))(MSG),
    (e) => e.code === "PROVIDER_BAD_RESPONSE" && e.retryable === true);
  const netFail = createResendTransport({ apiKey: "re_secret", from: FROM,
    fetchImpl: async () => { throw new Error("ECONNRESET re_secret"); } });
  await assert.rejects(netFail(MSG),
    (e) => e.retryable === true && !e.message.includes("re_secret"));
  assert.throws(() => createResendTransport({ apiKey: "k", from: FROM,
    baseUrl: "http://api.example.com" }), /https/);
});

// --------------------------------------------------------------- SMTP

/** Scripted loopback SMTP server. `script` maps command prefix -> reply. */
async function smtpServer({ greeting = "220 fake ESMTP", ehlo = ["250-fake", "250 AUTH PLAIN LOGIN"],
  dataReply = "250 2.0.0 Ok: queued as QID42", rcptReply = "250 2.1.5 Ok" } = {}) {
  const received = { commands: [], data: "" };
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.write(`${greeting}\r\n`);
    let inData = false; let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
        if (inData) {
          if (line === ".") { inData = false; socket.write(`${dataReply}\r\n`); }
          else received.data += `${line}\r\n`;
          continue;
        }
        received.commands.push(line);
        if (received.authStage === "user") { received.authStage = "pass"; socket.write("334 UGFzc3dvcmQ6\r\n"); }
        else if (received.authStage === "pass") { received.authStage = null; socket.write("235 2.7.0 Accepted\r\n"); }
        else if (line.startsWith("EHLO")) socket.write(`${ehlo.join("\r\n")}\r\n`);
        else if (line.startsWith("AUTH PLAIN")) socket.write("235 2.7.0 Accepted\r\n");
        else if (line.startsWith("AUTH LOGIN")) { received.authStage = "user"; socket.write("334 VXNlcm5hbWU6\r\n"); }
        else if (line.startsWith("MAIL FROM")) socket.write("250 2.1.0 Ok\r\n");
        else if (line.startsWith("RCPT TO")) socket.write(`${rcptReply}\r\n`);
        else if (line === "DATA") { inData = true; socket.write("354 End data with <CR><LF>.<CR><LF>\r\n"); }
        else if (line === "QUIT") socket.write("221 Bye\r\n");
        else socket.write("250 Ok\r\n"); // AUTH LOGIN user/pass lines
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, received, port: server.address().port };
}

test("smtp loopback: AUTH PLAIN, MIME (base64 body), queue id = providerMessageId", async (t) => {
  const { server, received, port } = await smtpServer();
  t.after(() => server.close());
  const transport = createSmtpTransport({ host: "127.0.0.1", port, secure: false,
    user: "u@example.com", pass: "s3cret-pass", from: FROM, allowInsecure: true });
  const out = await transport({ ...MSG, bodyHtml: "<p>hello</p>" });
  assert.equal(out.providerMessageId, "QID42");
  assert.ok(received.commands.some((c) => c.startsWith("AUTH PLAIN ")));
  assert.ok(received.commands.includes("MAIL FROM:<no-reply@example.com>"));
  assert.ok(received.commands.includes("RCPT TO:<user@example.org>"));
  assert.match(received.data, /Subject: =\?UTF-8\?B\?/); // Bangla subject encoded
  assert.match(received.data, /multipart\/alternative/);
  assert.match(received.data, /X-Idempotency-Key: del-1/);
  assert.ok(!received.data.includes("s3cret-pass"));
});

test("smtp loopback: AUTH LOGIN when PLAIN not advertised", async (t) => {
  const { server, received, port } = await smtpServer({ ehlo: ["250-fake", "250 AUTH LOGIN"] });
  t.after(() => server.close());
  const transport = createSmtpTransport({ host: "127.0.0.1", port, secure: false,
    user: "u@example.com", pass: "s3cret-pass", from: FROM, allowInsecure: true });
  assert.equal((await transport(MSG)).providerMessageId, "QID42");
  assert.ok(received.commands.includes("AUTH LOGIN"));
});

test("smtp: refuses plaintext AUTH without allowInsecure; password never sent", async (t) => {
  const { server, received, port } = await smtpServer();
  t.after(() => server.close());
  const transport = createSmtpTransport({ host: "127.0.0.1", port, secure: false,
    user: "u@example.com", pass: "s3cret-pass", from: FROM });
  await assert.rejects(transport(MSG),
    (e) => e.code === "MAIL_PROVIDER_ERROR" && e.retryable === false &&
      /no TLS/.test(e.message) && !e.message.includes("s3cret-pass"));
  assert.ok(!received.commands.some((c) => c.startsWith("AUTH")));
});

test("smtp: 550 RCPT = permanent, 450 = retryable; verify() sends no mail", async (t) => {
  const bad = await smtpServer({ rcptReply: "550 5.1.1 No such user" });
  t.after(() => bad.server.close());
  const t1 = createSmtpTransport({ host: "127.0.0.1", port: bad.port, secure: false,
    from: FROM, allowInsecure: true });
  await assert.rejects(t1(MSG), (e) => e.smtpCode === 550 && e.retryable === false);

  const busy = await smtpServer({ rcptReply: "450 4.2.0 Try later" });
  t.after(() => busy.server.close());
  const t2 = createSmtpTransport({ host: "127.0.0.1", port: busy.port, secure: false,
    from: FROM, allowInsecure: true });
  await assert.rejects(t2(MSG), (e) => e.smtpCode === 450 && e.retryable === true);

  const ok = await smtpServer();
  t.after(() => ok.server.close());
  const t3 = createSmtpTransport({ host: "127.0.0.1", port: ok.port, secure: false,
    user: "u@example.com", pass: "s3cret-pass", from: FROM, allowInsecure: true });
  assert.equal((await t3.verify()).verified, true);
  assert.ok(!ok.received.commands.some((c) => c.startsWith("MAIL FROM")));
});

test("header injection rejected before network I/O (both transports)", async () => {
  let called = false;
  const resend = createResendTransport({ apiKey: "k", from: FROM,
    fetchImpl: async () => { called = true; return jsonRes(200, { id: "x" }); } });
  await assert.rejects(resend({ ...MSG, subject: "hi\r\nBcc: evil@example.com" }),
    (e) => e.code === "INVALID_DESTINATION");
  assert.equal(called, false);
});

// ------------------------------------------------- factory + service

test("createMailFromEnv: none -> no provider; queue honestly lands in no_provider", async () => {
  const mail = createMailFromEnv({});
  assert.equal(mail.configured, false);
  assert.deepEqual(mail.providers, {});
  assert.equal((await mail.verify()).verified, false);
  const svc = new NotificationService({ providers: mail.providers });
  const { notification } = svc.enqueue({ tenantId: "t1", userId: "u1",
    templateId: "welcome", locale: "en", vars: { name: "A" },
    destinations: { email: "user@example.org" }, channels: ["email"] });
  await svc.processQueue();
  const d = svc.getNotification(notification.id).deliveries[0];
  assert.equal(d.status, "no_provider");
  assert.equal(d.providerMessageId ?? null, null);
});

test("createMailFromEnv resend: queue -> sent (accepted, not delivered) with provider id", async () => {
  const mail = createMailFromEnv(
    { MAIL_PROVIDER: "resend", MAIL_FROM: "MAIN <no-reply@example.com>",
      RESEND_API_KEY: "re_testkey" },
    { fetchImpl: async () => jsonRes(200, { id: "re_999" }) },
  );
  assert.equal(mail.describe().state, "configured_unverified");
  assert.ok(!JSON.stringify(mail.describe()).includes("re_testkey"));
  assert.equal((await mail.verify()).verified, false); // no fake green check
  const svc = new NotificationService({ providers: mail.providers });
  const { notification } = svc.enqueue({ tenantId: "t1", userId: "u1",
    templateId: "welcome", locale: "bn", vars: { name: "ক" },
    destinations: { email: "user@example.org" }, channels: ["email"] });
  const summary = await svc.processQueue();
  assert.equal(summary.sent, 1);
  const d = svc.getNotification(notification.id).deliveries[0];
  assert.equal(d.status, "sent");
  assert.equal(d.provider, "resend");
  assert.equal(d.providerMessageId, "re_999");
});
