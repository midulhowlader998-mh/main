// ধাপ ৫৯১–৫৯৫ রোলব্যাক সেবা-স্তর: থিম, প্লাগইন, অ্যাপ ও SDK-এর
// স্থাপন ঠিক আগের প্রকাশিত সংস্করণে ফেরানো, একটিমাত্র নিয়ম-জায়গায়।
// বিদ্যমান developer মডিউল শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// নিয়মের ভিত্তি:
// - লক্ষ্য সবসময় চলমান সংস্করণের ঠিক আগের প্রকাশিত সংস্করণ;
//   প্রত্যাহার করা সংস্করণ এড়িয়ে যাওয়া হয়। ইচ্ছামতো আরও
//   পুরোনোতে নামা যায় না — দুর্বল সংস্করণে জোর করে নামানো বন্ধ।
// - প্রতিটি প্রকাশের বিষয়বস্তুর আঙুলের ছাপ (SHA-256 আকার) বাধ্যতামূলক;
//   একই সংস্করণে ভিন্ন ছাপ কখনো বসে না। রোলব্যাকের পর চলমান ছাপ
//   লক্ষ্যের ছাপের সঙ্গে হুবহু মিললেই সাফল্য লেখা হয়।
// - বদল একটানা: স্থাপন পোর্ট বদল নিশ্চিত করে ছাপ ফেরত না দিলে
//   চলমান সংস্করণ, ছাপ ও সংশোধন-সংখ্যা একটিও বদলায় না। পোর্ট
//   অসংযুক্ত থাকলে সৎ PORT_UNBOUND; ভুয়া "রোলব্যাক হয়েছে" নয়।
// - পূর্বরূপের ছবি ভাড়াটে, সাইট, পণ্য, দুই সংস্করণ, দুই ছাপ ও
//   স্থাপনের সংশোধন-সংখ্যার সঙ্গে হ্যাশে বাঁধা; মাঝখানে যেকোনো
//   বদল হলে পুরোনো পূর্বরূপ অকার্যকর।
// - কারণ বাধ্যতামূলক, ইতিহাস ও অডিটে থাকে। পুনরাবৃত্তি-চাবি
//   বাধ্যতামূলক: একই চাবি ও একই অনুরোধে একই ফল, পোর্ট আবার
//   ডাকা হয় না; একই চাবি ভিন্ন অনুরোধে প্রত্যাখ্যান।
// - নতুন লেখা বন্ধ বা কিল-সুইচ বন্ধ থাকলেও রোলব্যাক, পূর্বরূপ ও
//   প্রত্যাহার চলে — নিরাপত্তার পথ কখনো বন্ধ নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const ROLLBACK_KINDS = Object.freeze(["theme", "plugin", "app", "sdk"]);
export const ROLLBACK_ROLES = Object.freeze(
  ["developer", "reviewer", "super_admin", "site_owner"]);
export const RELEASE_STATES = Object.freeze(["published", "yanked"]);
export const EXECUTION_STATES = Object.freeze(["completed", "failed"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "ownerId", "owner_id", "state", "currentVersion", "previousVersion",
  "currentFingerprint", "targetFingerprint", "fingerprintAfter", "preserved",
  "rolledBack", "revision", "executionId", "isAdmin", "superAdmin",
  "auditChain", "writesEnabled", "killSwitch"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseRollbackVersion(v) {
  const m = typeof v === "string" && v.match(SEMVER_RE);
  if (!m) fail("INVALID_VERSION");
  return { major: +m[1], minor: +m[2], patch: +m[3],
    prerelease: m[4] ? m[4].split(".") : [] };
}
export function compareRollbackVersion(a, b) {
  const x = parseRollbackVersion(a), y = parseRollbackVersion(b);
  for (const k of ["major", "minor", "patch"])
    if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.prerelease.length && !y.prerelease.length) return 0;
  if (!x.prerelease.length) return 1;
  if (!y.prerelease.length) return -1;
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
    const p = x.prerelease[i], q = y.prerelease[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return +p < +q ? -1 : 1;
    if (pn) return -1;
    if (qn) return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const digest = (parts) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex");

export class RollbackService {
  // পোর্ট: deploymentPort অসংযুক্ত থাকলে রোলব্যাক সৎভাবে ব্যর্থ
  // (PORT_UNBOUND), চলমান সংস্করণ অক্ষত। killSwitch থাকলে তার
  // "publishing" পতাকা শুধু নতুন লেখা আটকায়, রোলব্যাক কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, deploymentPort = null, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch; this.deploymentPort = deploymentPort;
    this.maxAuditRows = maxAuditRows;
    this.artifacts = new Map();   // `${tenantId}\0${artifactId}` -> artifact
    this.releases = new Map();    // `${tenantId}\0${artifactId}\0${version}` -> release
    this.deployments = new Map(); // `${tenantId}\0${siteId}\0${artifactId}` -> deployment
    this.executions = new Map();  // executionId -> execution
    this.idempotency = new Map(); // `${tenantId}\0${actorId}\0${key}` -> record
    this.inFlight = new Map();    // deploymentKey -> { idemKey, promise }
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !ROLLBACK_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  // দেহে পরিচয়/অবস্থা ঢোকানো প্রত্যাখ্যান; অনুমোদিত ক্ষেত্রের বাইরে
  // যেকোনো ক্ষেত্রও প্রত্যাখ্যান — নীরবে উপেক্ষা নয়।
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("publishing") === false; }
      catch { return true; } // অবোধ্য পতাকা: নতুন লেখায় বন্ধই নিরাপদ
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed);
      this.auditDropped += removed;
    }
  }
  #artifactKey(t, id) { return `${t}\u0000${id}`; }
  #releaseKey(t, id, v) { return `${t}\u0000${id}\u0000${v}`; }
  #deploymentKey(t, site, id) { return `${t}\u0000${site}\u0000${id}`; }
  #releasesOf(tenantId, artifactId) {
    return [...this.releases.values()]
      .filter((r) => r.tenantId === tenantId && r.artifactId === artifactId)
      .sort((x, y) => compareRollbackVersion(y.version, x.version));
  }
  #findArtifact(a, artifactId) {
    if (!SLUG_RE.test(artifactId ?? "")) fail("NOT_FOUND", 404);
    const art = this.artifacts.get(this.#artifactKey(a.tenantId, artifactId));
    if (!art) fail("NOT_FOUND", 404);
    return art;
  }
  #findDeployment(a, siteId, artifactId) {
    if (!ID_RE.test(siteId ?? "") || !SLUG_RE.test(artifactId ?? ""))
      fail("NOT_FOUND", 404);
    const dep = this.deployments.get(
      this.#deploymentKey(a.tenantId, siteId, artifactId));
    // অন্য ভাড়াটের বা অন্য মালিকের স্থাপন: অস্তিত্ব-ফাঁস ছাড়া NOT_FOUND।
    if (!dep || (a.role !== "super_admin" && dep.ownerId !== a.actorId))
      fail("NOT_FOUND", 404);
    return dep;
  }
  // ঠিক আগের প্রকাশিত সংস্করণ; প্রত্যাহার করা এড়িয়ে, তালিকাসহ।
  #targetOf(dep) {
    const rows = this.#releasesOf(dep.tenantId, dep.artifactId)
      .filter((r) => compareRollbackVersion(r.version, dep.currentVersion) < 0);
    const target = rows.find((r) => r.state === "published") ?? null;
    const skippedYanked = rows
      .filter((r) => r.state === "yanked"
        && (!target
          || compareRollbackVersion(r.version, target.version) > 0))
      .map((r) => r.version);
    return { target, skippedYanked };
  }
  #previewToken(dep, target) {
    return digest([dep.tenantId, dep.siteId, dep.artifactId,
      dep.currentVersion, dep.currentFingerprint, target.version,
      target.fingerprint, String(dep.revision)]);
  }
  #publicRelease(r) {
    return { artifactId: r.artifactId, kind: r.kind, version: r.version,
      state: r.state, fingerprint: r.fingerprint, ownerId: r.ownerId,
      yankReason: r.yankReason };
  }
  #publicDeployment(d) {
    return { siteId: d.siteId, artifactId: d.artifactId, kind: d.kind,
      currentVersion: d.currentVersion,
      currentFingerprint: d.currentFingerprint,
      previousVersion: d.previousVersion, revision: d.revision,
      ownerId: d.ownerId };
  }
  #publicExecution(e) {
    return { executionId: e.executionId, siteId: e.siteId,
      artifactId: e.artifactId, state: e.state,
      fromVersion: e.fromVersion, toVersion: e.toVersion,
      skippedYanked: [...e.skippedYanked], reason: e.reason,
      actorId: e.actorId, fingerprintBefore: e.fingerprintBefore,
      targetFingerprint: e.targetFingerprint,
      fingerprintAfter: e.fingerprintAfter, preserved: e.preserved,
      errorCode: e.errorCode, idempotencyKey: e.idempotencyKey ?? null };
  }

  // ---- প্রকাশের ছবি ----
  registerRelease(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["artifactId", "kind", "version", "fingerprint"]);
    this.#writable();
    if (a.role !== "developer" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(body.artifactId ?? "")) fail("VALIDATION");
    if (!ROLLBACK_KINDS.includes(body.kind)) fail("VALIDATION");
    parseRollbackVersion(body.version);
    if (!HASH_RE.test(body.fingerprint ?? "")) fail("INVALID_FINGERPRINT");
    const artKey = this.#artifactKey(a.tenantId, body.artifactId);
    let art = this.artifacts.get(artKey) ?? null;
    if (art && art.ownerId !== a.actorId && a.role !== "super_admin")
      fail("NOT_FOUND", 404);
    if (art && art.kind !== body.kind) fail("VALIDATION");
    const key = this.#releaseKey(a.tenantId, body.artifactId, body.version);
    const prior = this.releases.get(key) ?? null;
    if (prior) {
      // একই সংস্করণ, একই ছাপ: দ্বৈত জমায় একই ফল। ভিন্ন ছাপ: কখনো নয়।
      if (prior.fingerprint === body.fingerprint)
        return { ...this.#publicRelease(prior), duplicate: true };
      fail("FINGERPRINT_CONFLICT", 409);
    }
    if (!art) {
      art = { tenantId: a.tenantId, artifactId: body.artifactId,
        kind: body.kind, ownerId: a.actorId };
      this.artifacts.set(artKey, art);
    }
    const rec = { tenantId: a.tenantId, artifactId: body.artifactId,
      kind: body.kind, version: body.version, state: "published",
      fingerprint: body.fingerprint, ownerId: art.ownerId, yankReason: null };
    this.releases.set(key, rec);
    this.#audit(a.tenantId, a.actorId, "release.register",
      `${body.artifactId}@${body.version}`, "ok");
    return { ...this.#publicRelease(rec), duplicate: false };
  }
  listReleases(actor, artifactId) {
    const a = this.#actor(actor);
    const art = this.#findArtifact(a, artifactId);
    const rows = this.#releasesOf(a.tenantId, artifactId);
    return { artifactId, kind: art.kind, total: rows.length,
      latestPublished: rows.find((r) => r.state === "published")?.version
        ?? null,
      releases: rows.map((r) => this.#publicRelease(r)) };
  }
  // প্রত্যাহার নিরাপত্তার পথ: নতুন লেখা বন্ধ থাকলেও চলে।
  yankRelease(actor, artifactId, version, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reason"]);
    const art = this.#findArtifact(a, artifactId);
    parseRollbackVersion(version);
    const rec = this.releases.get(
      this.#releaseKey(a.tenantId, artifactId, version));
    if (!rec) fail("NOT_FOUND", 404);
    const allowed = a.role === "reviewer" || a.role === "super_admin"
      || (a.role === "developer" && art.ownerId === a.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
    const reason = cleanText(body.reason, 300);
    if (!reason) fail("REASON_REQUIRED");
    if (rec.state !== "published") fail("INVALID_STATE", 409);
    // চলমান রোলব্যাকের লক্ষ্য মাঝপথে প্রত্যাহার করা যাবে না।
    for (const [depKey] of this.inFlight) {
      const dep = this.deployments.get(depKey);
      if (dep && dep.tenantId === a.tenantId
        && dep.artifactId === artifactId)
        fail("ROLLBACK_IN_PROGRESS", 409);
    }
    rec.state = "yanked"; rec.yankReason = reason;
    this.#audit(a.tenantId, a.actorId, "release.yank",
      `${artifactId}@${version}`, "ok");
    return this.#publicRelease(rec);
  }

  // ---- স্থাপনের খাতা ----
  // হোস্ট-নিশ্চিত স্থাপনের লেখা; এই লেখা নিজে কিছু স্থাপন করে না।
  // পুরোনো সংস্করণে নামা এখানে নয়, শুধু কারণসহ রোলব্যাকে।
  recordDeployment(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["siteId", "artifactId", "version"]);
    this.#writable();
    if (a.role !== "site_owner" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    if (!ID_RE.test(body.siteId ?? "")) fail("VALIDATION");
    const art = this.#findArtifact(a, body.artifactId);
    parseRollbackVersion(body.version);
    const rel = this.releases.get(
      this.#releaseKey(a.tenantId, body.artifactId, body.version));
    if (!rel) fail("NOT_FOUND", 404);
    if (rel.state !== "published") fail("INVALID_STATE", 409);
    const key = this.#deploymentKey(a.tenantId, body.siteId, body.artifactId);
    const prior = this.deployments.get(key) ?? null;
    if (prior && a.role !== "super_admin" && prior.ownerId !== a.actorId)
      fail("NOT_FOUND", 404);
    if (this.inFlight.has(key)) fail("ROLLBACK_IN_PROGRESS", 409);
    if (prior) {
      const cmp = compareRollbackVersion(body.version, prior.currentVersion);
      if (cmp === 0)
        return { ...this.#publicDeployment(prior), duplicate: true };
      if (cmp < 0) fail("DOWNGRADE_REQUIRES_ROLLBACK", 409);
      prior.previousVersion = prior.currentVersion;
      prior.currentVersion = body.version;
      prior.currentFingerprint = rel.fingerprint;
      prior.revision += 1;
      this.#audit(a.tenantId, a.actorId, "deployment.record",
        `${body.siteId}:${body.artifactId}@${body.version}`, "upgrade");
      return { ...this.#publicDeployment(prior), duplicate: false };
    }
    const dep = { tenantId: a.tenantId, siteId: body.siteId,
      artifactId: body.artifactId, kind: art.kind,
      currentVersion: body.version, currentFingerprint: rel.fingerprint,
      previousVersion: null, revision: 1, ownerId: a.actorId };
    this.deployments.set(key, dep);
    this.#audit(a.tenantId, a.actorId, "deployment.record",
      `${body.siteId}:${body.artifactId}@${body.version}`, "ok");
    return { ...this.#publicDeployment(dep), duplicate: false };
  }
  listDeployments(actor) {
    const a = this.#actor(actor);
    const rows = [...this.deployments.values()].filter((d) =>
      d.tenantId === a.tenantId
      && (a.role === "super_admin" || d.ownerId === a.actorId));
    return { total: rows.length,
      deployments: rows.map((d) => this.#publicDeployment(d)) };
  }
  getDeployment(actor, siteId, artifactId) {
    const a = this.#actor(actor);
    return this.#publicDeployment(this.#findDeployment(a, siteId, artifactId));
  }

  // ---- পূর্বরূপ ----
  // ছবি ভাড়াটে-বাঁধা; অন্য ভাড়াটে বা অন্য মালিকের কাছে NOT_FOUND।
  previewRollback(actor, siteId, artifactId) {
    const a = this.#actor(actor);
    const dep = this.#findDeployment(a, siteId, artifactId);
    const { target, skippedYanked } = this.#targetOf(dep);
    const current = this.releases.get(
      this.#releaseKey(dep.tenantId, artifactId, dep.currentVersion)) ?? null;
    const portBound = Boolean(this.deploymentPort);
    return { siteId: dep.siteId, artifactId: dep.artifactId, kind: dep.kind,
      currentVersion: dep.currentVersion,
      currentFingerprint: dep.currentFingerprint,
      currentState: current?.state ?? null,
      targetVersion: target?.version ?? null,
      targetFingerprint: target?.fingerprint ?? null,
      skippedYanked, eligible: Boolean(target),
      executable: Boolean(target) && portBound, portBound,
      writesFrozen: this.#frozen(), reasonRequired: true,
      revision: dep.revision,
      previewToken: target ? this.#previewToken(dep, target) : null };
  }
  history(actor, siteId, artifactId) {
    const a = this.#actor(actor);
    const dep = this.#findDeployment(a, siteId, artifactId);
    const rows = [...this.executions.values()]
      .filter((e) => e.tenantId === dep.tenantId && e.siteId === dep.siteId
        && e.artifactId === dep.artifactId)
      .sort((x, y) => y.seq - x.seq);
    return { siteId: dep.siteId, artifactId: dep.artifactId,
      total: rows.length,
      executions: rows.map((e) => this.#publicExecution(e)) };
  }
  getExecution(actor, executionId) {
    const a = this.#actor(actor);
    const e = typeof executionId === "string"
      ? this.executions.get(executionId) ?? null : null;
    if (!e || e.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    const dep = this.deployments.get(
      this.#deploymentKey(e.tenantId, e.siteId, e.artifactId));
    if (a.role !== "super_admin" && dep?.ownerId !== a.actorId)
      fail("NOT_FOUND", 404);
    return this.#publicExecution(e);
  }

  // ---- রোলব্যাক ----
  // নতুন লেখা বন্ধ বা কিল-সুইচ বন্ধ থাকলেও এই পথ খোলা।
  async rollback(actor, siteId, artifactId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reason", "idempotencyKey", "previewToken",
      "targetVersion"]);
    const dep = this.#findDeployment(a, siteId, artifactId);
    const reason = cleanText(body.reason, 300);
    if (!reason) fail("REASON_REQUIRED");
    const idemKey = cleanText(body.idempotencyKey, 128);
    if (!idemKey) fail("VALIDATION");
    if (body.targetVersion != null) parseRollbackVersion(body.targetVersion);
    if (body.previewToken != null
      && !HASH_RE.test(body.previewToken)) fail("STALE_PREVIEW", 409);
    const payload = digest([dep.siteId, dep.artifactId, reason,
      body.targetVersion ?? ""]);
    const idemId = `${a.tenantId}\u0000${a.actorId}\u0000${idemKey}`;
    const prior = this.idempotency.get(idemId) ?? null;
    if (prior) {
      if (prior.payload !== payload) fail("IDEMPOTENCY_CONFLICT", 409);
      const done = await prior.promise;
      return { ...done, duplicate: true };
    }
    const depKey = this.#deploymentKey(a.tenantId, dep.siteId, dep.artifactId);
    if (this.inFlight.has(depKey)) fail("ROLLBACK_IN_PROGRESS", 409);
    const promise = this.#executeRollback(a, dep, {
      reason, idemKey, previewToken: body.previewToken ?? null,
      targetVersion: body.targetVersion ?? null });
    this.inFlight.set(depKey, { idemKey, promise });
    this.idempotency.set(idemId, { payload, promise });
    try {
      const done = await promise;
      return { ...done, duplicate: false };
    } catch (e) {
      // ব্যর্থ চেষ্টা চাবি আটকে রাখে না: একই চাবিতে আবার চেষ্টা চলবে।
      this.idempotency.delete(idemId);
      throw e;
    } finally {
      if (this.inFlight.get(depKey)?.promise === promise)
        this.inFlight.delete(depKey);
    }
  }
  #recordExecution(a, dep, fields) {
    const e = { executionId: `rb-${++this.seq}`, seq: this.seq,
      tenantId: dep.tenantId, siteId: dep.siteId,
      artifactId: dep.artifactId, actorId: a.actorId, ...fields };
    this.executions.set(e.executionId, e);
    return e;
  }
  async #executeRollback(a, dep, { reason, idemKey, previewToken,
    targetVersion }) {
    const fromVersion = dep.currentVersion;
    const fingerprintBefore = dep.currentFingerprint;
    const revisionBefore = dep.revision;
    const { target, skippedYanked } = this.#targetOf(dep);
    const failExecution = (code, status) => {
      const e = this.#recordExecution(a, dep, { state: "failed",
        fromVersion, toVersion: target?.version ?? null, skippedYanked,
        reason, idempotencyKey: idemKey, fingerprintBefore,
        targetFingerprint: target?.fingerprint ?? null,
        fingerprintAfter: null, preserved: false, errorCode: code });
      this.#audit(a.tenantId, a.actorId, "rollback.execute",
        `${dep.siteId}:${dep.artifactId}`, code);
      fail(code, status, { executionId: e.executionId });
    };
    if (!target) failExecution("NO_ROLLBACK_TARGET", 409);
    if (targetVersion && targetVersion !== target.version)
      failExecution("TARGET_MISMATCH", 409);
    if (previewToken && previewToken !== this.#previewToken(dep, target))
      failExecution("STALE_PREVIEW", 409);
    if (!this.deploymentPort) failExecution("PORT_UNBOUND", 503);
    let result;
    try {
      result = await this.deploymentPort({
        tenantId: dep.tenantId, siteId: dep.siteId,
        artifactId: dep.artifactId, kind: dep.kind, fromVersion,
        toVersion: target.version, targetFingerprint: target.fingerprint,
        reason, idempotencyKey: idemKey });
    } catch { failExecution("DEPLOYMENT_FAILED", 503); }
    // পোর্টের নিশ্চয়তা ছাপসহ না এলে বদল লেখা হয় না।
    if (!result || result.switched !== true
      || result.fingerprint !== target.fingerprint)
      failExecution("DEPLOYMENT_FAILED", 503);
    // মাঝপথে খাতা বদলে গেলে সাফল্য দাবি নয়; রক্ষীরা তা আটকায়,
    // এই যাচাই শেষ প্রমাণ।
    const fresh = this.releases.get(
      this.#releaseKey(dep.tenantId, dep.artifactId, target.version));
    if (dep.revision !== revisionBefore || dep.currentVersion !== fromVersion
      || fresh?.state !== "published")
      failExecution("DEPLOYMENT_FAILED", 503);
    // একটানা বদল: সংস্করণ, ছাপ ও সংশোধন-সংখ্যা একসঙ্গে।
    dep.previousVersion = fromVersion;
    dep.currentVersion = target.version;
    dep.currentFingerprint = target.fingerprint;
    dep.revision += 1;
    const e = this.#recordExecution(a, dep, { state: "completed",
      fromVersion, toVersion: target.version, skippedYanked, reason, idempotencyKey: idemKey,
      fingerprintBefore, targetFingerprint: target.fingerprint,
      fingerprintAfter: dep.currentFingerprint,
      preserved: dep.currentFingerprint === target.fingerprint,
      errorCode: null });
    this.#audit(a.tenantId, a.actorId, "rollback.execute",
      `${dep.siteId}:${dep.artifactId}`,
      `${fromVersion}->${target.version}`);
    return { ...this.#publicExecution(e), rolledBack: true,
      deployment: this.#publicDeployment(dep) };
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
    const rels = [...this.releases.values()]
      .filter((r) => r.tenantId === a.tenantId);
    const deps = [...this.deployments.values()]
      .filter((d) => d.tenantId === a.tenantId);
    const execs = [...this.executions.values()]
      .filter((e) => e.tenantId === a.tenantId);
    return { tenantId: a.tenantId, releases: rels.length,
      publishedReleases: rels.filter((r) => r.state === "published").length,
      yankedReleases: rels.filter((r) => r.state === "yanked").length,
      deployments: deps.length,
      completedRollbacks: execs.filter((e) => e.state === "completed").length,
      failedRollbacks: execs.filter((e) => e.state === "failed").length,
      deploymentPortBound: Boolean(this.deploymentPort),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
