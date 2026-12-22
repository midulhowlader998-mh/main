// ধাপ ৮৯১–৮৯৫ ম্যাগাজিন মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। সংখ্যা ও বিভাগ ধরে সাজানো ডিজিটাল পত্রিকা:
// সম্পাদক সংখ্যা ও বিভাগ সাজায়, লেখক নিজের লেখা জমা দেয়,
// প্রচ্ছদ ও অবদানকারীর কৃতিত্ব বাঁধা হয়, পর্যালোচনা ও অনুমোদনের
// পর প্রকাশ-পোর্ট নিশ্চিত করলে তবেই প্রকাশিত; পুরোনো সংখ্যা
// সংরক্ষণে থাকে। ছাপা বিতরণ ও অন্য পত্রিকার সংখ্যা হুবহু তোলা
// পরিধির বাইরে; পাঠক/বিক্রির সংখ্যা মাপা হয় না, বানানোও হয় না
// (readerCount/salesCount: null, not_measured)। সৎ সীমা:
// প্রকাশ-পোর্ট (publishPort) অসংযুক্ত থাকলে সংখ্যা
// publish_pending থাকে; অধিকার-পোর্ট (entitlementPort) অসংযুক্ত
// থাকলে entitled সংখ্যার মূল লেখা আটকে (pending) থাকে —
// কোনোটাই প্রকাশিত/প্রবেশযোগ্য বলে দাবি নয়। শিশু সুরক্ষা শ্রেণি
// ও অপ্রাপ্তবয়স্ক-জড়িত লেখা/অবদানকারীর নিয়ম কাঠামোতেই বাঁধা;
// খসড়া সংখ্যা পাঠক দেখে না, অবদানকারীর ব্যক্তিগত যোগাযোগ
// সংগ্রহই হয় না, অন্য ভাড়াটের সংখ্যা কখনো দেখা যায় না
// (NOT_FOUND)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে: tenant_admin প্রধান সম্পাদক,
// editor বিভাগ-সম্পাদক, author লেখক, member পাঠক। কর্মী ভূমিকা
// (staff/super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও
// denied — কর্মীরা ভাড়াটের খসড়া সংখ্যায় ঢুকতে পারে না। দেহ
// থেকে ভূমিকা কখনো আসে না।
export const MAGAZINE_ROLES = Object.freeze([
  "tenant_admin", "editor", "author", "member",
]);
export const ISSUE_STATES = Object.freeze([
  "draft", "in_review", "changes_requested", "approved",
  "publish_pending", "published", "archived", "withdrawn",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed", "adult_only",
]);
export const ACCESS_CLASSES = Object.freeze([
  "public", "members", "entitled",
]);
export const ARTICLE_ORIGINS = Object.freeze([
  "own_work", "commissioned", "public_domain",
]);
export const CREDIT_ROLES = Object.freeze([
  "writer", "photographer", "illustrator", "translator", "editor",
]);
// অপ্রাপ্তবয়স্ক জড়িত থাকলে শনাক্তকরণের একমাত্র অনুমোদিত মান "none"।
export const MINOR_IDENTIFICATIONS = Object.freeze([
  "none", "named", "photo", "location", "contact",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "published", "publicVisible", "publicationRef", "approvedBy",
  "approvedHash", "contentHash", "hash", "authorId", "createdBy",
  "editedBy", "lastEditedBy", "entitled", "entitlementRef",
  "readerCount", "readers", "views", "viewCount", "salesCount",
  "copiesSold", "printRun", "distribution", "shippingAddress",
  "contactEmail", "contactPhone", "phone", "email", "address",
  "copiedFrom", "importedFrom", "sourceUrl", "originalAuthor",
  "onBehalfOf", "auditChain", "writesEnabled", "killSwitch",
  "publishPortBound", "entitlementPortBound", "seq", "position",
  "publishedAt", "createdAt", "updatedAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class MagazineService {
  // publishPort: async ({tenantId, issueKey, issueNumber,
  // contentHash}) => {published:true, publicationRef, issueKey,
  // contentHash} — আসল প্রকাশ-ব্যবস্থায় পৌঁছানোর একমাত্র পথ।
  // entitlementPort: async ({tenantId, actorId, issueKey,
  // accessClass, audienceClass}) => {entitled:true,
  // entitlementRef, issueKey, actorId} — entitled সংখ্যার মূল
  // লেখা পড়ার একমাত্র পথ। অসংযুক্ত (null) হলে প্রকাশ
  // publish_pending ও মূল লেখা আটকানো (pending) থাকে।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, entitlementPort = null,
    portTimeoutMs = 5000, maxIssuesPerTenant = 500,
    maxSectionsPerIssue = 50, maxArticlesPerIssue = 200,
    maxContributorsPerIssue = 200,
    maxCorrectionsPerIssue = 100, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.entitlementPort = entitlementPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxIssuesPerTenant = maxIssuesPerTenant;
    this.maxSectionsPerIssue = maxSectionsPerIssue;
    this.maxArticlesPerIssue = maxArticlesPerIssue;
    this.maxContributorsPerIssue = maxContributorsPerIssue;
    this.maxCorrectionsPerIssue = maxCorrectionsPerIssue;
    this.maxAuditRows = maxAuditRows;
    this.issues = new Map(); // `${tenantId}\0${issueKey}` -> record
    this.articles = new Map(); // `${tenantId}\0${articleKey}`
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !MAGAZINE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("magazine") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  entitlementPortBound() {
    return typeof this.entitlementPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; শিরোনাম/মূল লেখা নয়।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max, { contact = false } = {}) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    if (contact && CONTACT_RE.test(value))
      fail("CONTACT_NOT_ALLOWED", 422);
    return value.trim();
  }
  #optionalPlain(value, min, max) {
    if (value === undefined || value === null) return null;
    return this.#plain(value, min, max);
  }
  #ref(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !REF_RE.test(value)
      || MARKUP_RE.test(value) || SECRET_RE.test(value))
      fail("VALIDATION");
    return value;
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #issue(actor, issueKey) {
    const rec = typeof issueKey === "string"
      ? this.issues.get(`${actor.tenantId}\0${issueKey}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownIssues(actor) {
    return [...this.issues.values()]
      .filter((i) => i.tenantId === actor.tenantId);
  }
  #issueArticles(issue) {
    return [...this.articles.values()]
      .filter((a) => a.tenantId === issue.tenantId
        && a.issueKey === issue.issueKey);
  }
  #orderedSections(issue) {
    return [...issue.sections].sort((a, b) => a.position - b.position);
  }
  #orderedArticles(issue, sectionKey = null) {
    const pos = new Map(issue.sections.map((s) => [s.sectionKey,
      s.position]));
    return this.#issueArticles(issue)
      .filter((a) => !sectionKey || a.sectionKey === sectionKey)
      .sort((a, b) => (pos.get(a.sectionKey) - pos.get(b.sectionKey))
        || (a.position - b.position));
  }
  #isContributor(actor, issue) {
    return this.#issueArticles(issue)
      .some((a) => a.authorId === actor.actorId);
  }
  // কে সংখ্যাটি দেখতে পারে: ব্যবস্থাপক সব, লেখক নিজের লেখা থাকা
  // বা প্রকাশিত সংখ্যা, পাঠক শুধু প্রকাশিত/সংরক্ষিত। বাকি সবার
  // কাছে খসড়া অস্তিত্বহীন (NOT_FOUND)।
  #canSeeIssue(actor, issue) {
    if (this.#isManager(actor)) return true;
    if (issue.status === "published" || issue.status === "archived")
      return true;
    return actor.role === "author"
      && this.#isContributor(actor, issue);
  }
  #visibleIssue(actor, issueKey) {
    const issue = this.#issue(actor, issueKey);
    if (!this.#canSeeIssue(actor, issue)) fail("NOT_FOUND", 404);
    return issue;
  }
  #editable(issue) {
    if (issue.status === "published" || issue.status === "archived")
      fail("SILENT_EDIT_FORBIDDEN", 409);
    if (issue.status !== "draft"
      && issue.status !== "changes_requested")
      fail("INVALID_STATE", 409);
  }
  #checkRevision(issue, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== issue.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #touch(actor, issue, action) {
    issue.revision += 1;
    issue.lastEditedBy = actor.actorId;
    issue.revisions.push({ revision: issue.revision,
      editedBy: actor.actorId, status: issue.status });
    this.#audit(actor, action, issue.issueKey);
  }
  // শিশু সুরক্ষা শ্রেণির বাঁধা শর্ত, সংজ্ঞাতেই।
  #issueDefinition(body, existing = null) {
    const audienceClass = body.audienceClass
      ?? existing?.audienceClass ?? "general";
    const accessClass = body.accessClass
      ?? existing?.accessClass ?? "public";
    if (!AUDIENCE_CLASSES.includes(audienceClass)
      || !ACCESS_CLASSES.includes(accessClass)) fail("VALIDATION");
    if (audienceClass === "child_directed"
      && accessClass === "public") fail("CHILD_SAFETY", 422);
    if (audienceClass === "adult_only"
      && accessClass !== "entitled") fail("CHILD_SAFETY", 422);
    let safeguardingNoteBn = existing?.safeguardingNoteBn ?? null;
    let safeguardingNoteEn = existing?.safeguardingNoteEn ?? null;
    if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    }
    if ((audienceClass === "child_directed"
      || audienceClass === "teen")
      && (!safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    // প্রচ্ছদে অপ্রাপ্তবয়স্কের ছবি কোনো শ্রেণিতেই নয়।
    const coverMinorDepicted = body.coverMinorDepicted
      ?? existing?.coverMinorDepicted ?? false;
    if (typeof coverMinorDepicted !== "boolean") fail("VALIDATION");
    if (coverMinorDepicted) fail("CHILD_SAFETY", 422);
    const coverRef = body.coverRef !== undefined
      ? this.#ref(body.coverRef) : (existing?.coverRef ?? null);
    let coverAltBn = existing?.coverAltBn ?? null;
    let coverAltEn = existing?.coverAltEn ?? null;
    if (body.coverAltBn !== undefined
      || body.coverAltEn !== undefined) {
      coverAltBn = this.#optionalPlain(body.coverAltBn, 3, 300);
      coverAltEn = this.#optionalPlain(body.coverAltEn, 3, 300);
    }
    if (coverRef && (!coverAltBn || !coverAltEn))
      fail("COVER_REQUIRED", 422);
    return { audienceClass, accessClass, safeguardingNoteBn,
      safeguardingNoteEn, coverMinorDepicted, coverRef,
      coverAltBn, coverAltEn };
  }
  #issueContent(body, existing = null) {
    const pick = (field, min, max) => body[field] !== undefined
      ? this.#plain(body[field], min, max)
      : (existing ? existing[field] : this.#plain(body[field], min, max));
    return {
      titleBn: pick("titleBn", 3, 200),
      titleEn: pick("titleEn", 3, 200),
      subtitleBn: body.subtitleBn !== undefined
        ? this.#optionalPlain(body.subtitleBn, 3, 300)
        : (existing?.subtitleBn ?? null),
      subtitleEn: body.subtitleEn !== undefined
        ? this.#optionalPlain(body.subtitleEn, 3, 300)
        : (existing?.subtitleEn ?? null),
    };
  }
  createIssue(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["issueKey", "issueNumber", "titleBn", "titleEn",
      "subtitleBn", "subtitleEn", "coverRef", "coverAltBn",
      "coverAltEn", "coverMinorDepicted", "audienceClass",
      "accessClass", "safeguardingNoteBn", "safeguardingNoteEn"]);
    this.#writable();
    if (!KEY_RE.test(body.issueKey ?? "")
      || !Number.isInteger(body.issueNumber)
      || body.issueNumber < 1 || body.issueNumber > 100000)
      fail("VALIDATION");
    const definition = this.#issueDefinition(body);
    const content = this.#issueContent(body);
    const existing = this.issues.get(
      `${actor.tenantId}\0${body.issueKey}`);
    if (existing) {
      const same = existing.issueNumber === body.issueNumber
        && existing.titleBn === content.titleBn
        && existing.titleEn === content.titleEn
        && existing.coverRef === definition.coverRef
        && existing.audienceClass === definition.audienceClass
        && existing.accessClass === definition.accessClass;
      if (!same) fail("ISSUE_EXISTS", 409);
      return { ...this.#issueView(actor, existing),
        alreadyExists: true };
    }
    if (this.#ownIssues(actor)
      .some((i) => i.issueNumber === body.issueNumber))
      fail("ISSUE_EXISTS", 409);
    if (this.#ownIssues(actor).length >= this.maxIssuesPerTenant)
      fail("LIMIT_REACHED", 409);
    const issue = { tenantId: actor.tenantId,
      issueKey: body.issueKey, issueNumber: body.issueNumber,
      ...content, ...definition, status: "draft",
      createdBy: actor.actorId, lastEditedBy: actor.actorId,
      approvedBy: null, approvedHash: null,
      publicationStatus: "not_published", publicationRef: null,
      withdrawReason: null, sections: [], contributors: [],
      corrections: [], revision: 1,
      revisions: [{ revision: 1, editedBy: actor.actorId,
        status: "draft" }] };
    this.issues.set(`${actor.tenantId}\0${issue.issueKey}`, issue);
    this.#audit(actor, "issue_created", issue.issueKey);
    return this.#issueView(actor, issue);
  }
  updateIssue(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["titleBn", "titleEn", "subtitleBn",
      "subtitleEn", "coverRef", "coverAltBn", "coverAltEn",
      "coverMinorDepicted", "audienceClass", "accessClass",
      "safeguardingNoteBn", "safeguardingNoteEn",
      "expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    this.#checkRevision(issue, body);
    const definition = this.#issueDefinition(body, issue);
    // শ্রেণি বদলালে পুরোনো লেখাগুলোও নতুন শ্রেণির শর্ত মানবে।
    if (definition.audienceClass === "child_directed"
      || definition.audienceClass === "teen")
      for (const a of this.#issueArticles(issue)) {
        if (definition.audienceClass === "child_directed"
          && a.mediaRef) fail("CHILD_SAFETY", 422);
        if (!a.safeguardingNoteBn || !a.safeguardingNoteEn)
          fail("CHILD_SAFETY", 422);
      }
    Object.assign(issue, this.#issueContent(body, issue), definition);
    this.#touch(actor, issue, "issue_updated");
    return this.#issueView(actor, issue);
  }
  createSection(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["sectionKey", "titleBn", "titleEn",
      "descriptionBn", "descriptionEn", "editorId"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    if (!KEY_RE.test(body.sectionKey ?? "")) fail("VALIDATION");
    const section = { sectionKey: body.sectionKey,
      titleBn: this.#plain(body.titleBn, 2, 120),
      titleEn: this.#plain(body.titleEn, 2, 120),
      descriptionBn: this.#optionalPlain(body.descriptionBn, 3, 500),
      descriptionEn: this.#optionalPlain(body.descriptionEn, 3, 500),
      editorId: body.editorId === undefined
        ? null : (ID_RE.test(body.editorId ?? "")
          ? body.editorId : fail("VALIDATION")) };
    const existing = issue.sections
      .find((s) => s.sectionKey === section.sectionKey);
    if (existing) {
      const same = existing.titleBn === section.titleBn
        && existing.titleEn === section.titleEn
        && existing.editorId === section.editorId;
      if (!same) fail("SECTION_EXISTS", 409);
      return { ...this.#issueView(actor, issue), alreadyExists: true };
    }
    if (issue.sections.some((s) => s.titleBn === section.titleBn
      || s.titleEn === section.titleEn)) fail("SECTION_EXISTS", 409);
    if (issue.sections.length >= this.maxSectionsPerIssue)
      fail("LIMIT_REACHED", 409);
    section.position = issue.sections.length + 1;
    issue.sections.push(section);
    this.#touch(actor, issue, "section_created");
    return this.#issueView(actor, issue);
  }
  reorderSections(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["sectionKeys", "expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    this.#checkRevision(issue, body);
    const keys = body.sectionKeys;
    if (!Array.isArray(keys)
      || keys.length !== issue.sections.length
      || new Set(keys).size !== keys.length
      || keys.some((k) => !issue.sections
        .some((s) => s.sectionKey === k))) fail("VALIDATION");
    keys.forEach((k, idx) => {
      issue.sections.find((s) => s.sectionKey === k).position = idx + 1;
    });
    this.#touch(actor, issue, "sections_reordered");
    return this.#issueView(actor, issue);
  }
  // লেখার সংজ্ঞা: মৌলিকত্বের ঘোষণা ও শিশু সুরক্ষা বাঁধা।
  #articleDefinition(body, issue, existing = null) {
    if (body.originalWork !== true) fail("COPIED_CONTENT", 422);
    const origin = body.origin ?? existing?.origin ?? "own_work";
    if (!ARTICLE_ORIGINS.includes(origin)) fail("VALIDATION");
    let rightsNoteBn = existing?.rightsNoteBn ?? null;
    let rightsNoteEn = existing?.rightsNoteEn ?? null;
    if (body.rightsNoteBn !== undefined
      || body.rightsNoteEn !== undefined) {
      rightsNoteBn = this.#optionalPlain(body.rightsNoteBn, 10, 1000);
      rightsNoteEn = this.#optionalPlain(body.rightsNoteEn, 10, 1000);
    }
    if (origin === "public_domain"
      && (!rightsNoteBn || !rightsNoteEn))
      fail("RIGHTS_NOTE_REQUIRED", 422);
    const minorInvolved = body.minorInvolved
      ?? existing?.minorInvolved ?? false;
    const minorIdentification = body.minorIdentification
      ?? existing?.minorIdentification ?? "none";
    if (typeof minorInvolved !== "boolean"
      || !MINOR_IDENTIFICATIONS.includes(minorIdentification))
      fail("VALIDATION");
    let safeguardingNoteBn = existing?.safeguardingNoteBn ?? null;
    let safeguardingNoteEn = existing?.safeguardingNoteEn ?? null;
    if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    }
    const mediaRef = body.mediaRef !== undefined
      ? this.#ref(body.mediaRef) : (existing?.mediaRef ?? null);
    let mediaAltBn = existing?.mediaAltBn ?? null;
    let mediaAltEn = existing?.mediaAltEn ?? null;
    if (body.mediaAltBn !== undefined
      || body.mediaAltEn !== undefined) {
      mediaAltBn = this.#optionalPlain(body.mediaAltBn, 3, 300);
      mediaAltEn = this.#optionalPlain(body.mediaAltEn, 3, 300);
    }
    if (mediaRef && (!mediaAltBn || !mediaAltEn)) fail("VALIDATION");
    if (minorInvolved && (minorIdentification !== "none" || mediaRef
      || !safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    if (issue.audienceClass === "child_directed" && mediaRef)
      fail("CHILD_SAFETY", 422);
    if ((issue.audienceClass === "child_directed"
      || issue.audienceClass === "teen")
      && (!safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    return { origin, rightsNoteBn, rightsNoteEn, minorInvolved,
      minorIdentification, safeguardingNoteBn, safeguardingNoteEn,
      mediaRef, mediaAltBn, mediaAltEn };
  }
  #articleContent(body, existing = null) {
    const pick = (field, min, max, required) =>
      body[field] !== undefined
        ? this.#optionalPlain(body[field], min, max)
        : (existing ? existing[field]
          : (required ? this.#plain(body[field], min, max) : null));
    return {
      titleBn: pick("titleBn", 3, 200, true),
      titleEn: pick("titleEn", 3, 200, true),
      summaryBn: pick("summaryBn", 3, 500, false),
      summaryEn: pick("summaryEn", 3, 500, false),
      bodyBn: pick("bodyBn", 10, 100000, false),
      bodyEn: pick("bodyEn", 10, 100000, false),
    };
  }
  #duplicateArticle(actor, content, excludeKey = null) {
    if (!content.bodyBn && !content.bodyEn) return;
    for (const a of this.articles.values()) {
      if (a.tenantId !== actor.tenantId
        || a.articleKey === excludeKey) continue;
      const sameBn = content.bodyBn && a.titleBn === content.titleBn
        && a.bodyBn === content.bodyBn;
      const sameEn = content.bodyEn && a.titleEn === content.titleEn
        && a.bodyEn === content.bodyEn;
      if (sameBn || sameEn) fail("DUPLICATE_ARTICLE", 409);
    }
  }
  createArticle(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["articleKey", "sectionKey", "titleBn",
      "titleEn", "summaryBn", "summaryEn", "bodyBn", "bodyEn",
      "originalWork", "origin", "rightsNoteBn", "rightsNoteEn",
      "minorInvolved", "minorIdentification", "safeguardingNoteBn",
      "safeguardingNoteEn", "mediaRef", "mediaAltBn", "mediaAltEn"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    if (!KEY_RE.test(body.articleKey ?? "")) fail("VALIDATION");
    const section = issue.sections
      .find((s) => s.sectionKey === body.sectionKey);
    if (!section) fail("NOT_FOUND", 404);
    const definition = this.#articleDefinition(body, issue);
    const content = this.#articleContent(body);
    const existing = this.articles.get(
      `${actor.tenantId}\0${body.articleKey}`);
    if (existing) {
      const same = existing.issueKey === issue.issueKey
        && existing.sectionKey === body.sectionKey
        && existing.authorId === actor.actorId
        && existing.titleBn === content.titleBn
        && existing.bodyBn === content.bodyBn
        && existing.bodyEn === content.bodyEn;
      if (!same) fail("ARTICLE_EXISTS", 409);
      return { ...this.#articleView(actor, issue, existing, true),
        alreadyExists: true };
    }
    this.#duplicateArticle(actor, content);
    if (this.#issueArticles(issue).length
      >= this.maxArticlesPerIssue) fail("LIMIT_REACHED", 409);
    const siblings = this.#orderedArticles(issue, body.sectionKey);
    const article = { tenantId: actor.tenantId,
      articleKey: body.articleKey, issueKey: issue.issueKey,
      sectionKey: body.sectionKey,
      position: siblings.length + 1, ...content, ...definition,
      authorId: actor.actorId, lastEditedBy: actor.actorId };
    this.articles.set(`${actor.tenantId}\0${article.articleKey}`,
      article);
    this.#touch(actor, issue, "article_created");
    return this.#articleView(actor, issue, article, true);
  }
  #visibleArticle(actor, issue, articleKey) {
    const article = typeof articleKey === "string"
      ? this.articles.get(`${actor.tenantId}\0${articleKey}`)
      : undefined;
    if (!article || article.issueKey !== issue.issueKey)
      fail("NOT_FOUND", 404);
    if (this.#isManager(actor)) return article;
    if (article.authorId === actor.actorId) return article;
    if (issue.status === "published" || issue.status === "archived")
      return article;
    fail("NOT_FOUND", 404);
  }
  updateArticle(actor, issueKey, articleKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["sectionKey", "titleBn", "titleEn",
      "summaryBn", "summaryEn", "bodyBn", "bodyEn", "originalWork",
      "origin", "rightsNoteBn", "rightsNoteEn", "minorInvolved",
      "minorIdentification", "safeguardingNoteBn",
      "safeguardingNoteEn", "mediaRef", "mediaAltBn", "mediaAltEn",
      "expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    this.#checkRevision(issue, body);
    const article = this.#visibleArticle(actor, issue, articleKey);
    if (actor.role === "author"
      && article.authorId !== actor.actorId) fail("NOT_FOUND", 404);
    const content = this.#articleContent(body, article);
    const definition = this.#articleDefinition(body, issue, article);
    this.#duplicateArticle(actor, content, article.articleKey);
    if (body.sectionKey !== undefined
      && body.sectionKey !== article.sectionKey) {
      // বিভাগ বদল মানে সরানো — একই লেখা দুই বিভাগে নয়।
      const target = issue.sections
        .find((s) => s.sectionKey === body.sectionKey);
      if (!target) fail("NOT_FOUND", 404);
      const oldSection = article.sectionKey;
      article.sectionKey = body.sectionKey;
      article.position = this.#orderedArticles(issue, body.sectionKey)
        .filter((a) => a.articleKey !== article.articleKey).length + 1;
      this.#renumber(issue, oldSection);
    }
    Object.assign(article, content, definition);
    article.lastEditedBy = actor.actorId;
    this.#touch(actor, issue, "article_updated");
    return this.#articleView(actor, issue, article, true);
  }
  #renumber(issue, sectionKey) {
    this.#orderedArticles(issue, sectionKey)
      .forEach((a, idx) => { a.position = idx + 1; });
  }
  removeArticle(actor, issueKey, articleKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    this.#checkRevision(issue, body);
    const article = this.#visibleArticle(actor, issue, articleKey);
    // লেখক অন্যের লেখা সরাতে পারে না।
    if (actor.role === "author"
      && article.authorId !== actor.actorId) fail("NOT_FOUND", 404);
    this.articles.delete(`${actor.tenantId}\0${article.articleKey}`);
    issue.contributors = issue.contributors
      .filter((c) => c.articleKey !== article.articleKey);
    this.#renumber(issue, article.sectionKey);
    this.#touch(actor, issue, "article_removed");
    return { removed: true, articleKey: article.articleKey,
      issueKey: issue.issueKey, readerCount: null,
      readerCountStatus: "not_measured", auditChain: false };
  }
  reorderArticles(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["sectionKey", "articleKeys",
      "expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    this.#checkRevision(issue, body);
    const current = this.#orderedArticles(issue, body.sectionKey);
    if (!issue.sections.some((s) => s.sectionKey === body.sectionKey))
      fail("NOT_FOUND", 404);
    const keys = body.articleKeys;
    if (!Array.isArray(keys) || keys.length !== current.length
      || new Set(keys).size !== keys.length
      || keys.some((k) => !current
        .some((a) => a.articleKey === k))) fail("VALIDATION");
    keys.forEach((k, idx) => {
      current.find((a) => a.articleKey === k).position = idx + 1;
    });
    this.#touch(actor, issue, "articles_reordered");
    return this.#issueView(actor, issue);
  }
  addContributor(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["contributorKey", "nameBn", "nameEn",
      "creditRole", "articleKey", "consentConfirmed", "isMinor",
      "safeguardingNoteBn", "safeguardingNoteEn"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    if (!KEY_RE.test(body.contributorKey ?? "")
      || !CREDIT_ROLES.includes(body.creditRole)) fail("VALIDATION");
    if (body.consentConfirmed !== true)
      fail("CONSENT_REQUIRED", 422);
    if (body.articleKey !== undefined && body.articleKey !== null
      && !this.#issueArticles(issue)
        .some((a) => a.articleKey === body.articleKey))
      fail("NOT_FOUND", 404);
    const isMinor = body.isMinor ?? false;
    if (typeof isMinor !== "boolean") fail("VALIDATION");
    let safeguardingNoteBn = null;
    let safeguardingNoteEn = null;
    if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    }
    if (isMinor && (!safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    const contributor = { contributorKey: body.contributorKey,
      nameBn: this.#plain(body.nameBn, 2, 120, { contact: true }),
      nameEn: this.#plain(body.nameEn, 2, 120, { contact: true }),
      creditRole: body.creditRole,
      articleKey: body.articleKey ?? null,
      consentConfirmed: true, isMinor,
      safeguardingNoteBn, safeguardingNoteEn };
    const existing = issue.contributors
      .find((c) => c.contributorKey === contributor.contributorKey);
    if (existing) {
      const same = existing.nameBn === contributor.nameBn
        && existing.nameEn === contributor.nameEn
        && existing.creditRole === contributor.creditRole
        && existing.articleKey === contributor.articleKey;
      if (!same) fail("CONTRIBUTOR_EXISTS", 409);
      return { ...this.#issueView(actor, issue), alreadyExists: true };
    }
    if (issue.contributors.length >= this.maxContributorsPerIssue)
      fail("LIMIT_REACHED", 409);
    issue.contributors.push(contributor);
    this.#touch(actor, issue, "contributor_added");
    return this.#issueView(actor, issue);
  }
  removeContributor(actor, issueKey, contributorKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    this.#editable(issue);
    this.#checkRevision(issue, body);
    const before = issue.contributors.length;
    issue.contributors = issue.contributors
      .filter((c) => c.contributorKey !== contributorKey);
    if (issue.contributors.length === before) fail("NOT_FOUND", 404);
    this.#touch(actor, issue, "contributor_removed");
    return this.#issueView(actor, issue);
  }
  #assertComplete(issue) {
    if (!issue.coverRef || !issue.coverAltBn || !issue.coverAltEn)
      fail("COVER_REQUIRED", 422);
    const articles = this.#orderedArticles(issue);
    if (!issue.sections.length || !articles.length)
      fail("EMPTY_ISSUE", 422);
    for (const s of issue.sections)
      if (!articles.some((a) => a.sectionKey === s.sectionKey))
        fail("EMPTY_SECTION", 422);
    for (const a of articles)
      if (!a.titleBn || !a.titleEn || !a.summaryBn || !a.summaryEn
        || !a.bodyBn || !a.bodyEn) fail("INCOMPLETE_ARTICLE", 422);
  }
  #contentHash(issue) {
    return digest({
      issueKey: issue.issueKey, issueNumber: issue.issueNumber,
      titleBn: issue.titleBn, titleEn: issue.titleEn,
      subtitleBn: issue.subtitleBn, subtitleEn: issue.subtitleEn,
      coverRef: issue.coverRef, coverAltBn: issue.coverAltBn,
      coverAltEn: issue.coverAltEn,
      audienceClass: issue.audienceClass,
      accessClass: issue.accessClass,
      sections: this.#orderedSections(issue).map((s) => ({
        sectionKey: s.sectionKey, titleBn: s.titleBn,
        titleEn: s.titleEn, position: s.position })),
      articles: this.#orderedArticles(issue).map((a) => ({
        articleKey: a.articleKey, sectionKey: a.sectionKey,
        position: a.position, titleBn: a.titleBn,
        titleEn: a.titleEn, summaryBn: a.summaryBn,
        summaryEn: a.summaryEn, bodyBn: a.bodyBn,
        bodyEn: a.bodyEn, authorId: a.authorId })),
      contributors: issue.contributors.map((c) => ({
        contributorKey: c.contributorKey, nameBn: c.nameBn,
        nameEn: c.nameEn, creditRole: c.creditRole,
        articleKey: c.articleKey })),
    });
  }
  submitIssue(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    if (issue.status !== "draft"
      && issue.status !== "changes_requested")
      fail("INVALID_STATE", 409);
    this.#checkRevision(issue, body);
    this.#assertComplete(issue);
    issue.status = "in_review";
    this.#touch(actor, issue, "issue_submitted");
    return this.#issueView(actor, issue);
  }
  requestChanges(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason", "expectedRevision"]);
    // বন্ধ অবস্থাতেও চলবে: ভুল সংখ্যা আটকে থাকবে না।
    const issue = this.#issue(actor, issueKey);
    if (!["in_review", "approved", "publish_pending"]
      .includes(issue.status)) fail("INVALID_STATE", 409);
    this.#checkRevision(issue, body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    this.#plain(body.reason, 3, 500);
    issue.status = "changes_requested";
    issue.approvedBy = null; issue.approvedHash = null;
    issue.publicationStatus = "not_published";
    issue.publicationRef = null;
    this.#touch(actor, issue, "changes_requested");
    return this.#issueView(actor, issue);
  }
  #assertNotInvolved(actor, issue) {
    if (actor.actorId === issue.createdBy
      || actor.actorId === issue.lastEditedBy
      || this.#isContributor(actor, issue))
      fail("SELF_APPROVAL", 403);
  }
  approveIssue(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    if (issue.status !== "in_review") fail("INVALID_STATE", 409);
    this.#checkRevision(issue, body);
    this.#assertNotInvolved(actor, issue);
    this.#assertComplete(issue);
    issue.status = "approved";
    issue.approvedBy = actor.actorId;
    issue.approvedHash = this.#contentHash(issue);
    // অনুমোদন নিজে শেষ-সম্পাদনা নয়; প্রকাশক আলাদা হতে বাধ্য নয়,
    // কিন্তু স্রষ্টা/লেখক/শেষ সম্পাদক প্রকাশও পারবে না।
    issue.revision += 1;
    issue.revisions.push({ revision: issue.revision,
      editedBy: actor.actorId, status: issue.status });
    this.#audit(actor, "issue_approved", issue.issueKey);
    return this.#issueView(actor, issue);
  }
  async #callPort(port, payload) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }
  async publishIssue(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    const issue = this.#issue(actor, issueKey);
    if (issue.status === "published" || issue.status === "archived")
      return { ...this.#issueView(actor, issue),
        alreadyPublished: true };
    this.#writable();
    if (issue.status !== "approved"
      && issue.status !== "publish_pending")
      fail("INVALID_STATE", 409);
    this.#checkRevision(issue, body);
    this.#assertNotInvolved(actor, issue);
    this.#assertComplete(issue);
    const contentHash = this.#contentHash(issue);
    if (contentHash !== issue.approvedHash)
      fail("INVALID_STATE", 409);
    let outcome = "pending_port_unbound";
    let publicationRef = null;
    if (this.publishPortBound()) {
      try {
        const res = await this.#callPort(this.publishPort, {
          tenantId: actor.tenantId, issueKey: issue.issueKey,
          issueNumber: issue.issueNumber, contentHash });
        if (res?.published === true
          && res.issueKey === issue.issueKey
          && res.contentHash === contentHash
          && typeof res.publicationRef === "string"
          && REF_RE.test(res.publicationRef)) {
          outcome = "published";
          publicationRef = res.publicationRef;
        } else outcome = "pending_port_declined";
      } catch { outcome = "pending_port_failed"; }
    }
    if (outcome === "published") {
      issue.status = "published";
      issue.publicationStatus = "published";
      issue.publicationRef = publicationRef;
    } else {
      // পোর্ট অসংযুক্ত/অস্বীকার/ব্যর্থ: সৎ pending, প্রকাশিত নয়।
      issue.status = "publish_pending";
      issue.publicationStatus = outcome;
      issue.publicationRef = null;
    }
    issue.revision += 1;
    issue.revisions.push({ revision: issue.revision,
      editedBy: actor.actorId, status: issue.status });
    this.#audit(actor, outcome === "published"
      ? "issue_published" : "issue_publish_pending", issue.issueKey);
    return this.#issueView(actor, issue);
  }
  addCorrection(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["articleKey", "correctionBn", "correctionEn",
      "reason"]);
    // বন্ধ অবস্থাতেও চলবে: ভুল সংখ্যা সংশোধনী ছাড়া টিকবে না।
    const issue = this.#issue(actor, issueKey);
    if (issue.status !== "published" && issue.status !== "archived")
      fail("INVALID_STATE", 409);
    if (body.articleKey !== undefined && body.articleKey !== null
      && !this.#issueArticles(issue)
        .some((a) => a.articleKey === body.articleKey))
      fail("NOT_FOUND", 404);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    if (issue.corrections.length >= this.maxCorrectionsPerIssue)
      fail("LIMIT_REACHED", 409);
    const correction = { seq: issue.corrections.length + 1,
      articleKey: body.articleKey ?? null,
      correctionBn: this.#plain(body.correctionBn, 3, 2000),
      correctionEn: this.#plain(body.correctionEn, 3, 2000),
      reason: this.#plain(body.reason, 3, 500),
      correctedBy: actor.actorId, correctedByRole: actor.role };
    issue.corrections.push(correction);
    issue.revision += 1;
    issue.revisions.push({ revision: issue.revision,
      editedBy: actor.actorId, status: issue.status });
    this.#audit(actor, "correction_added", issue.issueKey);
    return this.#issueView(actor, issue);
  }
  archiveIssue(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const issue = this.#issue(actor, issueKey);
    if (issue.status !== "published") fail("INVALID_STATE", 409);
    this.#checkRevision(issue, body);
    issue.status = "archived";
    issue.revision += 1;
    issue.revisions.push({ revision: issue.revision,
      editedBy: actor.actorId, status: issue.status });
    this.#audit(actor, "issue_archived", issue.issueKey);
    return this.#issueView(actor, issue);
  }
  withdrawIssue(actor, issueKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason", "expectedRevision"]);
    // কিল-সুইচ প্রত্যাহার: বন্ধ অবস্থাতেও প্রত্যাহার চলবে।
    const issue = this.#issue(actor, issueKey);
    if (issue.status === "withdrawn") fail("INVALID_STATE", 409);
    this.#checkRevision(issue, body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    this.#plain(body.reason, 3, 500);
    issue.status = "withdrawn";
    issue.withdrawReason = body.reason.trim();
    issue.publicationStatus = "withdrawn";
    issue.revision += 1;
    issue.revisions.push({ revision: issue.revision,
      editedBy: actor.actorId, status: issue.status });
    this.#audit(actor, "issue_withdrawn", issue.issueKey);
    return this.#issueView(actor, issue);
  }
  // অধিকার-পোর্ট: entitled সংখ্যার মূল লেখার একমাত্র পথ।
  async #entitlement(actor, issue) {
    if (issue.accessClass !== "entitled")
      return { entitled: true, status: "not_required" };
    if (this.#isManager(actor)
      || this.#isContributor(actor, issue))
      return { entitled: true, status: "editorial" };
    if (!this.entitlementPortBound())
      return { entitled: false, status: "pending_not_connected" };
    try {
      const res = await this.#callPort(this.entitlementPort, {
        tenantId: actor.tenantId, actorId: actor.actorId,
        issueKey: issue.issueKey, accessClass: issue.accessClass,
        audienceClass: issue.audienceClass });
      if (res?.entitled === true
        && res.issueKey === issue.issueKey
        && res.actorId === actor.actorId
        && typeof res.entitlementRef === "string"
        && REF_RE.test(res.entitlementRef))
        return { entitled: true, status: "entitled" };
      return { entitled: false, status: "not_entitled" };
    } catch { return { entitled: false, status: "pending_port_failed" }; }
  }
  #contributorView(actor, c) {
    const manager = this.#isManager(actor);
    // অপ্রাপ্তবয়স্ক অবদানকারীর নাম পাঠকের কাছে নয়।
    const hideName = c.isMinor && !manager;
    return { contributorKey: c.contributorKey,
      nameBn: hideName ? null : c.nameBn,
      nameEn: hideName ? null : c.nameEn,
      nameWithheld: hideName,
      creditRole: c.creditRole, articleKey: c.articleKey,
      ...(manager ? { isMinor: c.isMinor,
        consentConfirmed: c.consentConfirmed,
        safeguardingNoteBn: c.safeguardingNoteBn,
        safeguardingNoteEn: c.safeguardingNoteEn } : {}) };
  }
  #articleView(actor, issue, a, withBody, entitlement = null) {
    const manager = this.#isManager(actor);
    const own = a.authorId === actor.actorId;
    const gated = issue.accessClass === "entitled"
      && !manager && !own;
    const entitled = entitlement ? entitlement.entitled : !gated;
    const bodyWithheld = withBody && gated && !entitled;
    return { articleKey: a.articleKey, issueKey: a.issueKey,
      sectionKey: a.sectionKey, position: a.position,
      titleBn: a.titleBn, titleEn: a.titleEn,
      summaryBn: a.summaryBn, summaryEn: a.summaryEn,
      ...(withBody ? {
        bodyBn: bodyWithheld ? null : a.bodyBn,
        bodyEn: bodyWithheld ? null : a.bodyEn,
        bodyWithheld,
        entitlementStatus: gated
          ? (entitlement?.status ?? "pending_not_connected")
          : "not_required",
      } : {}),
      origin: a.origin,
      mediaRef: a.mediaRef, mediaAltBn: a.mediaAltBn,
      mediaAltEn: a.mediaAltEn,
      ...(manager || own ? { authorId: a.authorId,
        lastEditedBy: a.lastEditedBy,
        minorInvolved: a.minorInvolved,
        safeguardingNoteBn: a.safeguardingNoteBn,
        safeguardingNoteEn: a.safeguardingNoteEn,
        rightsNoteBn: a.rightsNoteBn,
        rightsNoteEn: a.rightsNoteEn } : {}),
      readerCount: null, readerCountStatus: "not_measured" };
  }
  #issueView(actor, issue, entitlement = null, withBodies = false) {
    const manager = this.#isManager(actor);
    const published = issue.status === "published"
      || issue.status === "archived";
    let articles = this.#orderedArticles(issue);
    if (!manager && !published)
      // খসড়া সংখ্যায় লেখক শুধু নিজের লেখা দেখে।
      articles = articles.filter((a) => a.authorId === actor.actorId);
    const sections = this.#orderedSections(issue).map((s) => ({
      sectionKey: s.sectionKey, position: s.position,
      titleBn: s.titleBn, titleEn: s.titleEn,
      descriptionBn: s.descriptionBn,
      descriptionEn: s.descriptionEn,
      articleCount: articles
        .filter((a) => a.sectionKey === s.sectionKey).length,
      ...(manager ? { editorId: s.editorId } : {}),
    }));
    return { issueKey: issue.issueKey,
      issueNumber: issue.issueNumber, status: issue.status,
      titleBn: issue.titleBn, titleEn: issue.titleEn,
      subtitleBn: issue.subtitleBn, subtitleEn: issue.subtitleEn,
      coverRef: issue.coverRef, coverAltBn: issue.coverAltBn,
      coverAltEn: issue.coverAltEn,
      audienceClass: issue.audienceClass,
      accessClass: issue.accessClass,
      publicationStatus: issue.publicationStatus,
      publicationRef: published ? issue.publicationRef : null,
      publicVisible: published
        && issue.accessClass === "public"
        && issue.audienceClass === "general",
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      entitlementStatus: entitlement?.status
        ?? (issue.accessClass !== "entitled" ? "not_required"
          : this.entitlementPortBound() ? "check_required"
            : "pending_not_connected"),
      sections,
      articles: articles.map((a) => this.#articleView(
        actor, issue, a, withBodies, entitlement)),
      articleCount: articles.length,
      contributors: (manager || published)
        ? issue.contributors.map((c) => this.#contributorView(actor, c))
        : [],
      corrections: issue.corrections.map((c) => ({
        seq: c.seq, articleKey: c.articleKey,
        correctionBn: c.correctionBn, correctionEn: c.correctionEn,
        correctedByRole: c.correctedByRole,
        ...(manager ? { reason: c.reason,
          correctedBy: c.correctedBy } : {}) })),
      correctionCount: issue.corrections.length,
      revision: issue.revision,
      ...(manager ? { createdBy: issue.createdBy,
        lastEditedBy: issue.lastEditedBy,
        approvedBy: issue.approvedBy,
        safeguardingNoteBn: issue.safeguardingNoteBn,
        safeguardingNoteEn: issue.safeguardingNoteEn,
        withdrawReason: issue.withdrawReason,
        revisions: structuredClone(issue.revisions) } : {}),
      readerCount: null, readerCountStatus: "not_measured",
      salesCount: null, salesCountStatus: "not_measured",
      auditChain: false };
  }
  listIssues(actor) {
    this.#actor(actor);
    const visible = this.#ownIssues(actor)
      .filter((i) => this.#canSeeIssue(actor, i))
      .sort((a, b) => b.issueNumber - a.issueNumber);
    return { issues: visible.map((i) => this.#issueView(actor, i)),
      total: visible.length,
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      readerCount: null, readerCountStatus: "not_measured",
      salesCount: null, salesCountStatus: "not_measured" };
  }
  async getIssue(actor, issueKey) {
    this.#actor(actor);
    const issue = this.#visibleIssue(actor, issueKey);
    const entitlement = await this.#entitlement(actor, issue);
    return this.#issueView(actor, issue, entitlement, true);
  }
  async getArticle(actor, issueKey, articleKey) {
    this.#actor(actor);
    const issue = this.#visibleIssue(actor, issueKey);
    const article = this.#visibleArticle(actor, issue, articleKey);
    const entitlement = await this.#entitlement(actor, issue);
    return { ...this.#articleView(actor, issue, article, true,
      entitlement),
      issueStatus: issue.status,
      corrections: issue.corrections
        .filter((c) => c.articleKey === article.articleKey)
        .map((c) => ({ seq: c.seq, correctionBn: c.correctionBn,
          correctionEn: c.correctionEn,
          correctedByRole: c.correctedByRole })),
      auditChain: false };
  }
  async screenData(actor, issueKey = null) {
    this.#actor(actor);
    const list = this.listIssues(actor);
    let selected = null;
    if (issueKey) selected = await this.getIssue(actor, issueKey);
    else if (list.issues.length)
      selected = await this.getIssue(actor, list.issues[0].issueKey);
    return { role: actor.role, actorId: actor.actorId,
      issues: list.issues, selected,
      writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      readerCount: null, readerCountStatus: "not_measured",
      salesCount: null, salesCountStatus: "not_measured",
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    const own = this.audit.filter(
      (e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(own), total: own.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const issues = this.#ownIssues(actor);
    const issueByStatus = {};
    for (const s of ISSUE_STATES) issueByStatus[s] = 0;
    for (const i of issues) issueByStatus[i.status]++;
    const articles = [...this.articles.values()]
      .filter((a) => a.tenantId === actor.tenantId);
    return { issues: issues.length, issueByStatus,
      sections: issues.reduce((n, i) => n + i.sections.length, 0),
      articles: articles.length,
      contributors: issues
        .reduce((n, i) => n + i.contributors.length, 0),
      corrections: issues
        .reduce((n, i) => n + i.corrections.length, 0),
      publishPending: issueByStatus.publish_pending,
      published: issueByStatus.published,
      archived: issueByStatus.archived,
      withdrawn: issueByStatus.withdrawn,
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      readerCount: null, readerCountStatus: "not_measured",
      salesCount: null, salesCountStatus: "not_measured",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
