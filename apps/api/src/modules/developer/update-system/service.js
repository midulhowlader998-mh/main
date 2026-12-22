// ধাপ ৬৯১–৬৯৫ আপডেট ব্যবস্থা সেবা-স্তর: মিনি-অ্যাপ, থিম,
// প্লাগইন ও মূল ব্যবস্থার আপডেট যাচাই, ধাপে ধাপে প্রকাশের
// ঘোষণা, বাধ্যতামূলক নিরাপত্তা পতাকা ও ফেরার লিংক।
// বিদ্যমান developer মডিউল (সংস্করণ ও রোলব্যাকসহ) শুধু পড়া
// হয়েছে, ছোঁয়া হয়নি।
//
// নিয়মের ভিত্তি:
// - প্রকাশ ঘোষণামূলক মাত্র: এই মডিউল কোনো যন্ত্রে প্যাকেজ
//   পৌঁছায় বা বসায় না। সব উত্তরে live: false এবং প্রয়োগের
//   সংখ্যা অজানা (null); "সম্পূর্ণ" মানে ঘোষিত ধাপ শেষ,
//   সবার যন্ত্রে বসেছে এমন দাবি নয়। ব্যর্থ আপডেট সফল
//   দেখানো হয় না।
// - ফেরার সংস্করণ বাধ্যতামূলক ও নতুনের চেয়ে ছোট; ফেরার পথ
//   ছাড়া রিলিজ হয় না। একই সংস্করণ সংখ্যা কখনো আবার নয়।
// - ধাপ ২–৫টি শতাংশ, বাড়তে থাকা, শেষটি ১০০।
// - বাধ্যতামূলক নিরাপত্তা আপডেটে কারণের কোড, স্থিতিশীল
//   চ্যানেল ও পর্যালোচকের আলাদা নিশ্চয়তা লাগে।
// - স্থানীয় খাতায় পণ্য না থাকলে নিবন্ধন পোর্টের উত্তর
//   লাগে; পোর্ট অসংযুক্ত/ব্যর্থ/অবোধ্য হলে উত্তর অজানা —
//   "আপডেট নেই" বা "বাধ্যতামূলক নয়" দাবি নয়।
// - নতুন লেখা বন্ধ থাকলেও বিরতি, থামানো, রোলব্যাক ও যাচাই
//   চলে — নিরাপত্তার পথ বন্ধ নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const UPDATE_KINDS = Object.freeze(
  ["mini_app", "theme", "plugin", "core"]);
export const UPDATE_CHANNELS = Object.freeze(["stable", "beta"]);
export const UPDATE_ROLES = Object.freeze(
  ["developer", "reviewer", "site_owner", "super_admin"]);
export const RELEASE_STATES = Object.freeze([
  "draft", "approved", "rolling_out", "paused", "completed",
  "halted", "rolled_back",
]);
export const SECURITY_REASON_CODES = Object.freeze([
  "critical_vulnerability", "active_exploit", "data_loss_risk",
  "auth_bypass",
]);
export const HALT_REASON_CODES = Object.freeze([
  "defect_found", "security_issue", "compatibility_issue",
  "operator_decision",
]);
export const TENANT_LIMITS = Object.freeze({
  maxReleases: 100, minStages: 2, maxStages: 5,
});

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId",
  "actor_id", "role", "ownerId", "owner_id", "createdBy",
  "approvedBy", "state", "status", "currentPercent",
  "stageIndex", "percent", "delivered", "applied",
  "appliedCount", "installedCount", "live", "isAdmin",
  "superAdmin", "auditChain", "writesEnabled", "killSwitch",
  "registryBound", "updateAvailable", "eligible",
  "actionRequired", "signature", "signed"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SECRET_SHAPE =
  /(-----BEGIN|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/;
const PUBLIC_STATES = ["rolling_out", "paused", "completed",
  "halted", "rolled_back"];

export function parseUpdateVersion(v) {
  const m = typeof v === "string" && v.match(SEMVER_RE);
  if (!m) fail("INVALID_VERSION");
  return { major: +m[1], minor: +m[2], patch: +m[3] };
}
export function compareUpdateVersion(a, b) {
  const x = parseUpdateVersion(a), y = parseUpdateVersion(b);
  for (const k of ["major", "minor", "patch"])
    if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  return 0;
}
const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t)
    && !SECRET_SHAPE.test(t) ? t : null;
};
const digest = (parts) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex");

export class UpdateSystemService {
  // registryPort অসংযুক্ত থাকলে অজানা পণ্যের আপডেট-উত্তর
  // অজানা থাকে। killSwitch-এর "update_system" পতাকা শুধু
  // নতুন লেখা আটকায়, নিরাপত্তার পথ কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, registryPort = null,
    maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.registryPort = registryPort;
    this.maxAuditRows = maxAuditRows;
    this.releases = new Map(); // `${tenantId}\0${releaseId}` -> rec
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !UPDATE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try {
        return this.killSwitch.isEnabled("update_system") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  registryPortBound() {
    return Boolean(this.registryPort
      && (typeof this.registryPort === "function"
        || typeof this.registryPort.lookup === "function"));
  }
  // অডিটে শুধু পরিচয়, কাজ ও ফল: পরিবর্তন-তালিকা বা
  // প্যাকেজের ছাপ কখনো নয়।
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, tenantId, actorId, action,
      targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed);
      this.auditDropped += removed;
    }
  }
  #key(t, id) { return `${t}\u0000${id}`; }
  #privileged(a, rec) {
    return rec.ownerId === a.actorId || a.role === "reviewer"
      || a.role === "super_admin";
  }
  // অন্য ভাড়াটের বা অদৃশ্য খসড়া: অস্তিত্ব-ফাঁস ছাড়া NOT_FOUND।
  #find(a, releaseId) {
    if (!SLUG_RE.test(releaseId ?? "")) fail("NOT_FOUND", 404);
    const rec = this.releases.get(this.#key(a.tenantId, releaseId));
    if (!rec) fail("NOT_FOUND", 404);
    if (!this.#privileged(a, rec)
      && !PUBLIC_STATES.includes(rec.state)) fail("NOT_FOUND", 404);
    return rec;
  }
  #rollbackLink(rec) {
    return { artifactId: rec.artifactId, kind: rec.kind,
      fromVersion: rec.version, toVersion: rec.rollbackVersion,
      path: `/api/developer/update-system/releases/${rec.releaseId}/rollback`,
      declarative: true, live: false };
  }
  #public(rec) {
    return { releaseId: rec.releaseId, kind: rec.kind,
      artifactId: rec.artifactId, version: rec.version,
      rollbackVersion: rec.rollbackVersion,
      rollback: this.#rollbackLink(rec),
      channel: rec.channel, state: rec.state,
      breaking: rec.breaking,
      mandatorySecurity: rec.mandatorySecurity,
      securityReasonCode: rec.securityReasonCode,
      changelogBn: rec.changelogBn, changelogEn: rec.changelogEn,
      contentHash: rec.contentHash,
      stages: [...rec.stages], stageIndex: rec.stageIndex,
      currentPercent: rec.currentPercent,
      haltReasonCode: rec.haltReasonCode,
      ownerId: rec.ownerId, createdBy: rec.createdBy,
      approvedBy: rec.approvedBy,
      delivery: { state: "declarative_only", live: false,
        appliedCount: null } };
  }
  #validateFields(body, base = {}) {
    const version = base.version ?? body.version;
    parseUpdateVersion(version);
    const rollbackVersion =
      body.rollbackVersion ?? base.rollbackVersion;
    if (typeof rollbackVersion !== "string"
      || !SEMVER_RE.test(rollbackVersion)
      || compareUpdateVersion(rollbackVersion, version) >= 0)
      fail("ROLLBACK_VERSION_REQUIRED");
    const changelogBn =
      cleanText(body.changelogBn ?? base.changelogBn, 4000);
    const changelogEn =
      cleanText(body.changelogEn ?? base.changelogEn, 4000);
    if (!changelogBn || !changelogEn) fail("CHANGELOG_REQUIRED");
    const breaking = body.breaking ?? base.breaking ?? false;
    if (typeof breaking !== "boolean") fail("VALIDATION");
    const v = parseUpdateVersion(version);
    const p = parseUpdateVersion(rollbackVersion);
    if (breaking && v.major <= p.major)
      fail("BREAKING_REQUIRES_MAJOR", 409);
    if (!breaking && v.major > p.major)
      fail("MAJOR_REQUIRES_BREAKING", 409);
    const mandatorySecurity =
      body.mandatorySecurity ?? base.mandatorySecurity ?? false;
    if (typeof mandatorySecurity !== "boolean") fail("VALIDATION");
    const channel = body.channel ?? base.channel ?? "stable";
    if (!UPDATE_CHANNELS.includes(channel)) fail("VALIDATION");
    let securityReasonCode =
      body.securityReasonCode ?? base.securityReasonCode ?? null;
    if (mandatorySecurity) {
      if (!SECURITY_REASON_CODES.includes(securityReasonCode))
        fail("MANDATORY_REASON_REQUIRED");
      if (channel !== "stable") fail("MANDATORY_REQUIRES_STABLE");
    } else securityReasonCode = null;
    const contentHash = body.contentHash ?? base.contentHash;
    if (!HASH_RE.test(contentHash ?? "")) fail("VALIDATION");
    const stages = body.stages ?? base.stages;
    if (!Array.isArray(stages)
      || stages.length < TENANT_LIMITS.minStages
      || stages.length > TENANT_LIMITS.maxStages
      || stages.some((s) => !Number.isInteger(s) || s < 1 || s > 100)
      || stages[stages.length - 1] !== 100
      || stages.some((s, i) => i > 0 && s <= stages[i - 1]))
      fail("INVALID_STAGES");
    return { version, rollbackVersion, changelogBn, changelogEn,
      breaking, mandatorySecurity, securityReasonCode, channel,
      contentHash, stages: [...stages] };
  }

  // ---- রিলিজ ----
  createRelease(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["releaseId", "kind", "artifactId", "version",
      "rollbackVersion", "changelogBn", "changelogEn", "breaking",
      "mandatorySecurity", "securityReasonCode", "channel",
      "contentHash", "stages", "idempotencyKey"]);
    this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(body.releaseId ?? "")
      || !SLUG_RE.test(body.artifactId ?? "")
      || !UPDATE_KINDS.includes(body.kind)) fail("VALIDATION");
    const fields = this.#validateFields(body);
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const fingerprint = digest([body.releaseId, body.kind,
      body.artifactId, fields.version, fields.rollbackVersion,
      fields.changelogBn, fields.changelogEn,
      String(fields.breaking), String(fields.mandatorySecurity),
      fields.securityReasonCode ?? "", fields.channel,
      fields.contentHash, fields.stages.join(",")]);
    if (idem) {
      const prior = this.idempotency.get(
        this.#key(a.tenantId, `${a.actorId}\u0000${idem}`));
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail("IDEMPOTENCY_CONFLICT", 409);
        const rec = this.releases.get(
          this.#key(a.tenantId, prior.releaseId));
        return { ...this.#public(rec), duplicate: true };
      }
    }
    if (this.releases.has(this.#key(a.tenantId, body.releaseId)))
      fail("RELEASE_EXISTS", 409);
    const mine = [...this.releases.values()]
      .filter((r) => r.tenantId === a.tenantId);
    if (mine.length >= TENANT_LIMITS.maxReleases)
      fail("LIMIT_REACHED", 409);
    if (mine.some((r) => r.kind === body.kind
      && r.artifactId === body.artifactId
      && r.version === fields.version))
      fail("VERSION_EXISTS", 409);
    const rec = { tenantId: a.tenantId, releaseId: body.releaseId,
      kind: body.kind, artifactId: body.artifactId, ...fields,
      state: "draft", stageIndex: null, currentPercent: 0,
      haltReasonCode: null, ownerId: a.actorId,
      createdBy: a.actorId, approvedBy: null };
    this.releases.set(this.#key(a.tenantId, rec.releaseId), rec);
    if (idem) this.idempotency.set(
      this.#key(a.tenantId, `${a.actorId}\u0000${idem}`),
      { fingerprint, releaseId: rec.releaseId });
    this.#audit(a.tenantId, a.actorId, "release.create",
      rec.releaseId, "draft");
    return { ...this.#public(rec), duplicate: false };
  }
  listReleases(actor) {
    const a = this.#actor(actor);
    const rows = [...this.releases.values()].filter((r) =>
      r.tenantId === a.tenantId
      && (this.#privileged(a, r)
        || PUBLIC_STATES.includes(r.state)));
    return { releases: rows.map((r) => this.#public(r)),
      total: rows.length };
  }
  getRelease(actor, releaseId) {
    const a = this.#actor(actor);
    return this.#public(this.#find(a, releaseId));
  }
  // খসড়া বদল: অনুমোদনের পর বদলালে অনুমোদন বাতিল।
  updateRelease(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["rollbackVersion", "changelogBn",
      "changelogEn", "breaking", "mandatorySecurity",
      "securityReasonCode", "channel", "contentHash", "stages"]);
    this.#writable();
    const rec = this.#find(a, releaseId);
    if (a.role !== "developer" || rec.ownerId !== a.actorId)
      fail("FORBIDDEN", 403);
    if (rec.state !== "draft" && rec.state !== "approved")
      fail("INVALID_STATE", 409);
    const fields = this.#validateFields(body, rec);
    const wasApproved = rec.state === "approved";
    Object.assign(rec, fields);
    if (wasApproved) { rec.state = "draft"; rec.approvedBy = null; }
    this.#audit(a.tenantId, a.actorId, "release.update",
      releaseId, wasApproved ? "re_review" : "ok");
    return { ...this.#public(rec), reReviewRequired: wasApproved };
  }
  approveRelease(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["mandatoryConfirmed"]);
    this.#writable();
    const rec = this.#find(a, releaseId);
    if (a.role !== "reviewer" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    if (rec.createdBy === a.actorId || rec.ownerId === a.actorId)
      fail("SELF_REVIEW", 403);
    if (rec.state !== "draft") fail("INVALID_STATE", 409);
    if (rec.mandatorySecurity && body.mandatoryConfirmed !== true)
      fail("MANDATORY_CONFIRM_REQUIRED", 409);
    rec.state = "approved"; rec.approvedBy = a.actorId;
    this.#audit(a.tenantId, a.actorId, "release.approve",
      releaseId, rec.mandatorySecurity ? "mandatory" : "ok");
    return this.#public(rec);
  }

  // ---- ধাপে প্রকাশ (ঘোষণামূলক) ----
  #rolloutActor(a, rec) {
    const allowed = a.role === "super_admin"
      || (a.role === "developer" && rec.ownerId === a.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
  }
  startRollout(actor, releaseId) {
    const a = this.#actor(actor); this.#writable();
    const rec = this.#find(a, releaseId);
    this.#rolloutActor(a, rec);
    if (rec.state !== "approved") fail("INVALID_STATE", 409);
    rec.state = "rolling_out"; rec.stageIndex = 0;
    rec.currentPercent = rec.stages[0];
    this.#audit(a.tenantId, a.actorId, "rollout.start",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  advanceRollout(actor, releaseId) {
    const a = this.#actor(actor); this.#writable();
    const rec = this.#find(a, releaseId);
    this.#rolloutActor(a, rec);
    if (rec.state !== "rolling_out") fail("INVALID_STATE", 409);
    rec.stageIndex += 1;
    rec.currentPercent = rec.stages[rec.stageIndex];
    if (rec.currentPercent === 100) rec.state = "completed";
    this.#audit(a.tenantId, a.actorId, "rollout.advance",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  // বিরতি/থামানো/রোলব্যাক নিরাপত্তার পথ: লেখা বন্ধেও চলে।
  pauseRollout(actor, releaseId) {
    const a = this.#actor(actor);
    const rec = this.#find(a, releaseId);
    if (a.role !== "reviewer") this.#rolloutActor(a, rec);
    if (rec.state !== "rolling_out") fail("INVALID_STATE", 409);
    rec.state = "paused";
    this.#audit(a.tenantId, a.actorId, "rollout.pause",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  resumeRollout(actor, releaseId) {
    const a = this.#actor(actor); this.#writable();
    const rec = this.#find(a, releaseId);
    this.#rolloutActor(a, rec);
    if (rec.state !== "paused") fail("INVALID_STATE", 409);
    rec.state = "rolling_out";
    this.#audit(a.tenantId, a.actorId, "rollout.resume",
      releaseId, `${rec.currentPercent}%`);
    return this.#public(rec);
  }
  haltRollout(actor, releaseId, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["reasonCode"]);
    const rec = this.#find(a, releaseId);
    if (a.role !== "reviewer") this.#rolloutActor(a, rec);
    if (!HALT_REASON_CODES.includes(body.reasonCode))
      fail("HALT_REASON_REQUIRED");
    if (rec.state !== "rolling_out" && rec.state !== "paused")
      fail("INVALID_STATE", 409);
    rec.state = "halted"; rec.haltReasonCode = body.reasonCode;
    this.#audit(a.tenantId, a.actorId, "rollout.halt",
      releaseId, body.reasonCode);
    return this.#public(rec);
  }
  rollbackRelease(actor, releaseId) {
    const a = this.#actor(actor);
    const rec = this.#find(a, releaseId);
    if (a.role !== "reviewer") this.#rolloutActor(a, rec);
    if (rec.state === "rolled_back")
      return { ...this.#public(rec), duplicate: true,
        rolledBack: true };
    if (!["rolling_out", "paused", "completed", "halted"]
      .includes(rec.state)) fail("INVALID_STATE", 409);
    rec.state = "rolled_back";
    this.#audit(a.tenantId, a.actorId, "release.rollback",
      releaseId, `${rec.version}->${rec.rollbackVersion}`);
    return { ...this.#public(rec), duplicate: false,
      rolledBack: true };
  }

  // ---- আপডেট যাচাই ----
  #unknown(reason, kind, artifactId, currentVersion) {
    return { known: false, source: "registry", kind, artifactId,
      currentVersion, latestVersion: null, updateAvailable: null,
      eligible: null, mandatorySecurity: null,
      securityReasonCode: null, breaking: null,
      changelogBn: null, changelogEn: null, rollback: null,
      currentPercent: null, reason,
      delivery: { state: "declarative_only", live: false,
        appliedCount: null } };
  }
  async checkAvailability(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["kind", "artifactId", "currentVersion",
      "channel", "bucket"]);
    if (!UPDATE_KINDS.includes(body.kind)
      || !SLUG_RE.test(body.artifactId ?? "")) fail("VALIDATION");
    parseUpdateVersion(body.currentVersion);
    const channel = body.channel ?? "stable";
    if (!UPDATE_CHANNELS.includes(channel)) fail("VALIDATION");
    const bucket = body.bucket ?? null;
    if (bucket !== null
      && (!Number.isInteger(bucket) || bucket < 0 || bucket > 99))
      fail("VALIDATION");
    const visible = [...this.releases.values()].filter((r) =>
      r.tenantId === a.tenantId && r.kind === body.kind
      && r.artifactId === body.artifactId
      && (r.channel === channel || r.channel === "stable")
      && (this.#privileged(a, r)
        || PUBLIC_STATES.includes(r.state)));
    if (!visible.length) {
      // স্থানীয় খাতায় নেই (বা দৃশ্যমান নয়): নিবন্ধন পোর্ট
      // ছাড়া উত্তর অজানা — "আপডেট নেই" দাবি নয়।
      if (!this.registryPortBound())
        return this.#unknown("registry_unbound", body.kind,
          body.artifactId, body.currentVersion);
      let remote;
      try {
        const lookup = typeof this.registryPort === "function"
          ? this.registryPort : this.registryPort.lookup;
        remote = await lookup.call(this.registryPort,
          { tenantId: a.tenantId, kind: body.kind,
            artifactId: body.artifactId, channel });
      } catch {
        return this.#unknown("registry_error", body.kind,
          body.artifactId, body.currentVersion);
      }
      const changelogBn = cleanText(remote?.changelogBn, 4000);
      const changelogEn = cleanText(remote?.changelogEn, 4000);
      const valid = remote
        && typeof remote.latestVersion === "string"
        && SEMVER_RE.test(remote.latestVersion)
        && typeof remote.rollbackVersion === "string"
        && SEMVER_RE.test(remote.rollbackVersion)
        && compareUpdateVersion(remote.rollbackVersion,
          remote.latestVersion) < 0
        && typeof remote.mandatorySecurity === "boolean"
        && (!remote.mandatorySecurity
          || SECURITY_REASON_CODES.includes(
            remote.securityReasonCode))
        && changelogBn && changelogEn;
      if (!valid)
        return this.#unknown("registry_invalid", body.kind,
          body.artifactId, body.currentVersion);
      const newer = compareUpdateVersion(remote.latestVersion,
        body.currentVersion) > 0;
      return { known: true, source: "registry", kind: body.kind,
        artifactId: body.artifactId,
        currentVersion: body.currentVersion,
        latestVersion: remote.latestVersion,
        updateAvailable: newer, eligible: newer ? null : false,
        mandatorySecurity: newer ? remote.mandatorySecurity
          : false,
        securityReasonCode: newer && remote.mandatorySecurity
          ? remote.securityReasonCode : null,
        breaking: newer
          ? parseUpdateVersion(remote.latestVersion).major
            > parseUpdateVersion(body.currentVersion).major
          : false,
        changelogBn: newer ? changelogBn : null,
        changelogEn: newer ? changelogEn : null,
        rollback: { artifactId: body.artifactId, kind: body.kind,
          fromVersion: remote.latestVersion,
          toVersion: remote.rollbackVersion, path: null,
          declarative: true, live: false },
        currentPercent: null,
        reason: newer ? "registry_update" : "up_to_date",
        // ধাপের তথ্য নিবন্ধনে নেই: যোগ্যতা অজানা থাকায়
        // কাজ বাধ্যতামূলক দাবি নয়, অপেক্ষমাণ চিহ্ন মাত্র।
        actionRequired: false,
        mandatoryPending: Boolean(newer
          && remote.mandatorySecurity),
        delivery: { state: "declarative_only", live: false,
          appliedCount: null } };
    }
    const sorted = visible.sort((x, y) =>
      compareUpdateVersion(y.version, x.version));
    const latest = sorted[0];
    const newer = sorted.find((r) =>
      compareUpdateVersion(r.version, body.currentVersion) > 0);
    if (!newer) {
      const ahead = compareUpdateVersion(body.currentVersion,
        latest.version) > 0;
      return { known: true, source: "local", kind: body.kind,
        artifactId: body.artifactId,
        currentVersion: body.currentVersion,
        latestVersion: latest.version, updateAvailable: false,
        eligible: false, mandatorySecurity: false,
        securityReasonCode: null, breaking: false,
        changelogBn: null, changelogEn: null,
        rollback: this.#rollbackLink(latest),
        currentPercent: latest.currentPercent,
        reason: ahead ? "current_ahead" : "up_to_date",
        actionRequired: false,
        delivery: { state: "declarative_only", live: false,
          appliedCount: null } };
    }
    let eligible = null, reason;
    if (newer.state === "completed") {
      eligible = true; reason = "rollout_completed";
    } else if (newer.state === "rolling_out") {
      if (bucket === null) {
        eligible = null; reason = "cohort_unknown";
      } else if (bucket < newer.currentPercent) {
        eligible = true; reason = "in_current_stage";
      } else { eligible = false; reason = "not_yet_staged"; }
    } else if (newer.state === "paused") {
      eligible = false; reason = "rollout_paused";
    } else if (newer.state === "halted") {
      eligible = false; reason = "rollout_halted";
    } else if (newer.state === "rolled_back") {
      eligible = false; reason = "rolled_back";
    } else { eligible = false; reason = "not_started"; }
    // আপডেট আছে কিনা আর এই দল এখন যোগ্য কিনা আলাদা প্রশ্ন:
    // ধাপে প্রকাশ চললে আপডেট আছে, যোগ্যতা বালতির ওপর।
    const offered = ["rolling_out", "completed"]
      .includes(newer.state);
    return { known: true, source: "local", kind: body.kind,
      artifactId: body.artifactId,
      currentVersion: body.currentVersion,
      latestVersion: newer.version,
      updateAvailable: offered, eligible,
      mandatorySecurity: newer.mandatorySecurity,
      securityReasonCode: newer.securityReasonCode,
      breaking: newer.breaking,
      changelogBn: newer.changelogBn,
      changelogEn: newer.changelogEn,
      rollback: this.#rollbackLink(newer),
      currentPercent: newer.currentPercent,
      stages: [...newer.stages], state: newer.state, reason,
      actionRequired: Boolean(newer.mandatorySecurity
        && eligible === true),
      mandatoryPending: Boolean(newer.mandatorySecurity
        && eligible !== true
        && ["rolling_out", "paused"].includes(newer.state)),
      delivery: { state: "declarative_only", live: false,
        appliedCount: null } };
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
    const rows = [...this.releases.values()]
      .filter((r) => r.tenantId === a.tenantId);
    return { tenantId: a.tenantId, releases: rows.length,
      rollingOut: rows.filter((r) => r.state === "rolling_out")
        .length,
      completed: rows.filter((r) => r.state === "completed")
        .length,
      halted: rows.filter((r) => r.state === "halted").length,
      rolledBack: rows.filter((r) => r.state === "rolled_back")
        .length,
      mandatorySecurity: rows.filter((r) => r.mandatorySecurity)
        .length,
      registryBound: this.registryPortBound(),
      deliveryLive: false, auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
