// ধাপ ৬০২–৬০৫ মিনি-অ্যাপ কাঠামো মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও মালিকানার
// নিয়মই চুক্তি। অবস্থা প্রতি সংস্করণে:
// draft -> submitted -> approved|rejected -> published -> yanked।
// ব্যক্তিগত অ্যাপও একই গেট পেরোয়, শুধু মালিক-ভাড়াটে দেখে/চালু করে।
// রানটাইম পোর্ট অযুক্ত হলে চালু সৎ ৫০৩ — কখনো ভুয়া "চলছে" নয়।
import { fail } from "./errors.js";
import {
  validateMiniAppManifest, miniAppFingerprint, scanForbidden,
  compareVersion, MAX_MANIFEST_BYTES,
} from "./manifest.js";

export const ROLES = Object.freeze([
  "mini_app_developer", "tenant_user", "reviewer", "security_operator", "super_admin",
]);
export const VERSION_STATES = Object.freeze([
  "draft", "submitted", "approved", "rejected", "published", "yanked",
]);
const BODY_ACTOR_FIELDS = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "ownerId",
  "owner_id", "ownerTenantId", "status", "state", "approved", "reviewerId",
  "copyHold", "copySuspectOf", "fingerprint", "sessionId", "running",
];
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

export class MiniAppStructureService {
  constructor({
    writesEnabled = true,
    runtimePort = null, // হোস্টের চালানোর পোর্ট; অযুক্ত = সৎ ৫০৩
    maxAppsPerDeveloper = 50,
  } = {}) {
    this.writesEnabled = writesEnabled;
    this.runtimePort = runtimePort;
    this.maxAppsPerDeveloper = maxAppsPerDeveloper;
    this.apps = new Map();       // slug -> app
    this.launches = [];          // চালুর খাতা (সফল/ব্যর্থ দুটোই)
    this.idempotency = new Map();// `${tenantId}:${key}` -> {hash, result}
    this.audit = [];
    this.seq = 0;
  }

  // ---- পরিচয় ও সীমানা: ভাড়াটে/অভিনেতা/ভূমিকা শুধু হোস্ট অধিবেশন থেকে ----
  #actor(actor) {
    if (!actor || !isText(actor.tenantId, 1, 80) || !isText(actor.actorId, 1, 80)
      || !ROLES.includes(actor.role))
      fail("FORBIDDEN", "a valid tenant, actor and role are required from the host session", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", `role ${actor.role} cannot do this`, 403);
  }
  #rejectBodyActor(body) {
    if (!body || typeof body !== "object") return;
    for (const f of BODY_ACTOR_FIELDS)
      if (Object.hasOwn(body, f)) fail("FORBIDDEN_FIELD", `${f} must come from the host session, not the body`);
  }
  #writes() {
    if (!this.writesEnabled) fail("MODULE_DISABLED", "new mini-app writes are disabled", 503);
  }
  #log(actor, action, detail) {
    this.audit.push({
      seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail,
    });
  }
  #app(slug) {
    const a = this.apps.get(slug);
    if (!a) fail("NOT_FOUND", "mini-app not found", 404);
    return a;
  }
  #isStaff(actor) { return actor.role === "reviewer" || actor.role === "super_admin"
    || actor.role === "security_operator"; }
  #isOwner(actor, app) {
    return app.ownerTenantId === actor.tenantId && app.ownerId === actor.actorId;
  }
  /** কে দেখতে পারে: মালিক ও কর্মী সবসময়; অন্যরা শুধু প্রকাশিত সাধারণ
   *  অ্যাপ। ব্যক্তিগত/অপ্রকাশিত অন্যের কাছে NOT_FOUND — অস্তিত্ব ফাঁস নয়। */
  #visible(actor, app) {
    if (this.#isOwner(actor, app) || app.ownerTenantId === actor.tenantId
      && app.visibility === "private" || this.#isStaff(actor)) return true;
    const publishedPublic = app.visibility === "public"
      && [...app.versions.values()].some((v) => v.status === "published");
    if (publishedPublic) return true;
    fail("NOT_FOUND", "mini-app not found", 404);
  }
  #ownApp(actor, slug) {
    const app = this.#app(slug);
    if (!this.#isOwner(actor, app)) fail("NOT_FOUND", "mini-app not found", 404);
    return app;
  }
  #version(app, version) {
    const v = app.versions.get(version);
    if (!v) fail("NOT_FOUND", `no version ${version}`, 404);
    return v;
  }
  #validateOrFail(manifest) {
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest))
      fail("INVALID_MANIFEST", "manifest must be an object", 422);
    if (Buffer.byteLength(JSON.stringify(manifest) ?? "", "utf8") > MAX_MANIFEST_BYTES)
      fail("PAYLOAD_TOO_LARGE", "manifest exceeds the byte limit", 413);
    const scan = scanForbidden(manifest);
    if (scan.codeFields.length)
      fail("CODE_NOT_ALLOWED", `code fields are not allowed: ${scan.codeFields.join(", ")}`, 422,
        { fields: scan.codeFields });
    if (scan.dangerous.length)
      fail("CODE_NOT_ALLOWED", scan.dangerous.join("; "), 422, { errors: scan.dangerous });
    const v = validateMiniAppManifest(manifest);
    if (v.ok) return;
    if (v.errors.some((e) => e.includes("originalWorkAttestation") || e.includes("sourceDeclaration")))
      fail("ORIGINALITY_REQUIRED", v.errors.join("; "), 422, { errors: v.errors });
    fail("INVALID_MANIFEST", v.errors.join("; "), 422, { errors: v.errors });
  }
  /** অন্য মালিকের জমা/অনুমোদিত/প্রকাশিত সংস্করণের সঙ্গে হুবহু
   *  কাঠামো-মিল = নকল-সন্দেহ আটক। প্রমাণ নয়, পর্যালোচনা-বাধা। */
  #copySuspectOf(actor, app, fingerprint) {
    for (const other of this.apps.values()) {
      if (other.slug === app.slug || other.ownerId === actor.actorId) continue;
      for (const v of other.versions.values())
        if (v.fingerprint === fingerprint
          && ["submitted", "approved", "published"].includes(v.status))
          return other.slug;
    }
    return null;
  }
  #view(actor, app) {
    const staffOrOwner = this.#isOwner(actor, app) || this.#isStaff(actor);
    const versions = [...app.versions.values()]
      .filter((v) => staffOrOwner || app.ownerTenantId === actor.tenantId
        || v.status === "published")
      .map((v) => ({
        version: v.version, status: v.status,
        nameBn: v.manifest.nameBn ?? null, nameEn: v.manifest.nameEn ?? null,
        entryPageId: v.manifest.entryPageId,
        pageCount: v.manifest.pages.length,
        componentCount: v.manifest.components.length,
        actionCount: (v.manifest.actions ?? []).length,
        bindingCount: (v.manifest.dataBindings ?? []).length,
        copyHold: staffOrOwner ? v.copyHold : false,
        copySuspectOf: staffOrOwner ? v.copySuspectOf : null,
        reviewNote: staffOrOwner ? v.reviewNote : null,
        yankReason: v.yankReason,
      }));
    return {
      slug: app.slug, visibility: app.visibility,
      ownerTenantId: staffOrOwner ? app.ownerTenantId : null,
      currentPublished: app.currentPublished,
      runtimeBound: Boolean(this.runtimePort),
      versions,
    };
  }

  // ---- খসড়া তৈরি/বদল/নতুন সংস্করণ (ডেভেলপার) ----
  createDraft(actor, manifest = {}) {
    this.#role(actor, "mini_app_developer"); this.#rejectBodyActor(manifest); this.#writes();
    this.#validateOrFail(manifest);
    if (this.apps.has(manifest.slug))
      fail("DUPLICATE_SLUG", `slug taken: ${manifest.slug}`, 409);
    const mine = [...this.apps.values()].filter((a) => a.ownerId === actor.actorId).length;
    if (mine >= this.maxAppsPerDeveloper) fail("LIMIT_REACHED", "mini-app limit reached", 409);
    const app = {
      slug: manifest.slug, ownerId: actor.actorId, ownerTenantId: actor.tenantId,
      visibility: manifest.visibility ?? "public",
      currentPublished: null, versions: new Map(),
    };
    app.versions.set(manifest.version, {
      version: manifest.version, manifest: structuredClone(manifest),
      fingerprint: miniAppFingerprint(manifest), status: "draft",
      copyHold: false, copySuspectOf: null, reviewNote: null, yankReason: null,
    });
    this.apps.set(app.slug, app);
    this.#log(actor, "mini_app.draft_created", { slug: app.slug, version: manifest.version });
    return this.#view(actor, app);
  }
  updateDraft(actor, slug, version, manifest = {}) {
    this.#role(actor, "mini_app_developer"); this.#rejectBodyActor(manifest); this.#writes();
    const app = this.#ownApp(actor, slug);
    const rec = this.#version(app, version);
    if (rec.status !== "draft")
      fail("INVALID_STATE", "only a draft can be changed; create a new version instead", 409);
    this.#validateOrFail(manifest);
    if (manifest.slug !== slug || manifest.version !== version)
      fail("INVALID_MANIFEST", "slug and version must match the draft", 422);
    if ((manifest.visibility ?? "public") !== app.visibility)
      fail("INVALID_MANIFEST", "visibility cannot change between versions", 422);
    rec.manifest = structuredClone(manifest);
    rec.fingerprint = miniAppFingerprint(manifest);
    this.#log(actor, "mini_app.draft_updated", { slug, version });
    return this.#view(actor, app);
  }
  createVersionDraft(actor, slug, manifest = {}) {
    this.#role(actor, "mini_app_developer"); this.#rejectBodyActor(manifest); this.#writes();
    const app = this.#ownApp(actor, slug);
    this.#validateOrFail(manifest);
    if (manifest.slug !== slug)
      fail("INVALID_MANIFEST", "slug must match the mini-app", 422);
    if ((manifest.visibility ?? "public") !== app.visibility)
      fail("INVALID_MANIFEST", "visibility cannot change between versions", 422);
    if (app.versions.has(manifest.version))
      fail("VERSION_IMMUTABLE", `version already exists: ${manifest.version}`, 409);
    for (const existing of app.versions.keys())
      if (compareVersion(manifest.version, existing) <= 0)
        fail("VERSION_NOT_NEWER", `version ${manifest.version} must exceed ${existing}`, 409);
    app.versions.set(manifest.version, {
      version: manifest.version, manifest: structuredClone(manifest),
      fingerprint: miniAppFingerprint(manifest), status: "draft",
      copyHold: false, copySuspectOf: null, reviewNote: null, yankReason: null,
    });
    this.#log(actor, "mini_app.version_draft_created", { slug, version: manifest.version });
    return this.#view(actor, app);
  }

  // ---- জমা: এখানেই নকল-সন্দেহ আটক বসে ----
  submit(actor, slug, version) {
    this.#role(actor, "mini_app_developer"); this.#writes();
    const app = this.#ownApp(actor, slug);
    const rec = this.#version(app, version);
    if (rec.status !== "draft")
      fail("INVALID_STATE", `version is ${rec.status}, only a draft can be submitted`, 409);
    rec.copySuspectOf = this.#copySuspectOf(actor, app, rec.fingerprint);
    rec.copyHold = Boolean(rec.copySuspectOf);
    rec.status = "submitted";
    this.#log(actor, "mini_app.submitted", { slug, version, copyHold: rec.copyHold });
    return this.#view(actor, app);
  }

  // ---- পর্যালোচনা-গেট: নিজের অ্যাপ নিজে নয়, প্রত্যাখ্যানে কারণ বাধ্যতামূলক ----
  clearCopyHold(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBodyActor(body); this.#writes();
    const app = this.#app(slug);
    if (this.#isOwner(actor, app)) fail("SELF_REVIEW", "developer cannot clear own copy hold", 403);
    const rec = this.#version(app, version);
    if (!rec.copyHold) fail("INVALID_STATE", "no copy hold on this version", 409);
    if (!isText(body.note, 3, 500)) fail("REASON_REQUIRED", "a note is required to clear a copy hold");
    rec.copyHold = false;
    rec.reviewNote = body.note;
    this.#log(actor, "mini_app.copy_hold_cleared", { slug, version });
    return this.#view(actor, app);
  }
  review(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin"); this.#rejectBodyActor(body); this.#writes();
    const app = this.#app(slug);
    if (this.#isOwner(actor, app)) fail("SELF_REVIEW", "developer cannot review own mini-app", 403);
    const rec = this.#version(app, version);
    if (rec.status !== "submitted")
      fail("INVALID_STATE", `version is ${rec.status}, only submitted can be reviewed`, 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION", "decision must be approved or rejected");
    if (body.decision === "approved" && rec.copyHold)
      fail("COPY_REVIEW_REQUIRED", "clear the copy hold before approval", 409);
    if (body.decision === "rejected" && !isText(body.note, 3, 500))
      fail("REASON_REQUIRED", "a reason is required to reject");
    rec.status = body.decision;
    rec.reviewNote = body.note ?? null;
    this.#log(actor, `mini_app.${body.decision}`, { slug, version });
    return this.#view(actor, app);
  }
  publish(actor, slug, version) {
    this.#role(actor, "mini_app_developer"); this.#writes();
    const app = this.#ownApp(actor, slug);
    const rec = this.#version(app, version);
    if (rec.copyHold) fail("COPY_REVIEW_REQUIRED", "clear the copy hold before publishing", 409);
    if (rec.status !== "approved")
      fail("INVALID_STATE", `version is ${rec.status}, only approved can be published`, 409);
    rec.status = "published";
    app.currentPublished = version;
    this.#log(actor, "mini_app.published", { slug, version });
    return this.#view(actor, app);
  }
  /** প্রত্যাহার সব অবস্থায় খোলা — লেখা বন্ধ থাকলেও। */
  yank(actor, slug, version, body = {}) {
    this.#role(actor, "mini_app_developer", "security_operator", "super_admin");
    this.#rejectBodyActor(body);
    const app = this.#app(slug);
    if (actor.role === "mini_app_developer" && !this.#isOwner(actor, app))
      fail("NOT_FOUND", "mini-app not found", 404);
    const rec = this.#version(app, version);
    if (rec.status !== "published")
      fail("INVALID_STATE", `version is ${rec.status}, only published can be yanked`, 409);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "a reason is required to yank");
    rec.status = "yanked";
    rec.yankReason = body.reason;
    if (app.currentPublished === version) {
      const rest = [...app.versions.values()].filter((v) => v.status === "published");
      app.currentPublished = rest.length ? rest[rest.length - 1].version : null;
    }
    this.#log(actor, "mini_app.yanked", { slug, version });
    return this.#view(actor, app);
  }

  // ---- পড়া ও চালু ----
  get(actor, slug) {
    this.#actor(actor);
    const app = this.#app(slug);
    this.#visible(actor, app);
    return this.#view(actor, app);
  }
  list(actor) {
    this.#actor(actor);
    const apps = [...this.apps.values()]
      .filter((a) => {
        try { this.#visible(actor, a); return true; } catch { return false; }
      })
      .map((a) => this.#view(actor, a));
    return { apps, total: apps.length, runtimeBound: Boolean(this.runtimePort) };
  }
  async launch(actor, slug, body = {}) {
    this.#actor(actor); this.#rejectBodyActor(body);
    const app = this.#app(slug);
    // ব্যক্তিগত অ্যাপ শুধু মালিক-ভাড়াটে চালু করতে পারে; কর্মীও নয়।
    if (app.visibility === "private" && app.ownerTenantId !== actor.tenantId)
      fail("NOT_FOUND", "mini-app not found", 404);
    // আগে প্রকাশিত সাধারণ অ্যাপ প্রত্যাহার হলে সৎ YANKED উত্তর মেলে;
    // কখনো প্রকাশিত হয়নি এমন অ্যাপ অন্য ভাড়াটের কাছে NOT_FOUND।
    if (app.visibility === "public"
      && ![...app.versions.values()].some((v) => ["published", "yanked"].includes(v.status)))
      this.#visible(actor, app);
    const version = body.version ?? app.currentPublished;
    const rec = version ? app.versions.get(version) : null;
    if (!rec) {
      if ([...app.versions.values()].some((v) => v.status === "yanked"))
        fail("MINI_APP_YANKED", "this mini-app has been withdrawn", 409);
      fail("NOT_PUBLISHED", "mini-app has no published version", 409);
    }
    if (rec.status === "yanked")
      fail("MINI_APP_YANKED", "this mini-app version has been withdrawn", 409);
    if (rec.status !== "published")
      fail("NOT_PUBLISHED", "only a published version can be launched", 409);
    if (body.idempotencyKey !== undefined && !isText(body.idempotencyKey, 1, 120))
      fail("VALIDATION", "idempotencyKey must be 1-120 chars");
    const idemKey = body.idempotencyKey ? `${actor.tenantId}:${actor.actorId}:${body.idempotencyKey}` : null;
    const hash = `${slug}@${rec.version}`;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prev = this.idempotency.get(idemKey);
      if (prev.hash !== hash)
        fail("IDEMPOTENCY_CONFLICT", "same key, different mini-app or version", 409);
      return structuredClone(prev.result);
    }
    const record = (outcome, code = null) =>
      this.launches.push({ seq: this.launches.length + 1, tenantId: actor.tenantId,
        actorId: actor.actorId, slug, version: rec.version, outcome, code });
    if (!this.runtimePort || typeof this.runtimePort.launch !== "function") {
      record("failed", "RUNTIME_UNBOUND");
      this.#log(actor, "mini_app.launch_unbound", { slug, version: rec.version });
      fail("RUNTIME_UNBOUND", "mini-app runtime port is not bound", 503);
    }
    let result;
    try {
      result = await this.runtimePort.launch({
        tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role,
        slug, version: rec.version, entryPageId: rec.manifest.entryPageId,
        manifest: structuredClone(rec.manifest),
      });
    } catch {
      record("failed", "RUNTIME_FAILED");
      this.#log(actor, "mini_app.launch_failed", { slug, version: rec.version });
      fail("RUNTIME_FAILED", "runtime port failed", 502);
    }
    if (!result || !isText(result.sessionId, 1, 200)) {
      record("failed", "RUNTIME_FAILED");
      fail("RUNTIME_FAILED", "runtime port returned no session", 502);
    }
    record("launched");
    this.#log(actor, "mini_app.launched", { slug, version: rec.version });
    const out = {
      slug, version: rec.version, entryPageId: rec.manifest.entryPageId,
      sessionId: result.sessionId, state: "launched",
    };
    if (idemKey) this.idempotency.set(idemKey, { hash, result: structuredClone(out) });
    return out;
  }

  // ---- পরিচালনা ----
  setWrites(actor, body = {}) {
    this.#role(actor, "super_admin"); this.#rejectBodyActor(body);
    if (typeof body.enabled !== "boolean") fail("VALIDATION", "enabled must be a boolean");
    this.writesEnabled = body.enabled;
    this.#log(actor, "mini_app.writes_toggled", { enabled: body.enabled });
    return { writesEnabled: this.writesEnabled };
  }
  auditTrail(actor) {
    this.#role(actor, "security_operator", "super_admin");
    return { events: structuredClone(this.audit), total: this.audit.length };
  }
  stats(actor) {
    this.#role(actor, "security_operator", "super_admin");
    const byStatus = Object.fromEntries(VERSION_STATES.map((s) => [s, 0]));
    let copyHolds = 0;
    for (const a of this.apps.values())
      for (const v of a.versions.values()) {
        byStatus[v.status] += 1;
        if (v.copyHold) copyHolds += 1;
      }
    return {
      apps: this.apps.size, byStatus, copyHolds,
      launches: this.launches.length,
      runtimeBound: Boolean(this.runtimePort),
      writesEnabled: this.writesEnabled,
      customers: 0, revenue: 0, pilot: 0,
    };
  }
}
export const createMiniAppStructureService = (opts) => new MiniAppStructureService(opts);
