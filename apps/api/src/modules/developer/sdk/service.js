// ধাপ ৫৬১–৫৬৫ SDK সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা, পথ ও
// ক্লায়েন্ট সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া হয়নি।
//
// নিরাপত্তা-ভিত্তি:
// - API চাবি কাঁচা আকারে শুধু তৈরির উত্তরে একবার; সংরক্ষণে শুধু
//   SHA-256 হ্যাশ। প্রদর্শন-উপসর্গ হ্যাশ থেকে, গোপন অংশ থেকে নয়।
// - স্কোপ নির্দিষ্ট তালিকা থেকে, হুবহু মিল; ওয়াইল্ডকার্ড কখনো নয়।
// - প্রতিটি চাবি এক ভাড়াটে ও এক ডেভেলপারের সঙ্গে বাঁধা; অন্য
//   ভাড়াটের প্রসঙ্গে একই সাধারণ ত্রুটি, অস্তিত্ব ফাঁস নয়।
// - হার-সীমা চাবি অনুযায়ী; ব্যবহার ও অডিট খাতায় গোপন তথ্য নেই।
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

export const SDK_VERSION = "1.0.0";
export const SDK_SCOPES = Object.freeze([
  "identity.read", "site.read", "content.read", "capability.invoke", "webhook.verify",
]);
export const SDK_ROLES = Object.freeze(["developer", "docs_maintainer", "reviewer", "super_admin"]);
// ক্ষমতা-API: নাম → প্রয়োজনীয় স্কোপ। তালিকার বাইরের ক্ষমতা চলবে না।
export const CAPABILITIES = Object.freeze({
  "content.summarize": "capability.invoke",
  "site.health": "capability.invoke",
});
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "developerId", "keyHash", "key_hash", "scopesGranted", "isAdmin", "superAdmin"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;
const hashKey = (raw) => createHash("sha256").update(raw).digest("hex");

export function parseSdkVersion(v) {
  const m = typeof v === "string" && v.match(SEMVER_RE);
  if (!m) fail("INVALID_VERSION");
  return { major: +m[1], minor: +m[2], patch: +m[3], prerelease: m[4] ?? null };
}
export function compareSdkVersion(a, b) {
  const x = parseSdkVersion(a), y = parseSdkVersion(b);
  for (const k of ["major", "minor", "patch"]) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.prerelease && !y.prerelease) return 0;
  if (!x.prerelease) return 1;
  if (!y.prerelease) return -1;
  return x.prerelease < y.prerelease ? -1 : x.prerelease > y.prerelease ? 1 : 0;
}
// সামঞ্জস্য-প্রতিশ্রুতি: একই বড় সংস্করণ চলবে; ভাঙন-পরিবর্তন মানেই
// নতুন বড় সংস্করণ। অবচয় (deprecation) সতর্কবার্তা, নীরব ভাঙন নয়।
export function checkCompatibility(clientVersion, serverVersion = SDK_VERSION) {
  const c = parseSdkVersion(clientVersion), s = parseSdkVersion(serverVersion);
  if (c.major !== s.major)
    return { ok: false, code: "VERSION_INCOMPATIBLE", clientVersion, serverVersion };
  return { ok: true, clientVersion, serverVersion,
    deprecated: compareSdkVersion(clientVersion, serverVersion) < 0 };
}

// লগের জন্য গভীর ছাঁটাই: গোপন-নামের ক্ষেত্র ও পরিচিত কাঁচা মান মুছে যায়।
const SECRET_FIELD = /(secret|api[-_]?key|authorization|token|password|keyhash|private)/i;
export function redactForLog(value, knownSecrets = []) {
  const secrets = knownSecrets.filter((s) => typeof s === "string" && s.length >= 8);
  const walk = (v, depth) => {
    if (depth > 6) return "[ছাঁটা]";
    if (typeof v === "string") {
      let out = v;
      for (const s of secrets) out = out.split(s).join("[গোপন]");
      return out.replace(/main_sdk_[A-Za-z0-9_-]+/g, "[গোপন]");
    }
    if (Array.isArray(v)) return v.slice(0, 100).map((x) => walk(x, depth + 1));
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, val] of Object.entries(v))
        out[k] = SECRET_FIELD.test(k) ? "[গোপন]" : walk(val, depth + 1);
      return out;
    }
    return v;
  };
  return walk(value, 0);
}

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};

export class SdkService {
  // পোর্ট: contentReader/siteInfoProvider/capabilityHandlers অসংযুক্ত
  // থাকলে সৎ PORT_UNBOUND; ভুয়া সাফল্য কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    contentReader = null, siteInfoProvider = null, capabilityHandlers = {},
    maxActiveKeysPerDeveloper = 10, maxUsageRows = 5000, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.contentReader = contentReader; this.siteInfoProvider = siteInfoProvider;
    this.capabilityHandlers = capabilityHandlers;
    this.maxActiveKeysPerDeveloper = maxActiveKeysPerDeveloper;
    this.maxUsageRows = maxUsageRows; this.maxAuditRows = maxAuditRows;
    this.keys = new Map();       // keyId -> record (হ্যাশসহ, কাঁচা নয়)
    this.byHash = new Map();     // keyHash -> keyId
    this.releases = new Map();   // `${tenantId}\0${version}` -> release
    this.usage = []; this.usageDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !SDK_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
    if (list.length > cap) { list.splice(0, list.length - cap); this[droppedKey] += 1; }
  }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId, actorId, action, targetId, outcome });
  }
  #usage(row) { this.#log(this.usage, this.maxUsageRows, "usageDropped", row); }

  // ---- API চাবি ----
  createKey(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const name = cleanText(body.name, 80);
    if (!name) fail("VALIDATION");
    const scopes = body.scopes;
    if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length
      || scopes.some((s) => !SDK_SCOPES.includes(s))) fail("INVALID_SCOPE");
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
      // দ্বৈত জমা: একই চাবি, কিন্তু কাঁচা মান দ্বিতীয়বার দেখানো হয় না।
      if (prior) return { keyId: prior.id, prefix: prior.prefix, rawKey: null,
        rawShownOnce: true, duplicate: true, scopes: [...prior.scopes] };
    }
    const active = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId
      && k.developerId === a.actorId && !k.revokedAt).length;
    if (active >= this.maxActiveKeysPerDeveloper) fail("KEY_LIMIT", 409);
    const rawKey = "main_sdk_" + randomBytes(32).toString("base64url");
    const keyHash = hashKey(rawKey);
    const record = { id: "sdkkey_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, developerId: a.actorId, name,
      prefix: "main_sdk_" + keyHash.slice(0, 8), keyHash,
      scopes: Object.freeze([...scopes]), rateLimit: { limit, windowSec },
      hits: [], expiresAt, revokedAt: null, idempotencyKey: idem,
      createdAt: new Date(this.now()).toISOString(), lastUsedAt: null };
    this.keys.set(record.id, record); this.byHash.set(keyHash, record.id);
    this.#audit(a.tenantId, a.actorId, "key.create", record.id, "ok");
    return { keyId: record.id, prefix: record.prefix, rawKey, rawShownOnce: true,
      duplicate: false, scopes: [...scopes], rateLimit: { ...record.rateLimit }, expiresAt };
  }
  #publicKey(k) {
    return { keyId: k.id, name: k.name, prefix: k.prefix, scopes: [...k.scopes],
      rateLimit: { ...k.rateLimit }, expiresAt: k.expiresAt,
      revoked: Boolean(k.revokedAt), createdAt: k.createdAt, lastUsedAt: k.lastUsedAt };
  }
  listKeys(actor) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId
      && (a.role === "super_admin" || k.developerId === a.actorId));
    return { keys: rows.map((k) => this.#publicKey(k)), total: rows.length };
  }
  revokeKey(actor, keyId) {
    const a = this.#actor(actor);
    const k = this.keys.get(keyId);
    // অন্য ভাড়াটে/অন্য ডেভেলপারের চাবি: অস্তিত্ব ফাঁস না করে NOT_FOUND।
    if (!k || k.tenantId !== a.tenantId
      || (a.role !== "super_admin" && k.developerId !== a.actorId)) fail("NOT_FOUND", 404);
    if (!k.revokedAt) {
      k.revokedAt = new Date(this.now()).toISOString(); k.hits = [];
      this.#audit(a.tenantId, a.actorId, "key.revoke", k.id, "ok");
    }
    return { keyId: k.id, revoked: true };
  }
  // চাবি যাচাই + স্কোপ + হার-সীমা। ব্যর্থতার আসল কারণ শুধু অডিটে;
  // বাইরে একই সাধারণ INVALID_KEY (অনুমান-আক্রমণ বন্ধ)।
  authenticate(rawKey, { tenantId, scope, endpoint } = {}) {
    const deny = (reason, record = null) => {
      // খাতার ভুক্তি চাবির নিজের ভাড়াটেতে; অন্য ভাড়াটের অডিটে
      // চাবির অস্তিত্বের চিহ্নও যাবে না।
      const ownerTenant = record?.tenantId ?? tenantId ?? null;
      this.#usage({ tenantId: ownerTenant, keyId: record?.id ?? null,
        endpoint: endpoint ?? null, scope: scope ?? null, outcome: "denied", reason });
      this.#audit(ownerTenant ?? "unknown", record?.developerId ?? "unknown",
        "key.authenticate", record?.id ?? null, reason);
      fail("INVALID_KEY", 401);
    };
    if (typeof rawKey !== "string" || !rawKey.startsWith("main_sdk_") || rawKey.length > 200
      || !ID_RE.test(tenantId ?? "") || !SDK_SCOPES.includes(scope)) deny("malformed");
    const presented = Buffer.from(hashKey(rawKey));
    const keyId = this.byHash.get(presented.toString());
    const record = keyId ? this.keys.get(keyId) : null;
    if (!record) deny("mismatch");
    const stored = Buffer.from(record.keyHash);
    if (presented.length !== stored.length || !timingSafeEqual(presented, stored)) deny("mismatch", record);
    if (record.tenantId !== tenantId) deny("cross_tenant", record);
    if (record.revokedAt) deny("revoked", record);
    if (record.expiresAt && this.now() > Date.parse(record.expiresAt)) deny("expired", record);
    // হার-সীমা স্কোপ-যাচাইয়ের আগেই গোনা হয়, যাতে স্কোপ অনুমানও সীমিত থাকে।
    const cutoff = this.now() - record.rateLimit.windowSec * 1000;
    record.hits = record.hits.filter((t) => t > cutoff);
    if (record.hits.length >= record.rateLimit.limit) {
      const retryAfterSec = Math.max(1,
        Math.ceil((record.hits[0] + record.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.#usage({ tenantId, keyId: record.id, endpoint: endpoint ?? null,
        scope, outcome: "rate_limited", reason: "rate_limit" });
      this.#audit(tenantId, record.developerId, "key.rate_limit", record.id, "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    record.hits.push(this.now());
    if (!record.scopes.includes(scope)) {
      this.#usage({ tenantId, keyId: record.id, endpoint: endpoint ?? null,
        scope, outcome: "denied", reason: "scope" });
      this.#audit(tenantId, record.developerId, "key.scope", record.id, "scope_denied");
      fail("SCOPE_DENIED", 403);
    }
    record.lastUsedAt = new Date(this.now()).toISOString();
    this.#usage({ tenantId, keyId: record.id, endpoint: endpoint ?? null,
      scope, outcome: "ok", reason: null });
    return { keyId: record.id, tenantId: record.tenantId,
      developerId: record.developerId, scopes: [...record.scopes] };
  }

  // ---- প্রকাশ্য প্রান্তবিন্দুর কাজ (চাবি দিয়ে) ----
  whoami(rawKey, tenantId) {
    const auth = this.authenticate(rawKey, { tenantId, scope: "identity.read", endpoint: "whoami" });
    return { developerId: auth.developerId, tenantId: auth.tenantId,
      scopes: auth.scopes, sdkVersion: SDK_VERSION };
  }
  async siteInfo(rawKey, tenantId) {
    const auth = this.authenticate(rawKey, { tenantId, scope: "site.read", endpoint: "site" });
    if (!this.siteInfoProvider) fail("PORT_UNBOUND", 503);
    const info = await this.siteInfoProvider({ tenantId: auth.tenantId });
    if (!info || typeof info !== "object") fail("PORT_UNBOUND", 503);
    return redactForLog(info);
  }
  async readContent(rawKey, tenantId, contentId) {
    const auth = this.authenticate(rawKey, { tenantId, scope: "content.read", endpoint: "content" });
    if (!ID_RE.test(contentId ?? "")) fail("VALIDATION");
    if (!this.contentReader) fail("PORT_UNBOUND", 503);
    const item = await this.contentReader({ tenantId: auth.tenantId, contentId });
    if (!item) fail("NOT_FOUND", 404);
    // পোর্ট ভুল করে অন্য ভাড়াটের তথ্য দিলেও বাইরে যাবে না।
    if (item.tenantId != null && item.tenantId !== auth.tenantId) fail("NOT_FOUND", 404);
    return redactForLog(item);
  }
  async invokeCapability(rawKey, tenantId, name, payload = {}) {
    const scope = CAPABILITIES[name];
    if (!scope) fail("VALIDATION");
    const auth = this.authenticate(rawKey, { tenantId, scope, endpoint: `capability:${name}` });
    const handler = this.capabilityHandlers[name];
    if (typeof handler !== "function") fail("PORT_UNBOUND", 503);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in payload) fail("FORBIDDEN_FIELD");
    const result = await handler({ tenantId: auth.tenantId,
      developerId: auth.developerId, payload: redactForLog(payload) });
    return redactForLog(result ?? {});
  }

  // ---- সংস্করণ প্রকাশ (sdk_releases) ----
  draftRelease(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "docs_maintainer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    parseSdkVersion(body.version);
    const changelogBn = cleanText(body.changelogBn, 2000);
    const changelogEn = cleanText(body.changelogEn, 2000);
    if (!changelogBn || !changelogEn) fail("VALIDATION");
    if (body.breaking === true && parseSdkVersion(body.version).patch !== 0) fail("VALIDATION");
    const key = `${a.tenantId}\0${body.version}`;
    if (this.releases.has(key)) fail("RELEASE_EXISTS", 409);
    const rel = { tenantId: a.tenantId, version: body.version, state: "draft",
      breaking: body.breaking === true, changelogBn, changelogEn,
      draftedBy: a.actorId, approvedBy: null, yankReason: null };
    this.releases.set(key, rel);
    this.#audit(a.tenantId, a.actorId, "release.draft", body.version, "ok");
    return this.#publicRelease(rel);
  }
  #release(actor, version) {
    const a = this.#actor(actor);
    const rel = this.releases.get(`${a.tenantId}\0${version}`);
    if (!rel) fail("NOT_FOUND", 404);
    return { a, rel };
  }
  #publicRelease(r) {
    return { version: r.version, state: r.state, breaking: r.breaking,
      changelogBn: r.changelogBn, changelogEn: r.changelogEn,
      draftedBy: r.draftedBy, approvedBy: r.approvedBy, yankReason: r.yankReason };
  }
  approveRelease(actor, version) {
    const { a, rel } = this.#release(actor, version); this.#writable();
    if (a.role !== "reviewer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (rel.draftedBy === a.actorId) fail("SELF_REVIEW", 403);
    if (rel.state !== "draft") fail("INVALID_STATE", 409);
    rel.state = "approved"; rel.approvedBy = a.actorId;
    this.#audit(a.tenantId, a.actorId, "release.approve", version, "ok");
    return this.#publicRelease(rel);
  }
  publishRelease(actor, version) {
    const { a, rel } = this.#release(actor, version); this.#writable();
    if (a.role !== "docs_maintainer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (rel.state !== "approved") fail("INVALID_STATE", 409);
    rel.state = "published";
    this.#audit(a.tenantId, a.actorId, "release.publish", version, "ok");
    return this.#publicRelease(rel);
  }
  yankRelease(actor, version, reason) {
    const { a, rel } = this.#release(actor, version);
    if (a.role !== "reviewer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const clean = cleanText(reason, 300);
    if (!clean) fail("VALIDATION");
    if (rel.state !== "published") fail("INVALID_STATE", 409);
    rel.state = "yanked"; rel.yankReason = clean;
    this.#audit(a.tenantId, a.actorId, "release.yank", version, "ok");
    return this.#publicRelease(rel);
  }
  listReleases(actor) {
    const a = this.#actor(actor);
    const rows = [...this.releases.values()].filter((r) => r.tenantId === a.tenantId
      && (a.role !== "developer" || r.state === "published" || r.state === "yanked"));
    rows.sort((x, y) => compareSdkVersion(y.version, x.version));
    return { releases: rows.map((r) => this.#publicRelease(r)), total: rows.length,
      currentVersion: SDK_VERSION };
  }
  usageFor(actor) {
    const a = this.#actor(actor);
    const mine = new Set([...this.keys.values()]
      .filter((k) => k.tenantId === a.tenantId
        && (a.role === "super_admin" || k.developerId === a.actorId)).map((k) => k.id));
    if (a.role !== "developer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.usage.filter((u) => u.tenantId === a.tenantId && mine.has(u.keyId));
    return { usage: rows, total: rows.length, dropped: this.usageDropped };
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
    const keys = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId);
    return { tenantId: a.tenantId,
      activeKeys: keys.filter((k) => !k.revokedAt).length,
      revokedKeys: keys.filter((k) => k.revokedAt).length,
      publishedReleases: [...this.releases.values()]
        .filter((r) => r.tenantId === a.tenantId && r.state === "published").length,
      usageRows: this.usage.filter((u) => u.tenantId === a.tenantId).length,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
