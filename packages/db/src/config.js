import { DbError } from "./errors.js";

const SSL_MODES = new Set(["disable", "require", "verify-full"]);

/**
 * Is this host unambiguously this machine? Only then may TLS be off
 * (SEC-09): a Unix-socket directory, localhost / *.localhost, ::1, or an
 * IPv4 loopback in any inet_aton spelling (127.0.0.1, 127.1, …).
 * Everything else — including private-network and container hostnames,
 * which still cross a network — counts as remote and must encrypt.
 * An unrecognised spelling is treated as remote (fail closed): the
 * worst case is a local connection demanding TLS it cannot do, never
 * a remote password crossing the wire in plaintext.
 */
export function isLoopbackHost(host) {
  if (typeof host !== "string") return false;
  let h = host.trim().toLowerCase();
  if (h.startsWith("/")) return true; // Unix socket directory: no network
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  // inet_aton IPv4: 1-4 decimal parts, first part is the network byte,
  // the last part fills the remaining bytes (127.1 == 127.0.0.1).
  const parts = h.split(".");
  if (parts.length > 4 || parts.some((p) => !/^\d+$/.test(p))) return false;
  const nums = parts.map(Number);
  if (nums[0] !== 127) return false;
  return nums.every((n, i) =>
    i < nums.length - 1 ? n <= 255 : n < 256 ** (5 - nums.length));
}

/**
 * Pick the effective sslMode for a host (SEC-09). Unset defaults to
 * "verify-full" for a remote host and "disable" only for loopback.
 * An explicit "disable" for a remote host is refused outright — there
 * is no config spelling that sends credentials in plaintext over a
 * network. "require" stays available for providers whose certificate
 * cannot be verified, but it encrypts without authenticating the
 * server (MITM possible); describeConfig() says so via sslWarning.
 */
function effectiveSslMode(host, requested) {
  if (requested === null || requested === undefined)
    return isLoopbackHost(host) ? "disable" : "verify-full";
  if (!SSL_MODES.has(requested))
    throw new DbError("DB_CONFIG_INVALID",
      `sslMode must be one of ${[...SSL_MODES].join("|")}, got ${JSON.stringify(requested)}`);
  if (requested === "disable" && !isLoopbackHost(host))
    throw new DbError("DB_CONFIG_INVALID",
      `sslMode "disable" is refused for non-loopback host ${JSON.stringify(host)}: ` +
      `credentials would cross the network in plaintext. Use "verify-full" ` +
      `(or "require" only if the provider's certificate cannot be verified).`);
  return requested;
}

/**
 * Resolve Postgres config from an explicit object or DATABASE_URL.
 * Nothing here connects; a missing/invalid config is an error, not a default
 * that silently points somewhere. Passwords never appear in describeConfig().
 *
 * Accepted: { connectionString } | { host, port, database, user, password }
 * plus { sslMode, maxPool, statementTimeoutMs, applicationName }.
 * sslMode: "disable" (loopback/socket hosts only; refused otherwise)
 *          | "require" (encrypt, no CA verify — MITM possible, warned)
 *          | "verify-full" (encrypt + verify CA/hostname).
 * Unset sslMode defaults to "verify-full" remotely, "disable" on loopback.
 */
export function resolveDbConfig(input = {}, env = process.env) {
  const connectionString = input.connectionString ?? env.DATABASE_URL ?? null;
  const sslMode = input.sslMode ?? env.DATABASE_SSL_MODE ?? null;

  let base;
  if (connectionString) {
    let url;
    try { url = new URL(connectionString); }
    catch { throw new DbError("DB_CONFIG_INVALID", "connectionString is not a valid URL"); }
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:")
      throw new DbError("DB_CONFIG_INVALID",
        `connectionString scheme must be postgres:// or postgresql://, got ${url.protocol}`);
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!url.hostname || !database)
      throw new DbError("DB_CONFIG_INVALID", "connectionString needs a host and a database name");
    const urlSsl = url.searchParams.get("sslmode");
    base = {
      host: url.hostname,
      port: url.port ? Number(url.port) : 5432,
      database,
      user: url.username ? decodeURIComponent(url.username) : null,
      password: url.password ? decodeURIComponent(url.password) : null,
      sslMode: effectiveSslMode(url.hostname, sslMode ?? urlSsl),
    };
  } else if (input.host || input.database) {
    if (!input.host || !input.database)
      throw new DbError("DB_CONFIG_INVALID", "host and database are both required when not using a connectionString");
    base = {
      host: input.host,
      port: input.port ?? 5432,
      database: input.database,
      user: input.user ?? null,
      password: input.password ?? null,
      sslMode: effectiveSslMode(input.host, sslMode),
    };
  } else {
    throw new DbError("DB_CONFIG_MISSING",
      "No database configured: pass { connectionString } / { host, database, ... } or set DATABASE_URL. Refusing to guess.");
  }

  if (!Number.isInteger(base.port) || base.port < 1 || base.port > 65535)
    throw new DbError("DB_CONFIG_INVALID", `port must be 1-65535, got ${base.port}`);
  const maxPool = input.maxPool ?? 10;
  if (!Number.isInteger(maxPool) || maxPool < 1 || maxPool > 100)
    throw new DbError("DB_CONFIG_INVALID", `maxPool must be an integer 1-100, got ${maxPool}`);
  const statementTimeoutMs = input.statementTimeoutMs ?? 30_000;
  if (!Number.isInteger(statementTimeoutMs) || statementTimeoutMs < 0)
    throw new DbError("DB_CONFIG_INVALID", "statementTimeoutMs must be a non-negative integer (0 = no timeout)");

  return Object.freeze({
    ...base,
    maxPool,
    statementTimeoutMs,
    applicationName: input.applicationName ?? "main-db",
  });
}

/**
 * pg Pool constructor options for a resolved config. Re-checks the
 * SEC-09 rule so a hand-built config object cannot smuggle plaintext
 * to a remote host past resolveDbConfig().
 */
export function toPgPoolOptions(config) {
  const sslMode = effectiveSslMode(config.host, config.sslMode ?? null);
  return {
    host: config.host,
    port: config.port,
    database: config.database,
    ...(config.user ? { user: config.user } : {}),
    ...(config.password ? { password: config.password } : {}),
    max: config.maxPool,
    application_name: config.applicationName,
    ...(config.statementTimeoutMs > 0
      ? { statement_timeout: config.statementTimeoutMs } : {}),
    ssl: sslMode === "disable" ? false
      : sslMode === "require" ? { rejectUnauthorized: false }
      : { rejectUnauthorized: true },
  };
}

/** Log-safe summary: host/database/ssl only, never user password material. */
export function describeConfig(config) {
  return {
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    sslMode: config.sslMode,
    sslVerified: config.sslMode === "verify-full",
    ...(config.sslMode === "require"
      ? { sslWarning: "require encrypts but does not verify the server certificate; MITM is possible. Prefer verify-full." }
      : {}),
    maxPool: config.maxPool,
  };
}
