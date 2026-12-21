// Secret protection (steps 196-200): payment/mail/external-service
// keys live in a vault, never in code, logs, errors or screens.
//
// Invariants (spec):
//  1. A value never appears in a log, error, screen or report. Status
//     does not even read values (vault `describe` only); the access
//     log records use, never the value; leak-scan findings carry a
//     label and path, never the matched text; port errors are dropped.
//  2. Rotation invalidates the old value and that is verified: new
//     version placed in the vault out-of-band -> service verify ->
//     every consumer acknowledges the new version with a passed
//     self-check -> old revoked -> isValid(old)=false and
//     isValid(new)=true checked. Only then `completed`.
//  3. A missing key blocks its feature honestly (specific 503 +
//     bootCheck list), never a fake/empty success.
//
// Ports (host-provided; absent => honest *_NOT_CONFIGURED 503):
//  vaultPort.describe(ref) -> {present, version, updatedAt}
//  vaultPort.read(ref) -> {value, version}      (server-internal)
//  vaultPort.verify(ref, version) -> boolean    (provider check)
//  vaultPort.revoke(ref, version)
//  vaultPort.isValid(ref, version) -> boolean
//  consumerPort.reloadModule({module, name, environment, version})
//    -> {module, version, selfCheck: "passed"|"failed"}
//  auditPort.record(entry)  (no values, ever)
import { fail } from "./errors.js";

export const ENVIRONMENTS = Object.freeze(
  ["production", "staging", "development", "test"]);
const NAME_RE = /^[A-Z][A-Z0-9_]{2,80}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{1,60}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const STATUS_ROLES = ["platform_admin", "security_auditor"];
const SCAN_ROLES = ["platform_admin", "architect", "security_auditor"];
const ROTATE_LIMIT = 10; // per actor per hour
const SCAN_LIMIT = 20;
const HOUR_MS = 3600000;
const MAX_ACCESS_LOG = 1000;

// Leak patterns: label only is ever reported. Placeholder values
// (example/changeme/${...}/env references) are not leaks.
const LEAK_PATTERNS = [
  ["private_key_block",
    /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/],
  ["bearer_token", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ["connection_string_with_password",
    /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s/:@]+:[^\s/@]{4,}@/],
  ["api_key_assignment",
    /\b(?:api[_-]?key|access[_-]?key|client[_-]?secret|secret[_-]?key)\b\s*[:=]\s*["'][^"'\s]{12,}["']/i],
  ["password_assignment",
    /\b(?:password|passwd|pwd)\b\s*[:=]\s*["'][^"'\s]{8,}["']/i],
  ["token_assignment",
    /\b(?:auth[_-]?token|access[_-]?token|refresh[_-]?token)\b\s*[:=]\s*["'][^"'\s]{16,}["']/i],
];
const PLACEHOLDER_RE =
  /(example|changeme|placeholder|your[_-]|xxxx|\$\{|process\.env|vault:\/\/|redacted|test[-_]?only|dummy|sample)/i;

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function createSecretsService({
  definitions = [],
  vaultPort = null,
  consumerPort = null,
  auditPort = null,
  now = () => Date.now(),
} = {}) {
  const defs = new Map();
  for (const d of definitions) {
    if (!isPlainObject(d) || !NAME_RE.test(d.name ?? "")
        || !SLUG_RE.test(d.service ?? "")
        || !Array.isArray(d.environments) || d.environments.length === 0
        || d.environments.some((e) => !ENVIRONMENTS.includes(e))
        || !Array.isArray(d.consumers) || d.consumers.length === 0
        || d.consumers.some((c) => !SLUG_RE.test(c))) {
      fail("VALIDATION_FAILED");
    }
    if (defs.has(d.name)) fail("VALIDATION_FAILED");
    defs.set(d.name, Object.freeze({
      name: d.name,
      service: d.service,
      environments: [...new Set(d.environments)],
      consumers: [...new Set(d.consumers)],
      required: d.required !== false,
    }));
  }

  const references = new Map(); // `${name}|${env}` -> reference
  const accessLog = [];
  const rotationsByKey = new Map(); // idempotency
  const running = new Set(); // `${name}|${env}`
  const rateBuckets = new Map();

  const refKey = (name, env) => `${name}|${env}`;

  function actorOf(actor) {
    if (!isPlainObject(actor) || typeof actor.accountId !== "string"
        || actor.accountId === "" || typeof actor.role !== "string") {
      fail("UNAUTHENTICATED");
    }
    return actor;
  }
  function requireRole(actor, roles) {
    actorOf(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN");
  }
  function rateLimit(bucket, actorId, limit) {
    const key = `${bucket}|${actorId}`;
    const t = now();
    const hits = (rateBuckets.get(key) ?? []).filter((x) => t - x < HOUR_MS);
    if (hits.length >= limit) fail("RATE_LIMITED");
    hits.push(t);
    rateBuckets.set(key, hits);
  }
  function definition(name, environment) {
    const def = defs.get(name);
    if (!def) fail("SECRET_NOT_DECLARED");
    if (!ENVIRONMENTS.includes(environment)
        || !def.environments.includes(environment)) {
      fail("VALIDATION_FAILED");
    }
    return def;
  }
  function logAccess(entry) {
    accessLog.push({ at: new Date(now()).toISOString(), ...entry });
    if (accessLog.length > MAX_ACCESS_LOG) {
      accessLog.splice(0, accessLog.length - MAX_ACCESS_LOG);
    }
  }
  function requireVault() {
    if (!vaultPort) fail("VAULT_NOT_CONFIGURED");
    return vaultPort;
  }
  // Any vault failure is one honest code; the port's own error text
  // (which may embed a reference or connection string) is dropped.
  async function vaultCall(fn) {
    try {
      return await fn(requireVault());
    } catch (e) {
      if (e && e.code === "VAULT_NOT_CONFIGURED") throw e;
      fail("VAULT_UNAVAILABLE");
    }
  }
  function publicReference(ref) {
    // Everything an admin may see: identity, state, versions,
    // timestamps. Never the value; the vault path itself stays
    // server-side (only its kind is shown).
    return {
      name: ref.name,
      service: ref.service,
      environment: ref.environment,
      vaultRefKind: "vault",
      state: ref.state,
      currentVersion: ref.currentVersion,
      previousVersion: ref.previousVersion,
      consumers: [...ref.consumers],
      acknowledgedConsumers: ref.rotation
        ? [...ref.rotation.acknowledged] : [...ref.consumers],
      lastRotatedAt: ref.lastRotatedAt,
      lastAccessAt: ref.lastAccessAt,
      alert: ref.alert === true,
    };
  }

  // --- registration (admin): binds name+environment to a vault path
  // that must name exactly that environment/service/name, so one
  // environment's reference cannot be installed in another.
  function registerReference(actor, { name, environment, vaultRef } = {}) {
    requireRole(actor, ["platform_admin"]);
    const def = definition(name, environment);
    const expected = `vault://${environment}/${def.service}/${name}`;
    if (vaultRef !== expected) fail("VAULT_REF_ENVIRONMENT_MISMATCH");
    const key = refKey(name, environment);
    if (references.has(key)) fail("REFERENCE_EXISTS");
    const ref = {
      name, environment, service: def.service, vaultRef,
      consumers: def.consumers, state: "registered",
      currentVersion: null, previousVersion: null,
      lastRotatedAt: null, lastAccessAt: null,
      rotation: null, alert: false,
    };
    references.set(key, ref);
    logAccess({ name, environment, actorId: actor.accountId,
      actorKind: "platform_admin", purpose: "register_reference",
      outcome: "granted", version: null });
    return publicReference(ref);
  }

  async function describe(ref) {
    const d = await vaultCall((v) => v.describe(ref.vaultRef));
    if (!isPlainObject(d) || typeof d.present !== "boolean"
        || (d.present && !VERSION_RE.test(d.version ?? ""))) {
      fail("VAULT_UNAVAILABLE");
    }
    return d;
  }

  // --- status (admin / security auditor, read-only). Never reads a
  // value: presence and version come from `describe` alone.
  async function status(actor) {
    requireRole(actor, STATUS_ROLES);
    const rows = [];
    for (const def of defs.values()) {
      for (const environment of def.environments) {
        const ref = references.get(refKey(def.name, environment));
        if (!ref) {
          rows.push({ name: def.name, service: def.service, environment,
            vaultRefKind: null, state: "not_registered",
            currentVersion: null, previousVersion: null,
            consumers: [...def.consumers], acknowledgedConsumers: [],
            lastRotatedAt: null, lastAccessAt: null, alert: def.required });
          continue;
        }
        let state = ref.state;
        let version = ref.currentVersion;
        if (!vaultPort) {
          state = "vault_not_configured";
        } else {
          try {
            const d = await describe(ref);
            if (!d.present) state = "missing";
            else if (ref.rotation) state = ref.rotation.state;
            else {
              state = "configured";
              version = d.version;
              if (ref.currentVersion === null) {
                ref.currentVersion = d.version;
              }
            }
          } catch {
            state = "vault_unavailable";
          }
        }
        rows.push({ ...publicReference(ref), state, currentVersion: version,
          alert: ref.alert === true
            || ["missing", "vault_unavailable", "vault_not_configured",
              "rotation_incomplete", "degraded",
              "rotation_unverified"].includes(state) });
      }
    }
    logAccess({ name: null, environment: null, actorId: actor.accountId,
      actorKind: actor.role, purpose: "status", outcome: "granted",
      version: null });
    return { secrets: rows,
      counts: { declared: rows.length,
        configured: rows.filter((r) => r.state === "configured").length,
        blocked: rows.filter((r) => r.state !== "configured").length } };
  }

  // --- boot check: which modules are honestly blocked per missing key
  async function bootCheck(environment) {
    if (!ENVIRONMENTS.includes(environment)) fail("VALIDATION_FAILED");
    const blocked = [];
    for (const def of defs.values()) {
      if (!def.required || !def.environments.includes(environment)) continue;
      const ref = references.get(refKey(def.name, environment));
      let state = null;
      if (!ref) state = "not_registered";
      else if (!vaultPort) state = "vault_not_configured";
      else {
        try {
          const d = await describe(ref);
          if (!d.present) state = "missing";
        } catch { state = "vault_unavailable"; }
      }
      if (state) blocked.push({ name: def.name, state,
        modules: [...def.consumers] });
    }
    return { environment, ready: blocked.length === 0, blocked };
  }

  // --- server-internal resolve. The ONLY path that returns a value,
  // and only to a declared consumer module inside the server process.
  // No API route exposes it; no human role can call it.
  async function resolveForServer({ module, name, environment,
                                    purpose } = {}) {
    const def = definition(name, environment);
    const base = { name, environment, actorId: module ?? null,
      actorKind: "server_module",
      purpose: typeof purpose === "string" && purpose !== ""
        ? purpose.slice(0, 80) : "resolve" };
    if (!def.consumers.includes(module)) {
      logAccess({ ...base, outcome: "denied", version: null });
      fail("CONSUMER_NOT_DECLARED");
    }
    const ref = references.get(refKey(name, environment));
    if (!ref) {
      logAccess({ ...base, outcome: "not_configured", version: null });
      fail("SECRET_NOT_CONFIGURED");
    }
    let read;
    try {
      read = await vaultCall((v) => v.read(ref.vaultRef));
    } catch (e) {
      logAccess({ ...base, outcome: "vault_unavailable", version: null });
      throw e;
    }
    if (!isPlainObject(read) || typeof read.value !== "string"
        || read.value === "" || !VERSION_RE.test(read.version ?? "")) {
      logAccess({ ...base, outcome: "missing", version: null });
      fail("SECRET_MISSING");
    }
    // Same value installed in another environment: compare in memory
    // only; nothing but the outcome is recorded, value not returned.
    for (const otherEnv of def.environments) {
      if (otherEnv === environment) continue;
      const other = references.get(refKey(name, otherEnv));
      if (!other) continue;
      let otherRead = null;
      try {
        otherRead = await vaultCall((v) => v.read(other.vaultRef));
      } catch { otherRead = null; }
      if (otherRead && otherRead.value === read.value) {
        ref.alert = true;
        logAccess({ ...base, outcome: "environment_reuse_blocked",
          version: read.version });
        fail("ENVIRONMENT_KEY_REUSE");
      }
    }
    if (ref.currentVersion === null) ref.currentVersion = read.version;
    ref.lastAccessAt = new Date(now()).toISOString();
    logAccess({ ...base, outcome: "granted", version: read.version });
    return { name, environment, version: read.version, value: read.value };
  }

  // Webhook-style check: is a presented version still acceptable?
  // During a routine rotation the old version has grace; once the
  // rotation completes (or an emergency revoke happened) it does not.
  function checkPresentedVersion({ name, environment, version } = {}) {
    definition(name, environment);
    const ref = references.get(refKey(name, environment));
    if (!ref || !VERSION_RE.test(version ?? "")) {
      fail("OLD_VERSION_REJECTED");
    }
    if (ref.rotation) {
      // Mid-rotation the new version is the current one; the old
      // version is grace-only on the routine path and rejected once
      // an emergency revoke has happened.
      if (version === ref.rotation.newVersion) {
        return { accepted: true, current: true };
      }
      if (version === ref.rotation.oldVersion
          && ref.rotation.state === "rotation_incomplete"
          && !ref.rotation.emergency && !ref.rotation.oldRevoked) {
        return { accepted: true, current: false, grace: true };
      }
      fail("OLD_VERSION_REJECTED");
    }
    if (version === ref.currentVersion) {
      return { accepted: true, current: true };
    }
    fail("OLD_VERSION_REJECTED");
  }

  // --- rotation (admin). The new value is already in the vault
  // (placed out-of-band); this verifies it, propagates it to every
  // consumer, revokes the old version and verifies the revocation.
  async function rotate(actor, { name, environment, emergency = false,
                                 idempotencyKey = null } = {}) {
    requireRole(actor, ["platform_admin"]);
    const def = definition(name, environment);
    if (typeof emergency !== "boolean") fail("VALIDATION_FAILED");
    if (idempotencyKey !== null
        && (typeof idempotencyKey !== "string"
          || idempotencyKey.length < 8 || idempotencyKey.length > 128)) {
      fail("VALIDATION_FAILED");
    }
    const payload = `${name}|${environment}|${emergency}`;
    if (idempotencyKey) {
      const prior = rotationsByKey.get(`${actor.accountId}|${idempotencyKey}`);
      if (prior) {
        if (prior.payload !== payload) fail("IDEMPOTENCY_CONFLICT");
        return prior.result;
      }
    }
    const ref = references.get(refKey(name, environment));
    if (!ref) fail("SECRET_NOT_CONFIGURED");
    if (!auditPort) fail("AUDIT_NOT_CONFIGURED");
    if (!consumerPort) fail("CONSUMER_NOT_CONFIGURED");
    requireVault();
    const key = refKey(name, environment);
    if (running.has(key)) fail("ROTATION_ALREADY_RUNNING");
    rateLimit("rotate", actor.accountId, ROTATE_LIMIT);
    running.add(key);
    try {
      // Audit first: no audit record, no rotation.
      try {
        await auditPort.record({ action: "secret_rotation_started",
          name, environment, emergency, actorId: actor.accountId,
          at: new Date(now()).toISOString() });
      } catch { fail("AUDIT_UNAVAILABLE"); }

      const described = await describe(ref);
      if (!described.present) fail("SECRET_MISSING");
      const newVersion = described.version;
      const resuming = ref.rotation
        && ref.rotation.newVersion === newVersion;
      if (!resuming && ref.currentVersion !== null
          && newVersion === ref.currentVersion) {
        fail("NO_NEW_VERSION");
      }
      const oldVersion = resuming ? ref.rotation.oldVersion
        : ref.currentVersion;
      const rotation = resuming ? ref.rotation : {
        newVersion, oldVersion, emergency,
        acknowledged: new Set(), oldRevoked: false,
        state: "rotation_incomplete",
      };
      ref.rotation = rotation;
      ref.state = "rotation_incomplete";

      const finish = (result) => {
        logAccess({ name, environment, actorId: actor.accountId,
          actorKind: "platform_admin", purpose: "rotate",
          outcome: result.state, version: newVersion });
        if (idempotencyKey) {
          rotationsByKey.set(`${actor.accountId}|${idempotencyKey}`,
            { payload, result });
        }
        return result;
      };
      const resultOf = (state) => ({
        name, environment, state, emergency,
        newVersion, oldVersion,
        oldRevoked: rotation.oldRevoked,
        acknowledgedConsumers: [...rotation.acknowledged],
        pendingConsumers: def.consumers.filter(
          (c) => !rotation.acknowledged.has(c)),
        alert: state !== "completed",
        rotatedAt: state === "completed"
          ? new Date(now()).toISOString() : null,
      });

      // 1) The new version must actually work with the provider.
      const verified = await vaultCall(
        (v) => v.verify(ref.vaultRef, newVersion));
      if (verified !== true) {
        rotation.state = "verify_failed";
        ref.state = "verify_failed";
        ref.alert = true;
        return finish(resultOf("verify_failed"));
      }

      // 2) Emergency (suspected leak): revoke the old version first;
      //    modules still holding it fail honestly until they reload.
      if (emergency && oldVersion !== null && !rotation.oldRevoked) {
        await vaultCall((v) => v.revoke(ref.vaultRef, oldVersion));
        const stillValid = await vaultCall(
          (v) => v.isValid(ref.vaultRef, oldVersion));
        if (stillValid !== false) {
          rotation.state = "rotation_unverified";
          ref.state = "rotation_unverified";
          ref.alert = true;
          return finish(resultOf("rotation_unverified"));
        }
        rotation.oldRevoked = true;
      }

      // 3) Propagate: every consumer must acknowledge the new version
      //    with a passed self-check (e.g. webhook signature verifies).
      for (const module of def.consumers) {
        if (rotation.acknowledged.has(module)) continue;
        let ack = null;
        try {
          ack = await consumerPort.reloadModule(
            { module, name, environment, version: newVersion });
        } catch { ack = null; }
        if (isPlainObject(ack) && ack.module === module
            && ack.version === newVersion
            && ack.selfCheck === "passed") {
          rotation.acknowledged.add(module);
        }
      }
      if (rotation.acknowledged.size < def.consumers.length) {
        rotation.state = emergency ? "degraded" : "rotation_incomplete";
        ref.state = rotation.state;
        ref.alert = true;
        return finish(resultOf(rotation.state));
      }

      // 4) Routine path: revoke the old version only now.
      if (oldVersion !== null && !rotation.oldRevoked) {
        await vaultCall((v) => v.revoke(ref.vaultRef, oldVersion));
        rotation.oldRevoked = true;
      }

      // 5) Verify: old invalid (when there was one), new valid.
      const newValid = await vaultCall(
        (v) => v.isValid(ref.vaultRef, newVersion));
      const oldValid = oldVersion === null ? false
        : await vaultCall((v) => v.isValid(ref.vaultRef, oldVersion));
      if (newValid !== true || oldValid !== false) {
        rotation.state = "rotation_unverified";
        ref.state = "rotation_unverified";
        ref.alert = true;
        return finish(resultOf("rotation_unverified"));
      }

      ref.previousVersion = oldVersion;
      ref.currentVersion = newVersion;
      ref.lastRotatedAt = new Date(now()).toISOString();
      ref.rotation = null;
      ref.state = "configured";
      ref.alert = false;
      const result = resultOf("completed");
      result.rotatedAt = ref.lastRotatedAt;
      try {
        await auditPort.record({ action: "secret_rotation_completed",
          name, environment, emergency, actorId: actor.accountId,
          newVersion, oldVersion, at: ref.lastRotatedAt });
      } catch { /* rotation already verified; start record exists */ }
      return finish(result);
    } finally {
      running.delete(key);
    }
  }

  // --- leak scan + redaction. Findings: {path, label} only.
  async function currentValues() {
    const values = [];
    let incomplete = false;
    for (const ref of references.values()) {
      try {
        const read = await vaultCall((v) => v.read(ref.vaultRef));
        if (isPlainObject(read) && typeof read.value === "string"
            && read.value.length >= 8) values.push(read.value);
      } catch { incomplete = true; }
    }
    return { values, incomplete };
  }
  function scanText(text, values) {
    const labels = new Set();
    for (const [label, re] of LEAK_PATTERNS) {
      const m = text.match(new RegExp(re.source,
        re.flags.includes("g") ? re.flags : `${re.flags}g`));
      if (!m) continue;
      if (m.some((hit) => !PLACEHOLDER_RE.test(hit))) labels.add(label);
    }
    if (values.some((v) => text.includes(v))) {
      labels.add("exact_current_secret");
    }
    return [...labels];
  }
  async function scanForLeaks(actor, { documents } = {}) {
    requireRole(actor, SCAN_ROLES);
    if (!Array.isArray(documents) || documents.length === 0
        || documents.length > 500
        || documents.some((d) => !isPlainObject(d)
          || typeof d.path !== "string" || d.path.length > 300
          || typeof d.text !== "string" || d.text.length > 1000000)) {
      fail("VALIDATION_FAILED");
    }
    rateLimit("scan", actor.accountId, SCAN_LIMIT);
    const { values, incomplete } = vaultPort
      ? await currentValues() : { values: [], incomplete: true };
    const findings = [];
    for (const doc of documents) {
      for (const label of scanText(doc.text, values)) {
        findings.push({ path: doc.path, label });
      }
    }
    logAccess({ name: null, environment: null, actorId: actor.accountId,
      actorKind: actor.role, purpose: "leak_scan",
      outcome: findings.length === 0 ? "clean" : "findings",
      version: null });
    return { scanned: documents.length, findings,
      findingCount: findings.length, incomplete,
      clean: findings.length === 0 && !incomplete };
  }
  async function redact(text) {
    if (typeof text !== "string") fail("VALIDATION_FAILED");
    const { values } = vaultPort
      ? await currentValues() : { values: [] };
    let out = text;
    for (const v of values) out = out.split(v).join("[REDACTED]");
    for (const [, re] of LEAK_PATTERNS) {
      out = out.replace(new RegExp(re.source,
        re.flags.includes("g") ? re.flags : `${re.flags}g`),
        (hit) => (PLACEHOLDER_RE.test(hit) ? hit : "[REDACTED]"));
    }
    return out;
  }

  function recentAccess(actor, { limit = 20 } = {}) {
    requireRole(actor, STATUS_ROLES);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("VALIDATION_FAILED");
    }
    return accessLog.slice(-limit).reverse().map((e) => ({ ...e }));
  }

  return Object.freeze({
    registerReference, status, bootCheck, resolveForServer,
    checkPresentedVersion, rotate, scanForLeaks, redact, recentAccess,
  });
}
