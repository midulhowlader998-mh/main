// ধাপ ৬১৬–৬২০ API চাবি সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা ও
// পথ সবাই এই চুক্তি মানে। বিদ্যমান developer/api-keys.js ও sdk/
// শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// নিরাপত্তা-ভিত্তি:
// - কাঁচা চাবি শুধু তৈরি/ঘূর্ণনের উত্তরে একবার; সংরক্ষণে শুধু
//   SHA-256 হ্যাশ। প্রদর্শন-উপসর্গ হ্যাশ থেকে, গোপন অংশ থেকে নয়।
// - স্কোপ নির্দিষ্ট তালিকা থেকে হুবহু মিল; ওয়াইল্ডকার্ড কখনো নয়।
//   বিলিং বদলানো বা চাবি-ব্যবস্থাপনার স্কোপ তালিকাতেই নেই — চাবি
//   দিয়ে চাবি তৈরি/বিলিং বদলানো যায় না, মানুষের লগইনও নয়।
// - টেস্ট ও লাইভ চাবি আলাদা পরিবেশে বাঁধা; এক পরিবেশের চাবি অন্য
//   পরিবেশে চলবে না। লাইভ চাবি চালুর অনুমোদন-port অসংযুক্ত থাকলে
//   সৎ ৫০৩ PORT_UNBOUND, কোনো চাবি তৈরি হয় না (ভুয়া লাইভ নয়)।
// - মেয়াদ বাধ্যতামূলক (সর্বোচ্চ ৩৬৫ দিন), ঘূর্ণনে পুরোনো চাবি
//   সঙ্গে সঙ্গে বা সীমিত অনুগ্রহ-সময় শেষে অচল, বাতিল সঙ্গে সঙ্গে।
// - হার-সীমা চাবি অনুযায়ী; স্কোপ-অনুমান ও IP-প্রোবও গোনা হয়।
//   অজানা চাবির ঝড়-ডাক ভাড়াটে+IP অনুযায়ী আলাদা বালতিতে থামে।
// - IP অনুমতি-তালিকা ঐচ্ছিক; থাকলে তালিকার বাইরের IP একই
//   সাধারণ ত্রুটি পায়। ব্যবহার-খাতা/অডিটে কাঁচা চাবি, হ্যাশ বা
//   কাঁচা IP নেই (IP শুধু হ্যাশ-ছাপে)।
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { fail } from "./errors.js";

export const API_KEY_SCOPES = Object.freeze([
  "identity.read", "site.read", "content.read", "content.write",
  "orders.read", "customers.read", "analytics.read", "webhooks.manage",
]);
export const API_KEY_ENVIRONMENTS = Object.freeze(["test", "live"]);
export const API_KEY_ROLES = Object.freeze(
  ["member", "developer", "security_operator", "super_admin"]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "developerId", "keyHash", "key_hash", "rawKey", "scopesGranted", "staffGrant",
  "liveActivationRef", "isAdmin", "superAdmin", "ip", "sourceIp"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ENDPOINT_RE = /^[a-z][a-z0-9._:-]{0,63}$/;
const hashOf = (s) => createHash("sha256").update(s).digest("hex");

// ---- IP / CIDR (IPv4 ও IPv6) ----
function ipToBigInt(ip) {
  const v = isIP(ip);
  if (v === 4) return { version: 4, bits: 32n,
    value: ip.split(".").reduce((n, p) => (n << 8n) + BigInt(p), 0n) };
  if (v === 6) {
    let [head, tail] = ip.toLowerCase().split("::");
    const expand = (s) => (s ? s.split(":").flatMap((g) =>
      g.includes(".") ? [((+g.split(".")[0]) << 8 | +g.split(".")[1]).toString(16),
        ((+g.split(".")[2]) << 8 | +g.split(".")[3]).toString(16)] : [g]) : []);
    const h = expand(head), t = tail === undefined ? null : expand(tail);
    const groups = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
    if (groups.length !== 8) return null;
    return { version: 6, bits: 128n,
      value: groups.reduce((n, g) => (n << 16n) + BigInt(parseInt(g, 16)), 0n) };
  }
  return null;
}
export function parseIpRule(rule) {
  if (typeof rule !== "string" || rule.length > 64) return null;
  const [ip, prefixText, ...rest] = rule.trim().split("/");
  if (rest.length || !isIP(ip)) return null;
  const parsed = ipToBigInt(ip);
  if (!parsed) return null;
  const max = Number(parsed.bits);
  const prefix = prefixText === undefined ? max : Number(prefixText);
  if (!Number.isSafeInteger(prefix) || prefix < 0 || prefix > max
    || (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText))) return null;
  // সর্বজনীন অনুমতি (0.0.0.0/0, ::/0) তালিকায় অর্থহীন ও বিপজ্জনক —
  // তালিকা খালি রাখলেই "সব IP" বোঝায়, সেটাই সৎ প্রকাশ।
  if (prefix === 0) return null;
  return { text: prefix === max ? ip : `${ip}/${prefix}`, ...parsed, prefix };
}
export function ipAllowed(ip, rules) {
  if (!rules?.length) return true;
  if (typeof ip !== "string" || !isIP(ip)) return false;
  const addr = ipToBigInt(ip);
  if (!addr) return false;
  return rules.some((r) => {
    if (r.version !== addr.version) return false;
    const shift = r.bits - BigInt(r.prefix);
    return (addr.value >> shift) === (r.value >> shift);
  });
}
const cleanIpAllowlist = (v) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > 20) fail("INVALID_IP");
  const rules = v.map(parseIpRule);
  if (rules.some((r) => !r)) fail("INVALID_IP");
  if (new Set(rules.map((r) => r.text)).size !== rules.length) fail("INVALID_IP");
  return rules;
};

// লগের জন্য গভীর ছাঁটাই: গোপন-নামের ক্ষেত্র ও কাঁচা চাবির আকার মুছে যায়।
const SECRET_FIELD = /(secret|api[-_]?key|authorization|token|password|keyhash|private)/i;
export function redactForLog(value, knownSecrets = []) {
  const secrets = knownSecrets.filter((s) => typeof s === "string" && s.length >= 8);
  const walk = (v, depth) => {
    if (depth > 6) return "[ছাঁটা]";
    if (typeof v === "string") {
      let out = v;
      for (const s of secrets) out = out.split(s).join("[গোপন]");
      return out.replace(/main_(test|live)_[A-Za-z0-9_-]+/g, "[গোপন]");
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

export class ApiKeyService {
  // পোর্ট: liveActivationChecker({tenantId, developerId, scopes}) →
  // {approved:true, ref}। অসংযুক্ত থাকলে লাইভ চাবি সৎ ৫০৩; টেস্ট চাবি
  // কোনো port ছাড়াই চলে। audit sink port নেই — অভ্যন্তরীণ append-only
  // অডিট, auditChain:false সৎভাবে ঘোষিত।
  constructor({ now = () => Date.now(), writesEnabled = true,
    liveActivationChecker = null, maxActiveKeysPerDeveloper = 10,
    maxFailedAuthPerWindow = 100, failedAuthWindowSec = 60,
    maxUsageRows = 5000, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.liveActivationChecker = liveActivationChecker;
    this.maxActiveKeysPerDeveloper = maxActiveKeysPerDeveloper;
    this.maxFailedAuthPerWindow = maxFailedAuthPerWindow;
    this.failedAuthWindowSec = failedAuthWindowSec;
    this.maxUsageRows = maxUsageRows; this.maxAuditRows = maxAuditRows;
    this.keys = new Map();       // keyId -> record (হ্যাশসহ, কাঁচা নয়)
    this.byHash = new Map();     // keyHash -> keyId
    this.failedAuth = new Map(); // `${tenantId}\0${ipHash}` -> timestamps[]
    this.usage = []; this.usageDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !API_KEY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    // কর্মী-ভূমিকা (security_operator/super_admin) হোস্টের দেওয়া
    // staffGrant ছাড়া কোনো বিশেষ ক্ষমতা পায় না — মুখের দাবি নয়।
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role,
      staff: (actor.role === "security_operator" || actor.role === "super_admin")
        && actor.staffGrant === true };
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
  #audit(tenantId, actorId, action, targetId, outcome, prefix = null) {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId, actorId, action, targetId, outcome, prefix });
  }
  #usage(row) { this.#log(this.usage, this.maxUsageRows, "usageDropped", row); }
  #state(k) {
    if (k.revokedAt) return "revoked";
    if (k.rotationGraceUntil && this.now() > Date.parse(k.rotationGraceUntil)) return "rotated";
    if (this.now() > Date.parse(k.expiresAt)) return "expired";
    if (k.rotationGraceUntil) return "rotating";
    return "active";
  }
  #publicKey(k) {
    return { keyId: k.id, name: k.name, prefix: k.prefix, environment: k.environment,
      scopes: [...k.scopes], rateLimit: { ...k.rateLimit },
      ipAllowlist: k.ipRules.map((r) => r.text), state: this.#state(k),
      expiresAt: k.expiresAt, rotationGraceUntil: k.rotationGraceUntil,
      rotatedFromId: k.rotatedFromId, rotatedToId: k.rotatedToId,
      liveActivationRef: k.liveActivationRef,
      createdAt: k.createdAt, lastUsedAt: k.lastUsedAt };
  }
  #ownKey(a, keyId) {
    const k = this.keys.get(keyId);
    // অন্য ভাড়াটে/অন্য ডেভেলপারের চাবি: অস্তিত্ব ফাঁস না করে NOT_FOUND।
    if (!k || k.tenantId !== a.tenantId
      || (k.developerId !== a.actorId && !a.staff)) fail("NOT_FOUND", 404);
    return k;
  }
  async #assertLiveApproved(a, scopes) {
    if (typeof this.liveActivationChecker !== "function") fail("PORT_UNBOUND", 503);
    let verdict;
    try {
      verdict = await this.liveActivationChecker(
        { tenantId: a.tenantId, developerId: a.actorId, scopes: [...scopes] });
    } catch { fail("PORT_UNBOUND", 503); }
    if (!verdict || verdict.approved !== true || !cleanText(verdict.ref, 128))
      fail("LIVE_NOT_APPROVED", 403);
    return verdict.ref.trim();
  }
  #mint(a, { name, scopes, environment, lifetimeDays, rateLimit, ipRules,
    idempotencyKey, liveActivationRef, rotatedFromId = null }) {
    const rawKey = `main_${environment}_` + randomBytes(32).toString("base64url");
    const keyHash = hashOf(rawKey);
    const record = { id: "apikey_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, developerId: a.actorId, name, environment,
      prefix: `main_${environment}_` + keyHash.slice(0, 8), keyHash,
      scopes: Object.freeze([...scopes]), rateLimit, ipRules, hits: [],
      lifetimeDays, expiresAt: new Date(this.now() + lifetimeDays * 86400000).toISOString(),
      revokedAt: null, rotationGraceUntil: null, rotatedFromId, rotatedToId: null,
      liveActivationRef, idempotencyKey,
      createdAt: new Date(this.now()).toISOString(), lastUsedAt: null };
    this.keys.set(record.id, record); this.byHash.set(keyHash, record.id);
    return { record, rawKey };
  }
  #activeCount(a) {
    return [...this.keys.values()].filter((k) => k.tenantId === a.tenantId
      && k.developerId === a.actorId
      && ["active", "rotating"].includes(this.#state(k))).length;
  }

  // ---- তৈরি / তালিকা / বাতিল / ঘূর্ণন ----
  async createKey(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const name = cleanText(body.name, 80);
    if (!name) fail("VALIDATION");
    const scopes = body.scopes;
    if (!Array.isArray(scopes) || !scopes.length || scopes.length > API_KEY_SCOPES.length
      || new Set(scopes).size !== scopes.length
      || scopes.some((s) => !API_KEY_SCOPES.includes(s))) fail("INVALID_SCOPE");
    const environment = body.environment === undefined ? "test" : body.environment;
    if (!API_KEY_ENVIRONMENTS.includes(environment)) fail("VALIDATION");
    const lifetimeDays = body.expiresInDays === undefined ? 90 : body.expiresInDays;
    if (!Number.isSafeInteger(lifetimeDays) || lifetimeDays < 1 || lifetimeDays > 365)
      fail("VALIDATION");
    const limit = body.rateLimit?.limit ?? 600;
    const windowSec = body.rateLimit?.windowSec ?? 60;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000
      || !Number.isSafeInteger(windowSec) || windowSec < 1 || windowSec > 86400)
      fail("VALIDATION");
    const ipRules = cleanIpAllowlist(body.ipAllowlist);
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = [...this.keys.values()].find((k) => k.tenantId === a.tenantId
        && k.developerId === a.actorId && k.idempotencyKey === idem && !k.revokedAt);
      // দ্বৈত জমা: একই চাবি, কিন্তু কাঁচা মান দ্বিতীয়বার দেখানো হয় না।
      if (prior) return { ...this.#publicKey(prior), rawKey: null,
        rawShownOnce: true, duplicate: true };
    }
    if (this.#activeCount(a) >= this.maxActiveKeysPerDeveloper) fail("KEY_LIMIT", 409);
    // লাইভ অনুমোদন সব যাচাইয়ের পরে, চাবি বানানোর আগে — ব্যর্থ হলে
    // কোনো রেকর্ডই থাকে না।
    const liveActivationRef = environment === "live"
      ? await this.#assertLiveApproved(a, scopes) : null;
    const { record, rawKey } = this.#mint(a, { name, scopes, environment, lifetimeDays,
      rateLimit: { limit, windowSec }, ipRules, idempotencyKey: idem, liveActivationRef });
    this.#audit(a.tenantId, a.actorId, "key.create", record.id, "ok", record.prefix);
    return { ...this.#publicKey(record), rawKey, rawShownOnce: true, duplicate: false };
  }
  listKeys(actor, { environment = null, state = null } = {}) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && !a.staff) fail("FORBIDDEN", 403);
    if (environment != null && !API_KEY_ENVIRONMENTS.includes(environment)) fail("VALIDATION");
    if (state != null && !["active", "rotating", "rotated", "expired", "revoked"].includes(state))
      fail("VALIDATION");
    const rows = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId
      && (a.staff || k.developerId === a.actorId)
      && (environment == null || k.environment === environment)
      && (state == null || this.#state(k) === state));
    return { keys: rows.map((k) => this.#publicKey(k)), total: rows.length,
      liveActivationBound: typeof this.liveActivationChecker === "function" };
  }
  getKey(actor, keyId) {
    const a = this.#actor(actor);
    return this.#publicKey(this.#ownKey(a, keyId));
  }
  revokeKey(actor, keyId) {
    // বাতিল kill-switch: নতুন লেখা বন্ধ থাকলেও বাতিল চলবে।
    const a = this.#actor(actor);
    const k = this.#ownKey(a, keyId);
    if (!k.revokedAt) {
      k.revokedAt = new Date(this.now()).toISOString(); k.hits = [];
      this.#audit(a.tenantId, a.actorId, "key.revoke", k.id, "ok", k.prefix);
    }
    return { keyId: k.id, prefix: k.prefix, state: "revoked", revoked: true };
  }
  async rotateKey(actor, keyId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const old = this.keys.get(keyId);
    // ঘূর্ণনে নতুন কাঁচা চাবি মেলে — তাই শুধু মালিক ডেভেলপার নিজে;
    // কর্মী অন্যের চাবি ঘোরাতে পারেন না (বাতিল পারেন)।
    if (!old || old.tenantId !== a.tenantId || old.developerId !== a.actorId
      || a.role !== "developer") fail("NOT_FOUND", 404);
    const overlapSec = body.overlapSec === undefined ? 0 : body.overlapSec;
    if (!Number.isSafeInteger(overlapSec) || overlapSec < 0 || overlapSec > 86400)
      fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem && old.rotatedToId) {
      const prior = this.keys.get(old.rotatedToId);
      if (prior?.idempotencyKey === idem)
        return { ...this.#publicKey(prior), rawKey: null, rawShownOnce: true,
          duplicate: true, rotatedFromId: old.id };
    }
    if (this.#state(old) !== "active") fail("INVALID_STATE", 409);
    const liveActivationRef = old.environment === "live"
      ? await this.#assertLiveApproved(a, old.scopes) : null;
    const { record, rawKey } = this.#mint(a, { name: old.name, scopes: old.scopes,
      environment: old.environment, lifetimeDays: old.lifetimeDays,
      rateLimit: { ...old.rateLimit }, ipRules: old.ipRules,
      idempotencyKey: idem, liveActivationRef, rotatedFromId: old.id });
    old.rotatedToId = record.id;
    if (overlapSec === 0) {
      old.revokedAt = new Date(this.now()).toISOString(); old.hits = [];
    } else {
      old.rotationGraceUntil = new Date(this.now() + overlapSec * 1000).toISOString();
    }
    this.#audit(a.tenantId, a.actorId, "key.rotate", record.id, "ok", record.prefix);
    return { ...this.#publicKey(record), rawKey, rawShownOnce: true, duplicate: false,
      rotatedFromId: old.id, oldKeyState: this.#state(old),
      oldKeyGraceUntil: old.rotationGraceUntil };
  }
  updateIpAllowlist(actor, keyId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const k = this.keys.get(keyId);
    if (!k || k.tenantId !== a.tenantId || k.developerId !== a.actorId
      || a.role !== "developer") fail("NOT_FOUND", 404);
    if (this.#state(k) !== "active") fail("INVALID_STATE", 409);
    k.ipRules = cleanIpAllowlist(body.ipAllowlist);
    this.#audit(a.tenantId, a.actorId, "key.ip_allowlist", k.id, "ok", k.prefix);
    return this.#publicKey(k);
  }

  // ---- যাচাই (সার্ভার-থেকে-সার্ভার ডাক) ----
  // ব্যর্থতার আসল কারণ শুধু অডিট/খাতায়; বাইরে একই সাধারণ
  // INVALID_KEY (স্কোপ-অনুমান ছাড়া — সেটি চাবির মালিকের নিজের
  // সীমার প্রশ্ন, হার-সীমায় গোনা হয়)। ip হোস্ট-প্রসঙ্গ থেকে আসে,
  // দেহ থেকে কখনো নয়।
  authenticate(rawKey, { tenantId, scope, environment, endpoint = null, ip = null } = {}) {
    const safeEndpoint = typeof endpoint === "string" && ENDPOINT_RE.test(endpoint)
      ? endpoint : null;
    const ipHash = typeof ip === "string" && isIP(ip) ? hashOf(ip).slice(0, 16) : null;
    const deny = (reason, record = null) => {
      // খাতার ভুক্তি চাবির নিজের ভাড়াটেতে; অন্য ভাড়াটের অডিটে
      // চাবির অস্তিত্বের চিহ্নও যাবে না।
      const ownerTenant = record?.tenantId ?? (ID_RE.test(tenantId ?? "") ? tenantId : null);
      this.#usage({ tenantId: ownerTenant, keyId: record?.id ?? null,
        prefix: record?.prefix ?? null, endpoint: safeEndpoint,
        scope: API_KEY_SCOPES.includes(scope) ? scope : null,
        environment: API_KEY_ENVIRONMENTS.includes(environment) ? environment : null,
        ipHash, outcome: "denied", reason });
      this.#audit(ownerTenant ?? "unknown", record?.developerId ?? "unknown",
        "key.authenticate", record?.id ?? null, reason, record?.prefix ?? null);
      fail("INVALID_KEY", 401);
    };
    if (typeof rawKey !== "string" || rawKey.length > 200
      || !/^main_(test|live)_[A-Za-z0-9_-]+$/.test(rawKey)
      || !ID_RE.test(tenantId ?? "") || !API_KEY_SCOPES.includes(scope)
      || !API_KEY_ENVIRONMENTS.includes(environment)) deny("malformed");
    const presented = Buffer.from(hashOf(rawKey));
    const keyId = this.byHash.get(presented.toString());
    const record = keyId ? this.keys.get(keyId) : null;
    if (!record) {
      // অজানা চাবির ঝড়: ভাড়াটে+IP বালতি (IP না থাকলে শুধু ভাড়াটে)।
      const bucketKey = `${tenantId}\0${ipHash ?? "no-ip"}`;
      const cutoff = this.now() - this.failedAuthWindowSec * 1000;
      const hits = (this.failedAuth.get(bucketKey) ?? []).filter((t) => t > cutoff);
      hits.push(this.now());
      this.failedAuth.set(bucketKey, hits);
      if (hits.length > this.maxFailedAuthPerWindow) {
        this.#usage({ tenantId, keyId: null, prefix: null, endpoint: safeEndpoint,
          scope, environment, ipHash, outcome: "rate_limited", reason: "failed_auth_flood" });
        this.#audit(tenantId, "unknown", "key.rate_limit", null, "failed_auth_flood");
        fail("RATE_LIMITED", 429, { retryAfterSec: this.failedAuthWindowSec });
      }
      deny("mismatch");
    }
    const stored = Buffer.from(record.keyHash);
    if (presented.length !== stored.length || !timingSafeEqual(presented, stored))
      deny("mismatch", record);
    if (record.tenantId !== tenantId) deny("cross_tenant", record);
    if (record.environment !== environment) deny("environment", record);
    const state = this.#state(record);
    if (state === "revoked") deny("revoked", record);
    if (state === "expired") deny("expired", record);
    if (state === "rotated") deny("rotation_grace_ended", record);
    // হার-সীমা স্কোপ/IP যাচাইয়ের আগেই গোনা হয়, যাতে স্কোপ-অনুমান
    // ও IP-প্রোবও সীমিত থাকে।
    const cutoff = this.now() - record.rateLimit.windowSec * 1000;
    record.hits = record.hits.filter((t) => t > cutoff);
    if (record.hits.length >= record.rateLimit.limit) {
      const retryAfterSec = Math.max(1,
        Math.ceil((record.hits[0] + record.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.#usage({ tenantId, keyId: record.id, prefix: record.prefix,
        endpoint: safeEndpoint, scope, environment, ipHash,
        outcome: "rate_limited", reason: "rate_limit" });
      this.#audit(tenantId, record.developerId, "key.rate_limit", record.id,
        "rate_limited", record.prefix);
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    record.hits.push(this.now());
    if (!ipAllowed(ip, record.ipRules)) deny("ip_not_allowed", record);
    if (!record.scopes.includes(scope)) {
      this.#usage({ tenantId, keyId: record.id, prefix: record.prefix,
        endpoint: safeEndpoint, scope, environment, ipHash,
        outcome: "denied", reason: "scope" });
      this.#audit(tenantId, record.developerId, "key.scope", record.id,
        "scope_denied", record.prefix);
      fail("SCOPE_DENIED", 403);
    }
    record.lastUsedAt = new Date(this.now()).toISOString();
    this.#usage({ tenantId, keyId: record.id, prefix: record.prefix,
      endpoint: safeEndpoint, scope, environment, ipHash, outcome: "ok", reason: null });
    return { keyId: record.id, prefix: record.prefix, tenantId: record.tenantId,
      developerId: record.developerId, environment: record.environment,
      scopes: [...record.scopes] };
  }

  // ---- খাতা / অডিট / পরিসংখ্যান ----
  usageFor(actor, { keyId = null } = {}) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && !a.staff) fail("FORBIDDEN", 403);
    if (keyId != null) this.#ownKey(a, keyId);
    const mine = new Set([...this.keys.values()]
      .filter((k) => k.tenantId === a.tenantId
        && (a.staff || k.developerId === a.actorId)).map((k) => k.id));
    const rows = this.usage.filter((u) => u.tenantId === a.tenantId
      && mine.has(u.keyId) && (keyId == null || u.keyId === keyId));
    return { usage: rows, total: rows.length, dropped: this.usageDropped };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (!a.staff) fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (!a.staff) fail("FORBIDDEN", 403);
    const keys = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId);
    const byState = { active: 0, rotating: 0, rotated: 0, expired: 0, revoked: 0 };
    for (const k of keys) byState[this.#state(k)] += 1;
    return { tenantId: a.tenantId, totalKeys: keys.length, byState,
      testKeys: keys.filter((k) => k.environment === "test").length,
      liveKeys: keys.filter((k) => k.environment === "live").length,
      liveActivationBound: typeof this.liveActivationChecker === "function",
      usageRows: this.usage.filter((u) => u.tenantId === a.tenantId).length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
