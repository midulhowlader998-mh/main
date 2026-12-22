// ধাপ ৭২২–৭২৫ খসড়া ছবি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও মালিকানার
// নিয়মই চুক্তি। সংস্করণের অবস্থা: draft -> in_review ->
// approved|rejected; নতুন অনুমোদনে আগের অনুমোদিত superseded,
// সংরক্ষণাগারে archived। অনুমোদন ছাড়া বাস্তবায়নের দরজা
// (gate-check) বন্ধ; অনুমোদনের পর নতুন সংস্করণ এলে পুরোনো
// অনুমোদনে দরজা খোলে না। ছবি তোলা/আপলোডের পোর্ট অসংযুক্ত:
// attachImage সবসময় সৎ ৫০৩, স্ক্রিনশট কখনো বানানো হয় না।
// সব সত্তা ভাড়াটে-বাঁধা; সুপার-অ্যাডমিনও অন্য ভাড়াটেতে ঢোকেন না।
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import {
  CHANGE_KINDS, COMPONENT_TYPES, validateMockupSpec, specFingerprint,
  diffSpecs, compareVersion,
} from "./spec.js";

export const ROLES = Object.freeze(["developer", "member", "reviewer", "super_admin"]);
const BODY_ACTOR_FIELDS = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "ownerId",
  "owner_id", "authorId", "author_id", "status", "approved", "approverId",
  "approver_id", "reviewerId", "screenshot", "imageUrl", "image_url",
];
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

export class MockupService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = () => randomUUID(),
    writesEnabled = true,
    imagePort = null, // ছবি তোলা/আপলোডের পোর্ট; অযুক্ত = সৎ ৫০৩
    maxMockupsPerTenant = 200,
    maxVersionsPerMockup = 50,
    maxCommentsPerVersion = 500,
  } = {}) {
    this.now = now; this.idGen = idGen; this.writesEnabled = writesEnabled;
    this.imagePort = imagePort;
    this.maxMockupsPerTenant = maxMockupsPerTenant;
    this.maxVersionsPerMockup = maxVersionsPerMockup;
    this.maxCommentsPerVersion = maxCommentsPerVersion;
    this.mockups = new Map(); // `${tenantId}:${slug}` -> mockup
    this.idempotency = new Map();
    this.audit = [];
    this.seq = 0;
  }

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
    if (!this.writesEnabled) fail("MODULE_DISABLED", "new mockup writes are disabled", 503);
  }
  #log(actor, action, detail) {
    this.audit.push({
      seq: ++this.seq, at: this.now(), tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail,
    });
  }
  // ভাড়াটে-বাঁধা খোঁজ: অন্য ভাড়াটের খসড়া নেই বলেই উত্তর।
  #mockup(actor, slug) {
    const m = this.mockups.get(`${actor.tenantId}:${slug}`);
    if (!m) fail("NOT_FOUND", "mockup not found", 404);
    return m;
  }
  #version(mockup, version) {
    const v = mockup.versions.get(version);
    if (!v) fail("NOT_FOUND", `no version ${version}`, 404);
    return v;
  }
  #latest(mockup) {
    return [...mockup.versions.values()].at(-1) ?? null;
  }
  #approvedVersion(mockup) {
    return [...mockup.versions.values()].find((v) => v.status === "approved") ?? null;
  }
  // সদস্য শুধু অনুমোদিত সংস্করণ দেখেন; খসড়া/পর্যালোচনাধীন নয়।
  #visibleVersion(actor, mockup, rec) {
    if (actor.role === "member" && rec.status !== "approved")
      fail("NOT_FOUND", "mockup not found", 404);
  }
  #validateOrFail(spec) {
    const v = validateMockupSpec(spec);
    if (v.ok) return;
    if (v.errors.some((e) => e.includes("not allowed") || e.includes("dangerous")
      || e.includes("fake success")))
      fail("DECLARATIVE_ONLY", v.errors.join("; "), 422, { errors: v.errors });
    fail("INVALID_SPEC", v.errors.join("; "), 422, { errors: v.errors });
  }

  criteria(actor) {
    this.#actor(actor);
    return {
      changeKinds: structuredClone(CHANGE_KINDS),
      componentTypes: [...COMPONENT_TYPES],
      requiredViewports: ["mobile", "desktop"],
      requiredStates: ["ready", "empty", "loading", "error"],
      requiredLocales: ["bn", "en"],
      imagePort: this.imagePort ? "bound" : "unbound_pending",
      screenshotAvailable: false,
    };
  }

  #addVersion(actor, mockup, spec) {
    if (mockup.versions.has(spec.version))
      fail("VERSION_IMMUTABLE", `version already exists: ${spec.version}`, 409);
    if (mockup.versions.size >= this.maxVersionsPerMockup)
      fail("LIMIT_REACHED", "version limit reached", 409);
    for (const existing of mockup.versions.keys())
      if (compareVersion(spec.version, existing) <= 0)
        fail("VERSION_NOT_NEWER", `version ${spec.version} must exceed ${existing}`, 409);
    mockup.versions.set(spec.version, {
      version: spec.version, spec: structuredClone(spec),
      fingerprint: specFingerprint(spec), status: "draft",
      authorId: actor.actorId, createdAt: this.now(),
      review: null, comments: [],
      screenshot: null, screenshotState: "unbound_pending", isScreenshot: false,
    });
  }
  createMockup(actor, body = {}) {
    this.#role(actor, "developer"); this.#rejectBodyActor(body); this.#writes();
    const { idempotencyKey, ...spec } = body ?? {};
    if (idempotencyKey !== undefined && !isText(idempotencyKey, 1, 120))
      fail("VALIDATION", "idempotencyKey must be 1-120 chars");
    this.#validateOrFail(spec);
    const payloadHash = specFingerprint(spec);
    if (idempotencyKey) {
      const prior = this.idempotency.get(`${actor.tenantId}:${idempotencyKey}`);
      if (prior) {
        if (prior.hash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", "same idempotency key with different details", 409);
        return structuredClone(prior.result);
      }
    }
    const key = `${actor.tenantId}:${spec.slug}`;
    if (this.mockups.has(key)) fail("DUPLICATE_SLUG", `slug taken: ${spec.slug}`, 409);
    const mine = [...this.mockups.values()].filter((m) => m.tenantId === actor.tenantId).length;
    if (mine >= this.maxMockupsPerTenant) fail("LIMIT_REACHED", "mockup limit reached", 409);
    const mockup = {
      slug: spec.slug, tenantId: actor.tenantId, ownerId: actor.actorId,
      targetKey: spec.targetKey, changeKind: spec.changeKind,
      archived: false, versions: new Map(),
    };
    this.mockups.set(key, mockup);
    try { this.#addVersion(actor, mockup, spec); }
    catch (e) { this.mockups.delete(key); throw e; }
    this.#log(actor, "mockup.created", { slug: spec.slug, version: spec.version, targetKey: spec.targetKey });
    const result = this.#view(actor, mockup);
    if (idempotencyKey)
      this.idempotency.set(`${actor.tenantId}:${idempotencyKey}`,
        { hash: payloadHash, result: structuredClone(result) });
    return result;
  }
  addVersion(actor, slug, spec = {}) {
    this.#role(actor, "developer"); this.#rejectBodyActor(spec); this.#writes();
    const mockup = this.#mockup(actor, slug);
    if (mockup.ownerId !== actor.actorId) fail("NOT_FOUND", "mockup not found", 404);
    if (mockup.archived) fail("INVALID_STATE", "archived mockup takes no new versions", 409);
    this.#validateOrFail(spec);
    if (spec.slug !== slug) fail("INVALID_SPEC", "slug must match the mockup", 422);
    if (spec.targetKey !== mockup.targetKey)
      fail("INVALID_SPEC", "targetKey cannot change between versions", 422);
    if (spec.changeKind !== mockup.changeKind)
      fail("INVALID_SPEC", "changeKind cannot change between versions", 422);
    this.#addVersion(actor, mockup, spec);
    this.#log(actor, "mockup.version_created", { slug, version: spec.version });
    return this.#view(actor, mockup);
  }

  submitForReview(actor, slug, version) {
    this.#role(actor, "developer"); this.#writes();
    const mockup = this.#mockup(actor, slug);
    if (mockup.ownerId !== actor.actorId) fail("NOT_FOUND", "mockup not found", 404);
    if (mockup.archived) fail("INVALID_STATE", "archived mockup cannot be submitted", 409);
    const rec = this.#version(mockup, version);
    if (!["draft", "rejected"].includes(rec.status))
      fail("INVALID_STATE", `cannot submit from status ${rec.status}`, 409);
    rec.status = "in_review";
    this.#log(actor, "mockup.submitted", { slug, version });
    return this.#view(actor, mockup);
  }

  reviewMockup(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION", "review body is required");
    this.#rejectBodyActor(body);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION", "decision must be approved or rejected");
    // প্রত্যাখ্যান নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে; অনুমোদন নয়।
    if (body.decision === "approved") this.#writes();
    const mockup = this.#mockup(actor, slug);
    const rec = this.#version(mockup, version);
    if (rec.authorId === actor.actorId || mockup.ownerId === actor.actorId)
      fail("SELF_REVIEW", "author cannot approve own mockup", 403);
    if (rec.status !== "in_review")
      fail("INVALID_STATE", `cannot review from status ${rec.status}`, 409);
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED", "rejection requires a reason");
    if (body.decision === "approved") {
      const unresolved = rec.comments.filter((c) => !c.deleted && !c.resolved).length;
      if (unresolved > 0)
        fail("COMMENTS_UNRESOLVED",
          `${unresolved} unresolved comment(s) block approval`, 409, { unresolved });
    }
    if (body.decision === "approved") {
      // একই লক্ষ্যের আগের অনুমোদন প্রতিস্থাপিত: কার্যকর কোনটি স্পষ্ট।
      for (const other of this.mockups.values()) {
        if (other.tenantId !== actor.tenantId || other.targetKey !== mockup.targetKey) continue;
        for (const v of other.versions.values())
          if (v.status === "approved" && v !== rec) {
            v.status = "superseded";
            this.#log(actor, "mockup.superseded",
              { slug: other.slug, version: v.version, bySlug: slug, byVersion: version });
          }
      }
    }
    rec.status = body.decision;
    rec.review = {
      reviewerId: actor.actorId, decision: body.decision,
      reason: body.reason ?? null, at: this.now(),
    };
    this.#log(actor, `mockup.${body.decision}`, { slug, version, targetKey: mockup.targetKey });
    return this.#view(actor, mockup);
  }

  archiveMockup(actor, slug, body = {}) {
    this.#role(actor, "developer", "super_admin"); this.#rejectBodyActor(body);
    const mockup = this.#mockup(actor, slug);
    if (actor.role === "developer" && mockup.ownerId !== actor.actorId)
      fail("NOT_FOUND", "mockup not found", 404);
    if (mockup.archived) fail("INVALID_STATE", "mockup is already archived", 409);
    mockup.archived = true;
    for (const v of mockup.versions.values())
      if (v.status === "approved") v.status = "archived";
    this.#log(actor, "mockup.archived", { slug });
    return this.#view(actor, mockup);
  }

  // মন্তব্য নির্দিষ্ট পর্দা/উপাদানে আটকানো; মুছলে ইতিহাস থাকে।
  addComment(actor, slug, version, body = {}) {
    this.#actor(actor); this.#rejectBodyActor(body); this.#writes();
    const mockup = this.#mockup(actor, slug);
    const rec = this.#version(mockup, version);
    this.#visibleVersion(actor, mockup, rec);
    if (mockup.archived || ["superseded", "archived"].includes(rec.status))
      fail("INVALID_STATE", "comments are closed on this version", 409);
    if (!isText(body.body, 1, 2000)) fail("VALIDATION", "comment body is required (1-2000 chars)");
    const screen = rec.spec.screens.find((s) => s.id === body.screenId);
    if (!screen) fail("VALIDATION", "screenId must name a screen in this version");
    if (body.componentId !== undefined && body.componentId !== null
      && !screen.components.some((c) => c.id === body.componentId))
      fail("VALIDATION", "componentId must name a component on that screen");
    if (rec.comments.length >= this.maxCommentsPerVersion)
      fail("LIMIT_REACHED", "comment limit reached", 409);
    const comment = {
      id: this.idGen(), screenId: body.screenId,
      componentId: body.componentId ?? null, body: body.body,
      authorId: actor.actorId, role: actor.role,
      resolved: false, resolvedBy: null, deleted: false, createdAt: this.now(),
    };
    rec.comments.push(comment);
    this.#log(actor, "mockup.comment_added", { slug, version, commentId: comment.id, screenId: comment.screenId });
    return this.#commentView(comment);
  }
  #commentView(c) {
    return {
      id: c.id, screenId: c.screenId, componentId: c.componentId,
      body: c.deleted ? null : c.body, authorId: c.authorId, role: c.role,
      resolved: c.resolved, resolvedBy: c.resolvedBy,
      deleted: c.deleted, createdAt: c.createdAt,
    };
  }
  listComments(actor, slug, version) {
    this.#actor(actor);
    const mockup = this.#mockup(actor, slug);
    const rec = this.#version(mockup, version);
    this.#visibleVersion(actor, mockup, rec);
    const comments = rec.comments.map((c) => this.#commentView(c));
    return {
      slug, version, comments, total: comments.length,
      unresolved: comments.filter((c) => !c.deleted && !c.resolved).length,
    };
  }
  #comment(actor, slug, version, commentId) {
    const mockup = this.#mockup(actor, slug);
    const rec = this.#version(mockup, version);
    this.#visibleVersion(actor, mockup, rec);
    const comment = rec.comments.find((c) => c.id === commentId);
    if (!comment) fail("NOT_FOUND", "comment not found", 404);
    return { mockup, rec, comment };
  }
  resolveComment(actor, slug, version, commentId) {
    this.#actor(actor); this.#writes();
    const { mockup, comment } = this.#comment(actor, slug, version, commentId);
    const allowed = comment.authorId === actor.actorId
      || mockup.ownerId === actor.actorId
      || ["reviewer", "super_admin"].includes(actor.role);
    if (!allowed) fail("FORBIDDEN", "only the comment author, mockup author or a reviewer can resolve", 403);
    if (comment.deleted) fail("INVALID_STATE", "a removed comment cannot be resolved", 409);
    comment.resolved = true; comment.resolvedBy = actor.actorId;
    this.#log(actor, "mockup.comment_resolved", { slug, version, commentId });
    return this.#commentView(comment);
  }
  deleteComment(actor, slug, version, commentId) {
    this.#actor(actor); // নিজের মন্তব্য সরানো লেখা-বন্ধেও চলে
    const { comment } = this.#comment(actor, slug, version, commentId);
    if (comment.authorId !== actor.actorId && actor.role !== "super_admin")
      fail("FORBIDDEN", "only the comment author or super admin can remove it", 403);
    comment.deleted = true; comment.body = null; // ইতিহাস থাকে, লেখা থাকে না
    this.#log(actor, "mockup.comment_deleted", { slug, version, commentId });
    return this.#commentView(comment);
  }

  // অনুমোদন-আগে-কোড দরজা: অনুমোদিত ও সর্বশেষ সংস্করণ ছাড়া বন্ধ।
  gateCheck(actor, body = {}) {
    this.#actor(actor); this.#rejectBodyActor(body);
    let mockup = null;
    if (isText(body.slug, 1, 60)) mockup = this.#mockup(actor, body.slug);
    else if (isText(body.targetKey, 1, 120)) {
      const candidates = [...this.mockups.values()]
        .filter((m) => m.tenantId === actor.tenantId && m.targetKey === body.targetKey && !m.archived);
      mockup = candidates.find((m) => this.#approvedVersion(m)) ?? candidates[0] ?? null;
      if (!mockup)
        fail("MOCKUP_NOT_APPROVED",
          `no mockup exists for ${body.targetKey}; implementation cannot start`, 409,
          { targetKey: body.targetKey, allowed: false });
    } else fail("VALIDATION", "slug or targetKey is required");
    if (mockup.archived)
      fail("MOCKUP_NOT_APPROVED", "mockup is archived; implementation cannot start", 409,
        { slug: mockup.slug, allowed: false });
    const kind = CHANGE_KINDS.find((c) => c.code === mockup.changeKind);
    const approved = this.#approvedVersion(mockup);
    // সদস্যের কাছে অনুমোদনহীন খসড়ার অস্তিত্বও ফাঁস হয় না।
    if (actor.role === "member" && !approved)
      fail("NOT_FOUND", "mockup not found", 404);
    const latest = this.#latest(mockup);
    if (!approved)
      fail("MOCKUP_NOT_APPROVED",
        `no approved version of ${mockup.slug}; implementation cannot start`, 409,
        { slug: mockup.slug, latestVersion: latest?.version ?? null,
          latestStatus: latest?.status ?? null, allowed: false });
    if (latest && latest.version !== approved.version)
      fail("REQUIREMENTS_CHANGED",
        `version ${latest.version} came after approved ${approved.version}; it must be approved first`,
        409, { slug: mockup.slug, approvedVersion: approved.version,
          latestVersion: latest.version, latestStatus: latest.status, allowed: false });
    this.#log(actor, "mockup.gate_allowed", { slug: mockup.slug, version: approved.version });
    return {
      allowed: true, slug: mockup.slug, targetKey: mockup.targetKey,
      changeKind: mockup.changeKind, mockupRequired: kind?.mockupRequired ?? true,
      approvedVersion: approved.version,
      approvedBy: approved.review?.reviewerId ?? null,
      fingerprint: approved.fingerprint,
      screenshot: null, screenshotState: "unbound_pending", isScreenshot: false,
    };
  }

  // ছবির পোর্ট অসংযুক্ত: আপলোড/তোলা দুটোই সৎ ৫০৩, কিছু সংরক্ষণ নয়।
  async attachImage(actor, slug, version, body = {}) {
    this.#actor(actor); this.#rejectBodyActor(body);
    const mockup = this.#mockup(actor, slug);
    const rec = this.#version(mockup, version);
    this.#visibleVersion(actor, mockup, rec);
    if (!this.imagePort)
      fail("IMAGE_PORT_UNBOUND",
        "image capture/upload is not connected; no image was created or stored and no fake screenshot is provided",
        503, { slug, version, screenshot: null, screenshotState: "unbound_pending", isScreenshot: false });
    const verdict = await this.imagePort({
      tenantId: actor.tenantId, slug, version, fingerprint: rec.fingerprint,
    });
    if (!verdict || verdict.stored !== true || verdict.fingerprint !== rec.fingerprint
      || !isText(verdict.imageRef, 1, 200))
      fail("IMAGE_PORT_UNBOUND",
        "image port did not return a stored image for this exact version; nothing was attached",
        503, { slug, version, screenshot: null, screenshotState: "unbound_pending", isScreenshot: false });
    rec.screenshot = verdict.imageRef; rec.screenshotState = "stored";
    this.#log(actor, "mockup.image_attached", { slug, version });
    return { slug, version, screenshot: rec.screenshot, screenshotState: "stored", isScreenshot: true };
  }

  compareVersions(actor, slug, fromVersion, toVersion) {
    this.#actor(actor);
    const mockup = this.#mockup(actor, slug);
    const from = this.#version(mockup, fromVersion);
    const to = this.#version(mockup, toVersion);
    this.#visibleVersion(actor, mockup, from);
    this.#visibleVersion(actor, mockup, to);
    return { slug, ...diffSpecs(from.spec, to.spec) };
  }

  #versionView(actor, mockup, rec) {
    return {
      version: rec.version, status: rec.status,
      titleBn: rec.spec.titleBn, titleEn: rec.spec.titleEn,
      purposeBn: rec.spec.purposeBn ?? null, purposeEn: rec.spec.purposeEn ?? null,
      changeKind: rec.spec.changeKind, targetKey: rec.spec.targetKey,
      screens: structuredClone(rec.spec.screens),
      fingerprint: rec.fingerprint, authorId: rec.authorId,
      review: structuredClone(rec.review),
      unresolvedComments: rec.comments.filter((c) => !c.deleted && !c.resolved).length,
      commentCount: rec.comments.length,
      screenshot: rec.screenshot, screenshotState: rec.screenshotState,
      isScreenshot: rec.isScreenshot,
    };
  }
  #view(actor, mockup) {
    const versions = [...mockup.versions.values()]
      .filter((v) => actor.role !== "member" || v.status === "approved")
      .map((v) => this.#versionView(actor, mockup, v));
    const approved = this.#approvedVersion(mockup);
    const latest = this.#latest(mockup);
    return {
      slug: mockup.slug, targetKey: mockup.targetKey,
      changeKind: mockup.changeKind, archived: mockup.archived,
      ownerId: mockup.ownerId,
      approvedVersion: approved?.version ?? null,
      latestVersion: latest?.version ?? null,
      gateAllowed: Boolean(approved && latest && approved.version === latest.version
        && !mockup.archived),
      versions,
    };
  }
  listMockups(actor, { targetKey, status } = {}) {
    this.#actor(actor);
    const out = [];
    for (const mockup of this.mockups.values()) {
      if (mockup.tenantId !== actor.tenantId) continue;
      if (targetKey && mockup.targetKey !== targetKey) continue;
      const view = this.#view(actor, mockup);
      if (actor.role === "member" && view.versions.length === 0) continue;
      if (status && !view.versions.some((v) => v.status === status)) continue;
      out.push(view);
    }
    out.sort((a, b) => a.slug.localeCompare(b.slug));
    return { mockups: out, total: out.length };
  }
  getMockup(actor, slug) {
    this.#actor(actor);
    const mockup = this.#mockup(actor, slug);
    const view = this.#view(actor, mockup);
    if (actor.role === "member" && view.versions.length === 0)
      fail("NOT_FOUND", "mockup not found", 404);
    return view;
  }

  auditTrail(actor) {
    this.#role(actor, "super_admin");
    const entries = this.audit.filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries), total: entries.length, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    let approved = 0, inReview = 0, draft = 0, superseded = 0, comments = 0, unresolved = 0;
    const mine = [...this.mockups.values()].filter((m) => m.tenantId === actor.tenantId);
    for (const m of mine)
      for (const v of m.versions.values()) {
        if (v.status === "approved") approved++;
        if (v.status === "in_review") inReview++;
        if (v.status === "draft") draft++;
        if (v.status === "superseded") superseded++;
        comments += v.comments.length;
        unresolved += v.comments.filter((c) => !c.deleted && !c.resolved).length;
      }
    return {
      mockups: mine.length, approvedVersions: approved,
      inReviewVersions: inReview, draftVersions: draft,
      supersededVersions: superseded, comments, unresolvedComments: unresolved,
      imagePort: this.imagePort ? "bound" : "unbound_pending",
      screenshotsStored: 0, auditChain: false,
      customers: 0, revenueMinor: 0, pilotSites: 0,
    };
  }
}
