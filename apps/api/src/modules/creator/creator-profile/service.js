// Creator profile service (steps 406-410): a trustworthy public
// identity for people who sell courses, ebooks, digital products or
// services — name, photo, bio, skills, published works and a
// verification badge. It is NOT a social feed: no follow graph, no
// follower count, no endless scroll exists here. Distinct from the
// creator core beside it (earnings/payouts/content, read-only), which
// has no public profile, slug, skills or verification badge — those
// gaps are this submodule. In-memory reference store; migrations/
// mirrors it in PostgreSQL (not yet run live). Actor, tenant, role and
// child/age claims come from the host session argument only.
//
// Honesty rules enforced in code:
// - Email, phone and payout details are never stored here; sending
//   them is rejected, and contact details written into profile text
//   are rejected too (privacy + child safety).
// - Followers, sales, ratings and badges cannot be set by hand:
//   such fields are rejected, never stored or shown.
// - Published works, review summary and completed-order count come
//   only from host ports and are shape-checked. An unbound port means
//   an honest empty/null, never an invented number. Income is never
//   public in any state.
// - A verification badge exists only when an ops decision is
//   confirmed by the host verification port. Unbound port = honest
//   503. Nobody can badge themselves or decide their own application.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const PROFILE_STATUSES = Object.freeze(
  ["draft", "published", "hidden", "suspended"]);
export const VERIFICATION_LEVELS = Object.freeze(
  ["identity", "organization", "qualification"]);
export const WORK_KINDS = Object.freeze(
  ["course", "ebook", "digital_product", "service", "other"]);
export const AUDIENCES = Object.freeze(
  ["all_ages", "guardian_required", "adults_only"]);
const OPS_ROLES = new Set(["ops", "institution_admin", "owner"]);
const RESERVED_SLUGS = new Set([
  "admin", "ops", "system", "support", "official", "verified", "api",
  "www", "me", "creator", "creators", "login", "signup", "help",
  "about", "settings", "account", "profile", "search", "home",
]);
const PRIVATE_FIELDS = [
  "email", "phone", "phoneNumber", "mobile", "payout", "payoutMethod",
  "bankAccount", "bkash", "nagad", "address", "homeAddress", "nid",
  "dateOfBirth", "dob",
];
const FAKE_FIELDS = [
  "followerCount", "followers", "followingCount", "salesCount",
  "buyerCount", "soldCount", "revenue", "income", "earnings", "rating",
  "ratingCount", "reviewCount", "verified", "isVerified", "badge",
  "badges", "verificationLevel", "bestSeller", "topCreator",
];
const CLAIM_RE = /official|verified|অফিসিয়াল|যাচাইকৃত|সরকারি/i;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_RE = /(?:\+?\d[\s-]?){9,}\d/;
const HTML_RE = /<\/?[a-z][^>]*>/i;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,59}$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
export const MAX_SKILLS = 20;
export const MAX_LINKS = 5;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function rejectForbiddenFields(input) {
  if (!input || typeof input !== "object") return;
  for (const f of PRIVATE_FIELDS)
    if (input[f] !== undefined) fail("PRIVATE_FIELD_FORBIDDEN");
  for (const f of FAKE_FIELDS)
    if (input[f] !== undefined) fail("FAKE_FIELD_FORBIDDEN");
}
// Plain profile text: no HTML, no contact details, no badge claims
// (claims only where checked). Whitespace is normalised.
function cleanText(v, max, { claimCheck = false } = {}) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  if (HTML_RE.test(t)) fail("VALIDATION");
  if (EMAIL_RE.test(t) || PHONE_RE.test(t)) fail("CONTACT_IN_TEXT");
  if (claimCheck && CLAIM_RE.test(t)) fail("CLAIM_WORD_FORBIDDEN");
  return t;
}
function optText(v, max, opts) {
  if (v === undefined || v === null) return null;
  return cleanText(v, max, opts);
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
// Opaque host reference (photo/evidence in the files module). URLs are
// rejected: a raw link must never become the stored address.
function optOpaqueRef(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim();
  if (!t || t.length > 500 || /^[a-z][a-z0-9+.-]*:/i.test(t) ||
      t.startsWith("//") || t.includes("..") || t.includes("\\") ||
      /\s/.test(t)) fail("VALIDATION");
  return t;
}
function reqSlug(v) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().toLowerCase();
  if (!SLUG_RE.test(t) || t.endsWith("-") || t.includes("--"))
    fail("VALIDATION");
  if (RESERVED_SLUGS.has(t)) fail("SLUG_RESERVED");
  return t;
}
function cleanSkills(v) {
  if (!Array.isArray(v)) fail("VALIDATION");
  if (v.length > MAX_SKILLS) fail("LIMIT_EXCEEDED");
  const seen = new Set();
  return v.map((s) => {
    if (!s || typeof s !== "object") fail("VALIDATION");
    const bn = cleanText(s.bn, 80);
    const en = cleanText(s.en, 80);
    const key = en.toLowerCase();
    if (seen.has(key)) fail("VALIDATION");
    seen.add(key);
    return { bn, en };
  });
}
function cleanLanguages(v) {
  if (!Array.isArray(v) || v.length > 10) fail("VALIDATION");
  return v.map((l) => {
    if (typeof l !== "string" || !/^[a-z]{2,3}$/.test(l)) fail("VALIDATION");
    return l;
  });
}
function cleanLinks(v) {
  if (!Array.isArray(v)) fail("VALIDATION");
  if (v.length > MAX_LINKS) fail("LIMIT_EXCEEDED");
  return v.map((l) => {
    if (!l || typeof l !== "object") fail("VALIDATION");
    const label = cleanText(l.label, 60);
    if (typeof l.url !== "string" || l.url.length > 500) fail("VALIDATION");
    let u;
    try { u = new URL(l.url); } catch { fail("VALIDATION"); }
    if (u.protocol !== "https:" || u.username || u.password)
      fail("VALIDATION");
    return { label, url: u.toString() };
  });
}

export class CreatorProfileService {
  constructor({ auditSink = null, works = null, reviews = null,
    sales = null, verification = null, now = () => Date.now(),
    slugQuarantineMs = 90 * 24 * 60 * 60 * 1000 } = {}) {
    if (!Number.isSafeInteger(slugQuarantineMs) || slugQuarantineMs < 0)
      fail("VALIDATION");
    this.auditSink = auditSink;
    this.works = works;           // port: published works of a creator
    this.reviews = reviews;       // port: review summary
    this.sales = sales;           // port: completed-order count only
    this.verification = verification; // port: evidence confirmation
    this.now = now;
    this.slugQuarantineMs = slugQuarantineMs;
    this.state = {
      profiles: [], verifications: [], slugHistory: [],
      audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor, { guestOk = false } = {}) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    const role = typeof actor.role === "string" && actor.role
      ? actor.role : "guest";
    const a = {
      tenantId: reqId(actor.tenantId),
      userId: actor.userId == null ? null : reqId(actor.userId),
      role,
      isOps: actor.isOps === true || OPS_ROLES.has(role),
      isChild: actor.isChild === true,
      guardianConsent: actor.guardianConsent === true,
      ageYears: Number.isSafeInteger(actor.ageYears) &&
        actor.ageYears >= 0 && actor.ageYears <= 120
        ? actor.ageYears : null,
    };
    if (!a.userId && !guestOk) fail("UNAUTHENTICATED");
    return a;
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId ?? "guest"}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  assertAdultCreator(a) {
    if (a.isChild || (a.ageYears !== null && a.ageYears < 18))
      fail("CHILD_NOT_ALLOWED");
  }
  snapshot() { return structuredClone(this.state); }
  // Every mutation runs against a snapshot: audit-sink failure or any
  // thrown error rolls the whole change back — no half-written state.
  mutate(a, action, entityId, fn) {
    const before = this.snapshot();
    try {
      const result = fn();
      const entry = {
        id: randomUUID(), tenantId: a.tenantId, actorId: a.userId,
        action, entityId, at: this.now(),
      };
      this.state.audit.push(entry);
      if (this.auditSink) {
        try { this.auditSink(structuredClone(entry)); }
        catch { fail("AUDIT_UNAVAILABLE"); }
      }
      return result;
    } catch (e) {
      this.state = before;
      throw e;
    }
  }
  idempotent(a, key, input, fn) {
    if (key === undefined || key === null) return fn();
    if (typeof key !== "string" || !key || key.length > 200)
      fail("VALIDATION");
    const fp = fingerprint(input);
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.userId && r.key === key);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { ...structuredClone(prior.result), duplicate: true };
    }
    const result = fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, key,
      fingerprint: fp, result: structuredClone(result),
    });
    return result;
  }

  // ---- lookups (always tenant-scoped) ---------------------------------
  ownProfile(a) {
    return this.state.profiles.find((p) =>
      p.tenantId === a.tenantId && p.ownerId === a.userId) ?? null;
  }
  profileBySlug(tenantId, slug) {
    return this.state.profiles.find((p) =>
      p.tenantId === tenantId && p.slug === slug) ?? null;
  }
  profileById(tenantId, id) {
    return this.state.profiles.find((p) =>
      p.tenantId === tenantId && p.id === id) ?? null;
  }
  approvedLevels(profileId) {
    return this.state.verifications
      .filter((v) => v.profileId === profileId && v.status === "approved")
      .map((v) => v.level);
  }
  assertSlugFree(a, slug, selfId) {
    const holder = this.profileBySlug(a.tenantId, slug);
    if (holder && holder.id !== selfId) fail("DUPLICATE_SLUG");
    const t = this.now();
    const quarantined = this.state.slugHistory.some((h) =>
      h.tenantId === a.tenantId && h.slug === slug &&
      h.profileId !== selfId && h.quarantineUntil > t);
    if (quarantined) fail("SLUG_QUARANTINED");
  }

  // ---- views (explicit whitelists; nothing private can leak) ----------
  publicView(p, extras = {}) {
    return {
      slug: p.slug,
      displayNameBn: p.displayNameBn, displayNameEn: p.displayNameEn,
      headlineBn: p.headlineBn, headlineEn: p.headlineEn,
      bioBn: p.bioBn, bioEn: p.bioEn,
      avatarRef: p.avatarRef, coverRef: p.coverRef,
      skills: structuredClone(p.skills),
      languages: [...p.languages],
      areaBn: p.areaBn, areaEn: p.areaEn,
      links: structuredClone(p.links),
      verificationLevels: this.approvedLevels(p.id),
      works: extras.works ?? [],
      worksAvailable: extras.worksAvailable ?? false,
      reviewSummary: extras.reviewSummary ?? null,
      completedOrders: extras.completedOrders ?? null,
    };
  }
  ownerView(p) {
    return {
      ...this.publicView(p),
      id: p.id, status: p.status, version: p.version,
      slugHistory: this.state.slugHistory
        .filter((h) => h.profileId === p.id).map((h) => h.slug),
      verifications: this.state.verifications
        .filter((v) => v.profileId === p.id)
        .map((v) => this.verificationView(v, { evidence: true })),
    };
  }
  verificationView(v, { evidence = false } = {}) {
    const view = {
      id: v.id, level: v.level, status: v.status,
      decisionReason: v.decisionReason,
    };
    if (evidence) view.evidenceRef = v.evidenceRef;
    return view;
  }

  // ---- port data (shape-checked; unbound port = honest empty) ---------
  async portExtras(a, p) {
    const extras = { works: [], worksAvailable: false,
      reviewSummary: null, completedOrders: null };
    const ctx = { tenantId: a.tenantId, profileId: p.id,
      ownerId: p.ownerId, slug: p.slug };
    if (this.works?.listPublishedWorks) {
      const rows = await this.works.listPublishedWorks(ctx);
      if (Array.isArray(rows)) {
        extras.worksAvailable = true;
        extras.works = rows.slice(0, 100).flatMap((w) => {
          if (!w || typeof w !== "object" ||
              !WORK_KINDS.includes(w.kind) ||
              !AUDIENCES.includes(w.audience) ||
              typeof w.titleBn !== "string" || !w.titleBn.trim() ||
              typeof w.titleEn !== "string" || !w.titleEn.trim() ||
              typeof w.slug !== "string" || !SLUG_RE.test(w.slug))
            return [];
          // Child safety: adults-only works never reach a child
          // viewer; guardian-required works need guardian consent.
          if (a.isChild && w.audience === "adults_only") return [];
          if (a.isChild && w.audience === "guardian_required" &&
              !a.guardianConsent) return [];
          return [{ slug: w.slug, kind: w.kind, audience: w.audience,
            titleBn: w.titleBn.trim().slice(0, 200),
            titleEn: w.titleEn.trim().slice(0, 200) }];
        });
      }
    }
    if (this.reviews?.reviewSummary) {
      const s = await this.reviews.reviewSummary(ctx);
      if (s && Number.isSafeInteger(s.count) && s.count >= 0 &&
          (s.count === 0
            ? s.average === null || s.average === undefined
            : typeof s.average === "number" &&
              s.average >= 1 && s.average <= 5))
        extras.reviewSummary = {
          count: s.count,
          average: s.count === 0 ? null : Math.round(s.average * 10) / 10,
        };
      // Inconsistent port data is dropped, never repaired into a
      // plausible-looking rating.
    }
    if (this.sales?.completedOrderCount) {
      const n = await this.sales.completedOrderCount(ctx);
      if (Number.isSafeInteger(n) && n >= 0) extras.completedOrders = n;
    }
    return extras;
  }

  // ---- own profile: create / update / publish / hide ------------------
  upsertOwnProfile(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertAdultCreator(a);
    rejectForbiddenFields(input);
    return this.idempotent(a, input.idempotencyKey, input, () =>
      this.mutate(a, "creator_profile.upsert", a.userId, () => {
        let p = this.ownProfile(a);
        const creating = !p;
        if (creating) {
          p = {
            id: randomUUID(), tenantId: a.tenantId, ownerId: a.userId,
            slug: null, displayNameBn: null, displayNameEn: null,
            headlineBn: null, headlineEn: null, bioBn: null, bioEn: null,
            avatarRef: null, coverRef: null, skills: [], languages: [],
            areaBn: null, areaEn: null, links: [],
            status: "draft", version: 1,
          };
          this.state.profiles.push(p);
        } else {
          if (input.expectedVersion !== undefined &&
              input.expectedVersion !== p.version)
            fail("VERSION_CONFLICT");
          if (p.status === "suspended") fail("INVALID_TRANSITION");
        }
        if (input.slug !== undefined) {
          const slug = reqSlug(input.slug);
          if (slug !== p.slug) {
            this.assertSlugFree(a, slug, p.id);
            if (p.slug) this.state.slugHistory.push({
              id: randomUUID(), tenantId: a.tenantId, profileId: p.id,
              slug: p.slug,
              quarantineUntil: this.now() + this.slugQuarantineMs,
            });
            p.slug = slug;
          }
        }
        const textFields = [
          ["displayNameBn", 120, true], ["displayNameEn", 120, true],
          ["headlineBn", 160, true], ["headlineEn", 160, true],
          ["bioBn", 2000, false], ["bioEn", 2000, false],
          ["areaBn", 80, false], ["areaEn", 80, false],
        ];
        for (const [field, max, claim] of textFields)
          if (input[field] !== undefined)
            p[field] = optText(input[field], max, { claimCheck: claim });
        if (input.avatarRef !== undefined)
          p.avatarRef = optOpaqueRef(input.avatarRef);
        if (input.coverRef !== undefined)
          p.coverRef = optOpaqueRef(input.coverRef);
        if (input.skills !== undefined) p.skills = cleanSkills(input.skills);
        if (input.languages !== undefined)
          p.languages = cleanLanguages(input.languages);
        if (input.links !== undefined) p.links = cleanLinks(input.links);
        if (!creating) p.version += 1;
        return this.ownerView(p);
      }));
  }
  getOwnProfile(actor) {
    const a = this.actor(actor);
    const p = this.ownProfile(a);
    if (!p) fail("NOT_FOUND");
    return this.ownerView(p);
  }
  transitionOwn(actor, to) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertAdultCreator(a);
    return this.mutate(a, `creator_profile.${to}`, a.userId, () => {
      const p = this.ownProfile(a);
      if (!p) fail("NOT_FOUND");
      if (to === "published") {
        if (p.status !== "draft" && p.status !== "hidden")
          fail("INVALID_TRANSITION");
        const ready = p.slug && p.displayNameBn && p.displayNameEn &&
          p.headlineBn && p.headlineEn && p.bioBn && p.bioEn &&
          p.skills.length >= 1;
        if (!ready) fail("PUBLISH_GATE_FAILED");
      } else if (to === "hidden") {
        if (p.status !== "published") fail("INVALID_TRANSITION");
      } else if (to === "unhide") {
        if (p.status !== "hidden") fail("INVALID_TRANSITION");
        return this.transitionOwnInner(p, "published");
      }
      p.status = to;
      p.version += 1;
      return this.ownerView(p);
    });
  }
  transitionOwnInner(p, to) {
    p.status = to;
    p.version += 1;
    return this.ownerView(p);
  }
  publishOwn(actor) { return this.transitionOwn(actor, "published"); }
  hideOwn(actor) { return this.transitionOwn(actor, "hidden"); }
  unhideOwn(actor) { return this.transitionOwn(actor, "unhide"); }

  // ---- public read ------------------------------------------------------
  async getBySlug(actor, slugInput) {
    const a = this.actor(actor, { guestOk: true });
    this.checkRate(a);
    const slug = reqSlug(slugInput);
    const p = this.profileBySlug(a.tenantId, slug);
    if (!p) {
      // Old slug of a published profile redirects to the current one;
      // anything else is a plain not-found (no existence leak).
      const hist = this.state.slugHistory
        .filter((h) => h.tenantId === a.tenantId && h.slug === slug)
        .at(-1);
      const target = hist && this.profileById(a.tenantId, hist.profileId);
      if (target && target.status === "published")
        return { redirect: true, slug: target.slug };
      fail("NOT_FOUND");
    }
    const isOwner = a.userId !== null && a.userId === p.ownerId;
    if (p.status === "draft" && !isOwner && !a.isOps) fail("NOT_FOUND");
    if ((p.status === "hidden" || p.status === "suspended") &&
        !isOwner && !a.isOps)
      fail("PROFILE_UNAVAILABLE");
    const extras = p.status === "published"
      ? await this.portExtras(a, p) : {};
    const view = this.publicView(p, extras);
    // Child viewers never receive external links.
    if (a.isChild) view.links = [];
    return view;
  }
  // Name for an old order receipt: stays available to ops and the
  // owner even while the public profile is hidden or suspended.
  receiptIdentity(actor, profileId) {
    const a = this.actor(actor);
    const p = this.profileById(a.tenantId, reqId(profileId));
    if (!p) fail("NOT_FOUND");
    if (!a.isOps && a.userId !== p.ownerId) fail("FORBIDDEN");
    return { slug: p.slug, displayNameBn: p.displayNameBn,
      displayNameEn: p.displayNameEn };
  }

  // ---- verification (badge only via ops decision + host port) ----------
  applyVerification(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertAdultCreator(a);
    rejectForbiddenFields(input);
    if (!VERIFICATION_LEVELS.includes(input.level)) fail("VALIDATION");
    const evidenceRef = optOpaqueRef(input.evidenceRef);
    if (!evidenceRef) fail("VALIDATION");
    return this.idempotent(a, input.idempotencyKey, input, () =>
      this.mutate(a, "creator_profile.verification_apply", a.userId, () => {
        const p = this.ownProfile(a);
        if (!p) fail("NOT_FOUND");
        if (p.status === "suspended") fail("INVALID_TRANSITION");
        const dupe = this.state.verifications.some((v) =>
          v.profileId === p.id && v.level === input.level &&
          (v.status === "pending" || v.status === "approved"));
        if (dupe) fail("DUPLICATE_APPLICATION");
        const v = {
          id: randomUUID(), tenantId: a.tenantId, profileId: p.id,
          level: input.level, evidenceRef, status: "pending",
          decisionReason: null, decidedBy: null, portReference: null,
        };
        this.state.verifications.push(v);
        return this.verificationView(v, { evidence: true });
      }));
  }
  listOwnVerifications(actor) {
    const a = this.actor(actor);
    const p = this.ownProfile(a);
    if (!p) fail("NOT_FOUND");
    return this.state.verifications
      .filter((v) => v.profileId === p.id)
      .map((v) => this.verificationView(v, { evidence: true }));
  }
  // Evidence references are readable only by the owner and ops.
  getEvidenceRef(actor, verificationId) {
    const a = this.actor(actor);
    const v = this.state.verifications.find((x) =>
      x.tenantId === a.tenantId && x.id === reqId(verificationId));
    if (!v) fail("NOT_FOUND");
    const p = this.profileById(a.tenantId, v.profileId);
    if (!a.isOps && a.userId !== p?.ownerId) fail("FORBIDDEN");
    return { evidenceRef: v.evidenceRef };
  }
  async decideVerification(actor, profileId, verificationId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (!a.isOps) fail("FORBIDDEN");
    if (input.decision !== "approve" && input.decision !== "reject")
      fail("VALIDATION");
    if (input.decision === "reject" &&
        (typeof input.reason !== "string" || !input.reason.trim()))
      fail("REASON_REQUIRED");
    const reason = input.decision === "reject"
      ? cleanText(input.reason, 500) : optText(input.reason, 500);
    const p = this.profileById(a.tenantId, reqId(profileId));
    const v = p && this.state.verifications.find((x) =>
      x.id === reqId(verificationId) && x.profileId === p.id &&
      x.tenantId === a.tenantId);
    if (!p || !v) fail("NOT_FOUND");
    if (a.userId === p.ownerId) fail("SELF_DECISION_FORBIDDEN");
    if (v.status !== "pending") fail("INVALID_TRANSITION");
    let portReference = null;
    if (input.decision === "approve") {
      // The badge is granted only when the host verification port
      // confirms the evidence. No port = honest 503, no badge.
      if (!this.verification?.confirmEvidence)
        fail("VERIFICATION_UNAVAILABLE");
      const verdict = await this.verification.confirmEvidence({
        tenantId: a.tenantId, profileId: p.id, ownerId: p.ownerId,
        level: v.level, evidenceRef: v.evidenceRef,
      });
      if (!verdict || verdict.confirmed !== true)
        fail("VERIFICATION_REJECTED_BY_PORT");
      portReference = typeof verdict.reference === "string"
        ? verdict.reference.slice(0, 200) : null;
    }
    return this.mutate(a, "creator_profile.verification_decide", p.id, () => {
      const row = this.state.verifications.find((x) => x.id === v.id);
      if (!row || row.status !== "pending") fail("INVALID_TRANSITION");
      row.status = input.decision === "approve" ? "approved" : "rejected";
      row.decisionReason = reason;
      row.decidedBy = a.userId;
      row.portReference = portReference;
      return this.verificationView(row, { evidence: true });
    });
  }
  revokeVerification(actor, profileId, verificationId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (!a.isOps) fail("FORBIDDEN");
    if (typeof input.reason !== "string" || !input.reason.trim())
      fail("REASON_REQUIRED");
    const reason = cleanText(input.reason, 500);
    return this.mutate(a, "creator_profile.verification_revoke",
      reqId(profileId), () => {
        const p = this.profileById(a.tenantId, profileId);
        const v = p && this.state.verifications.find((x) =>
          x.id === reqId(verificationId) && x.profileId === p.id);
        if (!p || !v) fail("NOT_FOUND");
        if (a.userId === p.ownerId) fail("SELF_DECISION_FORBIDDEN");
        if (v.status !== "approved") fail("INVALID_TRANSITION");
        v.status = "revoked";
        v.decisionReason = reason;
        v.decidedBy = a.userId;
        return this.verificationView(v, { evidence: true });
      });
  }

  // ---- ops suspension / audit -------------------------------------------
  suspendProfile(actor, profileId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (!a.isOps) fail("FORBIDDEN");
    if (typeof input.reason !== "string" || !input.reason.trim())
      fail("REASON_REQUIRED");
    const reason = cleanText(input.reason, 500);
    return this.mutate(a, "creator_profile.suspend", reqId(profileId), () => {
      const p = this.profileById(a.tenantId, profileId);
      if (!p) fail("NOT_FOUND");
      if (a.userId === p.ownerId) fail("SELF_DECISION_FORBIDDEN");
      if (p.status === "suspended") fail("INVALID_TRANSITION");
      p.status = "suspended";
      p.suspensionReason = reason;
      p.version += 1;
      return { id: p.id, slug: p.slug, status: p.status };
    });
  }
  reinstateProfile(actor, profileId) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (!a.isOps) fail("FORBIDDEN");
    return this.mutate(a, "creator_profile.reinstate",
      reqId(profileId), () => {
        const p = this.profileById(a.tenantId, profileId);
        if (!p) fail("NOT_FOUND");
        if (p.status !== "suspended") fail("INVALID_TRANSITION");
        // Back to hidden, never straight to published: the creator
        // chooses when to publish again.
        p.status = "hidden";
        p.suspensionReason = null;
        p.version += 1;
        return { id: p.id, slug: p.slug, status: p.status };
      });
  }
  listAudit(actor, profileId) {
    const a = this.actor(actor);
    if (!a.isOps) fail("FORBIDDEN");
    const p = this.profileById(a.tenantId, reqId(profileId));
    if (!p) fail("NOT_FOUND");
    return this.state.audit
      .filter((e) => e.tenantId === a.tenantId &&
        (e.entityId === p.id || e.entityId === p.ownerId))
      .map((e) => ({ action: e.action, actorId: e.actorId, at: e.at }));
  }
}
