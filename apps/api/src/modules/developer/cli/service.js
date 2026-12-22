// ধাপ ৫৬৬–৫৭০ CLI সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: আদেশ-চালক,
// পথ ও পর্দা সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া হয়নি।
//
// নিরাপত্তা-ভিত্তি:
// - CLI চাবি ও ডিভাইস-কোড কাঁচা আকারে শুধু তৈরির উত্তরে একবার;
//   সংরক্ষণে শুধু SHA-256 হ্যাশ। উপসর্গ হ্যাশ থেকে, গোপন অংশ থেকে নয়।
// - স্কোপ নির্দিষ্ট তালিকা থেকে, হুবহু মিল; ওয়াইল্ডকার্ড কখনো নয়।
// - প্রতিটি চাবি/প্রকল্প/প্যাকেজ/জমা/প্রোফাইল এক ভাড়াটে ও এক
//   ডেভেলপারের সঙ্গে বাঁধা; অন্যেরটা চাইলে NOT_FOUND/খালি।
// - ধ্বংসাত্মক আদেশে শুকনো-চালনা ও লক্ষ্য-নিশ্চিতকরণ বাধ্যতামূলক।
// - জমা/পূর্বরূপ পোর্ট অসংযুক্ত থাকলে সৎ PORT_UNBOUND, ভুয়া সাফল্য নয়।
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fail, errorMessages, EXIT_CODES } from "./errors.js";
import { CLI_VERSION, CLI_SCOPES, CLI_ROLES, COMMAND_MAP, commandHelp } from "./commands.js";
import { redactForLog } from "./output.js";

export { CLI_VERSION, CLI_SCOPES, CLI_ROLES };
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "developerId", "keyHash", "key_hash", "scopesGranted", "isAdmin", "superAdmin"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,63}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const hashOf = (raw) => createHash("sha256").update(raw).digest("hex");
const SUBMISSION_STATES = ["submitted", "in_review", "approved", "rejected", "withdrawn"];
const SECRET_BASENAME = /^(\.env(\..*)?|\.npmrc|\.netrc|id_rsa.*|id_ed25519.*|.*\.(pem|key|p12|pfx)|credentials.*|.*secret.*)$/i;
const EXCLUDED_PREFIX = [".git/", "node_modules/", "__MACOSX/"];
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const okMsg = (bn, en) => ({ bn, en });

export function validateManifest(manifest) {
  const m = manifest && typeof manifest === "object" && !Array.isArray(manifest) ? manifest : {};
  const checks = [];
  const add = (id, ok, bn, en) => checks.push({ id, ok, message: okMsg(bn, en) });
  add("name", typeof m.name === "string" && SLUG_RE.test(m.name),
    "নাম ছোট হাতের স্লাগ হতে হবে", "Name must be a lowercase slug");
  add("version", typeof m.version === "string" && SEMVER_RE.test(m.version),
    "সংস্করণ semver আকারে হতে হবে", "Version must be semver");
  add("type", m.type === "theme" || m.type === "plugin",
    "ধরন theme বা plugin হতে হবে", "Type must be theme or plugin");
  add("titleBn", Boolean(cleanText(m.titleBn, 120)),
    "বাংলা শিরোনাম লাগবে", "A Bangla title is required");
  add("titleEn", Boolean(cleanText(m.titleEn, 120)),
    "ইংরেজি শিরোনাম লাগবে", "An English title is required");
  if (m.entry !== undefined)
    add("entry", typeof m.entry === "string" && m.entry.length <= 200
      && !m.entry.includes("..") && !m.entry.startsWith("/") && !m.entry.includes("\\"),
      "প্রবেশ-ফাইলের পথ নিরাপদ হতে হবে", "Entry path must be safe");
  return { ok: checks.every((c) => c.ok), checks };
}

export class CliService {
  // পোর্ট: submissionPort/previewProvider অসংযুক্ত থাকলে সৎ ৫০৩।
  constructor({ now = () => Date.now(), writesEnabled = true,
    submissionPort = null, previewProvider = null,
    maxActiveKeysPerDeveloper = 10, maxRuns = 5000, maxAuditRows = 5000,
    deviceTtlSec = 600, maxDevicePolls = 60,
    maxPackageFiles = 2000, maxPackageBytes = 50 * 1024 * 1024 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.submissionPort = submissionPort; this.previewProvider = previewProvider;
    this.maxActiveKeysPerDeveloper = maxActiveKeysPerDeveloper;
    this.maxRuns = maxRuns; this.maxAuditRows = maxAuditRows;
    this.deviceTtlSec = deviceTtlSec; this.maxDevicePolls = maxDevicePolls;
    this.maxPackageFiles = maxPackageFiles; this.maxPackageBytes = maxPackageBytes;
    this.keys = new Map(); this.byHash = new Map();
    this.devices = new Map(); this.deviceByUserCode = new Map();
    this.projects = new Map(); this.packages = new Map();
    this.submissions = new Map(); this.profiles = new Map();
    this.runs = []; this.runsDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !CLI_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #log(list, cap, droppedKey, row) {
    list.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(), ...row });
    if (list.length > cap) { const n = list.length - cap; list.splice(0, n); this[droppedKey] += n; }
  }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId, actorId, action, targetId, outcome });
  }
  #run(row) { this.#log(this.runs, this.maxRuns, "runsDropped", row); }

  // ---- CLI চাবি ----
  #checkScopes(scopes) {
    if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length
      || scopes.some((s) => !CLI_SCOPES.includes(s))) fail("INVALID_SCOPE");
    return Object.freeze([...scopes]);
  }
  #mintKey(tenantId, developerId, name, scopes, rateLimit, expiresAt, idempotencyKey) {
    const rawKey = "main_cli_" + randomBytes(32).toString("base64url");
    const keyHash = hashOf(rawKey);
    const record = { id: "clikey_" + randomBytes(9).toString("base64url"),
      tenantId, developerId, name, prefix: "main_cli_" + keyHash.slice(0, 8),
      keyHash, scopes, rateLimit, hits: [], expiresAt, revokedAt: null,
      idempotencyKey, createdAt: new Date(this.now()).toISOString(), lastUsedAt: null };
    this.keys.set(record.id, record); this.byHash.set(keyHash, record.id);
    return { record, rawKey };
  }
  createKey(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const name = cleanText(body.name, 80);
    if (!name) fail("VALIDATION");
    const scopes = this.#checkScopes(body.scopes);
    const limit = body.rateLimit?.limit ?? 600;
    const windowSec = body.rateLimit?.windowSec ?? 60;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000
      || !Number.isSafeInteger(windowSec) || windowSec < 1 || windowSec > 86400) fail("VALIDATION");
    let expiresAt = null;
    if (body.expiresAt != null) {
      const t = Date.parse(body.expiresAt);
      if (!Number.isFinite(t) || t <= this.now()) fail("VALIDATION");
      expiresAt = new Date(t).toISOString();
    }
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = [...this.keys.values()].find((k) => k.tenantId === a.tenantId
        && k.developerId === a.actorId && k.idempotencyKey === idem && !k.revokedAt);
      if (prior) return { keyId: prior.id, prefix: prior.prefix, rawKey: null,
        rawShownOnce: true, duplicate: true, scopes: [...prior.scopes] };
    }
    const active = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId
      && k.developerId === a.actorId && !k.revokedAt).length;
    if (active >= this.maxActiveKeysPerDeveloper) fail("KEY_LIMIT", 409);
    const { record, rawKey } = this.#mintKey(a.tenantId, a.actorId, name, scopes,
      { limit, windowSec }, expiresAt, idem);
    this.#audit(a.tenantId, a.actorId, "key.create", record.id, "ok");
    return { keyId: record.id, prefix: record.prefix, rawKey, rawShownOnce: true,
      duplicate: false, scopes: [...scopes], rateLimit: { ...record.rateLimit }, expiresAt };
  }
  #publicKey(k) {
    return { keyId: k.id, name: k.name, prefix: k.prefix, scopes: [...k.scopes],
      rateLimit: { ...k.rateLimit }, expiresAt: k.expiresAt,
      revoked: Boolean(k.revokedAt), createdAt: k.createdAt, lastUsedAt: k.lastUsedAt };
  }
  #keyRows(tenantId, developerId, allTenant) {
    return [...this.keys.values()].filter((k) => k.tenantId === tenantId
      && (allTenant || k.developerId === developerId));
  }
  listKeys(actor) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.#keyRows(a.tenantId, a.actorId, a.role === "super_admin");
    return { keys: rows.map((k) => this.#publicKey(k)), total: rows.length };
  }
  revokeKey(actor, keyId, { confirm = null, dryRun = false } = {}) {
    const a = this.#actor(actor);
    const k = this.keys.get(keyId);
    if (!k || k.tenantId !== a.tenantId
      || (a.role !== "super_admin" && k.developerId !== a.actorId)) fail("NOT_FOUND", 404);
    if (dryRun) return { dryRun: true, action: "session.revoke", target: k.id,
      prefix: k.prefix, alreadyRevoked: Boolean(k.revokedAt) };
    if (confirm !== k.id) fail("CONFIRM_REQUIRED", 409, { confirmWith: k.id });
    if (!k.revokedAt) {
      k.revokedAt = new Date(this.now()).toISOString(); k.hits = [];
      this.#audit(a.tenantId, a.actorId, "key.revoke", k.id, "ok");
    }
    return { keyId: k.id, revoked: true };
  }
  // চাবি যাচাই + স্কোপ + হার-সীমা। বাইরে একই সাধারণ INVALID_KEY।
  authenticate(rawKey, { tenantId, scope, command } = {}) {
    const deny = (reason, record = null) => {
      const ownerTenant = record?.tenantId ?? tenantId ?? null;
      this.#run({ tenantId: ownerTenant, developerId: record?.developerId ?? null,
        keyId: record?.id ?? null, command: command ?? null, scope: scope ?? null,
        outcome: "denied", reason, exitCode: 3, dryRun: false });
      this.#audit(ownerTenant ?? "unknown", record?.developerId ?? "unknown",
        "key.authenticate", record?.id ?? null, reason);
      fail("INVALID_KEY", 401);
    };
    if (typeof rawKey !== "string" || !rawKey.startsWith("main_cli_") || rawKey.length > 200
      || !ID_RE.test(tenantId ?? "") || !CLI_SCOPES.includes(scope)) deny("malformed");
    const presented = Buffer.from(hashOf(rawKey));
    const keyId = this.byHash.get(presented.toString());
    const record = keyId ? this.keys.get(keyId) : null;
    if (!record) deny("mismatch");
    const stored = Buffer.from(record.keyHash);
    if (presented.length !== stored.length || !timingSafeEqual(presented, stored)) deny("mismatch", record);
    if (record.tenantId !== tenantId) deny("cross_tenant", record);
    if (record.revokedAt) deny("revoked", record);
    if (record.expiresAt && this.now() > Date.parse(record.expiresAt)) deny("expired", record);
    const cutoff = this.now() - record.rateLimit.windowSec * 1000;
    record.hits = record.hits.filter((t) => t > cutoff);
    if (record.hits.length >= record.rateLimit.limit) {
      const retryAfterSec = Math.max(1,
        Math.ceil((record.hits[0] + record.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.#run({ tenantId, developerId: record.developerId, keyId: record.id,
        command: command ?? null, scope, outcome: "rate_limited",
        reason: "rate_limit", exitCode: 6, dryRun: false });
      this.#audit(tenantId, record.developerId, "key.rate_limit", record.id, "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    record.hits.push(this.now());
    if (!record.scopes.includes(scope)) {
      this.#run({ tenantId, developerId: record.developerId, keyId: record.id,
        command: command ?? null, scope, outcome: "denied", reason: "scope",
        exitCode: 3, dryRun: false });
      this.#audit(tenantId, record.developerId, "key.scope", record.id, "scope_denied");
      fail("SCOPE_DENIED", 403);
    }
    record.lastUsedAt = new Date(this.now()).toISOString();
    return { keyId: record.id, tenantId: record.tenantId,
      developerId: record.developerId, scopes: [...record.scopes] };
  }
  whoami(rawKey, tenantId) {
    const auth = this.authenticate(rawKey, { tenantId, scope: "identity.read", command: "whoami" });
    return { developerId: auth.developerId, tenantId: auth.tenantId,
      scopes: auth.scopes, cliVersion: CLI_VERSION };
  }

  // ---- ডিভাইস প্রবাহ ----
  startDeviceAuth(tenantId, body = {}) {
    this.#body(body); this.#writable();
    if (!ID_RE.test(tenantId ?? "")) fail("FORBIDDEN", 403);
    const scopes = this.#checkScopes(body.scopes);
    const deviceName = cleanText(body.deviceName ?? "CLI", 80);
    if (!deviceName) fail("VALIDATION");
    const deviceCode = "main_dev_" + randomBytes(32).toString("base64url");
    const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    const raw = randomBytes(8);
    const userCode = [...raw].map((b) => alphabet[b % alphabet.length]).join("")
      .replace(/^(.{4})/, "$1-");
    const record = { id: "clidev_" + randomBytes(9).toString("base64url"),
      tenantId, deviceName, scopes, state: "pending", developerId: null,
      deviceCodeHash: hashOf(deviceCode), userCodeHash: hashOf(userCode),
      polls: 0, createdAt: this.now(),
      expiresAt: this.now() + this.deviceTtlSec * 1000 };
    this.devices.set(record.deviceCodeHash, record);
    this.deviceByUserCode.set(record.userCodeHash, record);
    this.#audit(tenantId, "device", "device.start", record.id, "ok");
    return { deviceCode, userCode, expiresInSec: this.deviceTtlSec,
      verificationPath: "/developer/cli/device", scopes: [...scopes] };
  }
  #deviceByUserCode(actor, userCode) {
    const a = this.#actor(actor);
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const rec = typeof userCode === "string"
      ? this.deviceByUserCode.get(hashOf(userCode.trim().toUpperCase())) : null;
    if (!rec || rec.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    if (this.now() > rec.expiresAt) fail("DEVICE_EXPIRED", 410);
    if (rec.state !== "pending") fail("INVALID_STATE", 409);
    return { a, rec };
  }
  approveDevice(actor, userCode) {
    const { a, rec } = this.#deviceByUserCode(actor, userCode);
    rec.state = "approved"; rec.developerId = a.actorId;
    this.#audit(a.tenantId, a.actorId, "device.approve", rec.id, "ok");
    return { deviceId: rec.id, state: "approved", scopes: [...rec.scopes] };
  }
  denyDevice(actor, userCode) {
    const { a, rec } = this.#deviceByUserCode(actor, userCode);
    rec.state = "denied"; rec.developerId = a.actorId;
    this.#audit(a.tenantId, a.actorId, "device.deny", rec.id, "ok");
    return { deviceId: rec.id, state: "denied" };
  }
  pollDevice(tenantId, deviceCode) {
    const rec = typeof deviceCode === "string" && deviceCode.startsWith("main_dev_")
      && deviceCode.length <= 200 ? this.devices.get(hashOf(deviceCode)) : null;
    if (!rec || rec.tenantId !== tenantId) fail("INVALID_KEY", 401);
    rec.polls += 1;
    if (rec.polls > this.maxDevicePolls) fail("RATE_LIMITED", 429);
    if (this.now() > rec.expiresAt) fail("DEVICE_EXPIRED", 410);
    if (rec.state === "pending") fail("DEVICE_PENDING", 409);
    if (rec.state === "denied") fail("DEVICE_DENIED", 403);
    if (rec.state !== "approved") fail("INVALID_KEY", 401);
    this.#writable();
    const active = [...this.keys.values()].filter((k) => k.tenantId === rec.tenantId
      && k.developerId === rec.developerId && !k.revokedAt).length;
    if (active >= this.maxActiveKeysPerDeveloper) fail("KEY_LIMIT", 409);
    rec.state = "consumed";
    const { record, rawKey } = this.#mintKey(rec.tenantId, rec.developerId,
      rec.deviceName, rec.scopes, { limit: 600, windowSec: 60 }, null, null);
    this.#audit(rec.tenantId, rec.developerId, "device.exchange", record.id, "ok");
    return { keyId: record.id, prefix: record.prefix, rawKey, rawShownOnce: true,
      scopes: [...rec.scopes] };
  }

  // ---- প্রকল্প ও প্যাকেজ ----
  #ownProject(tenantId, developerId, projectId) {
    const p = this.projects.get(projectId);
    if (!p || p.tenantId !== tenantId || p.developerId !== developerId) fail("NOT_FOUND", 404);
    return p;
  }
  #publicProject(p) {
    return { projectId: p.id, name: p.name, type: p.type, manifest: { ...p.manifest },
      createdAt: p.createdAt };
  }
  initProject(auth, body = {}) {
    this.#body(body); this.#writable();
    const manifest = { name: body.name, type: body.type,
      version: body.version ?? "0.1.0",
      titleBn: body.titleBn ?? body.name, titleEn: body.titleEn ?? body.name,
      ...(body.entry !== undefined ? { entry: body.entry } : {}) };
    const v = validateManifest(manifest);
    if (!v.ok) fail("INVALID_MANIFEST", 400, { checks: v.checks });
    const dup = [...this.projects.values()].some((p) => p.tenantId === auth.tenantId
      && p.developerId === auth.developerId && p.name === manifest.name);
    if (dup) fail("PROJECT_EXISTS", 409);
    const p = { id: "cliproj_" + randomBytes(9).toString("base64url"),
      tenantId: auth.tenantId, developerId: auth.developerId,
      name: manifest.name, type: manifest.type, manifest,
      createdAt: new Date(this.now()).toISOString() };
    this.projects.set(p.id, p);
    this.#audit(auth.tenantId, auth.developerId, "project.init", p.id, "ok");
    return { ...this.#publicProject(p),
      scaffold: ["manifest.json", manifest.type === "theme" ? "templates/" : "src/",
        "README.md", ".gitignore"] };
  }
  listProjects(auth) {
    const rows = [...this.projects.values()]
      .filter((p) => p.tenantId === auth.tenantId && p.developerId === auth.developerId);
    return { projects: rows.map((p) => this.#publicProject(p)), total: rows.length };
  }
  async previewProject(auth, projectId) {
    const p = this.#ownProject(auth.tenantId, auth.developerId, projectId);
    if (!this.previewProvider) fail("PORT_UNBOUND", 503);
    const out = await this.previewProvider({ tenantId: auth.tenantId,
      developerId: auth.developerId, projectId: p.id });
    if (!out || typeof out !== "object" || typeof out.url !== "string"
      || !out.url.startsWith("https://")
      || (out.tenantId != null && out.tenantId !== auth.tenantId))
      fail("PORT_RESPONSE_INVALID", 503);
    return { projectId: p.id, url: out.url };
  }
  buildPackage(auth, body = {}) {
    this.#body(body); this.#writable();
    const p = this.#ownProject(auth.tenantId, auth.developerId, body.projectId);
    const manifest = body.manifest ?? p.manifest;
    const v = validateManifest(manifest);
    if (!v.ok) fail("INVALID_MANIFEST", 400, { checks: v.checks });
    if (manifest.name !== p.name || manifest.type !== p.type) fail("INVALID_MANIFEST", 400);
    if (!Array.isArray(body.files) || !body.files.length
      || body.files.length > this.maxPackageFiles) fail("INVALID_PACKAGE");
    const seen = new Set(); const included = []; const excluded = [];
    let totalBytes = 0;
    for (const f of body.files) {
      if (!f || typeof f !== "object" || typeof f.path !== "string") fail("INVALID_PACKAGE");
      const path = f.path;
      if (!path || path.length > 300 || path.startsWith("/") || path.includes("\\")
        || /[\u0000-\u001f]/.test(path)
        || path.split("/").some((seg) => seg === ".." || seg === "" || seg === ".")
        || seen.has(path)) fail("INVALID_PACKAGE");
      seen.add(path);
      if (EXCLUDED_PREFIX.some((pre) => path.startsWith(pre)) || path.endsWith("/.DS_Store")
        || path === ".DS_Store") { excluded.push(path); continue; }
      const base = path.split("/").at(-1);
      const segments = path.split("/");
      if (SECRET_BASENAME.test(base) || segments.includes(".aws") || segments.includes(".ssh"))
        fail("SECRET_FILE_IN_PACKAGE", 400, { path });
      if (!Number.isSafeInteger(f.size) || f.size < 0 || !HEX64_RE.test(f.sha256 ?? ""))
        fail("INVALID_PACKAGE");
      totalBytes += f.size;
      if (totalBytes > this.maxPackageBytes) fail("INVALID_PACKAGE");
      included.push({ path, size: f.size, sha256: f.sha256 });
    }
    if (!included.length) fail("INVALID_PACKAGE");
    if (manifest.entry && !included.some((f) => f.path === manifest.entry))
      fail("INVALID_PACKAGE");
    included.sort((x, y) => (x.path < y.path ? -1 : 1));
    const digest = hashOf([manifest.name, manifest.version, manifest.type,
      ...included.map((f) => `${f.path}:${f.size}:${f.sha256}`)].join("\n"));
    const prior = [...this.packages.values()].find((x) => x.tenantId === auth.tenantId
      && x.developerId === auth.developerId && x.digest === digest);
    if (prior) return { ...this.#publicPackage(prior), duplicate: true };
    const pkg = { id: "clipkg_" + randomBytes(9).toString("base64url"),
      tenantId: auth.tenantId, developerId: auth.developerId, projectId: p.id,
      name: manifest.name, version: manifest.version, type: manifest.type,
      digest, files: included, excluded, totalBytes,
      createdAt: new Date(this.now()).toISOString() };
    this.packages.set(pkg.id, pkg);
    this.#audit(auth.tenantId, auth.developerId, "package.build", pkg.id, "ok");
    return { ...this.#publicPackage(pkg), duplicate: false };
  }
  #publicPackage(pkg) {
    return { packageId: pkg.id, projectId: pkg.projectId, name: pkg.name,
      version: pkg.version, type: pkg.type, digest: pkg.digest,
      fileCount: pkg.files.length, totalBytes: pkg.totalBytes,
      excluded: [...pkg.excluded], createdAt: pkg.createdAt };
  }
  listPackages(auth) {
    const rows = [...this.packages.values()]
      .filter((x) => x.tenantId === auth.tenantId && x.developerId === auth.developerId);
    return { packages: rows.map((x) => this.#publicPackage(x)), total: rows.length };
  }
  #ownPackage(auth, packageId) {
    const pkg = this.packages.get(packageId);
    if (!pkg || pkg.tenantId !== auth.tenantId || pkg.developerId !== auth.developerId)
      fail("NOT_FOUND", 404);
    return pkg;
  }

  // ---- জমা (পোর্ট) ----
  #publicSubmission(s) {
    return { submissionId: s.id, packageId: s.packageId, name: s.name,
      version: s.version, digest: s.digest, status: s.status,
      createdAt: s.createdAt };
  }
  async createSubmission(auth, body = {}) {
    this.#body(body); this.#writable();
    const pkg = this.#ownPackage(auth, body.packageId);
    const changelogBn = cleanText(body.changelogBn ?? "প্রথম জমা", 2000);
    const changelogEn = cleanText(body.changelogEn ?? "First submission", 2000);
    if (!changelogBn || !changelogEn) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const mine = [...this.submissions.values()].filter((s) => s.tenantId === auth.tenantId
      && s.developerId === auth.developerId);
    if (idem) {
      const prior = mine.find((s) => s.idempotencyKey === idem);
      if (prior) return { ...this.#publicSubmission(prior), duplicate: true };
    }
    if (mine.some((s) => s.digest === pkg.digest && s.status !== "withdrawn"
      && s.status !== "rejected")) fail("SUBMISSION_EXISTS", 409);
    if (!this.submissionPort?.create) fail("PORT_UNBOUND", 503);
    const out = await this.submissionPort.create({ tenantId: auth.tenantId,
      developerId: auth.developerId, packageId: pkg.id, name: pkg.name,
      version: pkg.version, type: pkg.type, digest: pkg.digest,
      files: pkg.files.map((f) => ({ ...f })), changelogBn, changelogEn,
      idempotencyKey: idem });
    if (!out || !ID_RE.test(out.submissionId ?? "")
      || !SUBMISSION_STATES.includes(out.status)
      || (out.tenantId != null && out.tenantId !== auth.tenantId))
      fail("PORT_RESPONSE_INVALID", 503);
    const s = { id: out.submissionId, tenantId: auth.tenantId,
      developerId: auth.developerId, packageId: pkg.id, name: pkg.name,
      version: pkg.version, digest: pkg.digest, status: out.status,
      idempotencyKey: idem, createdAt: new Date(this.now()).toISOString() };
    this.submissions.set(s.id, s);
    this.#audit(auth.tenantId, auth.developerId, "submission.create", s.id, "ok");
    return { ...this.#publicSubmission(s), duplicate: false };
  }
  #submissionRef(auth, submissionId) {
    const s = this.submissions.get(submissionId);
    if (s && (s.tenantId !== auth.tenantId || s.developerId !== auth.developerId))
      fail("NOT_FOUND", 404);
    return s ?? null;
  }
  async submissionStatus(auth, submissionId) {
    if (!ID_RE.test(submissionId ?? "")) fail("VALIDATION");
    const ref = this.#submissionRef(auth, submissionId);
    if (!this.submissionPort?.get) fail("PORT_UNBOUND", 503);
    const out = await this.submissionPort.get({ tenantId: auth.tenantId,
      developerId: auth.developerId, submissionId });
    if (!out) fail("NOT_FOUND", 404);
    if (!SUBMISSION_STATES.includes(out.status)
      || (out.tenantId != null && out.tenantId !== auth.tenantId)
      || (out.developerId != null && out.developerId !== auth.developerId))
      fail("NOT_FOUND", 404);
    if (ref) ref.status = out.status;
    return { submissionId, status: out.status,
      name: ref?.name ?? null, version: ref?.version ?? null };
  }
  async withdrawSubmission(auth, submissionId, { confirm = null, dryRun = false } = {}) {
    if (!ID_RE.test(submissionId ?? "")) fail("VALIDATION");
    const ref = this.#submissionRef(auth, submissionId);
    if (dryRun) return { dryRun: true, action: "submission.withdraw",
      target: submissionId, knownStatus: ref?.status ?? null };
    if (confirm !== submissionId) fail("CONFIRM_REQUIRED", 409, { confirmWith: submissionId });
    if (!this.submissionPort?.withdraw) fail("PORT_UNBOUND", 503);
    const out = await this.submissionPort.withdraw({ tenantId: auth.tenantId,
      developerId: auth.developerId, submissionId });
    if (!out) fail("NOT_FOUND", 404);
    if (out.status !== "withdrawn"
      || (out.tenantId != null && out.tenantId !== auth.tenantId))
      fail("PORT_RESPONSE_INVALID", 503);
    if (ref) ref.status = "withdrawn";
    this.#audit(auth.tenantId, auth.developerId, "submission.withdraw", submissionId, "ok");
    return { submissionId, status: "withdrawn" };
  }

  // ---- প্রোফাইল (গোপন তথ্য নয়) ----
  #profileKey(tenantId, developerId, name) { return `${tenantId}\0${developerId}\0${name}`; }
  setProfile(auth, body = {}) {
    this.#body(body); this.#writable();
    const secretField = Object.keys(body).find((k) =>
      /(secret|api[-_]?key|token|password|authorization|private)/i.test(k) && k !== "apiKeyEnv");
    if (secretField) fail("SECRET_IN_PROFILE");
    const name = typeof body.name === "string" && SLUG_RE.test(body.name) ? body.name : null;
    if (!name) fail("VALIDATION");
    let baseUrl = null;
    if (body.baseUrl != null) {
      let u; try { u = new URL(body.baseUrl); } catch { fail("VALIDATION"); }
      const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
      if ((u.protocol !== "https:" && !(local && u.protocol === "http:"))
        || u.username || u.password) fail("VALIDATION");
      baseUrl = u.toString().replace(/\/$/, "");
    }
    const locale = body.locale ?? "bn";
    const format = body.format ?? "text";
    if (!["bn", "en"].includes(locale) || !["text", "json", "table"].includes(format))
      fail("VALIDATION");
    const apiKeyEnv = body.apiKeyEnv ?? "MAIN_CLI_API_KEY";
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(apiKeyEnv)) fail("VALIDATION");
    const tenantSlug = body.tenantSlug == null ? null
      : (SLUG_RE.test(body.tenantSlug) ? body.tenantSlug : fail("VALIDATION"));
    const profile = { name, baseUrl, locale, format, apiKeyEnv, tenantSlug };
    const key = this.#profileKey(auth.tenantId, auth.developerId, name);
    const existed = this.profiles.has(key);
    this.profiles.set(key, { tenantId: auth.tenantId, developerId: auth.developerId, ...profile });
    this.#audit(auth.tenantId, auth.developerId, "profile.set", name, "ok");
    return { profile, created: !existed };
  }
  listProfiles(auth) {
    const rows = [...this.profiles.values()]
      .filter((p) => p.tenantId === auth.tenantId && p.developerId === auth.developerId)
      .map(({ tenantId, developerId, ...rest }) => rest);
    return { profiles: rows, total: rows.length };
  }
  showProfile(auth, name) {
    const p = this.profiles.get(this.#profileKey(auth.tenantId, auth.developerId, name));
    if (!p) fail("NOT_FOUND", 404);
    const { tenantId, developerId, ...rest } = p;
    return { profile: rest };
  }
  deleteProfile(auth, name, { confirm = null, dryRun = false } = {}) {
    const key = this.#profileKey(auth.tenantId, auth.developerId, name);
    if (!this.profiles.has(key)) fail("NOT_FOUND", 404);
    if (dryRun) return { dryRun: true, action: "profile.delete", target: name };
    if (confirm !== name) fail("CONFIRM_REQUIRED", 409, { confirmWith: name });
    this.profiles.delete(key);
    this.#audit(auth.tenantId, auth.developerId, "profile.delete", name, "ok");
    return { name, deleted: true };
  }

  // ---- আদেশ-চালক ----
  async runCommand(rawKey, tenantId, input = {}) {
    const locale = input.locale === "en" ? "en" : "bn";
    const format = input.format === undefined ? "text"
      : ["text", "json", "table"].includes(input.format) ? input.format : null;
    const command = typeof input.command === "string" ? input.command : null;
    const args = input.args && typeof input.args === "object" && !Array.isArray(input.args)
      ? input.args : {};
    const dryRun = input.dryRun === true;
    const confirm = typeof input.confirm === "string" ? input.confirm : null;
    let authed = null;
    const finish = (ok, exitCode, code, data, messages, auth = null) => {
      if (auth) this.#run({ tenantId: auth.tenantId, developerId: auth.developerId,
        keyId: auth.keyId, command, scope: COMMAND_MAP.get(command)?.scope ?? null,
        outcome: ok ? "ok" : "error", reason: code, exitCode, dryRun });
      return { ok, exitCode, code, command, locale, format: format ?? "text",
        dryRun, messages, data: data ?? {} };
    };
    try {
      if (!format) fail("VALIDATION");
      const spec = command ? COMMAND_MAP.get(command) : null;
      if (!spec) fail("UNKNOWN_COMMAND");
      for (const f of FORBIDDEN_BODY) if (f in args) fail("FORBIDDEN_FIELD");
      if (spec.scope === null) {
        const data = command === "help"
          ? commandHelp(typeof args.command === "string" ? args.command : null, locale)
          : { version: CLI_VERSION };
        if (command === "help" && args.command && !COMMAND_MAP.has(args.command))
          fail("UNKNOWN_COMMAND");
        return finish(true, 0, null, data,
          okMsg("আদেশের তালিকা", "Command list"));
      }
      const auth = this.authenticate(rawKey, { tenantId, scope: spec.scope, command });
      authed = auth;
      const plan = (action, target) => finish(true, 0, null,
        { dryRun: true, action, target: target ?? null },
        okMsg("শুকনো-চালনা: কিছু বদলায়নি", "Dry run: nothing was changed"), auth);
      let data;
      switch (command) {
        case "whoami":
          data = { developerId: auth.developerId, tenantId: auth.tenantId,
            scopes: auth.scopes, cliVersion: CLI_VERSION }; break;
        case "project.init":
          if (dryRun) return plan(command, args.name ?? null);
          data = this.initProject(auth, args); break;
        case "project.list": data = this.listProjects(auth); break;
        case "project.validate": {
          const v = validateManifest(args.manifest);
          if (!v.ok) {
            return finish(false, 2, "INVALID_MANIFEST", { checks: v.checks },
              errorMessages("INVALID_MANIFEST"), auth);
          }
          data = { valid: true, checks: v.checks }; break;
        }
        case "project.preview":
          data = await this.previewProject(auth, args.projectId); break;
        case "package.build":
          if (dryRun) return plan(command, args.projectId ?? null);
          data = this.buildPackage(auth, args); break;
        case "package.list": data = this.listPackages(auth); break;
        case "submission.create":
          if (dryRun) return plan(command, args.packageId ?? null);
          data = await this.createSubmission(auth, args); break;
        case "submission.status":
          data = await this.submissionStatus(auth, args.submissionId); break;
        case "submission.withdraw":
          data = await this.withdrawSubmission(auth, args.submissionId, { confirm, dryRun });
          break;
        case "session.list":
          data = { keys: this.#keyRows(auth.tenantId, auth.developerId, false)
            .map((k) => this.#publicKey(k)) };
          data.total = data.keys.length; break;
        case "session.revoke": {
          const k = this.keys.get(args.keyId);
          if (!k || k.tenantId !== auth.tenantId || k.developerId !== auth.developerId)
            fail("NOT_FOUND", 404);
          data = this.revokeKey({ tenantId: auth.tenantId, actorId: auth.developerId,
            role: "developer" }, k.id, { confirm, dryRun });
          break;
        }
        case "profile.list": data = this.listProfiles(auth); break;
        case "profile.show": data = this.showProfile(auth, args.name); break;
        case "profile.set":
          if (dryRun) return plan(command, args.name ?? null);
          data = this.setProfile(auth, args); break;
        case "profile.delete":
          data = this.deleteProfile(auth, args.name, { confirm, dryRun }); break;
        default: fail("UNKNOWN_COMMAND");
      }
      const msg = dryRun && data?.dryRun
        ? okMsg("শুকনো-চালনা: কিছু বদলায়নি", "Dry run: nothing was changed")
        : okMsg("সম্পন্ন হয়েছে", "Done");
      return finish(true, 0, null, redactKeepRaw(data), msg, auth);
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      if (authed) this.#run({ tenantId: authed.tenantId, developerId: authed.developerId,
        keyId: authed.keyId, command, scope: COMMAND_MAP.get(command)?.scope ?? null,
        outcome: "error", reason: code, exitCode: EXIT_CODES[code] ?? 1, dryRun });
      return { ok: false, exitCode: EXIT_CODES[code] ?? 1, code, command,
        locale, format: format ?? "text", dryRun,
        messages: errorMessages(code),
        data: e.details ? { details: redactForLog(e.details) } : {} };
    }
  }

  usageFor(actor) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.runs.filter((r) => r.tenantId === a.tenantId
      && (a.role === "super_admin" || r.developerId === a.actorId));
    return { runs: rows, total: rows.length, dropped: this.runsDropped };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" && a.role !== "reviewer") fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const inTenant = (x) => x.tenantId === a.tenantId;
    return { tenantId: a.tenantId,
      activeKeys: [...this.keys.values()].filter((k) => inTenant(k) && !k.revokedAt).length,
      projects: [...this.projects.values()].filter(inTenant).length,
      packages: [...this.packages.values()].filter(inTenant).length,
      submissions: [...this.submissions.values()].filter(inTenant).length,
      commandRuns: this.runs.filter(inTenant).length,
      submissionPortBound: Boolean(this.submissionPort),
      previewPortBound: Boolean(this.previewProvider),
      customers: 0, revenue: 0, pilot: 0 };
  }
}
// আদেশ-ফলে গোপন তথ্য ছাঁটা, তবে তৈরির rawKey একবারের জন্য থাকে।
function redactKeepRaw(data) {
  if (!data || typeof data !== "object") return data;
  const safe = redactForLog(data);
  if (data.rawKey && data.rawShownOnce) safe.rawKey = data.rawKey;
  return safe;
}
