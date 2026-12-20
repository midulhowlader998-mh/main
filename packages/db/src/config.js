import { DbError } from "./errors.js";

const SSL_MODES = new Set(["disable", "require", "verify-full"]);

/**
 * Resolve Postgres config from an explicit object or DATABASE_URL.
 * Nothing here connects; a missing/invalid config is an error, not a default
 * that silently points somewhere. Passwords never appear in describeConfig().
 *
 * Accepted: { connectionString } | { host, port, database, user, password }
 * plus { sslMode, maxPool, statementTimeoutMs, applicationName }.
 * sslMode: "disable" | "require" (encrypt, no CA verify — say so honestly)
 *          | "verify-full" (encrypt + verify CA/hostname).
 */
export function resolveDbConfig(input = {}, env = process.env) {
  const connectionString = input.connectionString ?? env.DATABASE_URL ?? null;
  const sslMode = input.sslMode ?? env.DATABASE_SSL_MODE ?? null;
  if (sslMode !== null && !SSL_MODES.has(sslMode))
    throw new DbError("DB_CONFIG_INVALID",
      `sslMode must be one of ${[...SSL_MODES].join("|")}, got ${JSON.stringify(sslMode)}`);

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
    if (urlSsl && !SSL_MODES.has(urlSsl))
      throw new DbError("DB_CONFIG_INVALID", `sslmode in connectionString must be one of ${[...SSL_MODES].join("|")}`);
    base = {
      host: url.hostname,
      port: url.port ? Number(url.port) : 5432,
      database,
      user: url.username ? decodeURIComponent(url.username) : null,
      password: url.password ? decodeURIComponent(url.password) : null,
      sslMode: sslMode ?? urlSsl ?? "disable",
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
      sslMode: sslMode ?? "disable",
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

/** pg Pool constructor options for a resolved config. */
export function toPgPoolOptions(config) {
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
    ssl: config.sslMode === "disable" ? false
      : config.sslMode === "require" ? { rejectUnauthorized: false }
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
    maxPool: config.maxPool,
  };
}
