import { MiniAppError } from "./errors.js";
import { validateManifest, addedScopes } from "./manifest.js";
import { compareSemver } from "./semver.js";
const fail = (c, m) => { throw new MiniAppError(c, m); };

/**
 * In-memory reference registry. Production swaps the Maps for the tables in
 * migrations/; the state machines here are the contract:
 *   version: draft -> submitted -> in_review -> approved -> published
 *                                  \-> rejected        \-> yanked
 *   app kill-switch (ops): killed apps cannot launch or be installed,
 *   regardless of version state, until revived.
 * Versions are immutable and must strictly increase. No self-review.
 * Nothing here fakes a review, publish, or launch: every transition is
 * checked against the current state and recorded in the audit log.
 */
export const VERSION_STATES = Object.freeze([
  "draft", "submitted", "in_review", "approved", "rejected", "published", "yanked",
]);

export class MiniAppRegistry {
  constructor({ now = () => new Date().toISOString(), platformVersion = "1.0.0" } = {}) {
    this.now = now; this.platformVersion = platformVersion;
    this.apps = new Map(); this.audit = [];
    this.platformKilled = null; // {actorId, reason, at} when the whole platform is off
  }
  #log(actorId, action, slug, detail = {}) {
    this.audit.push({ at: this.now(), actorId, action, slug, ...detail });
  }
  auditLog() { return structuredClone(this.audit); }
  #app(slug) { const a = this.apps.get(slug); if (!a) fail("NOT_FOUND", `no mini-app: ${slug}`); return a; }
  #owned(publisherId, slug) {
    const a = this.#app(slug);
    if (a.publisherId !== publisherId) fail("FORBIDDEN", "not the app publisher");
    return a;
  }
  #version(app, version) {
    const v = app.versions.get(version);
    if (!v) fail("NOT_FOUND", `no version ${version} of ${app.slug}`);
    return v;
  }

  createApp(publisherId, manifest) {
    if (!publisherId) fail("INVALID_PUBLISHER", "publisherId is required");
    const v = validateManifest(manifest);
    if (!v.ok) fail("INVALID_MANIFEST", v.errors.join("; "));
    if (this.apps.has(manifest.slug)) fail("DUPLICATE_SLUG", `slug taken: ${manifest.slug}`);
    const app = {
      slug: manifest.slug, publisherId, createdAt: this.now(),
      currentVersion: null, publishedHistory: [], versions: new Map(), killed: null,
    };
    this.apps.set(manifest.slug, app);
    this.#addVersion(app, manifest);
    this.#log(publisherId, "app.created", app.slug, { version: manifest.version });
    return this.getApp(app.slug);
  }
  #addVersion(app, manifest) {
    if (app.versions.has(manifest.version)) fail("VERSION_IMMUTABLE", `version already exists: ${manifest.version}`);
    for (const existing of app.versions.keys())
      if (compareSemver(manifest.version, existing) <= 0)
        fail("VERSION_NOT_NEWER", `version ${manifest.version} must exceed ${existing}`);
    app.versions.set(manifest.version, {
      manifest: structuredClone(manifest), status: "draft",
      createdAt: this.now(), review: null,
    });
  }
  submitVersion(publisherId, slug, manifest) {
    const app = this.#owned(publisherId, slug);
    const v = validateManifest(manifest);
    if (!v.ok) fail("INVALID_MANIFEST", v.errors.join("; "));
    if (manifest.slug !== slug) fail("MANIFEST_MISMATCH", "manifest slug must match the app");
    this.#addVersion(app, manifest);
    this.#log(publisherId, "version.created", slug, { version: manifest.version });
    return this.getApp(slug);
  }

  submitForReview(publisherId, slug, version) {
    const app = this.#owned(publisherId, slug);
    const rec = this.#version(app, version);
    if (!["draft", "rejected"].includes(rec.status))
      fail("INVALID_TRANSITION", `cannot submit for review from ${rec.status}`);
    rec.status = "submitted"; rec.review = null;
    this.#log(publisherId, "version.submitted", slug, { version });
    return this.getApp(slug);
  }
  startReview(slug, version, { reviewerId }) {
    const app = this.#app(slug);
    if (reviewerId === app.publisherId) fail("SELF_REVIEW", "publisher cannot review own app");
    const rec = this.#version(app, version);
    if (rec.status !== "submitted") fail("INVALID_TRANSITION", `cannot start review from ${rec.status}`);
    rec.status = "in_review";
    this.#log(reviewerId, "version.in_review", slug, { version });
    return this.getApp(slug);
  }
  review(slug, version, { reviewerId, decision, reason = null }) {
    const app = this.#app(slug);
    if (reviewerId === app.publisherId) fail("SELF_REVIEW", "publisher cannot review own app");
    const rec = this.#version(app, version);
    if (!["submitted", "in_review"].includes(rec.status))
      fail("INVALID_TRANSITION", `cannot review from status ${rec.status}`);
    if (!["approved", "rejected"].includes(decision)) fail("INVALID_DECISION", "decision must be approved or rejected");
    if (decision === "rejected" && !reason) fail("REASON_REQUIRED", "rejection requires a reason");
    // Scope expansion over the currently published version is flagged on the
    // review record so a reviewer (and later, consent) cannot miss it.
    const current = app.currentVersion ? app.versions.get(app.currentVersion).manifest : null;
    const expansion = current ? addedScopes(current, rec.manifest) : [];
    rec.status = decision;
    rec.review = { reviewerId, decision, reason, at: this.now(), addedScopes: expansion };
    this.#log(reviewerId, `version.${decision}`, slug, { version, addedScopes: expansion });
    return this.getApp(slug);
  }
  publish(publisherId, slug, version) {
    const app = this.#owned(publisherId, slug);
    if (app.killed) fail("APP_KILLED", `app is kill-switched: ${app.killed.reason}`);
    const rec = this.#version(app, version);
    if (rec.status !== "approved") fail("INVALID_TRANSITION", `cannot publish from ${rec.status}; approval required`);
    if (app.currentVersion && compareSemver(version, app.currentVersion) <= 0)
      fail("VERSION_NOT_NEWER", "published version must exceed current published version");
    rec.status = "published";
    app.currentVersion = version;
    app.publishedHistory.push(version);
    this.#log(publisherId, "version.published", slug, { version });
    return this.getApp(slug);
  }
  /** Yank a published version (bad release). Rolls current back if it was current. */
  yankVersion(slug, version, { actorId, reason }) {
    if (!reason) fail("REASON_REQUIRED", "yank requires a reason");
    const app = this.#app(slug);
    const rec = this.#version(app, version);
    if (rec.status !== "published") fail("INVALID_TRANSITION", `cannot yank from ${rec.status}`);
    rec.status = "yanked"; rec.yank = { actorId, reason, at: this.now() };
    if (app.currentVersion === version) {
      const fallback = [...app.publishedHistory].reverse()
        .find((v) => app.versions.get(v).status === "published");
      app.currentVersion = fallback ?? null;
    }
    this.#log(actorId, "version.yanked", slug, { version, reason, currentVersion: app.currentVersion });
    return this.getApp(slug);
  }

  // ---- kill-switch -------------------------------------------------------
  killApp(slug, { actorId, reason }) {
    if (!actorId || !reason) fail("REASON_REQUIRED", "kill-switch requires actorId and reason");
    const app = this.#app(slug);
    if (app.killed) fail("ALREADY_KILLED", `already kill-switched: ${app.killed.reason}`);
    app.killed = { actorId, reason, at: this.now() };
    this.#log(actorId, "app.killed", slug, { reason });
    return this.getApp(slug);
  }
  reviveApp(slug, { actorId, reason }) {
    if (!actorId || !reason) fail("REASON_REQUIRED", "revive requires actorId and reason");
    const app = this.#app(slug);
    if (!app.killed) fail("NOT_KILLED", "app is not kill-switched");
    app.killed = null;
    this.#log(actorId, "app.revived", slug, { reason });
    return this.getApp(slug);
  }
  setPlatformKillSwitch({ actorId, reason, killed }) {
    if (!actorId || !reason) fail("REASON_REQUIRED", "platform kill-switch requires actorId and reason");
    this.platformKilled = killed ? { actorId, reason, at: this.now() } : null;
    this.#log(actorId, killed ? "platform.killed" : "platform.revived", null, { reason });
    return { platformKilled: this.platformKilled };
  }

  // ---- reads -------------------------------------------------------------
  getApp(slug) {
    const app = this.#app(slug);
    return {
      slug: app.slug, publisherId: app.publisherId, createdAt: app.createdAt,
      currentVersion: app.currentVersion, killed: app.killed ? { ...app.killed } : null,
      versions: [...app.versions.entries()].map(([version, r]) => ({
        version, status: r.status, manifest: structuredClone(r.manifest),
        review: r.review ? structuredClone(r.review) : null,
      })),
    };
  }
  /** Published, not-killed apps only — what a store listing may show. */
  listPublished({ category = null, query = null } = {}) {
    const out = [];
    for (const app of this.apps.values()) {
      if (!app.currentVersion || app.killed || this.platformKilled) continue;
      const m = app.versions.get(app.currentVersion).manifest;
      if (category && m.category !== category) continue;
      if (query && !`${m.name} ${m.description}`.toLowerCase().includes(query.toLowerCase())) continue;
      out.push({ slug: app.slug, version: app.currentVersion, name: m.name,
        description: m.description, category: m.category, scopes: [...(m.scopes ?? [])],
        optionalScopes: [...(m.optionalScopes ?? [])], entryUrl: m.entryUrl });
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  }
  /** Internal record access for the install service (same module only). */
  _record(slug) { return this.#app(slug); }
}
