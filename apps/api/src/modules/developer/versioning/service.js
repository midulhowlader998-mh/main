// ধাপ ৫৮৬–৫৯০ সংস্করণ সেবা-স্তর: থিম, প্লাগইন, অ্যাপ ও SDK —
// প্রতিটি পণ্যের সংস্করণ-জীবনচক্র একটিমাত্র নিয়ম-জায়গায়।
// বিদ্যমান developer মডিউল (semver.js সহ) শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// নিয়মের ভিত্তি:
// - সংস্করণ সংখ্যা একবারই ব্যবহার হয়; প্রত্যাহার (yank) হলেও একই
//   সংখ্যায় ভিন্ন প্যাকেজ কখনো নয়, পুরোনো সংস্করণ নীরবে মুছেও নয়।
// - পথ: খসড়া → অনুমোদন (নিজের নয়) → প্রকাশ → প্রত্যাহার (কারণসহ)।
// - পরিবর্তন-তালিকা বাংলা ও ইংরেজি দুই ভাষাতেই বাধ্যতামূলক।
// - ভাঙন-পরিবর্তন মানেই বড় সংস্করণ বৃদ্ধি, আর বড় বৃদ্ধি মানেই
//   ভাঙন ঘোষণা — দুই দিকেই সৎ।
// - আগের প্রকাশিত সংস্করণের তুলনায় নতুন ক্ষমতা যোগ হলে পর্যালোচককে
//   তা আলাদাভাবে নিশ্চিত করতে হয়; অনুমোদনের পর খসড়া বদলালে
//   অনুমোদন বাতিল হয়ে আবার পর্যালোচনায় যায়।
// - সইয়ের পোর্ট অসংযুক্ত থাকলে প্রকাশিত সংস্করণ সৎভাবে "সইহীন";
//   ভুয়া সই কখনো নয়। হালনাগাদ-যাচাইয়ে উত্তর জানা না থাকলে
//   "হালনাগাদ আছে/নেই" কোনোটাই দাবি করা হয় না।
import { fail } from "./errors.js";

export const ARTIFACT_KINDS = Object.freeze(["theme", "plugin", "app", "sdk"]);
export const VERSIONING_ROLES = Object.freeze(
  ["developer", "reviewer", "super_admin", "site_owner"]);
export const VERSION_STATES = Object.freeze(
  ["draft", "approved", "published", "yanked"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "ownerId", "owner_id", "draftedBy", "approvedBy", "state", "signature",
  "signatureState", "isAdmin", "superAdmin", "auditChain"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const CAPABILITY_RE = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseVersion(v) {
  const m = typeof v === "string" && v.match(SEMVER_RE);
  if (!m) fail("INVALID_VERSION");
  return { major: +m[1], minor: +m[2], patch: +m[3],
    prerelease: m[4] ? m[4].split(".") : [] };
}
export function compareVersion(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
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
// সামঞ্জস্য-পরিসর: "*", হুবহু, ^, ~, >=, <=, >, <, ফাঁক দিয়ে "এবং",
// "||" দিয়ে "অথবা"। অজানা আকার প্রত্যাখ্যান — অনুমান নয়।
function parseComparator(part) {
  const m = part.match(/^(\^|~|>=|<=|>|<|=)?(.+)$/);
  if (!m) fail("INVALID_RANGE");
  const op = m[1] || "=";
  let target;
  try { target = parseVersion(m[2]); } catch { fail("INVALID_RANGE"); }
  return { op, target, raw: m[2] };
}
export function parseRange(range) {
  if (typeof range !== "string" || !range.trim() || range.length > 200)
    fail("INVALID_RANGE");
  if (range.trim() === "*") return [[{ op: "*", target: null, raw: "*" }]];
  return range.split("||").map((alt) => {
    const parts = alt.trim().split(/\s+/).filter(Boolean);
    if (!parts.length || parts.length > 8) fail("INVALID_RANGE");
    return parts.map(parseComparator);
  });
}
export function satisfiesRange(version, range) {
  const v = parseVersion(version);
  return parseRange(range).some((alt) => alt.every(({ op, target, raw }) => {
    if (op === "*") return true;
    const cmp = compareVersion(version, raw);
    if (op === "=") return cmp === 0;
    if (op === ">") return cmp > 0;
    if (op === ">=") return cmp >= 0;
    if (op === "<") return cmp < 0;
    if (op === "<=") return cmp <= 0;
    if (cmp < 0) return false;
    if (op === "~") return v.major === target.major && v.minor === target.minor;
    // caret: বাঁদিকের প্রথম অ-শূন্য অংশ স্থির।
    if (target.major > 0) return v.major === target.major;
    if (target.minor > 0) return v.major === 0 && v.minor === target.minor;
    return v.major === 0 && v.minor === 0 && v.patch === target.patch;
  }));
}

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const cleanCapabilities = (v) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > 64) fail("INVALID_CAPABILITY");
  const out = [];
  for (const c of v) {
    if (typeof c !== "string" || c.length > 80 || !CAPABILITY_RE.test(c))
      fail("INVALID_CAPABILITY");
    if (!out.includes(c)) out.push(c);
  }
  return out.sort();
};
const cleanCompatibility = (v) => {
  if (v == null) return {};
  if (typeof v !== "object" || Array.isArray(v)) fail("INVALID_RANGE");
  const entries = Object.entries(v);
  if (entries.length > 16) fail("INVALID_RANGE");
  const out = {};
  for (const [name, range] of entries) {
    if (!CAPABILITY_RE.test(name)) fail("INVALID_RANGE");
    parseRange(range); // যাচাই; ভুল হলে INVALID_RANGE
    out[name] = range.trim();
  }
  return out;
};

export class VersioningService {
  // পোর্ট: signingPort অসংযুক্ত থাকলে প্রকাশ সৎভাবে সইহীন;
  // registryPort অসংযুক্ত থাকলে অজানা পণ্যের হালনাগাদ-উত্তর
  // অজানা (PORT_UNBOUND) — "হালনাগাদ নেই" দাবি নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    signingPort = null, registryPort = null, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.signingPort = signingPort; this.registryPort = registryPort;
    this.maxAuditRows = maxAuditRows;
    this.artifacts = new Map();     // `${tenantId}\0${artifactId}` -> artifact
    this.versions = new Map();      // `${tenantId}\0${artifactId}\0${version}` -> record
    this.installations = new Map(); // `${tenantId}\0${siteId}\0${artifactId}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !VERSIONING_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.audit.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #artifactKey(tenantId, artifactId) { return `${tenantId}\0${artifactId}`; }
  #versionKey(tenantId, artifactId, version) {
    return `${tenantId}\0${artifactId}\0${version}`;
  }
  #versionsOf(tenantId, artifactId) {
    return [...this.versions.values()]
      .filter((r) => r.tenantId === tenantId && r.artifactId === artifactId)
      .sort((x, y) => compareVersion(y.version, x.version));
  }
  #latestPublished(tenantId, artifactId) {
    return this.#versionsOf(tenantId, artifactId)
      .find((r) => r.state === "published") ?? null;
  }
  // পণ্য খোঁজা: অন্য ভাড়াটের পণ্য অস্তিত্ব-ফাঁস ছাড়া NOT_FOUND।
  // মালিক/পর্যালোচক/সুপার-অ্যাডমিন সব অবস্থা দেখেন; অন্যরা শুধু
  // প্রকাশিত বা প্রত্যাহার করা সংস্করণ আছে এমন পণ্য।
  #findArtifact(a, artifactId, { ownerOnly = false } = {}) {
    if (!SLUG_RE.test(artifactId ?? "")) fail("NOT_FOUND", 404);
    const art = this.artifacts.get(this.#artifactKey(a.tenantId, artifactId));
    if (!art) fail("NOT_FOUND", 404);
    const privileged = art.ownerId === a.actorId
      || a.role === "reviewer" || a.role === "super_admin";
    if (ownerOnly && art.ownerId !== a.actorId && a.role !== "super_admin")
      fail("NOT_FOUND", 404);
    if (!privileged) {
      const visible = this.#versionsOf(a.tenantId, artifactId)
        .some((r) => r.state === "published" || r.state === "yanked");
      if (!visible) fail("NOT_FOUND", 404);
    }
    return art;
  }
  #findVersion(a, artifactId, version) {
    const art = this.#findArtifact(a, artifactId);
    parseVersion(version);
    const rec = this.versions.get(
      this.#versionKey(a.tenantId, artifactId, version));
    if (!rec) fail("NOT_FOUND", 404);
    const privileged = art.ownerId === a.actorId
      || a.role === "reviewer" || a.role === "super_admin";
    if (!privileged && rec.state !== "published" && rec.state !== "yanked")
      fail("NOT_FOUND", 404);
    return { art, rec };
  }
  #publicArtifact(art) {
    const latest = this.#latestPublished(art.tenantId, art.artifactId);
    return { artifactId: art.artifactId, kind: art.kind, name: art.name,
      ownerId: art.ownerId, latestPublished: latest?.version ?? null,
      versionCount: this.#versionsOf(art.tenantId, art.artifactId).length };
  }
  #publicVersion(r) {
    return { artifactId: r.artifactId, version: r.version, state: r.state,
      breaking: r.breaking, changelogBn: r.changelogBn,
      changelogEn: r.changelogEn, capabilities: [...r.capabilities],
      addedCapabilities: [...r.addedCapabilities],
      compatibility: { ...r.compatibility }, contentHash: r.contentHash,
      signatureState: r.signatureState, signature: r.signature,
      signingKeyId: r.signingKeyId, draftedBy: r.draftedBy,
      approvedBy: r.approvedBy, yankReason: r.yankReason };
  }

  // ---- পণ্য ----
  createArtifact(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    if (!SLUG_RE.test(body.artifactId ?? "")) fail("VALIDATION");
    if (!ARTIFACT_KINDS.includes(body.kind)) fail("VALIDATION");
    const name = cleanText(body.name, 120);
    if (!name) fail("VALIDATION");
    const key = this.#artifactKey(a.tenantId, body.artifactId);
    if (this.artifacts.has(key)) fail("ARTIFACT_EXISTS", 409);
    const art = { tenantId: a.tenantId, artifactId: body.artifactId,
      kind: body.kind, name, ownerId: a.actorId };
    this.artifacts.set(key, art);
    this.#audit(a.tenantId, a.actorId, "artifact.create", art.artifactId, "ok");
    return this.#publicArtifact(art);
  }
  listArtifacts(actor) {
    const a = this.#actor(actor);
    const rows = [...this.artifacts.values()].filter((art) => {
      if (art.tenantId !== a.tenantId) return false;
      if (art.ownerId === a.actorId || a.role === "reviewer"
        || a.role === "super_admin") return true;
      return this.#versionsOf(a.tenantId, art.artifactId)
        .some((r) => r.state === "published" || r.state === "yanked");
    });
    return { artifacts: rows.map((art) => this.#publicArtifact(art)),
      total: rows.length };
  }
  getArtifact(actor, artifactId) {
    const a = this.#actor(actor);
    return this.#publicArtifact(this.#findArtifact(a, artifactId));
  }

  // ---- সংস্করণ খসড়া ----
  #validateDraftFields(body, base = {}) {
    const changelogBn = cleanText(body.changelogBn ?? base.changelogBn, 4000);
    const changelogEn = cleanText(body.changelogEn ?? base.changelogEn, 4000);
    if (!changelogBn || !changelogEn) fail("CHANGELOG_REQUIRED");
    const breaking = body.breaking ?? base.breaking ?? false;
    if (typeof breaking !== "boolean") fail("VALIDATION");
    const capabilities = cleanCapabilities(body.capabilities ?? base.capabilities);
    const compatibility = cleanCompatibility(
      body.compatibility ?? base.compatibility);
    let contentHash = body.contentHash ?? base.contentHash ?? null;
    if (contentHash !== null && !HASH_RE.test(contentHash)) fail("VALIDATION");
    return { changelogBn, changelogEn, breaking, capabilities,
      compatibility, contentHash };
  }
  #checkBumpRules(a, artifactId, version, breaking) {
    const latest = this.#latestPublished(a.tenantId, artifactId);
    if (!latest) return { latest: null, addedCapabilities: null };
    if (compareVersion(version, latest.version) <= 0)
      fail("VERSION_NOT_NEWER", 409);
    const v = parseVersion(version), p = parseVersion(latest.version);
    if (breaking && v.major <= p.major) fail("BREAKING_REQUIRES_MAJOR", 409);
    if (!breaking && v.major > p.major) fail("MAJOR_REQUIRES_BREAKING", 409);
    return { latest };
  }
  draftVersion(actor, artifactId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const art = this.#findArtifact(a, artifactId, { ownerOnly: true });
    if (a.role !== "developer" || art.ownerId !== a.actorId)
      fail("FORBIDDEN", 403);
    parseVersion(body.version);
    const fields = this.#validateDraftFields(body);
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const key = this.#versionKey(a.tenantId, artifactId, body.version);
    if (this.versions.has(key)) {
      const prior = this.versions.get(key);
      // দ্বৈত জমা: একই চাবি ও একই খসড়াকারী হলে একই ফল, নতুন নয়।
      if (idem && prior.idempotencyKey === idem
        && prior.draftedBy === a.actorId)
        return { ...this.#publicVersion(prior), duplicate: true };
      fail("VERSION_EXISTS", 409);
    }
    const { latest } = this.#checkBumpRules(
      a, artifactId, body.version, fields.breaking);
    const addedCapabilities = latest
      ? fields.capabilities.filter((c) => !latest.capabilities.includes(c))
      : [...fields.capabilities];
    const rec = { tenantId: a.tenantId, artifactId, version: body.version,
      state: "draft", ...fields, addedCapabilities,
      signatureState: "unsigned", signature: null, signingKeyId: null,
      draftedBy: a.actorId, approvedBy: null, yankReason: null,
      idempotencyKey: idem };
    this.versions.set(key, rec);
    this.#audit(a.tenantId, a.actorId, "version.draft",
      `${artifactId}@${body.version}`, "ok");
    return { ...this.#publicVersion(rec), duplicate: false };
  }
  // খসড়া বদল: অনুমোদনের পর বদলালে অনুমোদন বাতিল, আবার পর্যালোচনা।
  updateDraft(actor, artifactId, version, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const { art, rec } = this.#findVersion(a, artifactId, version);
    if (a.role !== "developer" || art.ownerId !== a.actorId)
      fail("FORBIDDEN", 403);
    if (rec.state !== "draft" && rec.state !== "approved")
      fail("INVALID_STATE", 409);
    const fields = this.#validateDraftFields(body, rec);
    const { latest } = this.#checkBumpRules(a, artifactId, version, fields.breaking);
    const wasApproved = rec.state === "approved";
    Object.assign(rec, fields);
    rec.addedCapabilities = latest
      ? fields.capabilities.filter((c) => !latest.capabilities.includes(c))
      : [...fields.capabilities];
    if (wasApproved) { rec.state = "draft"; rec.approvedBy = null; }
    this.#audit(a.tenantId, a.actorId, "version.update",
      `${artifactId}@${version}`, wasApproved ? "re_review" : "ok");
    return { ...this.#publicVersion(rec), reReviewRequired: wasApproved };
  }
  listVersions(actor, artifactId) {
    const a = this.#actor(actor);
    const art = this.#findArtifact(a, artifactId);
    const privileged = art.ownerId === a.actorId
      || a.role === "reviewer" || a.role === "super_admin";
    const rows = this.#versionsOf(a.tenantId, artifactId)
      .filter((r) => privileged
        || r.state === "published" || r.state === "yanked");
    return { artifactId, versions: rows.map((r) => this.#publicVersion(r)),
      total: rows.length,
      latestPublished: this.#latestPublished(a.tenantId, artifactId)?.version
        ?? null };
  }
  getVersion(actor, artifactId, version) {
    const a = this.#actor(actor);
    return this.#publicVersion(this.#findVersion(a, artifactId, version).rec);
  }

  // ---- অনুমোদন / প্রকাশ / প্রত্যাহার ----
  approveVersion(actor, artifactId, version, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const { art, rec } = this.#findVersion(a, artifactId, version);
    if (a.role !== "reviewer" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    if (rec.draftedBy === a.actorId || art.ownerId === a.actorId)
      fail("SELF_REVIEW", 403);
    if (rec.state !== "draft") fail("INVALID_STATE", 409);
    // ক্ষমতা বেড়েছে: পর্যালোচকের আলাদা নিশ্চয়তা ছাড়া অনুমোদন নয়।
    if (rec.addedCapabilities.length
      && body.capabilityReviewConfirmed !== true)
      fail("CAPABILITY_REVIEW_REQUIRED", 409,
        { addedCapabilities: [...rec.addedCapabilities] });
    rec.state = "approved"; rec.approvedBy = a.actorId;
    this.#audit(a.tenantId, a.actorId, "version.approve",
      `${artifactId}@${version}`, "ok");
    return this.#publicVersion(rec);
  }
  async publishVersion(actor, artifactId, version) {
    const a = this.#actor(actor); this.#writable();
    const { art, rec } = this.#findVersion(a, artifactId, version);
    if (!((a.role === "developer" && art.ownerId === a.actorId)
      || a.role === "super_admin")) fail("FORBIDDEN", 403);
    if (rec.state !== "approved") fail("INVALID_STATE", 409);
    // প্রকাশের মুহূর্তে আবার যাচাই: মাঝখানে অন্য সংস্করণ প্রকাশ
    // হয়ে গেলে পুরোনো সংখ্যা প্রকাশ হবে না।
    this.#checkBumpRules(a, artifactId, version, rec.breaking);
    if (this.signingPort) {
      let signed;
      try {
        signed = await this.signingPort({
          tenantId: a.tenantId, artifactId, version,
          contentHash: rec.contentHash });
      } catch { fail("SIGNING_FAILED", 503); }
      if (!signed || typeof signed.signature !== "string"
        || !signed.signature || signed.signature.length > 4096
        || typeof signed.keyId !== "string" || !ID_RE.test(signed.keyId))
        fail("SIGNING_FAILED", 503);
      rec.signature = signed.signature;
      rec.signingKeyId = signed.keyId;
      rec.signatureState = "signed";
    } else {
      // সইয়ের পোর্ট অসংযুক্ত: সৎভাবে সইহীন, ভুয়া সই নয়।
      rec.signature = null; rec.signingKeyId = null;
      rec.signatureState = "unsigned";
    }
    rec.state = "published";
    this.#audit(a.tenantId, a.actorId, "version.publish",
      `${artifactId}@${version}`, rec.signatureState);
    return this.#publicVersion(rec);
  }
  yankVersion(actor, artifactId, version, reason) {
    const a = this.#actor(actor);
    const { art, rec } = this.#findVersion(a, artifactId, version);
    const allowed = a.role === "reviewer" || a.role === "super_admin"
      || (a.role === "developer" && art.ownerId === a.actorId);
    if (!allowed) fail("FORBIDDEN", 403);
    const clean = cleanText(reason, 300);
    if (!clean) fail("YANK_REASON_REQUIRED");
    if (rec.state !== "published") fail("INVALID_STATE", 409);
    rec.state = "yanked"; rec.yankReason = clean;
    this.#audit(a.tenantId, a.actorId, "version.yank",
      `${artifactId}@${version}`, "ok");
    return this.#publicVersion(rec);
  }

  // ---- সামঞ্জস্য ও হালনাগাদ ----
  checkCompatibility(actor, artifactId, version, platformVersions = {}) {
    const a = this.#actor(actor);
    const { rec } = this.#findVersion(a, artifactId, version);
    if (!platformVersions || typeof platformVersions !== "object"
      || Array.isArray(platformVersions)) fail("VALIDATION");
    const checks = Object.entries(rec.compatibility).map(([name, range]) => {
      const given = platformVersions[name] ?? null;
      if (given === null)
        return { name, range, given: null, ok: null }; // অজানা, অনুমান নয়
      parseVersion(given);
      return { name, range, given, ok: satisfiesRange(given, range) };
    });
    const unknown = checks.some((c) => c.ok === null);
    return { artifactId, version, checks,
      compatible: unknown ? null : checks.every((c) => c.ok) };
  }
  async checkUpdate(actor, artifactId, currentVersion) {
    const a = this.#actor(actor);
    parseVersion(currentVersion);
    const known = SLUG_RE.test(artifactId ?? "")
      && this.artifacts.has(this.#artifactKey(a.tenantId, artifactId));
    if (!known) {
      // স্থানীয় খাতায় নেই: বাইরের নিবন্ধন পোর্ট ছাড়া উত্তর অজানা।
      // "হালনাগাদ নেই" দাবি করা হয় না।
      if (!this.registryPort) fail("PORT_UNBOUND", 503);
      let remote;
      try {
        remote = await this.registryPort(
          { tenantId: a.tenantId, artifactId });
      } catch { fail("PORT_UNBOUND", 503); }
      if (!remote || typeof remote.latestPublished !== "string")
        fail("PORT_UNBOUND", 503);
      parseVersion(remote.latestPublished);
      const available = compareVersion(
        remote.latestPublished, currentVersion) > 0;
      return { artifactId, currentVersion,
        latestPublished: remote.latestPublished,
        updateAvailable: available, source: "registry",
        breaking: available
          && parseVersion(remote.latestPublished).major
            > parseVersion(currentVersion).major };
    }
    this.#findArtifact(a, artifactId);
    const rows = this.#versionsOf(a.tenantId, artifactId);
    const installed = rows.find((r) => r.version === currentVersion) ?? null;
    const latest = rows.find((r) => r.state === "published") ?? null;
    const newer = latest
      && compareVersion(latest.version, currentVersion) > 0;
    const breaking = Boolean(newer && rows.some((r) =>
      r.state === "published" && r.breaking
      && compareVersion(r.version, currentVersion) > 0
      && compareVersion(r.version, latest.version) <= 0));
    return { artifactId, currentVersion,
      latestPublished: latest?.version ?? null,
      updateAvailable: Boolean(newer), breaking,
      currentYanked: installed?.state === "yanked",
      currentKnown: Boolean(installed), source: "local" };
  }

  // ---- স্থাপন ও রোলব্যাক ----
  recordInstallation(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "site_owner" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    if (!ID_RE.test(body.siteId ?? "")) fail("VALIDATION");
    const { rec } = this.#findVersion(a, body.artifactId, body.version);
    if (rec.state !== "published") fail("INVALID_STATE", 409);
    const key = `${a.tenantId}\0${body.siteId}\0${body.artifactId}`;
    const prior = this.installations.get(key) ?? null;
    const row = { tenantId: a.tenantId, siteId: body.siteId,
      artifactId: body.artifactId, version: body.version,
      previousVersion: prior?.version ?? null, installedBy: a.actorId };
    this.installations.set(key, row);
    this.#audit(a.tenantId, a.actorId, "installation.record",
      `${body.siteId}:${body.artifactId}@${body.version}`, "ok");
    return { siteId: row.siteId, artifactId: row.artifactId,
      version: row.version, previousVersion: row.previousVersion };
  }
  listInstallations(actor, siteId) {
    const a = this.#actor(actor);
    if (!ID_RE.test(siteId ?? "")) fail("VALIDATION");
    const rows = [...this.installations.values()]
      .filter((r) => r.tenantId === a.tenantId && r.siteId === siteId
        && (a.role === "super_admin" || r.installedBy === a.actorId));
    return { siteId, total: rows.length,
      installations: rows.map((r) => ({ artifactId: r.artifactId,
        version: r.version, previousVersion: r.previousVersion })) };
  }
  // আগের প্রকাশিত সংস্করণে ফেরা: প্রত্যাহার করা সংস্করণ এড়িয়ে।
  // নতুন লেখা বন্ধ থাকলেও রোলব্যাক চলবে — নিরাপত্তার পথ বন্ধ নয়।
  rollbackInstallation(actor, siteId, artifactId) {
    const a = this.#actor(actor);
    if (a.role !== "site_owner" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    const key = `${a.tenantId}\0${siteId}\0${artifactId}`;
    const row = this.installations.get(key);
    if (!row || (a.role !== "super_admin" && row.installedBy !== a.actorId))
      fail("NOT_FOUND", 404);
    const target = this.#versionsOf(a.tenantId, artifactId)
      .find((r) => r.state === "published"
        && compareVersion(r.version, row.version) < 0);
    if (!target) fail("NO_ROLLBACK_TARGET", 409);
    const from = row.version;
    row.previousVersion = from;
    row.version = target.version;
    this.#audit(a.tenantId, a.actorId, "installation.rollback",
      `${siteId}:${artifactId}`, `${from}->${target.version}`);
    return { siteId, artifactId, fromVersion: from,
      version: target.version, rolledBack: true };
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
    const arts = [...this.artifacts.values()]
      .filter((r) => r.tenantId === a.tenantId);
    const vers = [...this.versions.values()]
      .filter((r) => r.tenantId === a.tenantId);
    return { tenantId: a.tenantId, artifacts: arts.length,
      publishedVersions: vers.filter((r) => r.state === "published").length,
      yankedVersions: vers.filter((r) => r.state === "yanked").length,
      unsignedPublished: vers.filter((r) => r.state === "published"
        && r.signatureState === "unsigned").length,
      signingBound: Boolean(this.signingPort),
      registryBound: Boolean(this.registryPort),
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
