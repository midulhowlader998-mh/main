// ধাপ ৬৬১–৬৬৫ হোস্টিং কাঠামো সেবা-স্তর: ভাড়াটে ও ডেভেলপারের
// ডিজিটাল সাইট/অ্যাপ আমাদের সার্ভারেই চলবে — এই মডিউল তার
// ঘোষণামূলক কাঠামো-পরিকল্পনা, সম্পদ-কোটা, স্থাপন-রেকর্ড,
// ডোমেইন বাঁধন ও SSL অনুরোধের খাতা। বিদ্যমান developer মডিউল
// শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// নিয়মের ভিত্তি:
// - পরিকল্পনা শুধু ঘোষণা: কোনো কোড চালানো, শেল নির্দেশ বা
//   গোপন মান এখানে নেই। পরিবেশ-চাবির শুধু নাম, মান কখনো নয়।
// - "ready" মানে কাঠামো সম্পূর্ণ, লাইভ নয়। স্থাপন-রেকর্ড মানে
//   খাতায় লেখা, চালু নয়: live সবসময় false, চালুকরণ অপেক্ষমাণ।
// - ডোমেইন যাচাই ও SSL পোর্ট অসংযুক্ত থাকলে সৎ ৫০৩ এবং অবস্থা
//   অপেক্ষমাণই থাকে — ভুয়া verified/issued/live কখনো নয়।
//   পোর্ট যুক্ত থাকলেও তার নিশ্চয়তা হুবহু মিললেই অবস্থা বদলায়।
// - ব্যবহারের সংখ্যা শুধু নিজের রেকর্ড গুনে; চলমান CPU/ব্যান্ডউইথ
//   মাপার উৎস নেই বলে unavailable, বানানো সংখ্যা নয়।
// - নতুন লেখা বন্ধ বা কিল-সুইচ বন্ধ থাকলেও নিরাপত্তার পথ —
//   পরিকল্পনা স্থগিত, ডোমেইন খোলা, SSL প্রত্যাহার — চলে।
import { createHash, randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const HOSTING_KINDS = Object.freeze(["site", "app", "mini_app"]);
export const HOSTING_RUNTIMES = Object.freeze(
  ["static", "dynamic", "worker"]);
export const HOSTING_ROLES = Object.freeze(
  ["developer", "site_owner", "reviewer", "super_admin"]);
export const PLAN_STATES = Object.freeze(["draft", "ready", "suspended"]);
export const DOMAIN_STATES = Object.freeze(
  ["pending_verification", "verified", "unbound"]);
export const SSL_STATES = Object.freeze(
  ["none", "pending", "issued", "revoked"]);
// প্ল্যাটফর্মের ছাদ: কোনো পরিকল্পনার কোটা এর ওপরে যেতে পারে না।
export const QUOTA_CEILINGS = Object.freeze({
  cpuMillis: 4000, memoryMb: 4096, storageMb: 10240,
  bandwidthMb: 102400, requestsPerMinute: 6000, buildMinutes: 600,
  maxDomains: 10, maxDeployments: 100,
});
export const QUOTA_DEFAULTS = Object.freeze({
  cpuMillis: 500, memoryMb: 512, storageMb: 1024,
  bandwidthMb: 10240, requestsPerMinute: 600, buildMinutes: 60,
  maxDomains: 3, maxDeployments: 20,
});
export const TENANT_LIMITS = Object.freeze(
  { maxPlans: 50, totalStorageMb: 51200 });

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "ownerId", "owner_id", "state", "live", "isLive", "verified",
  "sslState", "certificateFingerprint", "revision", "usage",
  "challengeToken", "isAdmin", "superAdmin", "auditChain",
  "writesEnabled", "killSwitch", "envValues", "secrets", "password",
  "buildCommand", "command", "shell"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const HOSTNAME_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const RESERVED_SUFFIX = [".local", ".internal", ".test", ".invalid",
  ".example", ".localhost"];

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const digest = (parts) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex");
// আপেক্ষিক পথ মাত্র: পরম পথ, .., ব্যাকস্ল্যাশ ও নাল বাতিল।
const cleanPath = (v, max = 200) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t || t.length > max || t.startsWith("/") || t.includes("\\")
    || t.includes("\u0000") || /[\s<>"]/.test(t)) return null;
  if (t.split("/").some((p) => p === ".." || p === "")) return null;
  return t;
};
export function normalizeHostname(v) {
  if (typeof v !== "string") return null;
  const h = v.trim().toLowerCase().replace(/\.$/, "");
  if (!HOSTNAME_RE.test(h)) return null;
  if (h === "localhost" || RESERVED_SUFFIX.some((s) => h.endsWith(s)))
    return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return null;
  return h;
}

export class HostingStructureService {
  // পোর্ট: domainVerificationPort ও sslPort অসংযুক্ত থাকলে
  // যাচাই/সনদ সৎভাবে ব্যর্থ (৫০৩), অবস্থা অপেক্ষমাণই থাকে।
  // killSwitch-এর "hosting" পতাকা শুধু নতুন লেখা আটকায়,
  // নিরাপত্তার পথ কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, domainVerificationPort = null, sslPort = null,
    maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.domainVerificationPort = domainVerificationPort;
    this.sslPort = sslPort; this.maxAuditRows = maxAuditRows;
    this.plans = new Map();       // `${tenantId}\0${planId}` -> plan
    this.deployments = new Map(); // deploymentId -> record
    this.domains = new Map();     // hostname -> binding (বিশ্বব্যাপী একক)
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !HOSTING_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("hosting") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  // পর্যালোচক শুধু অডিট; লেখা ও নিরাপত্তার পথ মালিক-ভূমিকার।
  #writer(a) {
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
  }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, tenantId, actorId, action,
      targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed);
      this.auditDropped += removed;
    }
  }
  #planKey(t, id) { return `${t}\u0000${id}`; }
  #findPlan(a, planId) {
    if (a.role === "reviewer") fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(planId ?? "")) fail("NOT_FOUND", 404);
    const p = this.plans.get(this.#planKey(a.tenantId, planId));
    // অন্য ভাড়াটের বা অন্য মালিকের পরিকল্পনা: অস্তিত্ব-ফাঁস ছাড়া
    // NOT_FOUND। super_admin শুধু একই ভাড়াটের ভিতরে দেখতে পারেন।
    if (!p || (a.role !== "super_admin" && p.ownerId !== a.actorId))
      fail("NOT_FOUND", 404);
    return p;
  }
  #tenantPlans(tenantId) {
    return [...this.plans.values()].filter((p) => p.tenantId === tenantId);
  }
  #structure(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      fail("INVALID_STRUCTURE");
    const allowed = ["entrypoint", "publicDir", "healthPath", "routes",
      "envKeys"];
    for (const f of Object.keys(raw))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    const entrypoint = cleanPath(raw.entrypoint);
    if (!entrypoint) fail("INVALID_STRUCTURE");
    const publicDir = raw.publicDir == null ? null
      : cleanPath(raw.publicDir);
    if (raw.publicDir != null && !publicDir) fail("INVALID_STRUCTURE");
    let healthPath = null;
    if (raw.healthPath != null) {
      if (typeof raw.healthPath !== "string"
        || !/^\/[A-Za-z0-9._~/-]*$/.test(raw.healthPath)
        || raw.healthPath.includes("..")) fail("INVALID_STRUCTURE");
      healthPath = raw.healthPath;
    }
    const routes = raw.routes ?? [];
    if (!Array.isArray(routes) || routes.length > 50)
      fail("INVALID_STRUCTURE");
    const seen = new Set();
    for (const r of routes) {
      if (typeof r !== "string" || r.length > 200
        || !/^\/[A-Za-z0-9._~/*:-]*$/.test(r) || r.includes("..")
        || seen.has(r)) fail("INVALID_STRUCTURE");
      seen.add(r);
    }
    const envKeys = raw.envKeys ?? [];
    if (!Array.isArray(envKeys) || envKeys.length > 50)
      fail("INVALID_STRUCTURE");
    const seenKeys = new Set();
    for (const k of envKeys) {
      if (!ENV_KEY_RE.test(k ?? "") || seenKeys.has(k))
        fail("INVALID_STRUCTURE");
      seenKeys.add(k);
    }
    return { entrypoint, publicDir, healthPath,
      routes: [...routes], envKeys: [...envKeys] };
  }
  #quotas(raw, base = QUOTA_DEFAULTS) {
    if (raw == null) return { ...base };
    if (typeof raw !== "object" || Array.isArray(raw))
      fail("INVALID_QUOTA");
    const out = { ...base };
    for (const [k, v] of Object.entries(raw)) {
      if (!(k in QUOTA_CEILINGS)) fail("FORBIDDEN_FIELD");
      if (!Number.isInteger(v) || v < 1 || v > QUOTA_CEILINGS[k])
        fail("INVALID_QUOTA");
      out[k] = v;
    }
    return out;
  }
  // ভাড়াটের মোট সংরক্ষণ-কোটা ছাদ ছাড়ালে প্রত্যাখ্যান; নিজের
  // পুরোনো কোটা বাদ দিয়ে হিসাব হয়।
  #checkTenantQuota(tenantId, excludePlanId, quotas) {
    const others = this.#tenantPlans(tenantId)
      .filter((p) => p.planId !== excludePlanId);
    const total = others.reduce((s, p) => s + p.quotas.storageMb, 0)
      + quotas.storageMb;
    if (total > TENANT_LIMITS.totalStorageMb) fail("QUOTA_EXCEEDED", 409);
  }
  #publicPlan(p) {
    return { planId: p.planId, kind: p.kind, runtime: p.runtime,
      name: p.name, state: p.state, live: false,
      activation: "pending", revision: p.revision, ownerId: p.ownerId,
      structure: { ...p.structure, routes: [...p.structure.routes],
        envKeys: [...p.structure.envKeys] },
      quotas: { ...p.quotas }, suspendReason: p.suspendReason };
  }
  #publicDeployment(d) {
    return { deploymentId: d.deploymentId, planId: d.planId,
      version: d.version, fingerprint: d.fingerprint,
      sizeBytes: d.sizeBytes, planRevision: d.planRevision,
      state: d.state, live: false, activation: "pending",
      previousDeploymentId: d.previousDeploymentId,
      rollbackLink: { ...d.rollbackLink } };
  }
  #publicDomain(b, { withChallenge = false } = {}) {
    const out = { hostname: b.hostname, planId: b.planId, state: b.state,
      live: false, sslState: b.sslState,
      certificateFingerprint: b.certificateFingerprint,
      verificationAttempts: b.verificationAttempts,
      sslAttempts: b.sslAttempts, lastErrorCode: b.lastErrorCode,
      txtName: `_hosting-challenge.${b.hostname}` };
    // চ্যালেঞ্জ-মান শুধু মালিকের বাঁধন/পড়ার উত্তরে; অন্য কারো নয়।
    if (withChallenge) out.txtValue = `hosting-verify=${b.challengeToken}`;
    return out;
  }

  // ---- কাঠামো-পরিকল্পনা ----
  createPlan(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["planId", "kind", "runtime", "name", "structure",
      "quotas"]);
    this.#writable();
    if (a.role !== "developer" && a.role !== "site_owner"
      && a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(body.planId ?? "")) fail("VALIDATION");
    if (!HOSTING_KINDS.includes(body.kind)) fail("VALIDATION");
    if (!HOSTING_RUNTIMES.includes(body.runtime)) fail("VALIDATION");
    const name = cleanText(body.name, 120);
    if (!name) fail("VALIDATION");
    const structure = this.#structure(body.structure);
    const quotas = this.#quotas(body.quotas);
    const key = this.#planKey(a.tenantId, body.planId);
    const prior = this.plans.get(key) ?? null;
    if (prior) {
      if (a.role !== "super_admin" && prior.ownerId !== a.actorId)
        fail("NOT_FOUND", 404);
      // হুবহু একই ঘোষণা আবার এলে একই ফল; ভিন্ন হলে সংঘর্ষ।
      const same = prior.kind === body.kind
        && prior.runtime === body.runtime && prior.name === name
        && JSON.stringify(prior.structure) === JSON.stringify(structure)
        && JSON.stringify(prior.quotas) === JSON.stringify(quotas);
      if (same) return { ...this.#publicPlan(prior), duplicate: true };
      fail("INVALID_STATE", 409);
    }
    if (this.#tenantPlans(a.tenantId).length >= TENANT_LIMITS.maxPlans)
      fail("QUOTA_EXCEEDED", 409);
    this.#checkTenantQuota(a.tenantId, body.planId, quotas);
    const p = { tenantId: a.tenantId, planId: body.planId,
      kind: body.kind, runtime: body.runtime, name, structure, quotas,
      state: "draft", revision: 1, ownerId: a.actorId,
      suspendReason: null, suspendedFrom: null };
    this.plans.set(key, p);
    this.#audit(a.tenantId, a.actorId, "plan.create", p.planId, "ok");
    return { ...this.#publicPlan(p), duplicate: false };
  }
  listPlans(actor) {
    const a = this.#actor(actor);
    const rows = this.#tenantPlans(a.tenantId)
      .filter((p) => a.role === "super_admin" || p.ownerId === a.actorId);
    return { total: rows.length,
      plans: rows.map((p) => this.#publicPlan(p)) };
  }
  getPlan(actor, planId) {
    const a = this.#actor(actor);
    return this.#publicPlan(this.#findPlan(a, planId));
  }
  updateStructure(actor, planId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["structure", "quotas", "name"]);
    this.#writable();
    const p = this.#findPlan(a, planId);
    if (p.state === "suspended") fail("INVALID_STATE", 409);
    // সব যাচাই আগে, বদল পরে: আংশিক হালনাগাদ থাকে না।
    const structure = body.structure !== undefined
      ? this.#structure(body.structure) : null;
    let quotas = null;
    if (body.quotas !== undefined) {
      quotas = this.#quotas(body.quotas, p.quotas);
      this.#checkTenantQuota(a.tenantId, p.planId, quotas);
    }
    let name = null;
    if (body.name !== undefined) {
      name = cleanText(body.name, 120);
      if (!name) fail("VALIDATION");
    }
    if (structure) p.structure = structure;
    if (quotas) p.quotas = quotas;
    if (name) p.name = name;
    p.revision += 1;
    if (p.state === "ready") p.state = "draft"; // আবার যাচাই লাগবে
    this.#audit(a.tenantId, a.actorId, "plan.update", p.planId,
      `revision-${p.revision}`);
    return this.#publicPlan(p);
  }
  // ready মানে ঘোষণা সম্পূর্ণ; লাইভ বা চালু হওয়ার দাবি নয়।
  markReady(actor, planId) {
    const a = this.#actor(actor);
    this.#writable();
    const p = this.#findPlan(a, planId);
    if (p.state === "suspended") fail("INVALID_STATE", 409);
    p.state = "ready";
    this.#audit(a.tenantId, a.actorId, "plan.ready", p.planId, "ok");
    return { ...this.#publicPlan(p),
      deploymentPortBound: false,
      note: "structure-complete-not-live" };
  }
  // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও স্থগিত করা যায়।
  suspendPlan(actor, planId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reason"]);
    const p = this.#findPlan(a, planId);
    const reason = cleanText(body.reason, 300);
    if (!reason) fail("REASON_REQUIRED");
    if (p.state === "suspended") fail("INVALID_STATE", 409);
    p.suspendedFrom = p.state;
    p.state = "suspended"; p.suspendReason = reason;
    this.#audit(a.tenantId, a.actorId, "plan.suspend", p.planId, "ok");
    return this.#publicPlan(p);
  }
  unsuspendPlan(actor, planId) {
    const a = this.#actor(actor);
    this.#writable();
    const p = this.#findPlan(a, planId);
    if (p.state !== "suspended") fail("INVALID_STATE", 409);
    p.state = p.suspendedFrom ?? "draft";
    p.suspendedFrom = null; p.suspendReason = null;
    this.#audit(a.tenantId, a.actorId, "plan.unsuspend", p.planId, "ok");
    return this.#publicPlan(p);
  }

  // ---- স্থাপন-রেকর্ড ----
  // খাতায় লেখা মাত্র; কিছু চালু হয় না। আগের রেকর্ড থাকলে
  // রোলব্যাক মডিউলের দিকে ঘোষণামূলক লিংক থাকে, এখানে রোলব্যাক
  // চালানো হয় না।
  recordDeployment(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["planId", "version", "fingerprint", "sizeBytes",
      "idempotencyKey"]);
    this.#writable();
    const p = this.#findPlan(a, body.planId);
    if (p.state === "suspended") fail("INVALID_STATE", 409);
    if (typeof body.version !== "string"
      || !SEMVER_RE.test(body.version)) fail("INVALID_VERSION");
    if (!HASH_RE.test(body.fingerprint ?? ""))
      fail("INVALID_FINGERPRINT");
    if (!Number.isInteger(body.sizeBytes) || body.sizeBytes < 1)
      fail("VALIDATION");
    if (body.sizeBytes > p.quotas.storageMb * 1024 * 1024)
      fail("QUOTA_EXCEEDED", 409);
    const idemKey = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idemKey) fail("VALIDATION");
    const payload = digest([p.planId, body.version, body.fingerprint,
      String(body.sizeBytes)]);
    if (idemKey) {
      const prior = this.idempotency.get(
        `${a.tenantId}\u0000${a.actorId}\u0000${idemKey}`) ?? null;
      if (prior) {
        if (prior.payload !== payload)
          fail("IDEMPOTENCY_CONFLICT", 409);
        return { ...this.#publicDeployment(prior.record),
          duplicate: true };
      }
    }
    const mine = [...this.deployments.values()]
      .filter((d) => d.tenantId === a.tenantId && d.planId === p.planId)
      .sort((x, y) => y.seq - x.seq);
    const sameVersion = mine.find((d) => d.version === body.version);
    if (sameVersion) {
      if (sameVersion.fingerprint === body.fingerprint)
        return { ...this.#publicDeployment(sameVersion),
          duplicate: true };
      fail("FINGERPRINT_CONFLICT", 409);
    }
    if (mine.length >= p.quotas.maxDeployments)
      fail("QUOTA_EXCEEDED", 409);
    const previous = mine[0] ?? null;
    const rec = { deploymentId: `hd-${++this.seq}`, seq: this.seq,
      tenantId: a.tenantId, planId: p.planId, ownerId: p.ownerId,
      version: body.version, fingerprint: body.fingerprint,
      sizeBytes: body.sizeBytes, planRevision: p.revision,
      state: "recorded",
      previousDeploymentId: previous?.deploymentId ?? null,
      rollbackLink: { module: "developer/rollback", siteId: p.planId,
        artifactId: p.planId, currentVersion: body.version,
        previousVersion: previous?.version ?? null,
        eligible: Boolean(previous) } };
    this.deployments.set(rec.deploymentId, rec);
    if (idemKey) this.idempotency.set(
      `${a.tenantId}\u0000${a.actorId}\u0000${idemKey}`,
      { payload, record: rec });
    this.#audit(a.tenantId, a.actorId, "deployment.record",
      `${p.planId}@${body.version}`, "recorded-not-live");
    return { ...this.#publicDeployment(rec), duplicate: false };
  }
  listDeployments(actor, planId) {
    const a = this.#actor(actor);
    const p = this.#findPlan(a, planId);
    const rows = [...this.deployments.values()]
      .filter((d) => d.tenantId === a.tenantId && d.planId === p.planId)
      .sort((x, y) => y.seq - x.seq);
    return { planId: p.planId, total: rows.length,
      deployments: rows.map((d) => this.#publicDeployment(d)) };
  }

  // ---- ব্যবহার: শুধু আসল গণনা ----
  // রেকর্ড গুনে যা পাওয়া যায় তাই; চলমান সম্পদ-ব্যবহারের উৎস
  // যুক্ত নয় বলে unavailable, বানানো সংখ্যা কখনো নয়।
  usage(actor, planId) {
    const a = this.#actor(actor);
    const p = this.#findPlan(a, planId);
    const deps = [...this.deployments.values()]
      .filter((d) => d.tenantId === a.tenantId && d.planId === p.planId);
    const domains = [...this.domains.values()]
      .filter((b) => b.tenantId === a.tenantId && b.planId === p.planId
        && b.state !== "unbound");
    return { planId: p.planId, state: p.state, live: false,
      counts: { deployments: deps.length,
        declaredSizeBytes: deps.reduce((s, d) => s + d.sizeBytes, 0),
        domains: domains.length,
        verifiedDomains: domains
          .filter((b) => b.state === "verified").length,
        pendingDomains: domains
          .filter((b) => b.state === "pending_verification").length,
        sslIssued: domains.filter((b) => b.sslState === "issued").length,
        sslPending: domains.filter((b) => b.sslState === "pending").length },
      quotas: { ...p.quotas },
      runtimeUsage: { cpu: null, memory: null, bandwidth: null,
        source: "unavailable" } };
  }

  // ---- ডোমেইন বাঁধন ----
  bindDomain(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["planId", "hostname"]);
    this.#writable();
    const p = this.#findPlan(a, body.planId);
    if (p.state === "suspended") fail("INVALID_STATE", 409);
    const hostname = normalizeHostname(body.hostname);
    if (!hostname) fail("INVALID_DOMAIN");
    const prior = this.domains.get(hostname) ?? null;
    if (prior && prior.state !== "unbound") {
      if (prior.tenantId === a.tenantId && prior.planId === p.planId
        && (a.role === "super_admin" || prior.ownerId === a.actorId))
        return { ...this.#publicDomain(prior, { withChallenge: true }),
          duplicate: true };
      // কার বাঁধা তা বলা হয় না, শুধু বাঁধা আছে।
      fail("DOMAIN_TAKEN", 409);
    }
    const bound = [...this.domains.values()]
      .filter((b) => b.tenantId === a.tenantId && b.planId === p.planId
        && b.state !== "unbound");
    if (bound.length >= p.quotas.maxDomains)
      fail("QUOTA_EXCEEDED", 409);
    const rec = { hostname, tenantId: a.tenantId, planId: p.planId,
      ownerId: p.ownerId, state: "pending_verification",
      challengeToken: randomBytes(16).toString("hex"),
      sslState: "none", certificateFingerprint: null,
      verificationAttempts: 0, sslAttempts: 0, lastErrorCode: null };
    this.domains.set(hostname, rec);
    this.#audit(a.tenantId, a.actorId, "domain.bind", hostname,
      "pending_verification");
    return { ...this.#publicDomain(rec, { withChallenge: true }),
      duplicate: false,
      verificationPortBound: Boolean(this.domainVerificationPort) };
  }
  #findDomain(a, hostnameRaw) {
    const hostname = normalizeHostname(hostnameRaw);
    if (!hostname) fail("NOT_FOUND", 404);
    const b = this.domains.get(hostname) ?? null;
    if (!b || b.tenantId !== a.tenantId
      || (a.role !== "super_admin" && b.ownerId !== a.actorId))
      fail("NOT_FOUND", 404);
    return b;
  }
  listDomains(actor, planId) {
    const a = this.#actor(actor);
    const p = this.#findPlan(a, planId);
    const rows = [...this.domains.values()]
      .filter((b) => b.tenantId === a.tenantId && b.planId === p.planId);
    return { planId: p.planId, total: rows.length,
      verificationPortBound: Boolean(this.domainVerificationPort),
      sslPortBound: Boolean(this.sslPort),
      domains: rows.map((b) =>
        this.#publicDomain(b, { withChallenge: true })) };
  }
  // যাচাই পোর্ট অসংযুক্ত থাকলে সৎ ৫০৩, অবস্থা অপেক্ষমাণই।
  // পোর্ট যুক্ত থাকলে তার ফেরত দেওয়া TXT মান হুবহু মিললেই
  // verified; নইলে অপেক্ষমাণই থাকে।
  async verifyDomain(actor, hostnameRaw) {
    const a = this.#actor(actor);
    this.#writer(a);
    this.#writable();
    const b = this.#findDomain(a, hostnameRaw);
    if (b.state === "verified")
      return { ...this.#publicDomain(b), duplicate: true };
    if (b.state !== "pending_verification")
      fail("INVALID_STATE", 409);
    b.verificationAttempts += 1;
    if (!this.domainVerificationPort) {
      b.lastErrorCode = "DOMAIN_PORT_UNBOUND";
      this.#audit(a.tenantId, a.actorId, "domain.verify", b.hostname,
        "DOMAIN_PORT_UNBOUND");
      fail("DOMAIN_PORT_UNBOUND", 503,
        { hostname: b.hostname, state: b.state });
    }
    let result;
    try {
      result = await this.domainVerificationPort({
        hostname: b.hostname,
        txtName: `_hosting-challenge.${b.hostname}` });
    } catch { result = null; }
    const expected = `hosting-verify=${b.challengeToken}`;
    if (!result || result.verified !== true
      || result.txtValue !== expected) {
      b.lastErrorCode = "VERIFICATION_FAILED";
      this.#audit(a.tenantId, a.actorId, "domain.verify", b.hostname,
        "VERIFICATION_FAILED");
      fail("VERIFICATION_FAILED", 409,
        { hostname: b.hostname, state: b.state });
    }
    b.state = "verified"; b.lastErrorCode = null;
    this.#audit(a.tenantId, a.actorId, "domain.verify", b.hostname,
      "verified");
    return { ...this.#publicDomain(b), duplicate: false };
  }
  // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও বাঁধন খোলা যায়।
  unbindDomain(actor, hostnameRaw, body = {}) {
    const a = this.#actor(actor);
    this.#writer(a);
    this.#body(body, ["reason"]);
    const b = this.#findDomain(a, hostnameRaw);
    const reason = cleanText(body.reason, 300);
    if (!reason) fail("REASON_REQUIRED");
    if (b.state === "unbound") fail("INVALID_STATE", 409);
    b.state = "unbound";
    if (b.sslState === "pending" || b.sslState === "issued")
      b.sslState = "revoked";
    b.certificateFingerprint = null;
    this.#audit(a.tenantId, a.actorId, "domain.unbind", b.hostname, "ok");
    return this.#publicDomain(b);
  }

  // ---- SSL ----
  requestSsl(actor, hostnameRaw) {
    const a = this.#actor(actor);
    this.#writer(a);
    this.#writable();
    const b = this.#findDomain(a, hostnameRaw);
    if (b.state !== "verified") fail("DOMAIN_NOT_VERIFIED", 409);
    if (b.sslState === "issued")
      return { ...this.#publicDomain(b), duplicate: true };
    if (b.sslState === "pending")
      return { ...this.#publicDomain(b), duplicate: true,
        sslPortBound: Boolean(this.sslPort) };
    b.sslState = "pending"; b.lastErrorCode = null;
    this.#audit(a.tenantId, a.actorId, "ssl.request", b.hostname,
      "pending");
    return { ...this.#publicDomain(b), duplicate: false,
      sslPortBound: Boolean(this.sslPort) };
  }
  // SSL পোর্ট অসংযুক্ত থাকলে সৎ ৫০৩, অনুরোধ অপেক্ষমাণই;
  // ভুয়া issued কখনো নয়।
  async issueSsl(actor, hostnameRaw) {
    const a = this.#actor(actor);
    this.#writer(a);
    this.#writable();
    const b = this.#findDomain(a, hostnameRaw);
    if (b.state !== "verified") fail("DOMAIN_NOT_VERIFIED", 409);
    if (b.sslState === "issued")
      return { ...this.#publicDomain(b), duplicate: true };
    if (b.sslState !== "pending") fail("INVALID_STATE", 409);
    b.sslAttempts += 1;
    if (!this.sslPort) {
      b.lastErrorCode = "SSL_PORT_UNBOUND";
      this.#audit(a.tenantId, a.actorId, "ssl.issue", b.hostname,
        "SSL_PORT_UNBOUND");
      fail("SSL_PORT_UNBOUND", 503,
        { hostname: b.hostname, sslState: b.sslState });
    }
    let result;
    try {
      result = await this.sslPort({ hostname: b.hostname });
    } catch { result = null; }
    if (!result || result.issued !== true
      || !HASH_RE.test(result.certificateFingerprint ?? "")) {
      b.lastErrorCode = "SSL_FAILED";
      this.#audit(a.tenantId, a.actorId, "ssl.issue", b.hostname,
        "SSL_FAILED");
      fail("SSL_FAILED", 503,
        { hostname: b.hostname, sslState: b.sslState });
    }
    b.sslState = "issued";
    b.certificateFingerprint = result.certificateFingerprint;
    b.lastErrorCode = null;
    this.#audit(a.tenantId, a.actorId, "ssl.issue", b.hostname, "issued");
    return { ...this.#publicDomain(b), duplicate: false };
  }
  // নিরাপত্তার পথ: লেখা বন্ধ থাকলেও SSL প্রত্যাহার করা যায়।
  revokeSsl(actor, hostnameRaw, body = {}) {
    const a = this.#actor(actor);
    this.#writer(a);
    this.#body(body, ["reason"]);
    const b = this.#findDomain(a, hostnameRaw);
    const reason = cleanText(body.reason, 300);
    if (!reason) fail("REASON_REQUIRED");
    if (b.sslState !== "pending" && b.sslState !== "issued")
      fail("INVALID_STATE", 409);
    b.sslState = "revoked"; b.certificateFingerprint = null;
    this.#audit(a.tenantId, a.actorId, "ssl.revoke", b.hostname, "ok");
    return this.#publicDomain(b);
  }

  // ---- অডিট ও পরিসংখ্যান ----
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" && a.role !== "reviewer")
      fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length,
      dropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const plans = this.#tenantPlans(a.tenantId);
    const deps = [...this.deployments.values()]
      .filter((d) => d.tenantId === a.tenantId);
    const domains = [...this.domains.values()]
      .filter((b) => b.tenantId === a.tenantId);
    return { tenantId: a.tenantId, plans: plans.length,
      readyPlans: plans.filter((p) => p.state === "ready").length,
      suspendedPlans: plans
        .filter((p) => p.state === "suspended").length,
      livePlans: 0, deployments: deps.length,
      domains: domains.filter((b) => b.state !== "unbound").length,
      verifiedDomains: domains
        .filter((b) => b.state === "verified").length,
      pendingDomains: domains
        .filter((b) => b.state === "pending_verification").length,
      sslIssued: domains.filter((b) => b.sslState === "issued").length,
      sslPending: domains.filter((b) => b.sslState === "pending").length,
      domainVerificationPortBound: Boolean(this.domainVerificationPort),
      sslPortBound: Boolean(this.sslPort),
      deploymentPortBound: false,
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
