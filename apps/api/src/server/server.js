/**
 * Entry point: `node server.js` runs the wired app (identity+tenant+
 * rbac+content+money modules — see wiring.js).
 *
 * Persistence (Wave 17): when DATABASE_URL is set, PostgreSQL is
 * wired in via postgres-wiring.js (identity+tenant durable, 26
 * modules snapshot-hydrated, 11 tenant-scoped modules
 * merged-hydrated per tenant, all 37 write-through, none purely
 * in-memory; /health/ready stays 503 "postgres-partial" until the
 * operator declares persistent:true after live-DB proof). An
 * unreachable or
 * unmigrated database aborts boot — no silent in-memory fallback.
 * Without DATABASE_URL the app is in-memory and says so.
 *
 * Mail (Wave 19): MAIL_PROVIDER, MAIL_FROM, SMTP_*, RESEND_API_KEY,
 * APP_BASE_URL from env wire one real provider into identity
 * (verification/recovery) and notifications email — see
 * mail-wiring.js. Unset/none = honestly not_configured (register
 * says so, readiness mail check fails); a named-but-incomplete
 * provider aborts boot with MAIL_CONFIG_INVALID. Configured is not
 * verified: readiness mail ok only after a provider acceptance or
 * SMTP verify probe.
 *
 * Passkey (steps 16-20): WEBAUTHN_RP_ID, WEBAUTHN_RP_NAME and
 * WEBAUTHN_ORIGINS (comma-separated exact origins) wire the
 * WebAuthn routes via passkey-wiring.js. All unset = honestly
 * not_configured (503, no fabricated options); partial/invalid
 * aborts boot. The RP id is never derived from the Host header.
 *
 * createApp/configFromEnv live in app.js and are re-exported here for
 * back-compat. The split breaks an import cycle: wiring.js needs
 * createApp, and this entry needs wiring.js; with createApp in
 * server.js the dynamic import below deadlocked on the top-level
 * await (unsettled TLA, process exited without listening).
 */
import { pathToFileURL } from "node:url";
import { configFromEnv, SERVICE_NAME } from "./app.js";

export * from "./app.js";

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = configFromEnv();
  // The default entry is the REAL wired app (all wired modules).
  // DATABASE_URL (if set) is consumed here and only here; the value
  // itself is never logged.
  const { createWiredApp } = await import("./wiring.js");
  const app = await createWiredApp({
    corsOrigins: config.corsOrigins,
    session: config.session,
    rateLimit: config.rateLimit,
    tenantDeps: { config: { rootDomain: config.tenant.rootDomain } },
    database: { env: process.env },
    mail: { env: process.env },
    passkey: { env: process.env },
    // MFA secret encryption key (SEC-30): stable host secret outside
    // the DB; unset = ephemeral per-process key (enrollments then die
    // with the process, never stored in plaintext).
    ...((process.env.MFA_ENCRYPTION_KEY ||
        process.env.PASSWORD_RECOVERY_AUDIT_SECRET)
      ? { identityDeps: {
          ...(process.env.MFA_ENCRYPTION_KEY
            ? { mfaEncryptionKey: process.env.MFA_ENCRYPTION_KEY } : {}),
          // Steps 21-25: stable HMAC key for recovery guard/audit
          // hashes; unset = ephemeral per-process key (hashes still
          // irreversible, just not correlatable across restarts).
          ...(process.env.PASSWORD_RECOVERY_AUDIT_SECRET
            ? { passwordRecovery: {
                auditHashSecret: process.env.PASSWORD_RECOVERY_AUDIT_SECRET,
              } }
            : {}),
        } }
      : {}),
    logger: console,
  });
  const address = await app.start(config.port, config.host);
  const summary = app.registry.summary();
  console.log(`${SERVICE_NAME} listening on http://${address.address}:${address.port}`);
  console.log(`modules: ${summary.loaded}/${summary.discovered} loaded (${summary.notLoaded} discovered, not imported), load-failed: [${summary.loadFailed.join(", ")}], wired: [${summary.wired.join(", ")}]`);
  console.log(app.passkey.configured
    ? `passkey: configured (rpId ${app.passkey.rpId}, repo ${app.passkey.repoMode}, audit ${app.passkey.auditBound ? "bound" : "unbound"})`
    : "passkey: not_configured (set WEBAUTHN_RP_ID/WEBAUTHN_RP_NAME/WEBAUTHN_ORIGINS; routes answer 503)");
  console.log(`auth configured: ${app.auth.configured} (identity session cookie; register POST /api/v1/auth/register, login POST /api/v1/auth/login)`);
  if (app.database) {
    const d = app.database;
    const where = d.describe
      ? `${d.describe.host}:${d.describe.port}/${d.describe.database} ssl=${d.describe.sslMode}`
      : "injected pool";
    console.log(`persistence: ${app.persistence} (${where}) — durable: [${d.durable.join(", ")}], snapshot-hydrated: ${d.snapshotHydrated.length} modules, write-through: ${d.writeThrough.length} modules, in-memory: [${d.inMemory.join(", ")}]; /health/ready stays 503 until the operator declares persistent:true after live-DB proof`);
    const b = d.boot;
    console.log(`database roles: platform migration ${d.platformMigration ? `applied at boot (${d.platformMigration.appliedNow.length} applied now, ${d.platformMigration.alreadyApplied.length} already applied)` : "not applied at boot (DATABASE_APPLY_PLATFORM_MIGRATION off)"}; runtime roles ${b.runtimeRoles ? `on (service=main_service BYPASSRLS, app=main_app NOBYPASSRLS, ${b.separateServiceLogin ? "separate service login" : "single login"})` : "off (queries run as login role; /health/ready databaseRoles stays failing)"}`);
  } else {
    console.log(`persistence: ${app.persistence} — restart loses accounts/tenants/assignments; /health/ready stays 503 until durable repositories are injected (set DATABASE_URL for PostgreSQL)`);
  }
  if (app.mail) {
    const m = app.mail.describe();
    console.log(m.state === "not_configured"
      ? `mail: not_configured — verification/recovery mail cannot be sent (set MAIL_PROVIDER=smtp|resend + MAIL_FROM; ignored vars: [${m.ignoredVars.join(", ")}])`
      : `mail: ${m.provider} configured_unverified (from ${m.from}) — readiness mail stays failing until a provider acceptance or SMTP verify probe proves it; APP_BASE_URL ${m.appBaseUrlConfigured ? "set" : "unset (token-only mail)"}`);
  }
  console.log(`rate limit: ${app.rateLimitConfig.enabled ? `${app.rateLimitConfig.max}/${app.rateLimitConfig.windowMs}ms global, ${app.rateLimitConfig.authMax}/${app.rateLimitConfig.authWindowMs}ms auth, trustProxy=${app.rateLimitConfig.trustProxy}, store=${app.limiter.shared ? "shared (database)" : "in-process"}` : "disabled"}`);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, async () => { await app.close(); process.exit(0); });
  }
}
