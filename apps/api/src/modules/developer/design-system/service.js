// ধাপ ৭০২–৭০৫ ডিজাইন ব্যবস্থা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই চুক্তি।
// অবস্থা: draft -> in_review -> approved|rejected -> published -> yanked
// (rejected আবার draft-এ ফেরানো যায়)। সুপার-অ্যাডমিন টোকেন নিয়ন্ত্রণ
// করেন, কিন্তু নিজের সংস্করণ নিজে পর্যালোচনা নয়; জমা ও প্রকাশ দুই
// জায়গাতেই বৈপরীত্য-গেট আবার চলে। ভাড়াটে শুধু ব্র্যান্ড-উপসেট বদলায়,
// তাও বৈপরীত্য পাস করলেই সংরক্ষণ হয়। খসড়া ভাড়াটে/সদস্য দেখে না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  MODES, COLOR_TOKENS, SHARED_TOKENS, TENANT_OVERRIDABLE,
  defaultDesign, scanDeclarative, validateModeTokenPatch,
  validateSharedTokenPatch, validateComponents, validateTokenValue,
  evaluateGate, resolveModeTokens, cssVariables, contrastRatio,
  CONTRAST_PAIRS,
} from "./tokens.js";

export const DESIGN_ROLES = Object.freeze([
  "super_admin", "reviewer", "tenant_admin", "member",
]);
export const VERSION_STATES = Object.freeze([
  "draft", "in_review", "approved", "rejected", "published", "yanked",
]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "ownerId", "owner_id", "status", "state", "approved",
  "published", "reviewerId", "gate", "gateOk", "contrastOk",
  "isAdmin", "superAdmin", "auditChain", "writesEnabled", "killSwitch"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const parseVersion = (v) => {
  const m = typeof v === "string" && v.match(SEMVER_RE);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const cmpVersion = (a, b) => {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[<>\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class DesignSystemService {
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, maxVersions = 200, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch; this.maxVersions = maxVersions;
    this.maxAuditRows = maxAuditRows;
    this.versions = new Map();   // version -> record (প্ল্যাটফর্ম-স্তর)
    this.currentPublished = null;
    this.overrides = new Map();  // tenantId -> override record
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !DESIGN_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("design_system") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #record(version) {
    const rec = this.versions.get(version);
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #visibleRecord(actor, version) {
    const rec = this.#record(version);
    const staff = actor.role === "super_admin" || actor.role === "reviewer";
    // খসড়া/পর্যালোচনাধীন সংস্করণ ভাড়াটে বা সদস্যের কাছে নেই বলেই উত্তর।
    if (!staff && rec.status !== "published") fail("NOT_FOUND", 404);
    return rec;
  }
  #gateOrFail(rec) {
    const gate = evaluateGate(rec.design);
    if (!gate.ok) {
      const contrast = gate.failures.some((f) => f.code === "CONTRAST");
      fail(contrast ? "CONTRAST_FAILED" : "GATE_FAILED", 422,
        { failures: gate.failures, checks: gate.checks });
    }
    return gate;
  }
  #view(actor, rec) {
    const staff = actor.role === "super_admin" || actor.role === "reviewer";
    return {
      version: rec.version, status: rec.status,
      nameBn: rec.nameBn, nameEn: rec.nameEn,
      revision: rec.revision,
      isCurrentPublished: this.currentPublished === rec.version,
      design: structuredClone(rec.design),
      gate: evaluateGate(rec.design),
      ...(staff ? { createdBy: rec.createdBy, submittedBy: rec.submittedBy,
        review: structuredClone(rec.review),
        yankReason: rec.yankReason } : {}),
    };
  }

  // ---- সুপার-অ্যাডমিন: খসড়া তৈরি ও বদল ----
  createVersion(actor, body = {}) {
    this.#role(actor, "super_admin");
    this.#body(body, ["version", "nameBn", "nameEn", "basedOnVersion",
      "idempotencyKey"]);
    this.#writable();
    if (!parseVersion(body.version)) fail("VALIDATION");
    if (!isText(body.nameBn, 2, 80) || !isText(body.nameEn, 2, 80))
      fail("VALIDATION");
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    const hash = digest({ v: body.version, bn: body.nameBn,
      en: body.nameEn, base: body.basedOnVersion ?? null });
    const idemKey = body.idempotencyKey
      ? `${actor.actorId}\0${body.idempotencyKey}` : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return this.#view(actor, this.#record(prior.version));
    }
    if (this.versions.has(body.version)) fail("VERSION_EXISTS", 409);
    for (const existing of this.versions.keys())
      if (cmpVersion(body.version, existing) <= 0)
        fail("VERSION_NOT_NEWER", 409);
    if (this.versions.size >= this.maxVersions) fail("LIMIT_REACHED", 409);
    let design;
    if (body.basedOnVersion !== undefined && body.basedOnVersion !== null) {
      const base = this.#record(body.basedOnVersion);
      design = structuredClone(base.design);
    } else if (this.currentPublished) {
      design = structuredClone(
        this.versions.get(this.currentPublished).design);
    } else design = defaultDesign();
    const rec = { version: body.version, status: "draft",
      nameBn: body.nameBn.trim(), nameEn: body.nameEn.trim(),
      design, revision: 1, createdBy: actor.actorId,
      submittedBy: null, review: null, yankReason: null };
    this.versions.set(rec.version, rec);
    if (idemKey) this.idempotency.set(idemKey, { hash, version: rec.version });
    this.#audit(actor, "design.version_created", rec.version);
    return this.#view(actor, rec);
  }
  patchVersion(actor, version, body = {}) {
    this.#role(actor, "super_admin");
    this.#body(body, ["modeTokens", "sharedTokens", "components",
      "nameBn", "nameEn", "expectedRevision"]);
    this.#writable();
    const rec = this.#record(version);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const hasChange = ["modeTokens", "sharedTokens", "components",
      "nameBn", "nameEn"].some((f) => body[f] !== undefined);
    if (!hasChange) fail("VALIDATION");
    // সব যাচাই আগে; ব্যর্থতায় আংশিক বদল থাকে না।
    if (body.modeTokens !== undefined) validateModeTokenPatch(body.modeTokens);
    if (body.sharedTokens !== undefined) validateSharedTokenPatch(body.sharedTokens);
    if (body.components !== undefined) {
      scanDeclarative(body.components, "components");
      const errors = validateComponents(body.components);
      if (errors.length) fail("INVALID_COMPONENT", 422, { errors });
    }
    if (body.nameBn !== undefined && !isText(body.nameBn, 2, 80)) fail("VALIDATION");
    if (body.nameEn !== undefined && !isText(body.nameEn, 2, 80)) fail("VALIDATION");
    const next = structuredClone(rec.design);
    for (const [mode, tokens] of Object.entries(body.modeTokens ?? {}))
      Object.assign(next.modeTokens[mode], tokens);
    Object.assign(next.sharedTokens, body.sharedTokens ?? {});
    if (body.components !== undefined)
      next.components = structuredClone(body.components);
    rec.design = next;
    if (body.nameBn !== undefined) rec.nameBn = body.nameBn.trim();
    if (body.nameEn !== undefined) rec.nameEn = body.nameEn.trim();
    rec.revision++;
    this.#audit(actor, "design.version_patched", rec.version);
    // খসড়ায় বৈপরীত্য ব্যর্থ থাকতে পারে, তবে গেট-ফল সবসময় দেখানো হয়;
    // জমা ও প্রকাশ আটকাবে।
    return this.#view(actor, rec);
  }

  // ---- পর্যালোচনা ও প্রকাশ-গেট ----
  submitVersion(actor, version, body = {}) {
    this.#role(actor, "super_admin"); this.#body(body, []);
    this.#writable();
    const rec = this.#record(version);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    this.#gateOrFail(rec);
    rec.status = "in_review"; rec.submittedBy = actor.actorId;
    rec.review = null; rec.revision++;
    this.#audit(actor, "design.version_submitted", rec.version);
    return this.#view(actor, rec);
  }
  reviewVersion(actor, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    this.#body(body, ["decision", "reason"]);
    this.#writable();
    const rec = this.#record(version);
    if (rec.createdBy === actor.actorId || rec.submittedBy === actor.actorId)
      fail("SELF_REVIEW", 403);
    if (rec.status !== "in_review") fail("INVALID_STATE", 409);
    if (!["approved", "rejected"].includes(body.decision)) fail("VALIDATION");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED");
    if (body.decision === "approved") this.#gateOrFail(rec);
    rec.status = body.decision;
    rec.review = { reviewerId: actor.actorId, decision: body.decision,
      reason: body.reason?.trim() ?? null };
    rec.revision++;
    this.#audit(actor, `design.version_${body.decision}`, rec.version);
    return this.#view(actor, rec);
  }
  reopenVersion(actor, version, body = {}) {
    this.#role(actor, "super_admin"); this.#body(body, []);
    this.#writable();
    const rec = this.#record(version);
    if (rec.status !== "rejected") fail("INVALID_STATE", 409);
    rec.status = "draft"; rec.review = null; rec.submittedBy = null;
    rec.revision++;
    this.#audit(actor, "design.version_reopened", rec.version);
    return this.#view(actor, rec);
  }
  publishVersion(actor, version, body = {}) {
    this.#role(actor, "super_admin"); this.#body(body, []);
    const rec = this.#record(version);
    if (rec.status === "published" && this.currentPublished === version)
      return { ...this.#view(actor, rec), alreadyPublished: true };
    this.#writable();
    if (rec.status !== "approved") fail("INVALID_STATE", 409);
    // অনুমোদনের পরও গেট আবার চলে: পর্যালোচনা গেটের বিকল্প নয়।
    this.#gateOrFail(rec);
    rec.status = "published"; rec.revision++;
    this.currentPublished = version;
    this.#audit(actor, "design.version_published", rec.version);
    return { ...this.#view(actor, rec), alreadyPublished: false };
  }
  yankVersion(actor, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    this.#body(body, ["reason"]);
    // প্রত্যাহার নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে।
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#record(version);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    rec.status = "yanked"; rec.yankReason = body.reason.trim();
    rec.revision++;
    if (this.currentPublished === version) {
      const rest = [...this.versions.values()]
        .filter((v) => v.status === "published")
        .sort((a, b) => cmpVersion(a.version, b.version));
      this.currentPublished = rest.length ? rest[rest.length - 1].version : null;
    }
    this.#audit(actor, "design.version_yanked", rec.version);
    return { ...this.#view(actor, rec),
      currentPublished: this.currentPublished };
  }

  // ---- পড়া: তালিকা, টোকেন, উপাদান, মীমাংসিত রূপ ----
  listVersions(actor) {
    this.#actor(actor);
    const staff = actor.role === "super_admin" || actor.role === "reviewer";
    const versions = [...this.versions.values()]
      .filter((v) => staff || v.status === "published")
      .sort((a, b) => cmpVersion(a.version, b.version))
      .map((v) => this.#view(actor, v));
    return { versions, total: versions.length,
      currentPublished: this.currentPublished };
  }
  getVersion(actor, version) {
    this.#actor(actor);
    return this.#view(actor, this.#visibleRecord(actor, version));
  }
  #published() {
    if (!this.currentPublished) fail("NO_PUBLISHED_VERSION", 409);
    return this.versions.get(this.currentPublished);
  }
  #overrideView(actor) {
    const rec = this.overrides.get(actor.tenantId) ?? null;
    if (!rec) return { tenantId: actor.tenantId, overrides: {},
      displayNameBn: null, displayNameEn: null, initials: null,
      basedOnVersion: null, revision: 0 };
    return { tenantId: actor.tenantId,
      overrides: structuredClone(rec.overrides),
      displayNameBn: rec.displayNameBn, displayNameEn: rec.displayNameEn,
      initials: rec.initials, basedOnVersion: rec.basedOnVersion,
      revision: rec.revision };
  }
  getTenantOverrides(actor) {
    this.#role(actor, "tenant_admin", "member");
    return this.#overrideView(actor);
  }
  resolved(actor, mode = "light") {
    this.#actor(actor);
    if (!MODES.includes(mode)) fail("VALIDATION");
    const rec = this.#published();
    const own = this.overrides.get(actor.tenantId) ?? null;
    const wanted = own?.overrides?.[mode] ?? {};
    // নতুন ভিত্তিতে পুরনো ওভাররাইড বৈপরীত্য ভাঙলে তা স্থগিত থাকে,
    // ভাঙা রং চুপচাপ চলতে থাকে না।
    const candidate = resolveModeTokens(mode, rec.design.modeTokens[mode], wanted);
    const failures = CONTRAST_PAIRS
      .filter(([fg, bg, req]) => (contrastRatio(candidate[fg], candidate[bg]) ?? 0) < req)
      .map(([fg, bg, required]) => ({ foreground: fg, background: bg,
        ratio: contrastRatio(candidate[fg], candidate[bg]), required }));
    const suspended = failures.length > 0 && Object.keys(wanted).length > 0;
    const modeTokens = suspended
      ? resolveModeTokens(mode, rec.design.modeTokens[mode], {})
      : candidate;
    const sharedTokens = {};
    for (const name of SHARED_TOKENS)
      sharedTokens[name] = validateTokenValue(name, rec.design.sharedTokens[name])
        ? rec.design.sharedTokens[name]
        : defaultDesign().sharedTokens[name];
    return {
      version: rec.version, mode, modes: [...MODES],
      modeTokens, sharedTokens,
      cssVariables: cssVariables(modeTokens, sharedTokens),
      components: structuredClone(rec.design.components),
      tenantOverrides: suspended ? {} : structuredClone(wanted),
      overridesSuspended: suspended,
      overrideFailures: suspended ? failures : [],
      displayNameBn: own?.displayNameBn ?? null,
      displayNameEn: own?.displayNameEn ?? null,
      initials: own?.initials ?? null,
      live: false,
    };
  }
  tokens(actor, mode = "light") {
    const r = this.resolved(actor, mode);
    return { version: r.version, mode: r.mode, modes: r.modes,
      modeTokens: r.modeTokens, sharedTokens: r.sharedTokens,
      cssVariables: r.cssVariables,
      overridesSuspended: r.overridesSuspended, live: false };
  }
  components(actor) {
    this.#actor(actor);
    const rec = this.#published();
    return { version: rec.version,
      components: structuredClone(rec.design.components),
      total: rec.design.components.length };
  }

  // ---- ভাড়াটে ওভাররাইড: শুধু ব্র্যান্ড-উপসেট, বৈপরীত্য বাধ্যতামূলক ----
  setTenantOverrides(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["overrides", "displayNameBn", "displayNameEn",
      "basedOnVersion", "expectedRevision"]);
    this.#writable();
    const rec = this.#published();
    if (body.basedOnVersion !== undefined
      && body.basedOnVersion !== rec.version) fail("STALE_BASE", 409);
    if (!body.overrides || typeof body.overrides !== "object"
      || Array.isArray(body.overrides)) fail("VALIDATION");
    scanDeclarative(body.overrides, "overrides");
    for (const [mode, tokens] of Object.entries(body.overrides)) {
      if (!MODES.includes(mode)) fail("VALIDATION");
      if (!tokens || typeof tokens !== "object" || Array.isArray(tokens))
        fail("VALIDATION");
      for (const [name, value] of Object.entries(tokens)) {
        if (!TENANT_OVERRIDABLE.includes(name))
          fail("OVERRIDE_NOT_ALLOWED", 422, { token: name });
        if (!validateTokenValue(name, value))
          fail("INVALID_TOKEN", 422, { token: name });
      }
    }
    if (body.displayNameBn !== undefined && body.displayNameBn !== null
      && !isText(body.displayNameBn, 2, 80)) fail("VALIDATION");
    if (body.displayNameEn !== undefined && body.displayNameEn !== null
      && !isText(body.displayNameEn, 2, 80)) fail("VALIDATION");
    const prior = this.overrides.get(actor.tenantId) ?? null;
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== (prior?.revision ?? 0))
      fail("REVISION_CONFLICT", 409);
    // প্রতিটি রূপে মীমাংসিত রঙের বৈপরীত্য যাচাই; অতিরিক্ত হালকা
    // ব্র্যান্ড রঙে সংরক্ষণ আটকায়, আগের রূপ অক্ষত থাকে।
    for (const mode of MODES) {
      const merged = resolveModeTokens(mode, rec.design.modeTokens[mode],
        body.overrides[mode] ?? {});
      const failures = CONTRAST_PAIRS
        .filter(([fg, bg, req]) => (contrastRatio(merged[fg], merged[bg]) ?? 0) < req)
        .map(([fg, bg, required]) => ({ mode, foreground: fg,
          background: bg, ratio: contrastRatio(merged[fg], merged[bg]),
          required }));
      if (failures.length) fail("CONTRAST_FAILED", 422, { failures });
    }
    const displayNameBn = body.displayNameBn === undefined
      ? (prior?.displayNameBn ?? null) : body.displayNameBn?.trim() ?? null;
    const displayNameEn = body.displayNameEn === undefined
      ? (prior?.displayNameEn ?? null) : body.displayNameEn?.trim() ?? null;
    // লোগো নেই: ভাঙা ছবি নয়, নামের আদ্যক্ষর। বাইরের URL গ্রহণই হয় না।
    const initialsSource = displayNameEn ?? displayNameBn;
    const initials = initialsSource
      ? initialsSource.split(/\s+/).slice(0, 2)
        .map((w) => [...w][0]).join("").toUpperCase() : null;
    const next = { overrides: structuredClone(body.overrides),
      displayNameBn, displayNameEn, initials,
      basedOnVersion: rec.version,
      revision: (prior?.revision ?? 0) + 1 };
    if (prior && digest(prior.overrides) === digest(next.overrides)
      && prior.displayNameBn === displayNameBn
      && prior.displayNameEn === displayNameEn
      && prior.basedOnVersion === rec.version)
      return this.#overrideView(actor);
    this.overrides.set(actor.tenantId, next);
    this.#audit(actor, "design.tenant_overrides_set", rec.version);
    return this.#overrideView(actor);
  }
  resetTenantOverrides(actor, body = {}) {
    this.#role(actor, "tenant_admin"); this.#body(body, []);
    // মূল রূপে ফেরা নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে।
    const had = this.overrides.delete(actor.tenantId);
    this.#audit(actor, "design.tenant_overrides_reset",
      this.currentPublished ?? "none");
    return { ...this.#overrideView(actor), hadOverrides: had };
  }

  screenData(actor, mode = "light") {
    this.#actor(actor);
    if (!MODES.includes(mode)) fail("VALIDATION");
    let resolved = null;
    try { resolved = this.resolved(actor, mode); }
    catch (e) { if (e.code !== "NO_PUBLISHED_VERSION") throw e; }
    const staff = actor.role === "super_admin" || actor.role === "reviewer";
    return { role: actor.role, actorId: actor.actorId, mode, resolved,
      versions: staff ? this.listVersions(actor).versions : [],
      currentPublished: this.currentPublished,
      overridableTokens: [...TENANT_OVERRIDABLE],
      writesFrozen: this.#frozen(), auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const byStatus = {};
    for (const s of VERSION_STATES) byStatus[s] = 0;
    for (const v of this.versions.values()) byStatus[v.status]++;
    return { versions: this.versions.size, byStatus,
      currentPublished: this.currentPublished,
      tenantOverrides: this.overrides.size,
      modes: MODES.length, colorTokens: COLOR_TOKENS.length,
      sharedTokens: SHARED_TOKENS.length,
      overridableTokens: TENANT_OVERRIDABLE.length,
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
