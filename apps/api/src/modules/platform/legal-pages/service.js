// ধাপ ৭৮৭–৭৯০ আইনি পৃষ্ঠা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। অবস্থা: draft -> in_review -> approved|rejected ->
// published -> superseded|withdrawn (rejected আবার draft-এ ফেরে)।
// খসড়া সৎভাবে খসড়াই: অসম্পূর্ণ দ্বিভাষিক লেখা থাকতে পারে, কিন্তু
// সদস্য দেখে না এবং গেট ছাড়া জমা/অনুমোদন/প্রকাশ হয় না। সম্মতি শুধু
// নিজের হিসাবে, চলতি প্রকাশিত সংস্করণে, বিষয়বস্তুর হ্যাশসহ নথিভুক্ত;
// এটি পরিচয়, অভিভাবকের সম্মতি বা আইনজীবীর পর্যালোচনার প্রমাণ নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  LEGAL_PAGES, PAGE_SLUGS, DISCLAIMER, pageBySlug,
  structuralErrors, evaluateLegalGate, emptyContent,
} from "./content.js";

export const LEGAL_ROLES = Object.freeze([
  "super_admin", "reviewer", "tenant_admin", "member",
]);
export const VERSION_STATES = Object.freeze([
  "draft", "in_review", "approved", "rejected",
  "published", "superseded", "withdrawn",
]);
const PUBLIC_STATES = ["published", "superseded", "withdrawn"];
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "ownerId", "status", "state", "approved", "published",
  "reviewerId", "gate", "gateOk", "contentHash", "acceptedBy",
  "acceptedFor", "guardianId", "guardianConsent", "onBehalfOf",
  "effectiveDate", "effectiveFrom", "backdate", "lawyerReviewed",
  "legalAdvice", "isAdmin", "superAdmin", "auditChain",
  "writesEnabled", "killSwitch", "disclaimer"];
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
export const contentHashOf = (slug, version, content) =>
  digest({ slug, version, content });

export class LegalPagesService {
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, maxVersionsPerPage = 100,
    maxAcceptanceRecords = 100000, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.maxVersionsPerPage = maxVersionsPerPage;
    this.maxAcceptanceRecords = maxAcceptanceRecords;
    this.maxAuditRows = maxAuditRows;
    this.versions = new Map(); // `${slug}\0${version}` -> record
    this.current = new Map();  // slug -> version | null
    for (const p of LEGAL_PAGES) this.current.set(p.slug, null);
    this.acceptances = [];     // যোগ-মাত্র; কখনো মোছা হয় না
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !LEGAL_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("legal_pages") === false; }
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
  #page(slug) {
    const page = pageBySlug(slug);
    if (!page) fail("UNKNOWN_PAGE", 404);
    return page;
  }
  #record(slug, version) {
    this.#page(slug);
    const rec = this.versions.get(`${slug}\0${version}`);
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #staff(actor) {
    return actor.role === "super_admin" || actor.role === "reviewer";
  }
  #visibleRecord(actor, slug, version) {
    const rec = this.#record(slug, version);
    // খসড়া/পর্যালোচনাধীন/অনুমোদিত-অপ্রকাশিত সদস্যের কাছে নেই বলেই
    // উত্তর; অনুমোদন মানেই প্রকাশ নয়।
    if (!this.#staff(actor) && !PUBLIC_STATES.includes(rec.status))
      fail("NOT_FOUND", 404);
    return rec;
  }
  #gateOrFail(rec) {
    const gate = evaluateLegalGate(rec.content);
    if (!gate.ok) fail("GATE_FAILED", 422,
      { failures: gate.failures, checks: gate.checks });
    return gate;
  }
  #contentFrom(body, base = emptyContent()) {
    const content = structuredClone(base);
    for (const f of ["titleBn", "titleEn", "summaryBn", "summaryEn",
      "sections", "materialChange"])
      if (body[f] !== undefined) content[f] = structuredClone(body[f]);
    const errors = structuralErrors(content);
    if (errors.some((e) => e.startsWith("markup:")))
      fail("PLAIN_TEXT_ONLY", 422, { errors });
    if (errors.length) fail("VALIDATION", 400, { errors });
    for (const f of ["titleBn", "titleEn", "summaryBn", "summaryEn"])
      if (typeof content[f] === "string") content[f] = content[f].trim();
    return content;
  }
  #view(actor, rec) {
    const page = pageBySlug(rec.slug);
    return {
      slug: rec.slug, version: rec.version, status: rec.status,
      nameBn: page.nameBn, nameEn: page.nameEn,
      acceptanceRequired: page.acceptanceRequired,
      isCurrentPublished: this.current.get(rec.slug) === rec.version
        && rec.status === "published",
      content: structuredClone(rec.content),
      disclaimer: { ...DISCLAIMER },
      legalAdvice: false, lawyerReviewProven: false,
      contentHash: contentHashOf(rec.slug, rec.version, rec.content),
      gate: evaluateLegalGate(rec.content),
      revision: rec.revision,
      ...(this.#staff(actor) ? { createdBy: rec.createdBy,
        submittedBy: rec.submittedBy,
        review: structuredClone(rec.review),
        withdrawReason: rec.withdrawReason } : {}),
    };
  }

  // ---- সুপার-অ্যাডমিন: খসড়া তৈরি ও বদল ----
  createVersion(actor, body = {}) {
    this.#role(actor, "super_admin");
    this.#body(body, ["slug", "version", "titleBn", "titleEn",
      "summaryBn", "summaryEn", "sections", "materialChange",
      "idempotencyKey"]);
    this.#writable();
    this.#page(body.slug);
    if (!parseVersion(body.version)) fail("VALIDATION");
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    const content = this.#contentFrom(body);
    const hash = digest({ slug: body.slug, v: body.version, content });
    const idemKey = body.idempotencyKey
      ? `${actor.actorId}\0${body.idempotencyKey}` : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return this.#view(actor, this.#record(prior.slug, prior.version));
    }
    const siblings = [...this.versions.values()]
      .filter((v) => v.slug === body.slug);
    if (siblings.some((v) => v.version === body.version))
      fail("VERSION_EXISTS", 409);
    for (const s of siblings)
      if (cmpVersion(body.version, s.version) <= 0)
        fail("VERSION_NOT_NEWER", 409);
    if (siblings.length >= this.maxVersionsPerPage)
      fail("LIMIT_REACHED", 409);
    const rec = { slug: body.slug, version: body.version,
      status: "draft", content, revision: 1,
      createdBy: actor.actorId, submittedBy: null,
      review: null, withdrawReason: null };
    this.versions.set(`${rec.slug}\0${rec.version}`, rec);
    if (idemKey) this.idempotency.set(idemKey,
      { hash, slug: rec.slug, version: rec.version });
    this.#audit(actor, "legal.version_created", `${rec.slug}@${rec.version}`);
    return this.#view(actor, rec);
  }
  patchVersion(actor, slug, version, body = {}) {
    this.#role(actor, "super_admin");
    this.#body(body, ["titleBn", "titleEn", "summaryBn", "summaryEn",
      "sections", "materialChange", "expectedRevision"]);
    this.#writable();
    const rec = this.#record(slug, version);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (!["titleBn", "titleEn", "summaryBn", "summaryEn", "sections",
      "materialChange"].some((f) => body[f] !== undefined))
      fail("VALIDATION");
    // সব যাচাই আগে; ব্যর্থতায় আংশিক বদল থাকে না।
    rec.content = this.#contentFrom(body, rec.content);
    rec.revision++;
    this.#audit(actor, "legal.version_patched", `${slug}@${version}`);
    return this.#view(actor, rec);
  }

  // ---- পর্যালোচনা ও প্রকাশ-গেট ----
  submitVersion(actor, slug, version, body = {}) {
    this.#role(actor, "super_admin"); this.#body(body, []);
    this.#writable();
    const rec = this.#record(slug, version);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    this.#gateOrFail(rec);
    rec.status = "in_review"; rec.submittedBy = actor.actorId;
    rec.review = null; rec.revision++;
    this.#audit(actor, "legal.version_submitted", `${slug}@${version}`);
    return this.#view(actor, rec);
  }
  reviewVersion(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    this.#body(body, ["decision", "reason"]);
    this.#writable();
    const rec = this.#record(slug, version);
    if (rec.createdBy === actor.actorId
      || rec.submittedBy === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.status !== "in_review") fail("INVALID_STATE", 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED");
    if (body.decision === "approved") this.#gateOrFail(rec);
    rec.status = body.decision;
    rec.review = { reviewerId: actor.actorId, decision: body.decision,
      reason: body.reason?.trim() ?? null, lawyerReviewProven: false };
    rec.revision++;
    this.#audit(actor, `legal.version_${body.decision}`,
      `${slug}@${version}`);
    return this.#view(actor, rec);
  }
  reopenVersion(actor, slug, version, body = {}) {
    this.#role(actor, "super_admin"); this.#body(body, []);
    this.#writable();
    const rec = this.#record(slug, version);
    if (rec.status !== "rejected") fail("INVALID_STATE", 409);
    rec.status = "draft"; rec.review = null; rec.submittedBy = null;
    rec.revision++;
    this.#audit(actor, "legal.version_reopened", `${slug}@${version}`);
    return this.#view(actor, rec);
  }
  publishVersion(actor, slug, version, body = {}) {
    this.#role(actor, "super_admin"); this.#body(body, []);
    const rec = this.#record(slug, version);
    if (rec.status === "published"
      && this.current.get(slug) === version)
      return { ...this.#view(actor, rec), alreadyPublished: true };
    this.#writable();
    if (rec.status !== "approved") fail("INVALID_STATE", 409);
    // অনুমোদনের পরও গেট আবার চলে: পর্যালোচনা গেটের বিকল্প নয়, আর
    // কার্যকর তারিখ পেছনে বসানোর কোনো ক্ষেত্রই নেই।
    this.#gateOrFail(rec);
    const priorVersion = this.current.get(slug);
    if (priorVersion && priorVersion !== version) {
      const prior = this.#record(slug, priorVersion);
      if (prior.status === "published") {
        prior.status = "superseded"; prior.revision++;
      }
    }
    rec.status = "published"; rec.revision++;
    this.current.set(slug, version);
    this.#audit(actor, "legal.version_published", `${slug}@${version}`);
    return { ...this.#view(actor, rec), alreadyPublished: false,
      supersededVersion: priorVersion ?? null };
  }
  withdrawVersion(actor, slug, version, body = {}) {
    this.#role(actor, "reviewer", "super_admin");
    this.#body(body, ["reason"]);
    // প্রত্যাহার নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে।
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#record(slug, version);
    if (rec.status !== "published"
      || this.current.get(slug) !== version)
      fail("INVALID_STATE", 409);
    rec.status = "withdrawn";
    rec.withdrawReason = body.reason.trim(); rec.revision++;
    const rest = [...this.versions.values()]
      .filter((v) => v.slug === slug && v.status === "superseded")
      .sort((a, b) => cmpVersion(a.version, b.version));
    const fallback = rest.length ? rest[rest.length - 1] : null;
    if (fallback) { fallback.status = "published"; fallback.revision++; }
    this.current.set(slug, fallback?.version ?? null);
    this.#audit(actor, "legal.version_withdrawn", `${slug}@${version}`);
    return { ...this.#view(actor, rec),
      currentPublished: this.current.get(slug) };
  }

  // ---- পড়া: পৃষ্ঠা, ইতিহাস ----
  #currentRecord(slug) {
    this.#page(slug);
    const version = this.current.get(slug);
    if (!version) return null;
    const rec = this.#record(slug, version);
    return rec.status === "published" ? rec : null;
  }
  listPages(actor) {
    this.#actor(actor);
    const pages = LEGAL_PAGES.map((page) => {
      const rec = this.#currentRecord(page.slug);
      return { slug: page.slug, nameBn: page.nameBn, nameEn: page.nameEn,
        acceptanceRequired: page.acceptanceRequired,
        status: rec ? "published" : "not_published",
        currentVersion: rec?.version ?? null,
        titleBn: rec?.content.titleBn ?? null,
        titleEn: rec?.content.titleEn ?? null,
        acceptance: this.#acceptanceState(actor, page.slug),
        legalAdvice: false, lawyerReviewProven: false };
    });
    return { pages, total: pages.length,
      disclaimer: { ...DISCLAIMER } };
  }
  getPage(actor, slug) {
    this.#actor(actor);
    const rec = this.#currentRecord(slug);
    if (!rec) fail("NO_PUBLISHED_PAGE", 409);
    return { ...this.#view(actor, rec),
      acceptance: this.#acceptanceState(actor, slug) };
  }
  listVersions(actor, slug) {
    this.#actor(actor); this.#page(slug);
    const versions = [...this.versions.values()]
      .filter((v) => v.slug === slug
        && (this.#staff(actor) || PUBLIC_STATES.includes(v.status)))
      .sort((a, b) => cmpVersion(a.version, b.version))
      .map((v) => this.#view(actor, v));
    return { slug, versions, total: versions.length,
      currentPublished: this.current.get(slug) };
  }
  getVersion(actor, slug, version) {
    this.#actor(actor);
    return this.#view(actor, this.#visibleRecord(actor, slug, version));
  }

  // ---- সম্মতি: শুধু নিজের, শুধু চলতি সংস্করণে ----
  #ownRecords(actor, slug = null) {
    return this.acceptances.filter((r) =>
      r.tenantId === actor.tenantId && r.actorId === actor.actorId
      && (slug === null || r.slug === slug));
  }
  #acceptanceState(actor, slug) {
    const page = pageBySlug(slug);
    const current = this.#currentRecord(slug);
    const own = this.#ownRecords(actor, slug);
    const latest = own.length ? own[own.length - 1] : null;
    let state;
    if (!current) state = "not_published";
    else if (!latest) state = "not_accepted";
    else if (latest.version === current.version)
      state = latest.decision === "accepted"
        ? "accepted_current" : "declined_current";
    else if (latest.decision === "declined")
      state = "declined_outdated";
    else state = current.content.materialChange
      ? "accepted_outdated_material"
      : "accepted_outdated_nonmaterial";
    const needsAcceptance = Boolean(current && page.acceptanceRequired
      && ["not_accepted", "declined_current", "declined_outdated",
        "accepted_outdated_material"].includes(state));
    return { slug, state, needsAcceptance,
      currentVersion: current?.version ?? null,
      latestDecision: latest ? { version: latest.version,
        decision: latest.decision, locale: latest.locale,
        contentHash: latest.contentHash,
        recordedAt: latest.recordedAt } : null,
      // সম্মতির রেকর্ড পরিচয় বা অভিভাবকের সম্মতির প্রমাণ নয়।
      identityProven: false, guardianConsentProven: false };
  }
  #decide(actor, slug, body, decision) {
    this.#actor(actor);
    this.#body(body, ["version", "locale"]);
    this.#page(slug);
    if (!["bn", "en"].includes(body.locale)) fail("VALIDATION");
    const current = this.#currentRecord(slug);
    if (!current) fail("NO_PUBLISHED_PAGE", 409);
    if (body.version !== current.version) fail("STALE_VERSION", 409);
    const own = this.#ownRecords(actor, slug);
    const latest = own.length ? own[own.length - 1] : null;
    if (latest && latest.version === current.version
      && latest.decision === decision)
      return { ...this.#acceptanceState(actor, slug),
        alreadyRecorded: true, record: structuredClone(latest) };
    if (this.acceptances.length >= this.maxAcceptanceRecords)
      fail("LIMIT_REACHED", 409);
    const record = { seq: this.acceptances.length + 1,
      tenantId: actor.tenantId, actorId: actor.actorId,
      slug, version: current.version, decision,
      locale: body.locale,
      contentHash: contentHashOf(slug, current.version, current.content),
      recordedAt: new Date(this.now()).toISOString() };
    this.acceptances.push(record);
    this.#audit(actor, `legal.${decision}`, `${slug}@${current.version}`);
    return { ...this.#acceptanceState(actor, slug),
      alreadyRecorded: false, record: structuredClone(record) };
  }
  acceptPage(actor, slug, body = {}) {
    return this.#decide(actor, slug, body, "accepted");
  }
  declinePage(actor, slug, body = {}) {
    // প্রত্যাখ্যান সৎভাবে নথিভুক্ত হয়; কোন সেবা সীমিত হবে তা এই
    // মডিউল ঠিক করে না, তাই সেই দাবিও করে না।
    const result = this.#decide(actor, slug, body, "declined");
    return { ...result, serviceRestriction: "not_determined_here" };
  }
  myAcceptances(actor) {
    this.#actor(actor);
    const pages = PAGE_SLUGS.map((slug) =>
      this.#acceptanceState(actor, slug));
    return { pages,
      requiredAcceptances: pages.filter((p) => p.needsAcceptance)
        .map((p) => p.slug),
      records: structuredClone(this.#ownRecords(actor)) };
  }

  screenData(actor, slug = "terms") {
    this.#actor(actor); this.#page(slug);
    let page = null;
    try { page = this.getPage(actor, slug); }
    catch (e) { if (e.code !== "NO_PUBLISHED_PAGE") throw e; }
    return { role: actor.role, actorId: actor.actorId, slug,
      pages: this.listPages(actor).pages, page,
      versions: this.listVersions(actor, slug).versions,
      currentPublished: this.current.get(slug),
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
    return { pages: LEGAL_PAGES.length,
      publishedPages: LEGAL_PAGES
        .filter((p) => this.#currentRecord(p.slug)).length,
      versions: this.versions.size, byStatus,
      acceptanceRecords: this.acceptances.length,
      writesFrozen: this.#frozen(), auditChain: false,
      legalAdvice: false, lawyerReviewProven: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
