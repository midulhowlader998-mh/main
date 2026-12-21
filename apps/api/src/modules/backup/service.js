// Backup (steps 151-155), logical module platform/backup.
// Invariants from the spec:
//  1. A finished backup is NOT success: only integrity verification
//     passing makes a run "verified". Stored-but-unverified is its own
//     honest state, shown as a warning, never as success.
//  2. Backups are encrypted (AES-256-GCM) and the key lives apart:
//     the key comes from a host key port (secret vault), only its
//     keyId is recorded, key material never enters the artifact, the
//     manifest, a response, an audit entry or a log line here.
//  3. A failed backup raises an alert and an audit entry; it never
//     fails silently. That includes "not configured" failures.
// Honest blocked storage: with no source/storage/key port wired by the
// host, run() records a failed run, raises an alert and throws 503.
// There is no fake success and no local-disk fallback pretending to be
// backup storage. There is deliberately NO download and NO delete
// route: an ordinary admin cannot download a backup, and retention
// pruning (host-only) can never remove the last verified backup or
// an unverified one. Actor comes from the host session; only
// platform_admin (and the host's own system actor for scheduled jobs)
// may act. Tenant identity in input is ignored: backups are
// platform-level and no other role sees this surface at all.
import { createCipheriv, createDecipheriv, createHash, randomBytes,
  randomUUID, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const toBuffer = (v) => Buffer.isBuffer(v) ? v
  : typeof v === "string" ? Buffer.from(v, "utf8")
  : v instanceof Uint8Array ? Buffer.from(v) : null;

function safePath(p) {
  return typeof p === "string" && p.length > 0 && p.length <= 512
    && !p.startsWith("/") && !p.includes("\\") && !p.includes("\0")
    && !p.split("/").some((seg) => seg === ".." || seg === "" || seg === ".");
}

export class BackupService {
  constructor({ sourcePort = null, storagePort = null, keyPort = null,
    auditPort = null, alertPort = null, now = () => Date.now(),
    idGen = () => randomUUID(),
    limits = {} } = {}) {
    this.sourcePort = sourcePort;
    this.storagePort = storagePort;
    this.keyPort = keyPort;
    this.auditPort = auditPort;
    this.alertPort = alertPort;
    this.now = now;
    this.idGen = idGen;
    this.limits = { maxTotalBytes: 512 * 1024 * 1024,
      runsPerMinute: 5, verifiesPerMinute: 20, ...limits };
    this.runs = new Map();        // backup_runs (reference state)
    this.artifacts = new Map();   // backup_artifacts, by runId
    this.verifications = [];      // backup_verification
    this.alerts = [];
    this.audit = [];
    this.running = null;          // single-flight guard
    this.hits = new Map();        // per-actor rate limit (in-process)
  }

  // ---- guards ------------------------------------------------------
  #actor(actor, { systemOk = true } = {}) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    const ok = actor.role === "platform_admin"
      || (systemOk && actor.role === "system");
    if (!ok) fail("FORBIDDEN");
    return actor;
  }

  #rate(actor, kind, max) {
    const key = `${kind}:${actor.accountId}`;
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= max) {
      this.hits.set(key, recent);
      fail("RATE_LIMITED",
        { retryAfterSeconds: Math.max(1,
          Math.ceil((60_000 - (t - recent[0])) / 1000)) });
    }
    recent.push(t);
    this.hits.set(key, recent);
  }

  #audit(action, actor, runId, code = null) {
    const entry = { action, actorId: actor?.accountId ?? null,
      role: actor?.role ?? null, runId: runId ?? null, code,
      at: new Date(this.now()).toISOString() };
    this.audit.push(entry);
    try { this.auditPort?.record?.({ ...entry }); } catch { /* audit
      port failure must not mask the backup outcome; entry is kept */ }
    return entry;
  }

  #alert(code, runId) {
    const alert = { code, runId: runId ?? null, acknowledged: false,
      at: new Date(this.now()).toISOString() };
    this.alerts.push(alert);
    try { this.alertPort?.raise?.({ ...alert }); } catch { /* kept
      in this.alerts even if the alert sink is down */ }
    return alert;
  }

  async #key(keyId = null) {
    if (!this.keyPort?.getKey) return null;
    let got;
    try { got = await this.keyPort.getKey(keyId); } catch { return null; }
    if (!got) return null;
    const key = toBuffer(got.key) ??
      (typeof got.keyBase64 === "string"
        ? Buffer.from(got.keyBase64, "base64") : null);
    if (!key || key.length !== 32 || typeof got.keyId !== "string"
      || !got.keyId) return null;
    if (keyId && got.keyId !== keyId) return null;
    return { keyId: got.keyId, key };
  }

  #failRun(run, actor, code) {
    run.status = "failed";
    run.errorCode = code;
    run.finishedAt = new Date(this.now()).toISOString();
    this.#audit("backup.failed", actor, run.id, code);
    this.#alert(code, run.id);
  }

  // ---- step 152: main flow -----------------------------------------
  async run(actor, { trigger = "manual" } = {}) {
    this.#actor(actor);
    if (trigger === "scheduled" && actor.role !== "system")
      fail("FORBIDDEN");
    this.#rate(actor, "run", this.limits.runsPerMinute);
    if (this.running) {
      this.#audit("backup.run_rejected_concurrent", actor, this.running,
        "BACKUP_IN_PROGRESS");
      fail("BACKUP_IN_PROGRESS", { runningRunId: this.running });
    }
    const run = { id: this.idGen(), status: "running",
      trigger: trigger === "scheduled" ? "scheduled" : "manual",
      startedAt: new Date(this.now()).toISOString(), finishedAt: null,
      verifiedAt: null, errorCode: null };
    this.runs.set(run.id, run);
    this.running = run.id;
    this.#audit("backup.started", actor, run.id);
    try {
      if (!this.sourcePort?.snapshot) {
        this.#failRun(run, actor, "BACKUP_SOURCE_NOT_CONFIGURED");
        fail("BACKUP_SOURCE_NOT_CONFIGURED", { runId: run.id });
      }
      if (!this.storagePort?.put || !this.storagePort?.get) {
        this.#failRun(run, actor, "BACKUP_STORAGE_NOT_CONFIGURED");
        fail("BACKUP_STORAGE_NOT_CONFIGURED", { runId: run.id });
      }
      const key = await this.#key();
      if (!key) {
        this.#failRun(run, actor, "BACKUP_KEY_NOT_CONFIGURED");
        fail("BACKUP_KEY_NOT_CONFIGURED", { runId: run.id });
      }
      let snap;
      try { snap = await this.sourcePort.snapshot(); }
      catch { this.#failRun(run, actor, "BACKUP_SOURCE_INVALID");
        fail("BACKUP_SOURCE_INVALID", { runId: run.id }); }
      const built = this.#buildPayload(run, snap);
      if (built.error) {
        this.#failRun(run, actor, built.error);
        fail(built.error, { runId: run.id });
      }
      const stored = this.#encrypt(run.id, key, built.payload);
      const storageKey = `backups/${run.id}.enc`; // internal, never exposed
      try { await this.storagePort.put(storageKey, stored); }
      catch (e) {
        this.artifacts.set(run.id, { runId: run.id, status: "incomplete",
          sizeBytes: 0, fileCount: built.manifest.fileCount,
          totalPlainBytes: built.manifest.totalPlainBytes,
          sha256: null, keyId: key.keyId, encryption: "aes-256-gcm" });
        const code = (e?.code === "ENOSPC" || e?.code === "QUOTA_EXCEEDED"
          || /full|quota|no space/i.test(String(e?.message ?? "")))
          ? "STORAGE_FULL" : "STORAGE_WRITE_FAILED";
        this.#failRun(run, actor, code);
        fail(code, { runId: run.id });
      }
      this.artifacts.set(run.id, { runId: run.id, status: "stored",
        storageKey, sizeBytes: stored.length,
        fileCount: built.manifest.fileCount,
        totalPlainBytes: built.manifest.totalPlainBytes,
        sha256: sha256(stored), keyId: key.keyId,
        encryption: "aes-256-gcm" });
      run.status = "awaiting_verification"; // stored != success
      run.finishedAt = new Date(this.now()).toISOString();
      this.#audit("backup.stored_unverified", actor, run.id);
      return this.#publicRun(run);
    } finally {
      if (this.running === run.id) this.running = null;
    }
  }

  #buildPayload(run, snap) {
    const db = toBuffer(snap?.database?.content);
    if (!db || db.length === 0 || !Array.isArray(snap?.files))
      return { error: "BACKUP_SOURCE_INVALID" };
    const seen = new Set();
    const files = [];
    let total = db.length;
    for (const f of snap.files) {
      const content = toBuffer(f?.content);
      if (!safePath(f?.path) || !content || seen.has(f.path))
        return { error: "BACKUP_SOURCE_INVALID" };
      seen.add(f.path);
      total += content.length;
      files.push({ path: f.path, size: content.length,
        sha256: sha256(content), content });
    }
    // Partial copy of a large file store must never read as success:
    // if the source declares what should exist, reality must match.
    if ((snap.expectedFileCount != null
        && snap.expectedFileCount !== files.length)
      || (snap.expectedTotalBytes != null
        && snap.expectedTotalBytes !== total))
      return { error: "BACKUP_PARTIAL_SNAPSHOT" };
    if (total > this.limits.maxTotalBytes)
      return { error: "BACKUP_TOO_LARGE" };
    const manifest = { database: { size: db.length, sha256: sha256(db) },
      files: files.map(({ path, size, sha256: h }) => ({ path, size, sha256: h })),
      fileCount: files.length, totalPlainBytes: total };
    const payload = Buffer.from(JSON.stringify({ version: 1,
      runId: run.id, createdAt: run.startedAt, manifest,
      database: db.toString("base64"),
      files: files.map((f) => ({ path: f.path,
        content: f.content.toString("base64") })) }), "utf8");
    return { payload, manifest };
  }

  #encrypt(runId, { keyId, key }, payload) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(runId, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
    return Buffer.from(JSON.stringify({ v: 1, alg: "aes-256-gcm", keyId,
      iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64") }), "utf8");
  }

  // Scheduled job (host-only): run, then verify, in one chain. A
  // stored-but-unverified scheduled backup is still not success.
  async runScheduled(systemActor) {
    const run = await this.run(systemActor, { trigger: "scheduled" });
    return this.verify(systemActor, run.id);
  }

  // ---- integrity verification ---------------------------------------
  async verify(actor, runId) {
    this.#actor(actor);
    this.#rate(actor, "verify", this.limits.verifiesPerMinute);
    const run = this.runs.get(runId);
    if (!run) fail("NOT_FOUND");
    const artifact = this.artifacts.get(runId);
    if (!artifact || artifact.status !== "stored")
      fail("NOT_VERIFIABLE", { runId, status: run.status });
    const record = (result, code) => {
      const v = { runId, result, code: code ?? null,
        at: new Date(this.now()).toISOString() };
      this.verifications.push(v);
      return v;
    };
    const failVerify = (code) => {
      record("failed", code);
      run.status = "verification_failed";
      run.errorCode = code;
      run.verifiedAt = null;
      this.#audit("backup.verification_failed", actor, runId, code);
      this.#alert(code, runId);
      return { ...this.#publicRun(run), verified: false, code };
    };
    if (!this.storagePort?.get) {
      record("error", "BACKUP_STORAGE_NOT_CONFIGURED");
      this.#alert("BACKUP_STORAGE_NOT_CONFIGURED", runId);
      this.#audit("backup.verify_error", actor, runId,
        "BACKUP_STORAGE_NOT_CONFIGURED");
      fail("BACKUP_STORAGE_NOT_CONFIGURED", { runId });
    }
    const key = await this.#key(artifact.keyId);
    if (!key) {
      record("error", "BACKUP_KEY_NOT_AVAILABLE");
      this.#alert("BACKUP_KEY_NOT_AVAILABLE", runId);
      this.#audit("backup.verify_error", actor, runId,
        "BACKUP_KEY_NOT_AVAILABLE");
      fail("BACKUP_KEY_NOT_AVAILABLE", { runId });
    }
    let stored;
    try { stored = toBuffer(await this.storagePort.get(artifact.storageKey)); }
    catch { stored = null; }
    if (!stored || stored.length === 0) return failVerify("ARTIFACT_MISSING");
    const actual = Buffer.from(sha256(stored), "utf8");
    const expected = Buffer.from(artifact.sha256, "utf8");
    if (actual.length !== expected.length
      || !timingSafeEqual(actual, expected))
      return failVerify("CHECKSUM_MISMATCH");
    let payload;
    try {
      const env = JSON.parse(stored.toString("utf8"));
      if (env.alg !== "aes-256-gcm" || env.keyId !== artifact.keyId)
        return failVerify("ENVELOPE_INVALID");
      const decipher = createDecipheriv("aes-256-gcm", key.key,
        Buffer.from(env.iv, "base64"));
      decipher.setAAD(Buffer.from(runId, "utf8"));
      decipher.setAuthTag(Buffer.from(env.tag, "base64"));
      payload = JSON.parse(Buffer.concat([
        decipher.update(Buffer.from(env.ciphertext, "base64")),
        decipher.final()]).toString("utf8"));
    } catch { return failVerify("DECRYPT_FAILED"); }
    if (payload.runId !== runId || !payload.manifest)
      return failVerify("MANIFEST_MISMATCH");
    const db = Buffer.from(payload.database ?? "", "base64");
    if (db.length !== payload.manifest.database?.size
      || sha256(db) !== payload.manifest.database?.sha256)
      return failVerify("MANIFEST_MISMATCH");
    const manifestFiles = payload.manifest.files ?? [];
    if (!Array.isArray(payload.files)
      || payload.files.length !== manifestFiles.length
      || manifestFiles.length !== artifact.fileCount)
      return failVerify("MANIFEST_MISMATCH");
    const byPath = new Map(payload.files.map((f) => [f.path, f]));
    for (const mf of manifestFiles) {
      const f = byPath.get(mf.path);
      if (!f) return failVerify("MANIFEST_MISMATCH");
      const content = Buffer.from(f.content ?? "", "base64");
      if (content.length !== mf.size || sha256(content) !== mf.sha256)
        return failVerify("MANIFEST_MISMATCH");
    }
    record("passed", null);
    run.status = "verified";
    run.errorCode = null;
    run.verifiedAt = new Date(this.now()).toISOString();
    this.#audit("backup.verified", actor, runId);
    return { ...this.#publicRun(run), verified: true, code: null };
  }

  // ---- list / status (step 153 surface) -----------------------------
  listRuns(actor, { limit = 50 } = {}) {
    this.#actor(actor, { systemOk: false });
    const cap = Math.min(Math.max(1, limit | 0 || 50), 100);
    const all = [...this.runs.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const verified = all.filter((r) => r.status === "verified");
    return {
      runs: all.slice(0, cap).map((r) => this.#publicRun(r)),
      summary: {
        total: all.length,
        verified: verified.length,
        awaitingVerification:
          all.filter((r) => r.status === "awaiting_verification").length,
        failed: all.filter((r) => r.status === "failed"
          || r.status === "verification_failed").length,
        lastVerifiedAt: verified[0]?.verifiedAt ?? null,
        openAlerts: this.alerts.filter((a) => !a.acknowledged).length,
        configured: { source: Boolean(this.sourcePort?.snapshot),
          storage: Boolean(this.storagePort?.put),
          key: Boolean(this.keyPort?.getKey) },
      },
      alerts: this.alerts.slice(-20).map((a) => ({ ...a })),
    };
  }

  // Metadata only: no storage location, no content, no key material.
  #publicRun(run) {
    const a = this.artifacts.get(run.id);
    return { id: run.id, status: run.status, trigger: run.trigger,
      startedAt: run.startedAt, finishedAt: run.finishedAt,
      verifiedAt: run.verifiedAt, errorCode: run.errorCode,
      artifact: a ? { status: a.status, sizeBytes: a.sizeBytes,
        fileCount: a.fileCount, totalPlainBytes: a.totalPlainBytes,
        sha256: a.sha256, keyId: a.keyId, encryption: a.encryption }
        : null,
      verifications: this.verifications.filter((v) => v.runId === run.id)
        .map((v) => ({ result: v.result, code: v.code, at: v.at })) };
  }

  // ---- retention guard (host-only, never routed) --------------------
  // Deleting a backup must never make restore impossible: the last
  // verified backup and any unverified backup are undeletable here.
  async pruneRun(actor, runId) {
    this.#actor(actor);
    const run = this.runs.get(runId);
    if (!run) fail("NOT_FOUND");
    const newerVerified = [...this.runs.values()].some((r) =>
      r.id !== runId && r.status === "verified"
      && r.startedAt > run.startedAt);
    if (run.status !== "verified" || !newerVerified) {
      this.#audit("backup.prune_blocked", actor, runId, "RETENTION_BLOCKED");
      fail("RETENTION_BLOCKED", { runId, status: run.status });
    }
    const artifact = this.artifacts.get(runId);
    if (!this.storagePort?.delete) {
      this.#alert("BACKUP_STORAGE_NOT_CONFIGURED", runId);
      fail("BACKUP_STORAGE_NOT_CONFIGURED", { runId });
    }
    try { await this.storagePort.delete(artifact.storageKey); }
    catch {
      this.#alert("STORAGE_WRITE_FAILED", runId);
      this.#audit("backup.prune_failed", actor, runId, "STORAGE_WRITE_FAILED");
      fail("STORAGE_WRITE_FAILED", { runId });
    }
    artifact.status = "pruned";
    run.status = "pruned";
    this.#audit("backup.pruned", actor, runId);
    return this.#publicRun(run);
  }

  auditEntries() { return this.audit.map((e) => ({ ...e })); }
}
