import net from "node:net";
import tls from "node:tls";
import { randomUUID } from "node:crypto";
import { NotificationError } from "./errors.js";
import { createEmailProvider } from "./providers.js";
import { mailConfigFromEnv, describeMailConfig } from "./mail-config.js";

/**
 * Real mail transports behind the notifications email-adapter contract:
 *   transport({ to, subject, bodyText, bodyHtml, idempotencyKey })
 *     -> { providerMessageId }   (provider ACCEPTED it; not "delivered")
 *
 * Zero dependencies: Resend over global fetch, SMTP over node:net/tls.
 *
 * Honesty / safety rules:
 *  - Success requires provider evidence: Resend 2xx WITH an id; SMTP a
 *    250 reply after DATA. Anything else throws — no invented ids, no
 *    bare-resolve success (providers.js re-checks the id too).
 *  - Errors carry statusCode/retryable for retry.js and NEVER contain
 *    the API key, SMTP password/user, or their base64 forms, even if
 *    the provider echoes them back.
 *  - SMTP credentials are only sent over TLS (implicit or STARTTLS),
 *    unless allowInsecure was explicitly configured (dev/loopback).
 *  - CRLF header injection in to/subject/from is rejected before any
 *    network I/O. Bodies are base64 MIME; DATA lines are dot-stuffed.
 */

const RESEND_DEFAULT_BASE = "https://api.resend.com";
const EMAIL = /^[^\s@<>()[\]\\.,;:"']+@[^\s@<>()[\]\\.,;:"']+\.[^\s@<>()[\]\\.,;:"']{2,}$/;

function scrub(text, secrets) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join("[redacted]");
    const b64 = Buffer.from(secret).toString("base64");
    if (b64.length >= 8) out = out.split(b64).join("[redacted]");
  }
  return out.slice(0, 300);
}

function providerError(message, { statusCode = null, retryable, secrets = [] } = {}) {
  return new NotificationError("MAIL_PROVIDER_ERROR", scrub(message, secrets), {
    retryable: retryable ?? (statusCode === 408 || statusCode === 429 || statusCode >= 500),
    ...(statusCode ? { statusCode } : {}),
  });
}

function checkMessage({ to, subject, bodyText, bodyHtml }) {
  const bad = (what) => new NotificationError("INVALID_DESTINATION",
    `invalid mail ${what}; message was NOT sent`, { retryable: false });
  if (typeof to !== "string" || !EMAIL.test(to.trim())) throw bad("recipient");
  if (typeof subject !== "string" || !subject.trim() || /[\r\n]/.test(subject)) throw bad("subject");
  if (typeof bodyText !== "string" || !bodyText.trim()) throw bad("body (text required)");
  if (bodyHtml !== undefined && bodyHtml !== null && typeof bodyHtml !== "string") throw bad("bodyHtml");
  return { to: to.trim(), subject: subject.trim(), bodyText, bodyHtml: bodyHtml || null };
}

const formatFrom = (from) => (from.name ? `${from.name} <${from.address}>` : from.address);

// ---------------------------------------------------------------- Resend

export function createResendTransport({
  apiKey, from, fetchImpl = globalThis.fetch,
  baseUrl = RESEND_DEFAULT_BASE, timeoutMs = 15000,
} = {}) {
  if (!apiKey || typeof apiKey !== "string") throw new Error("createResendTransport: apiKey required");
  if (!from?.address || !EMAIL.test(from.address)) throw new Error("createResendTransport: valid from required");
  if (typeof fetchImpl !== "function") throw new Error("createResendTransport: fetch unavailable");
  // The key must never travel over plaintext to a non-loopback host.
  const base = new URL(baseUrl);
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(base.hostname);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && loopback)) {
    throw new Error("createResendTransport: baseUrl must be https (http only for loopback tests)");
  }
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/emails`;

  return async function resendTransport(message) {
    const { to, subject, bodyText, bodyHtml } = checkMessage(message);
    const headers = {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    };
    // Resend honours Idempotency-Key: a queue retry after a timeout
    // replays the original send instead of mailing twice.
    if (typeof message.idempotencyKey === "string" && message.idempotencyKey.trim()) {
      headers["idempotency-key"] = message.idempotencyKey.trim().slice(0, 256);
    }
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          from: formatFrom(from), to: [to], subject,
          text: bodyText, ...(bodyHtml ? { html: bodyHtml } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw providerError(`resend request failed: ${err?.message ?? err}`,
        { retryable: true, secrets: [apiKey] });
    }
    let payload = null;
    try { payload = await response.json(); } catch { /* handled below */ }
    if (!response.ok) {
      const detail = payload?.message ?? payload?.name ?? response.statusText ?? "";
      throw providerError(`resend rejected mail (HTTP ${response.status}) ${detail}`.trim(),
        { statusCode: response.status, secrets: [apiKey] });
    }
    const id = payload?.id;
    if (typeof id !== "string" || !id.trim()) {
      throw new NotificationError("PROVIDER_BAD_RESPONSE",
        "resend returned success without a message id; treating as not sent",
        { retryable: true });
    }
    return { providerMessageId: id };
  };
}

// ------------------------------------------------------------------ SMTP

function encodeHeader(value) {
  // RFC 2047 encoded-word for non-ASCII (e.g. Bangla subjects/names).
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function mimeMessage({ from, to, subject, bodyText, bodyHtml, idempotencyKey, date, messageId }) {
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
  const headers = [
    `From: ${from.name ? `${encodeHeader(from.name)} <${from.address}>` : from.address}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${messageId}`,
    ...(typeof idempotencyKey === "string" && /^[\x21-\x7e]{1,200}$/.test(idempotencyKey)
      ? [`X-Idempotency-Key: ${idempotencyKey}`] : []),
    "MIME-Version: 1.0",
  ];
  if (!bodyHtml) {
    return [...headers, 'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: base64", "", b64(bodyText)].join("\r\n");
  }
  const boundary = `=_main_${randomUUID().replaceAll("-", "")}`;
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, 'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: base64", "", b64(bodyText),
    `--${boundary}`, 'Content-Type: text/html; charset="utf-8"',
    "Content-Transfer-Encoding: base64", "", b64(bodyHtml),
    `--${boundary}--`, "",
  ].join("\r\n");
}

/** Minimal SMTP reply reader: handles multiline "250-... / 250 ..." replies. */
class SmtpSession {
  constructor(socket, timeoutMs) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.buffer = "";
    this.waiter = null;
    this.failure = null;
    this.#bind(socket);
  }
  #bind(socket) {
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => { this.buffer += chunk; this.#pump(); });
    socket.on("error", (err) => this.#fail(err));
    socket.on("close", () => this.#fail(new Error("SMTP connection closed")));
  }
  #fail(err) {
    this.failure ??= err;
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.reject(this.failure); }
  }
  #pump() {
    if (!this.waiter) return;
    const lines = this.buffer.split("\r\n");
    // Complete when a line "NNN " (or bare "NNN") terminates the reply.
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3}( |$)/.test(lines[i])) {
        const replyLines = lines.slice(0, i + 1);
        this.buffer = lines.slice(i + 1).join("\r\n");
        const w = this.waiter; this.waiter = null;
        w.resolve({
          code: Number(replyLines[0].slice(0, 3)),
          text: replyLines.map((l) => l.slice(4)).join("\n"),
          lines: replyLines,
        });
        return;
      }
    }
  }
  readReply() {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(Object.assign(new Error(`SMTP reply timed out after ${this.timeoutMs}ms`),
          { code: "ETIMEDOUT" }));
      }, this.timeoutMs);
      this.waiter = {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      };
      this.#pump();
    });
  }
  async command(line, expect) {
    this.socket.write(`${line}\r\n`);
    const reply = await this.readReply();
    if (!expect.includes(reply.code)) {
      const err = providerError(`SMTP ${line.split(" ")[0]} rejected (${reply.code}) ${reply.text}`,
        { statusCode: reply.code, retryable: reply.code >= 400 && reply.code < 500,
          secrets: this.secrets ?? [] });
      err.smtpCode = reply.code;
      throw err;
    }
    return reply;
  }
  upgradeToTls(host) {
    return new Promise((resolve, reject) => {
      const plain = this.socket;
      plain.removeAllListeners("data");
      plain.removeAllListeners("error");
      plain.removeAllListeners("close");
      const secureSocket = tls.connect({ socket: plain, servername: host }, () => {
        this.buffer = "";
        this.#bind(secureSocket);
        resolve();
      });
      secureSocket.once("error", reject);
    });
  }
  close() { try { this.socket.destroy(); } catch { /* already gone */ } }
}

export function createSmtpTransport({
  host, port = 587, secure = port === 465, user = null, pass = null,
  from, allowInsecure = false, timeoutMs = 15000,
  connectImpl = null, // test seam: ({host,port,secure}) -> socket
  now = () => new Date(), idGen = randomUUID,
} = {}) {
  if (!host || /[\s\r\n]/.test(host)) throw new Error("createSmtpTransport: valid host required");
  if (!from?.address || !EMAIL.test(from.address)) throw new Error("createSmtpTransport: valid from required");
  if (Boolean(user) !== Boolean(pass)) throw new Error("createSmtpTransport: user/pass both or neither");
  const secrets = [pass, user, user && pass ? `\0${user}\0${pass}` : null].filter(Boolean);
  const ehloName = from.address.split("@")[1];

  async function openSession() {
    const socket = connectImpl
      ? await connectImpl({ host, port, secure })
      : secure
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port });
    const session = new SmtpSession(socket, timeoutMs);
    session.secrets = secrets;
    try {
      const greeting = await session.readReply();
      if (greeting.code !== 220) {
        throw providerError(`SMTP greeting rejected (${greeting.code}) ${greeting.text}`,
          { statusCode: greeting.code, retryable: greeting.code >= 400 && greeting.code < 500, secrets });
      }
      let ehlo = await session.command(`EHLO ${ehloName}`, [250]);
      let extensions = ehlo.lines.map((l) => l.slice(4).trim().toUpperCase());
      let encrypted = secure;
      if (!secure && extensions.some((e) => e.startsWith("STARTTLS"))) {
        await session.command("STARTTLS", [220]);
        await session.upgradeToTls(host);
        encrypted = true;
        ehlo = await session.command(`EHLO ${ehloName}`, [250]);
        extensions = ehlo.lines.map((l) => l.slice(4).trim().toUpperCase());
      }
      if (user) {
        if (!encrypted && !allowInsecure) {
          throw providerError(
            "SMTP server offers no TLS; refusing to send credentials in plaintext " +
            "(set SMTP_ALLOW_INSECURE=true only for dev/loopback)",
            { retryable: false, secrets });
        }
        const authLine = extensions.find((e) => e.startsWith("AUTH")) ?? "";
        if (/\bPLAIN\b/.test(authLine) || !authLine) {
          const token = Buffer.from(`\0${user}\0${pass}`, "utf8").toString("base64");
          await session.command(`AUTH PLAIN ${token}`, [235]);
        } else if (/\bLOGIN\b/.test(authLine)) {
          await session.command("AUTH LOGIN", [334]);
          await session.command(Buffer.from(user, "utf8").toString("base64"), [334]);
          await session.command(Buffer.from(pass, "utf8").toString("base64"), [235]);
        } else {
          throw providerError("SMTP server advertises no supported AUTH mechanism (PLAIN/LOGIN)",
            { retryable: false, secrets });
        }
      } else if (!encrypted && !allowInsecure && !["127.0.0.1", "localhost", "::1"].includes(host)) {
        throw providerError(
          "SMTP server offers no TLS; refusing to send mail in plaintext " +
          "(set SMTP_ALLOW_INSECURE=true only for dev/loopback)",
          { retryable: false, secrets });
      }
      return session;
    } catch (err) {
      session.close();
      if (err instanceof NotificationError) throw err;
      throw providerError(`SMTP connection failed: ${err?.message ?? err}`,
        { retryable: true, secrets });
    }
  }

  const transport = async function smtpTransport(message) {
    const { to, subject, bodyText, bodyHtml } = checkMessage(message);
    const messageId = `<${idGen()}@${ehloName}>`;
    const session = await openSession();
    try {
      await session.command(`MAIL FROM:<${from.address}>`, [250]);
      await session.command(`RCPT TO:<${to}>`, [250, 251]);
      await session.command("DATA", [354]);
      const raw = mimeMessage({
        from, to, subject, bodyText, bodyHtml,
        idempotencyKey: message.idempotencyKey, date: now(), messageId,
      });
      // Dot-stuffing: a lone "." line must never end DATA early.
      const stuffed = raw.replace(/\r\n\./g, "\r\n..");
      session.socket.write(`${stuffed}\r\n.\r\n`);
      const accepted = await session.readReply();
      if (accepted.code !== 250) {
        throw providerError(`SMTP DATA rejected (${accepted.code}) ${accepted.text}`,
          { statusCode: accepted.code,
            retryable: accepted.code >= 400 && accepted.code < 500, secrets });
      }
      // Prefer the server's queue id when it reports one ("queued as X",
      // "id=X"); otherwise our Message-ID, which the server accepted.
      const queueId = accepted.text.match(/(?:queued as|id=)\s*([A-Za-z0-9._-]+)/i)?.[1];
      try { await session.command("QUIT", [221]); } catch { /* mail already accepted */ }
      return { providerMessageId: queueId ?? messageId };
    } catch (err) {
      if (err instanceof NotificationError) throw err;
      throw providerError(`SMTP send failed: ${err?.message ?? err}`,
        { retryable: true, secrets });
    } finally {
      session.close();
    }
  };

  /** Connect + EHLO (+TLS/AUTH) + QUIT. Sends NO mail. */
  transport.verify = async function verifySmtp() {
    const session = await openSession();
    try {
      await session.command("QUIT", [221]);
      return { verified: true, provider: "smtp", detail: "connected, TLS/auth accepted; no mail sent" };
    } finally {
      session.close();
    }
  };
  return transport;
}

// ---------------------------------------------------------------- factory

/**
 * Build the email adapter from env. Not configured -> emailProvider is
 * null and providers is {} so NotificationService honestly reports
 * no_provider (and requeueNoProvider stays meaningful). Incomplete
 * config throws MAIL_CONFIG_INVALID (see mail-config.js).
 *
 * Wiring: new NotificationService({ providers: mail.providers })
 */
export function createMailFromEnv(env = process.env, deps = {}) {
  const config = mailConfigFromEnv(env);
  if (!config.configured) {
    return Object.freeze({
      configured: false, provider: null, config,
      describe: () => describeMailConfig(config),
      emailProvider: null, providers: Object.freeze({}),
      verify: async () => ({ verified: false, provider: null,
        detail: "no mail provider configured; nothing to verify, nothing sent" }),
    });
  }
  const transport = config.provider === "resend"
    ? createResendTransport({ apiKey: config.resend.apiKey, from: config.from, ...deps })
    : createSmtpTransport({ ...config.smtp, from: config.from, ...deps });
  const emailProvider = createEmailProvider({ name: config.provider, transport });
  return Object.freeze({
    configured: true, provider: config.provider, config,
    describe: () => describeMailConfig(config),
    emailProvider, providers: Object.freeze({ email: emailProvider }),
    // Resend has no no-send probe we can trust with a sending-only key,
    // so verify() says so instead of faking a green check. SMTP verify
    // really connects/authenticates and sends nothing.
    verify: config.provider === "smtp"
      ? () => transport.verify()
      : async () => ({ verified: false, provider: "resend",
          detail: "configured but unverified: Resend has no no-send probe; " +
            "first real send (or a test mail to your own inbox) is the proof" }),
  });
}
