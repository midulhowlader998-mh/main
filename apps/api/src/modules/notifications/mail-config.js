import { NotificationError } from "./errors.js";

/**
 * Mail provider configuration from environment — honest by construction.
 *
 *   MAIL_PROVIDER   unset | none | smtp | resend   (anything else: error)
 *   MAIL_FROM       "Name <addr@example.com>" or "addr@example.com"
 *   smtp:   SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (true iff port 465),
 *           SMTP_USER + SMTP_PASS (both or neither),
 *           SMTP_ALLOW_INSECURE=true (dev/loopback only: permits AUTH and
 *           mail over a plaintext connection; never set in production)
 *   resend: RESEND_API_KEY
 *
 * Rules (the fake-"active"-SMTP lesson):
 *  - A named provider with incomplete/invalid config THROWS
 *    MAIL_CONFIG_INVALID naming the offending variables — it is never
 *    silently downgraded to "none" and never reported as configured.
 *  - Unset/none means not_configured: no transport exists, sends fail
 *    with NO_PROVIDER, queued mail lands in no_provider. Stray provider
 *    variables are reported by NAME as ignored, never used.
 *  - "configured" only means the config is complete and well-formed.
 *    It does NOT mean the provider was reached or accepted anything;
 *    describeMailConfig() says state:"configured_unverified" until a
 *    real send/probe proves otherwise.
 *  - No secret value (password, API key, SMTP user) ever appears in an
 *    error message or in describeMailConfig() output.
 */

const EMAIL = /^[^\s@<>()[\]\\.,;:"']+@[^\s@<>()[\]\\.,;:"']+\.[^\s@<>()[\]\\.,;:"']{2,}$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

const PROVIDER_VARS = [
  "MAIL_FROM", "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER",
  "SMTP_PASS", "SMTP_ALLOW_INSECURE", "RESEND_API_KEY",
];

function configError(problems) {
  return new NotificationError(
    "MAIL_CONFIG_INVALID",
    `mail provider config is incomplete/invalid (${problems.join(", ")}); ` +
      "mail is NOT configured and nothing will be sent",
    { retryable: false, problems: [...problems] },
  );
}

/** Parse "Name <a@b.c>" | "a@b.c" -> { name|null, address } or null. */
export function parseMailFrom(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || /[\r\n]/.test(value)) return null;
  const angled = value.match(/^(.*?)<([^<>]+)>$/);
  if (angled) {
    const name = angled[1].trim().replace(/^"(.*)"$/, "$1").trim();
    const address = angled[2].trim();
    if (/["<>\\\r\n]/.test(name) || !EMAIL.test(address)) return null;
    return { name: name || null, address };
  }
  if (!EMAIL.test(value)) return null;
  return { name: null, address: value };
}

function envBool(env, name, problems) {
  const raw = env[name];
  if (raw === undefined || raw === "") return undefined;
  const v = String(raw).trim().toLowerCase();
  if (["true", "1", "yes"].includes(v)) return true;
  if (["false", "0", "no"].includes(v)) return false;
  problems.push(`${name} (expected true/false)`);
  return undefined;
}

/**
 * Returns a frozen config:
 *   { configured:false, provider:null, ignoredVars:[names] }
 *   { configured:true, provider:"smtp", from:{name,address},
 *     smtp:{host,port,secure,user,pass,allowInsecure} }
 *   { configured:true, provider:"resend", from:{name,address},
 *     resend:{apiKey} }
 * Secret fields exist only on the config object for the transport;
 * use describeMailConfig() for anything logged or shown.
 */
export function mailConfigFromEnv(env = process.env) {
  const rawProvider = String(env.MAIL_PROVIDER ?? "").trim().toLowerCase();
  if (rawProvider === "" || rawProvider === "none" || rawProvider === "off") {
    const ignoredVars = PROVIDER_VARS.filter(
      (name) => env[name] !== undefined && String(env[name]).trim() !== "",
    );
    return Object.freeze({ configured: false, provider: null, ignoredVars });
  }
  if (rawProvider !== "smtp" && rawProvider !== "resend") {
    throw configError(["MAIL_PROVIDER (expected smtp|resend|none)"]);
  }

  const problems = [];
  const from = parseMailFrom(env.MAIL_FROM);
  if (!from) problems.push(env.MAIL_FROM ? "MAIL_FROM (invalid address)" : "MAIL_FROM (missing)");

  if (rawProvider === "resend") {
    const apiKey = typeof env.RESEND_API_KEY === "string" ? env.RESEND_API_KEY.trim() : "";
    if (!apiKey) problems.push("RESEND_API_KEY (missing)");
    else if (/\s/.test(apiKey)) problems.push("RESEND_API_KEY (invalid)");
    if (problems.length) throw configError(problems);
    return Object.freeze({
      configured: true, provider: "resend", from,
      resend: Object.freeze({ apiKey }),
    });
  }

  // smtp
  const host = typeof env.SMTP_HOST === "string" ? env.SMTP_HOST.trim() : "";
  if (!host) problems.push("SMTP_HOST (missing)");
  else if (!HOST.test(host) || host.includes("..")) problems.push("SMTP_HOST (invalid)");

  let port = 587;
  if (env.SMTP_PORT !== undefined && String(env.SMTP_PORT).trim() !== "") {
    const raw = String(env.SMTP_PORT).trim();
    port = Number(raw);
    if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
      problems.push("SMTP_PORT (expected 1-65535)");
      port = 587;
    }
  }
  const secureFlag = envBool(env, "SMTP_SECURE", problems);
  const secure = secureFlag ?? port === 465;
  const allowInsecure = envBool(env, "SMTP_ALLOW_INSECURE", problems) ?? false;

  const user = typeof env.SMTP_USER === "string" ? env.SMTP_USER : "";
  const pass = typeof env.SMTP_PASS === "string" ? env.SMTP_PASS : "";
  if (Boolean(user) !== Boolean(pass)) {
    problems.push(user ? "SMTP_PASS (missing; set both or neither)"
                       : "SMTP_USER (missing; set both or neither)");
  }
  if (/[\r\n]/.test(user) || /[\r\n]/.test(pass)) {
    problems.push("SMTP_USER/SMTP_PASS (invalid)");
  }
  if (problems.length) throw configError(problems);
  return Object.freeze({
    configured: true, provider: "smtp", from,
    smtp: Object.freeze({
      host, port, secure, allowInsecure,
      user: user || null, pass: pass || null,
    }),
  });
}

/** Redacted, log/UI-safe view. Never contains user, password or API key. */
export function describeMailConfig(config) {
  if (!config?.configured) {
    return {
      state: "not_configured", provider: null,
      ignoredVars: [...(config?.ignoredVars ?? [])],
    };
  }
  const base = {
    state: "configured_unverified",
    provider: config.provider,
    from: config.from.address,
  };
  if (config.provider === "smtp") {
    return {
      ...base,
      host: config.smtp.host, port: config.smtp.port,
      secure: config.smtp.secure,
      authConfigured: Boolean(config.smtp.user),
      allowInsecure: config.smtp.allowInsecure,
    };
  }
  return { ...base, apiKeyConfigured: true };
}
