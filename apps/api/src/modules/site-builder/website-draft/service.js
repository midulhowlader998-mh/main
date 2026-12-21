// Website-draft service (steps 231-235): an institution's public-site
// draft — pages, theme choice, real institution facts, preview and
// pre-publish review — for every institution type. The draft is never
// public: only an ops-approved immutable snapshot is. No invented
// teachers/results/claims; empty facts stay honestly empty. In-memory
// reference store; migrations/ mirrors it in PostgreSQL (not run live).
// Actor comes from the host session only; payload role/tenant/status
// are never trusted.
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  INSTITUTION_TYPES, DEFAULT_PAGES, THEMES, DEFAULT_THEME_ID,
  MAX_PAGES, MAX_MEDIA_BYTES, MEDIA_MIME,
} from "./catalog.js";

const MANAGERS = new Set(["owner", "admin"]);
const EDITORS = new Set(["owner", "admin", "editor", "staff"]);
const READERS = new Set([...EDITORS, "teacher"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{0,62}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_RE = /^[+0-9][0-9 ()-]{5,19}$/;
const UNSAFE_RE = /<\s*\/?\s*[a-z!]|javascript:|data\s*:\s*text\/html|\bon[a-z]+\s*=/i;
const PLACEHOLDER_RE = /lorem ipsum|\bTODO\b|\bXXX+\b|placeholder/i;
const RATE_LIMIT = 120; // mutations per actor per minute
const TOKEN_ATTEMPT_LIMIT = 30; // preview-token attempts per caller/min
const RATE_WINDOW_MS = 60_000;
const MAX_REVISIONS = 50;
const MAX_MEDIA = 100;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const hashToken = (t) => createHash("sha256").update(String(t)).digest("hex");

function optText(v, max, { unsafe = true } = {}) {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim();
  if (t.length > max) fail("VALIDATION");
  if (unsafe && UNSAFE_RE.test(t)) fail("UNSAFE_CONTENT");
  return t;
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function optId(v) {
  if (v === undefined || v === null) return null;
  return reqId(v);
}
function stringList(v, maxItems = 200, maxLen = 120) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > maxItems) fail("VALIDATION");
  const out = [];
  for (const item of v) {
    const t = optText(item, maxLen);
    if (!t) fail("VALIDATION");
    if (!out.includes(t)) out.push(t);
  }
  return out;
}
function cleanFacts(input = {}, base = null) {
  const f = base ? structuredClone(base) : {
    nameBn: "", nameEn: "", email: "", phone: "",
    addressBn: "", addressEn: "", classes: [], subjects: [],
    source: "", syncedAt: null,
  };
  if (input.nameBn !== undefined) f.nameBn = optText(input.nameBn, 200);
  if (input.nameEn !== undefined) f.nameEn = optText(input.nameEn, 200);
  if (input.addressBn !== undefined) f.addressBn = optText(input.addressBn, 500);
  if (input.addressEn !== undefined) f.addressEn = optText(input.addressEn, 500);
  if (input.email !== undefined) {
    f.email = optText(input.email, 254);
    if (f.email && !EMAIL_RE.test(f.email)) fail("VALIDATION");
  }
  if (input.phone !== undefined) {
    f.phone = optText(input.phone, 20);
    if (f.phone && !PHONE_RE.test(f.phone)) fail("VALIDATION");
  }
  if (input.classes !== undefined) f.classes = stringList(input.classes);
  if (input.subjects !== undefined) f.subjects = stringList(input.subjects);
  return f;
}

export class WebsiteDraftService {
  constructor({ now = () => new Date(), auditSink = null, themes = THEMES } = {}) {
    this.now = now;
    this.auditSink = auditSink;
    this.themes = structuredClone(themes);
    this.drafts = new Map();
    this.revisions = [];
    this.requests = new Map();
    this.snapshots = []; // published history; draft points at current
    this.tokens = new Map(); // tokenHash -> record (raw token never stored)
    this.audit = [];
    this.idempotency = new Map();
    this.rate = new Map();
    this.tokenAttempts = new Map();
  }

  // ---- actor / permission helpers ------------------------------------
  #actor(tenantId, actor) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    if (!tenantId || actor.tenantId !== tenantId) fail("NOT_FOUND");
    return actor;
  }
  #manager(tenantId, actor) {
    this.#actor(tenantId, actor);
    if (actor.isOps || !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    return actor;
  }
  #editor(tenantId, actor) {
    this.#actor(tenantId, actor);
    if (actor.isOps || !EDITORS.has(actor.role)) fail("FORBIDDEN");
    return actor;
  }
  #ops(actor) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    if (!actor.isOps) fail("FORBIDDEN");
    return actor;
  }
  #rate(map, key, limit) {
    const t = this.now().getTime();
    const hits = (map.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= limit) fail("RATE_LIMITED");
    hits.push(t);
    map.set(key, hits);
  }
  #get(tenantId, actor, draftId, { write = null } = {}) {
    this.#actor(tenantId, actor);
    const draft = this.drafts.get(draftId);
    if (!draft || draft.tenantId !== tenantId) fail("NOT_FOUND");
    if (write === "manager") this.#manager(tenantId, actor);
    else if (write === "editor") this.#editor(tenantId, actor);
    else if (!actor.isOps && !READERS.has(actor.role)) fail("NOT_FOUND");
    return draft;
  }
  #editable(draft) {
    if (draft.status === "publish_pending") fail("PUBLISH_PENDING");
  }
  #theme(themeId) {
    return this.themes.find((t) => t.id === themeId) ?? null;
  }
  #resolvedTheme(themeId) {
    const theme = this.#theme(themeId);
    if (theme?.available) return { theme: structuredClone(theme), fallback: false };
    const fallback = this.themes.find((t) => t.available) ?? null;
    return { theme: fallback ? structuredClone(fallback) : null, fallback: true };
  }

  #mutate(actor, tenantId, action, draftId, detail, apply) {
    const snap = {
      drafts: structuredClone(this.drafts),
      revisions: structuredClone(this.revisions),
      requests: structuredClone(this.requests),
      snapshots: structuredClone(this.snapshots),
      tokens: structuredClone(this.tokens),
      themes: structuredClone(this.themes),
      idempotency: structuredClone(this.idempotency),
      auditLen: this.audit.length,
    };
    const result = apply();
    const entry = {
      id: randomUUID(), tenantId, actorId: actor.accountId, action,
      draftId: draftId ?? null, detail, at: this.now().toISOString(),
    };
    try {
      if (this.auditSink) this.auditSink(structuredClone(entry));
    } catch {
      this.drafts = snap.drafts; this.revisions = snap.revisions;
      this.requests = snap.requests; this.snapshots = snap.snapshots;
      this.tokens = snap.tokens; this.themes = snap.themes;
      this.idempotency = snap.idempotency;
      this.audit.length = snap.auditLen;
      fail("AUDIT_UNAVAILABLE");
    }
    this.audit.push(entry);
    return result;
  }

  #touch(draft, actor, action) {
    draft.version += 1;
    draft.updatedAt = this.now().toISOString();
    this.revisions.push({
      id: randomUUID(), draftId: draft.id, tenantId: draft.tenantId,
      version: draft.version, action, actorId: actor.accountId,
      at: draft.updatedAt,
      snapshot: structuredClone({
        themeId: draft.themeId, facts: draft.facts,
        pages: draft.pages, media: draft.media,
        logoMediaId: draft.logoMediaId,
      }),
    });
    const mine = this.revisions.filter((r) => r.draftId === draft.id);
    if (mine.length > MAX_REVISIONS) {
      const drop = new Set(mine.slice(0, mine.length - MAX_REVISIONS)
        .map((r) => r.id));
      this.revisions = this.revisions.filter((r) => !drop.has(r.id));
    }
  }

  #view(draft) {
    const { theme, fallback } = this.#resolvedTheme(draft.themeId);
    return {
      ...structuredClone(draft),
      theme, themeFallback: fallback,
      counts: {
        pages: draft.pages.length,
        emptyPages: draft.pages.filter((p) => !p.bodyBn && !p.bodyEn).length,
        media: draft.media.length,
        revisions: this.revisions.filter((r) => r.draftId === draft.id).length,
        publishRequests: [...this.requests.values()]
          .filter((r) => r.draftId === draft.id).length,
      },
    };
  }

  listThemes() {
    return structuredClone(this.themes);
  }

  // ---- draft core flow (step 232) --------------------------------------
  createDraft(input = {}) {
    const { tenantId, actor } = input;
    this.#manager(tenantId, actor);
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    const institutionId = reqId(input.institutionId);
    if (!Object.hasOwn(INSTITUTION_TYPES, input.institutionType ?? ""))
      fail("VALIDATION");
    const themeId = input.themeId ?? DEFAULT_THEME_ID;
    if (!this.#theme(themeId)?.available) fail("THEME_UNAVAILABLE");
    const facts = cleanFacts(input.facts ?? {});
    if (input.facts?.source !== undefined)
      facts.source = optText(input.facts.source, 120);
    if (facts.source) facts.syncedAt = this.now().toISOString();
    const clean = { institutionId, institutionType: input.institutionType,
      themeId, facts };
    const key = optId(input.idempotencyKey);
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:${key}`);
      if (seen) {
        if (seen.fp !== fingerprint(clean)) fail("IDEMPOTENCY_CONFLICT");
        return { ...this.#view(this.drafts.get(seen.draftId)), duplicate: true };
      }
    }
    const existing = [...this.drafts.values()].find((d) =>
      d.tenantId === tenantId && d.institutionId === institutionId);
    if (existing) fail("DUPLICATE_DRAFT");
    const ts = this.now().toISOString();
    const draft = {
      id: randomUUID(), tenantId, institutionId,
      institutionType: input.institutionType, themeId,
      status: "draft", version: 0, facts,
      pages: DEFAULT_PAGES.map((p, i) => ({ ...p, bodyBn: "", bodyEn: "",
        ordinal: i + 1 })),
      media: [], logoMediaId: null, publishedSnapshotId: null,
      createdBy: actor.accountId, createdAt: ts, updatedAt: ts,
    };
    return this.#mutate(actor, tenantId, "draft.create", draft.id,
      { institutionType: draft.institutionType, themeId }, () => {
        this.drafts.set(draft.id, draft);
        this.#touch(draft, actor, "draft.create");
        if (key) this.idempotency.set(`${tenantId}:${key}`,
          { fp: fingerprint(clean), draftId: draft.id });
        return this.#view(draft);
      });
  }

  getDraft({ tenantId, actor, draftId } = {}) {
    return this.#view(this.#get(tenantId, actor, draftId));
  }

  listDrafts({ tenantId, actor, institutionId } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READERS.has(actor.role)) return [];
    return [...this.drafts.values()]
      .filter((d) => d.tenantId === tenantId &&
        (institutionId === undefined || d.institutionId === institutionId))
      .map((d) => this.#view(d));
  }

  syncFacts({ tenantId, actor, draftId, facts, source, expectedVersion } = {}) {
    const draft = this.#get(tenantId, actor, draftId, { write: "manager" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    this.#editable(draft);
    if (expectedVersion !== undefined && expectedVersion !== draft.version)
      fail("VERSION_CONFLICT");
    const next = cleanFacts(facts ?? {}, draft.facts);
    next.source = optText(source, 120);
    if (!next.source) fail("VALIDATION"); // facts must name their source
    next.syncedAt = this.now().toISOString();
    return this.#mutate(actor, tenantId, "draft.facts.sync", draft.id,
      { source: next.source }, () => {
        draft.facts = next;
        this.#touch(draft, actor, "draft.facts.sync");
        return this.#view(draft);
      });
  }

  setTheme({ tenantId, actor, draftId, themeId, expectedVersion } = {}) {
    const draft = this.#get(tenantId, actor, draftId, { write: "manager" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    this.#editable(draft);
    if (expectedVersion !== undefined && expectedVersion !== draft.version)
      fail("VERSION_CONFLICT");
    if (!this.#theme(themeId)?.available) fail("THEME_UNAVAILABLE");
    return this.#mutate(actor, tenantId, "draft.theme.set", draft.id,
      { themeId }, () => {
        draft.themeId = themeId; // pages/facts untouched by design
        this.#touch(draft, actor, "draft.theme.set");
        return this.#view(draft);
      });
  }

  addPage({ tenantId, actor, draftId, slug, titleBn, titleEn } = {}) {
    const draft = this.#get(tenantId, actor, draftId, { write: "editor" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    this.#editable(draft);
    if (typeof slug !== "string" || !SLUG_RE.test(slug) || slug.includes("--"))
      fail("VALIDATION");
    const page = { slug, titleBn: optText(titleBn, 120),
      titleEn: optText(titleEn, 120), bodyBn: "", bodyEn: "",
      ordinal: draft.pages.length + 1 };
    if (!page.titleBn && !page.titleEn) fail("VALIDATION");
    if (draft.pages.some((p) => p.slug === slug)) fail("DUPLICATE_PAGE");
    if (draft.pages.length >= MAX_PAGES) fail("PAGE_LIMIT");
    return this.#mutate(actor, tenantId, "draft.page.add", draft.id,
      { slug }, () => {
        draft.pages.push(page);
        this.#touch(draft, actor, "draft.page.add");
        return this.#view(draft);
      });
  }

  updatePage(input = {}) {
    const { tenantId, actor, draftId, slug } = input;
    const draft = this.#get(tenantId, actor, draftId, { write: "editor" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    this.#editable(draft);
    if (input.expectedVersion !== undefined &&
        input.expectedVersion !== draft.version) fail("VERSION_CONFLICT");
    const page = draft.pages.find((p) => p.slug === slug);
    if (!page) fail("NOT_FOUND");
    const next = { ...page };
    if (input.titleBn !== undefined) next.titleBn = optText(input.titleBn, 120);
    if (input.titleEn !== undefined) next.titleEn = optText(input.titleEn, 120);
    if (input.bodyBn !== undefined) next.bodyBn = optText(input.bodyBn, 20000);
    if (input.bodyEn !== undefined) next.bodyEn = optText(input.bodyEn, 20000);
    if (!next.titleBn && !next.titleEn) fail("VALIDATION");
    return this.#mutate(actor, tenantId, "draft.page.update", draft.id,
      { slug }, () => {
        Object.assign(page, next);
        this.#touch(draft, actor, "draft.page.update");
        return this.#view(draft);
      });
  }

  addMedia(input = {}) {
    const { tenantId, actor, draftId } = input;
    const draft = this.#get(tenantId, actor, draftId, { write: "manager" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    this.#editable(draft);
    // Another tenant's media is indistinguishable from absence.
    if (input.ownerTenantId !== tenantId) fail("NOT_FOUND");
    const mediaId = reqId(input.mediaId);
    let url;
    try { url = new URL(input.url); } catch { fail("VALIDATION"); }
    if (url.protocol !== "https:" || !url.hostname) fail("VALIDATION");
    if (!MEDIA_MIME.includes(input.mime)) fail("VALIDATION");
    if (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 1)
      fail("VALIDATION");
    if (input.sizeBytes > MAX_MEDIA_BYTES) fail("MEDIA_TOO_LARGE");
    const altBn = optText(input.altBn, 300);
    const altEn = optText(input.altEn, 300);
    if (!altBn && !altEn) fail("VALIDATION");
    const containsMinors = input.containsMinors === true;
    const consentRef = optText(input.consentRef, 200);
    if (containsMinors && !consentRef) fail("CONSENT_REQUIRED");
    const pageSlug = input.pageSlug ?? null;
    if (pageSlug !== null && !draft.pages.some((p) => p.slug === pageSlug))
      fail("NOT_FOUND");
    if (draft.media.length >= MAX_MEDIA) fail("VALIDATION");
    if (draft.media.some((m) => m.mediaId === mediaId)) fail("VALIDATION");
    const item = { id: randomUUID(), mediaId, url: input.url, altBn, altEn,
      mime: input.mime, sizeBytes: input.sizeBytes, containsMinors,
      consentRef: consentRef || null, pageSlug };
    return this.#mutate(actor, tenantId, "draft.media.add", draft.id,
      { mediaId, containsMinors }, () => {
        draft.media.push(item);
        if (input.isLogo === true) draft.logoMediaId = mediaId;
        this.#touch(draft, actor, "draft.media.add");
        return this.#view(draft);
      });
  }

  removeMedia({ tenantId, actor, draftId, mediaId } = {}) {
    const draft = this.#get(tenantId, actor, draftId, { write: "manager" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    this.#editable(draft);
    if (!draft.media.some((m) => m.mediaId === mediaId)) fail("NOT_FOUND");
    return this.#mutate(actor, tenantId, "draft.media.remove", draft.id,
      { mediaId }, () => {
        draft.media = draft.media.filter((m) => m.mediaId !== mediaId);
        if (draft.logoMediaId === mediaId) draft.logoMediaId = null;
        this.#touch(draft, actor, "draft.media.remove");
        return this.#view(draft);
      });
  }

  listRevisions({ tenantId, actor, draftId } = {}) {
    const draft = this.#get(tenantId, actor, draftId);
    return this.revisions.filter((r) => r.draftId === draft.id)
      .map(({ snapshot, ...r }) => structuredClone(r));
  }

  restoreRevision({ tenantId, actor, draftId, revisionId } = {}) {
    const draft = this.#get(tenantId, actor, draftId, { write: "manager" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    this.#editable(draft);
    const rev = this.revisions.find((r) =>
      r.id === revisionId && r.draftId === draft.id);
    if (!rev) fail("NOT_FOUND");
    return this.#mutate(actor, tenantId, "draft.restore", draft.id,
      { revisionVersion: rev.version }, () => {
        const s = structuredClone(rev.snapshot);
        draft.themeId = s.themeId; draft.facts = s.facts;
        draft.pages = s.pages; draft.media = s.media;
        draft.logoMediaId = s.logoMediaId;
        this.#touch(draft, actor, "draft.restore"); // new version, history kept
        return this.#view(draft);
      });
  }

  // ---- preview (steps 232-233, token safety 235) ------------------------
  #preview(draft) {
    const view = this.#view(draft);
    return { preview: true, published: draft.status === "published",
      status: draft.status, version: draft.version,
      institutionType: draft.institutionType, theme: view.theme,
      themeFallback: view.themeFallback, facts: view.facts,
      pages: view.pages, media: view.media, logoMediaId: view.logoMediaId,
      counts: view.counts };
  }

  getPreview({ tenantId, actor, draftId } = {}) {
    return this.#preview(this.#get(tenantId, actor, draftId));
  }

  issuePreviewToken({ tenantId, actor, draftId, ttlMinutes = 15 } = {}) {
    const draft = this.#get(tenantId, actor, draftId, { write: "editor" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 30)
      fail("VALIDATION");
    const token = randomBytes(32).toString("base64url");
    const record = { id: randomUUID(), draftId: draft.id, tenantId,
      version: draft.version, issuedBy: actor.accountId,
      expiresAt: new Date(this.now().getTime() + ttlMinutes * 60_000)
        .toISOString(), revokedAt: null, redeems: 0 };
    return this.#mutate(actor, tenantId, "draft.preview-token.issue",
      draft.id, { tokenId: record.id, ttlMinutes }, () => {
        this.tokens.set(hashToken(token), record);
        return { token, tokenId: record.id, expiresAt: record.expiresAt,
          version: record.version };
      });
  }

  revokePreviewToken({ tenantId, actor, draftId, tokenId } = {}) {
    const draft = this.#get(tenantId, actor, draftId, { write: "editor" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    const record = [...this.tokens.values()].find((t) =>
      t.id === tokenId && t.draftId === draft.id);
    if (!record) fail("NOT_FOUND");
    return this.#mutate(actor, tenantId, "draft.preview-token.revoke",
      draft.id, { tokenId }, () => {
        record.revokedAt = this.now().toISOString();
        return { tokenId, revoked: true };
      });
  }

  redeemPreviewToken({ token, callerKey = "anon" } = {}) {
    this.#rate(this.tokenAttempts, String(callerKey).slice(0, 128),
      TOKEN_ATTEMPT_LIMIT);
    if (typeof token !== "string" || token.length < 20) fail("NOT_FOUND");
    const record = this.tokens.get(hashToken(token));
    const draft = record ? this.drafts.get(record.draftId) : null;
    if (!record || !draft || record.revokedAt ||
        Date.parse(record.expiresAt) <= this.now().getTime() ||
        record.version !== draft.version) fail("NOT_FOUND");
    record.redeems += 1;
    return this.#preview(draft);
  }

  // ---- publish review (steps 232, 234-235) ------------------------------
  checklistFor(draft) {
    const blockers = [];
    const warnings = [];
    if (!draft.facts.nameBn && !draft.facts.nameEn) blockers.push("NAME_MISSING");
    if (!draft.facts.email && !draft.facts.phone) blockers.push("CONTACT_MISSING");
    const home = draft.pages.find((p) => p.slug === "home");
    if (!home || (!home.bodyBn && !home.bodyEn)) blockers.push("HOME_EMPTY");
    if (!this.#theme(draft.themeId)?.available) blockers.push("THEME_UNAVAILABLE");
    if (draft.pages.some((p) => PLACEHOLDER_RE.test(
      `${p.titleBn} ${p.titleEn} ${p.bodyBn} ${p.bodyEn}`)))
      blockers.push("PLACEHOLDER_TEXT");
    if (draft.media.some((m) => m.containsMinors && !m.consentRef))
      blockers.push("MINOR_MEDIA_WITHOUT_CONSENT");
    const empty = draft.pages.filter((p) => !p.bodyBn && !p.bodyEn).length;
    if (empty) warnings.push(`EMPTY_PAGES:${empty}`);
    const missingTr = draft.pages.filter((p) =>
      (p.bodyBn && !p.bodyEn) || (p.bodyEn && !p.bodyBn)).length;
    if (missingTr) warnings.push(`MISSING_TRANSLATION:${missingTr}`);
    if (!draft.logoMediaId) warnings.push("NO_LOGO");
    if (!draft.facts.syncedAt) warnings.push("FACTS_NOT_SYNCED");
    return { blockers, warnings, ready: blockers.length === 0 };
  }

  getChecklist({ tenantId, actor, draftId } = {}) {
    return this.checklistFor(this.#get(tenantId, actor, draftId));
  }

  requestPublish(input = {}) {
    const { tenantId, actor, draftId } = input;
    const draft = this.#get(tenantId, actor, draftId, { write: "manager" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    const key = optId(input.idempotencyKey);
    const clean = { draftId, version: draft.version };
    if (key) {
      const seen = this.idempotency.get(`${tenantId}:pub:${key}`);
      if (seen) {
        if (seen.fp !== fingerprint(clean)) fail("IDEMPOTENCY_CONFLICT");
        return { ...structuredClone(this.requests.get(seen.requestId)),
          duplicate: true };
      }
    }
    const pending = [...this.requests.values()].find((r) =>
      r.draftId === draft.id && r.status === "pending");
    if (pending) return { ...structuredClone(pending), duplicate: true };
    const checklist = this.checklistFor(draft);
    if (!checklist.ready) fail("PUBLISH_BLOCKED");
    const request = { id: randomUUID(), draftId: draft.id, tenantId,
      institutionId: draft.institutionId, draftVersion: draft.version,
      status: "pending", requestedBy: actor.accountId,
      requestedAt: this.now().toISOString(), checklist,
      snapshot: structuredClone({ themeId: draft.themeId, facts: draft.facts,
        pages: draft.pages, media: draft.media,
        logoMediaId: draft.logoMediaId }),
      reviewedBy: null, reviewedAt: null, reviewNote: null };
    return this.#mutate(actor, tenantId, "draft.publish.request", draft.id,
      { requestId: request.id, draftVersion: request.draftVersion }, () => {
        this.requests.set(request.id, request);
        draft.status = "publish_pending"; // edits locked during review
        draft.updatedAt = this.now().toISOString();
        if (key) this.idempotency.set(`${tenantId}:pub:${key}`,
          { fp: fingerprint(clean), requestId: request.id });
        return structuredClone(request);
      });
  }

  #review(actor, requestId) {
    this.#ops(actor);
    const request = this.requests.get(requestId);
    if (!request || request.status !== "pending") fail("NOT_FOUND");
    if (request.requestedBy === actor.accountId) fail("FORBIDDEN");
    return request;
  }

  approvePublish({ actor, requestId, note } = {}) {
    const request = this.#review(actor, requestId);
    const draft = this.drafts.get(request.draftId);
    const snapshot = { id: randomUUID(), draftId: draft.id,
      tenantId: draft.tenantId, institutionId: draft.institutionId,
      institutionType: draft.institutionType,
      draftVersion: request.draftVersion, requestId: request.id,
      ...structuredClone(request.snapshot),
      publishedBy: actor.accountId, publishedAt: this.now().toISOString(),
      unpublishedAt: null };
    return this.#mutate(actor, draft.tenantId, "draft.publish.approve",
      draft.id, { requestId, snapshotId: snapshot.id }, () => {
        this.snapshots.push(snapshot);
        draft.publishedSnapshotId = snapshot.id;
        draft.status = "published";
        draft.updatedAt = snapshot.publishedAt;
        request.status = "approved";
        request.reviewedBy = actor.accountId;
        request.reviewedAt = snapshot.publishedAt;
        request.reviewNote = optText(note, 500) || null;
        return structuredClone(snapshot);
      });
  }

  rejectPublish({ actor, requestId, reason } = {}) {
    const request = this.#review(actor, requestId);
    const note = optText(reason, 500);
    if (!note) fail("VALIDATION");
    const draft = this.drafts.get(request.draftId);
    return this.#mutate(actor, draft.tenantId, "draft.publish.reject",
      draft.id, { requestId }, () => {
        request.status = "rejected";
        request.reviewedBy = actor.accountId;
        request.reviewedAt = this.now().toISOString();
        request.reviewNote = note;
        draft.status = draft.publishedSnapshotId ? "published" : "draft";
        draft.updatedAt = request.reviewedAt;
        return structuredClone(request);
      });
  }

  unpublish({ tenantId, actor, draftId } = {}) {
    const draft = actor?.isOps
      ? this.#get(tenantId, actor, draftId)
      : this.#get(tenantId, actor, draftId, { write: "manager" });
    this.#rate(this.rate, actor.accountId, RATE_LIMIT);
    if (!draft.publishedSnapshotId) fail("NOT_PUBLISHED");
    if (draft.status === "publish_pending") fail("PUBLISH_PENDING");
    return this.#mutate(actor, tenantId, "draft.unpublish", draft.id, {}, () => {
      const snap = this.snapshots.find((s) => s.id === draft.publishedSnapshotId);
      if (snap) snap.unpublishedAt = this.now().toISOString();
      draft.publishedSnapshotId = null; // draft + history remain
      draft.status = "draft";
      draft.updatedAt = this.now().toISOString();
      return this.#view(draft);
    });
  }

  // Public path: approved snapshot only, never draft content.
  getPublicSite({ tenantId, institutionId } = {}) {
    const draft = [...this.drafts.values()].find((d) =>
      d.tenantId === tenantId && d.institutionId === institutionId);
    const snap = draft?.publishedSnapshotId
      ? this.snapshots.find((s) => s.id === draft.publishedSnapshotId)
      : null;
    if (!snap) fail("NOT_FOUND");
    const { theme, fallback } = this.#resolvedTheme(snap.themeId);
    return { institutionId: snap.institutionId,
      institutionType: snap.institutionType, theme, themeFallback: fallback,
      facts: structuredClone(snap.facts), pages: structuredClone(snap.pages),
      media: structuredClone(snap.media), logoMediaId: snap.logoMediaId,
      publishedAt: snap.publishedAt };
  }

  retireTheme({ actor, themeId } = {}) {
    this.#ops(actor);
    const theme = this.#theme(themeId);
    if (!theme) fail("NOT_FOUND");
    return this.#mutate(actor, actor.tenantId ?? "ops", "theme.retire",
      null, { themeId }, () => {
        theme.available = false; // drafts keep content; preview falls back
        return structuredClone(theme);
      });
  }

  auditForDraft({ tenantId, actor, draftId } = {}) {
    const draft = this.#get(tenantId, actor, draftId);
    if (!actor.isOps && !MANAGERS.has(actor.role)) fail("FORBIDDEN");
    return this.audit.filter((a) => a.draftId === draft.id)
      .map((a) => structuredClone(a));
  }
}
