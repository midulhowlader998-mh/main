// ধাপ ৯৯১–৯৯৫ সাইট বিশ্লেষণ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও গোপনীয়তার
// নিয়মই চুক্তি। সংখ্যা শুধু আসল গৃহীত ঘটনা থেকে গণনা হয়;
// সংগ্রহ-পোর্ট (প্রকাশ্য পৃষ্ঠার ঘটনা-উৎস যাচাই) অসংযুক্ত হলে ঘটনা
// গৃহীত হয় না এবং সারসংক্ষেপে সংখ্যা null/unavailable — ভুয়া
// visitor/view/conversion কখনো বানানো হয় না। সম্মতি ছাড়া
// অনুসরণ নয়; প্রাপ্তবয়স্ক নিশ্চয়তা ছাড়া (অজানা বয়সসহ) সম্মতিও
// নয়, শিশুদের ক্ষেত্রে কড়া নিয়ম। কাঁচা IP/email/phone/পরিচয়
// সংরক্ষণ হয় না: দর্শক-চাবি শুধু সাইট-লবণসহ হ্যাশ আকারে থাকে,
// হ্যাশ কোনো উত্তর/রপ্তানিতে যায় না। ছোট দলে k=5 suppression:
// ৫-এর কম স্বতন্ত্র দর্শকের কোষে সংখ্যা null। রোবটের দেখা মানুষের
// গণনায় ঢোকে না। ভূমিকা শুধু tenant সদস্যপদ থেকে; কর্মী-ভূমিকার
// দাবি staffGrant বাঁধা না থাকলে denied, বাঁধা থাকলেও সদস্যপদ
// ছাড়া কোনো অনুমতি মেলে না। অন্য ভাড়াটের সাইট সব পথে NOT_FOUND;
// audit/stats নিজের ভাড়াটে+সাইটের সারিতেই ছাঁকা।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const ROLES = Object.freeze({
  owner: Object.freeze({ nameBn: "সাইট মালিক", nameEn: "Site owner",
    permissions: Object.freeze(["summary.view", "pages.view",
      "goals.view", "goals.manage", "export.create",
      "members.manage", "privacy.review", "data.erase"]) }),
  admin: Object.freeze({ nameBn: "প্রশাসক", nameEn: "Admin",
    permissions: Object.freeze(["summary.view", "pages.view",
      "goals.view", "goals.manage", "export.create",
      "privacy.review"]) }),
  analytics_viewer: Object.freeze({
    nameBn: "বিশ্লেষণ দর্শক", nameEn: "Analytics viewer",
    permissions: Object.freeze(
      ["summary.view", "pages.view", "goals.view"]) }),
  privacy_reviewer: Object.freeze({
    nameBn: "গোপনীয়তা পর্যালোচক", nameEn: "Privacy reviewer",
    permissions: Object.freeze(["privacy.review"]) }),
});
export const EVENT_KINDS = Object.freeze(["page_view", "click",
  "signup", "purchase", "booking", "enquiry", "download",
  "form_submit"]);
export const LANGUAGE_LABELS = Object.freeze(["bn", "en", "other"]);
export const DEVICE_LABELS = Object.freeze(
  ["mobile", "desktop", "tablet", "other"]);
export const AGE_BANDS = Object.freeze(["adult", "child", "unknown"]);
export const CONSENT_STATES = Object.freeze(["granted", "withdrawn"]);
export const SUPPRESSION_K = 5;
export const STAFF_ROLES = Object.freeze(
  ["staff", "super_admin", "qa", "verifier", "support"]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "permissions", "ownerId", "ownershipVerified", "verificationRef",
  "visitorHash", "visitor_hash", "ip", "ipAddress", "email", "phone",
  "name", "fullName", "views", "viewsCount",
  "visitors", "visitorsCount", "conversions", "count", "auditChain",
  "writesEnabled", "killSwitch", "consentStatus", "sourceRef",
  "dayLabel", "day_label", "isBot", "bot"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PAGE_RE = /^\/[A-Za-z0-9._~/-]{0,200}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_RE = /(?:\+?\d[\s-]?){10,}\d/;
const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f]*:[0-9a-f:]+$/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const hash = (v) => createHash("sha256").update(String(v)).digest("hex");

export class SiteAnalyticsService {
  // siteOwnershipPort: async ({tenantId, siteId, actorId}) =>
  //   {verified:true, ownerId, verificationRef} — সাইট বসানোর
  //   একমাত্র পথ; অসংযুক্ত হলে fail-closed।
  // collectionPort: async ({tenantId, siteId, eventKind, pageRef}) =>
  //   {verified:true, sourceRef, dayLabel, automated:false} —
  //   প্রকাশ্য পৃষ্ঠা থেকে আসা ঘটনার উৎস যাচাই। অসংযুক্ত/ব্যর্থ/
  //   অমিল হলে ঘটনা গৃহীত হয় না, সংখ্যা unavailable থাকে।
  //   automated:true হলে রোবট বলে বাদ।
  constructor({ writesEnabled = true, killSwitch = null,
    siteOwnershipPort = null, collectionPort = null,
    portTimeoutMs = 5000, maxSitesPerTenant = 1000,
    maxMembersPerSite = 500, maxGoalsPerSite = 200,
    maxEventsPerSite = 100000, maxEventsPerVisitor = 1000,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.siteOwnershipPort = siteOwnershipPort;
    this.collectionPort = collectionPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxSitesPerTenant = maxSitesPerTenant;
    this.maxMembersPerSite = maxMembersPerSite;
    this.maxGoalsPerSite = maxGoalsPerSite;
    this.maxEventsPerSite = maxEventsPerSite;
    this.maxEventsPerVisitor = maxEventsPerVisitor;
    this.maxAuditRows = maxAuditRows;
    this.sites = new Map(); // `${tenantId}\0${siteId}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")) fail("FORBIDDEN", 403);
    // কর্মী-ভূমিকার দাবি staffGrant বাঁধা না থাকলে denied; বাঁধা
    // থাকলেও অনুমতি আসে শুধু সদস্যপদ থেকে, দাবি থেকে নয়।
    if (STAFF_ROLES.includes(actor.role)
      && actor.staffGrant !== true) fail("FORBIDDEN", 403);
    return actor;
  }
  // অতিথি দর্শক: tenant হোস্ট থেকে বাঁধা, পরিচয় দাবি নয়। কর্মী-
  // দাবি এখানেও staffGrant ছাড়া denied।
  #guest(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")) fail("FORBIDDEN", 403);
    if (STAFF_ROLES.includes(actor.role)
      && actor.staffGrant !== true) fail("FORBIDDEN", 403);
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
        return this.killSwitch.isEnabled("site_analytics") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  ownershipPortBound() {
    return typeof this.siteOwnershipPort === "function";
  }
  collectionPortBound() {
    return typeof this.collectionPort === "function";
  }
  #audit(actor, action, siteId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, action, siteId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_TEXT", 422);
    if (EMAIL_RE.test(value) || PHONE_RE.test(value))
      fail("PII_NOT_ALLOWED", 422);
    return value.trim();
  }
  #site(actor, siteId) {
    const rec = typeof siteId === "string"
      ? this.sites.get(`${actor.tenantId}\0${siteId}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #permissionsOf(site, actorId) {
    const roleKey = site.members.get(actorId);
    return roleKey ? [...ROLES[roleKey].permissions] : [];
  }
  #require(actor, siteId, permission) {
    const site = this.#site(actor, siteId);
    // অসদস্যের কাছে সাইটের অস্তিত্ব ফাঁস নয়: NOT_FOUND।
    if (!site.members.has(actor.actorId)) fail("NOT_FOUND", 404);
    if (!this.#permissionsOf(site, actor.actorId)
      .includes(permission)) fail("FORBIDDEN", 403);
    return site;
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
    } catch { return null; } finally { clearTimeout(timer); }
  }
  #visitorHash(site, visitorKey) {
    if (typeof visitorKey === "string"
      && (EMAIL_RE.test(visitorKey) || PHONE_RE.test(visitorKey)
        || IP_RE.test(visitorKey.trim())))
      fail("PII_NOT_ALLOWED", 422);
    if (!isText(visitorKey, 16, 200)) fail("VALIDATION");
    return hash(`${site.tenantId}\0${site.siteId}\0${visitorKey}`);
  }
  #siteView(actor, site) {
    const roleKey = site.members.get(actor.actorId) ?? null;
    return { siteId: site.siteId, nameBn: site.nameBn,
      nameEn: site.nameEn, myRole: roleKey,
      myPermissions: roleKey
        ? [...ROLES[roleKey].permissions] : [],
      memberCount: site.members.size, goalCount: site.goals.size,
      collectionPortBound: this.collectionPortBound(),
      dataStatus: this.collectionPortBound()
        ? "collecting" : "unavailable",
      writesFrozen: this.#frozen(),
      auditChain: false, live: false };
  }

  async registerSite(actor, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["siteId", "nameBn", "nameEn"]);
    if (!ID_RE.test(body.siteId ?? "")) fail("VALIDATION");
    const nameBn = this.#plain(body.nameBn, 1, 160);
    const nameEn = this.#plain(body.nameEn, 1, 160);
    const key = `${actor.tenantId}\0${body.siteId}`;
    const existing = this.sites.get(key);
    if (existing) {
      if (existing.nameBn === nameBn && existing.nameEn === nameEn
        && existing.members.get(actor.actorId) === "owner")
        return { ...this.#siteView(actor, existing),
          alreadyExists: true };
      fail("SITE_EXISTS", 409);
    }
    const mine = [...this.sites.values()]
      .filter((s) => s.tenantId === actor.tenantId).length;
    if (mine >= this.maxSitesPerTenant) fail("LIMIT_REACHED", 409);
    if (!this.ownershipPortBound()) fail("OWNERSHIP_UNKNOWN", 503);
    const verdict = await this.#callPort(this.siteOwnershipPort,
      { tenantId: actor.tenantId, siteId: body.siteId,
        actorId: actor.actorId });
    if (!verdict || verdict.verified !== true
      || verdict.ownerId !== actor.actorId
      || !isText(verdict.verificationRef, 1, 200))
      fail("OWNERSHIP_UNKNOWN", 503);
    const site = { tenantId: actor.tenantId, siteId: body.siteId,
      nameBn, nameEn,
      ownershipRef: verdict.verificationRef,
      members: new Map([[actor.actorId, "owner"]]),
      consents: new Map(), // visitorHash -> {status}
      events: new Map(), // eventId -> record (visitorHash ভেতরে)
      goals: new Map(), exports: [], seq: 0 };
    this.sites.set(key, site);
    this.#audit(actor, "site_registered", body.siteId);
    return { ...this.#siteView(actor, site), alreadyExists: false };
  }
  listSites(actor) {
    this.#actor(actor);
    const sites = [...this.sites.values()]
      .filter((s) => s.tenantId === actor.tenantId
        && s.members.has(actor.actorId))
      .map((s) => this.#siteView(actor, s));
    return { sites, auditChain: false, live: false };
  }
  getSite(actor, siteId) {
    this.#actor(actor);
    const site = this.#site(actor, siteId);
    if (!site.members.has(actor.actorId)) fail("NOT_FOUND", 404);
    return this.#siteView(actor, site);
  }
  addMember(actor, siteId, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["userId", "roleKey"]);
    const site = this.#require(actor, siteId, "members.manage");
    if (!ID_RE.test(body.userId ?? "")
      || !Object.hasOwn(ROLES, body.roleKey ?? ""))
      fail("VALIDATION");
    if (site.members.has(body.userId)) fail("MEMBER_EXISTS", 409);
    if (site.members.size >= this.maxMembersPerSite)
      fail("LIMIT_REACHED", 409);
    site.members.set(body.userId, body.roleKey);
    this.#audit(actor, "member_added", siteId);
    return { siteId, userId: body.userId, roleKey: body.roleKey,
      auditChain: false, live: false };
  }
  removeMember(actor, siteId, userId) {
    // প্রত্যাহার-শ্রেণির: কিল-সুইচেও চলে।
    this.#actor(actor);
    const site = this.#require(actor, siteId, "members.manage");
    if (!site.members.has(userId)) fail("NOT_FOUND", 404);
    if (site.members.get(userId) === "owner"
      && [...site.members.values()]
        .filter((r) => r === "owner").length <= 1)
      fail("LAST_OWNER", 409);
    site.members.delete(userId);
    this.#audit(actor, "member_removed", siteId);
    return { siteId, userId, removed: true,
      auditChain: false, live: false };
  }
  listMembers(actor, siteId) {
    this.#actor(actor);
    const site = this.#require(actor, siteId, "members.manage");
    return { siteId,
      members: [...site.members.entries()]
        .map(([userId, roleKey]) => ({ userId, roleKey })),
      auditChain: false, live: false };
  }

  // সম্মতি: অতিথি দর্শক নিজের অস্বচ্ছ চাবি দিয়ে; কাঁচা চাবি থাকে না।
  grantConsent(actor, siteId, body) {
    this.#guest(actor); this.#writable();
    this.#body(body, ["visitorKey", "ageBand"]);
    const site = this.#site(actor, siteId);
    if (!AGE_BANDS.includes(body.ageBand)) fail("VALIDATION");
    // অজানা বয়স প্রাপ্তবয়স্কের প্রমাণ নয়; শিশু হলে অনুসরণ নয়।
    if (body.ageBand !== "adult") fail("AGE_NOT_ADULT", 403);
    const visitorHash = this.#visitorHash(site, body.visitorKey);
    site.consents.set(visitorHash, { status: "granted" });
    return { siteId, consentStatus: "granted",
      auditChain: false, live: false };
  }
  withdrawConsent(actor, siteId, body) {
    // প্রত্যাহার কিল-সুইচেও চলে।
    this.#guest(actor);
    this.#body(body, ["visitorKey"]);
    const site = this.#site(actor, siteId);
    const visitorHash = this.#visitorHash(site, body.visitorKey);
    site.consents.set(visitorHash, { status: "withdrawn" });
    return { siteId, consentStatus: "withdrawn",
      collectionStopped: true, auditChain: false, live: false };
  }
  deleteVisitorData(actor, siteId, body) {
    // নিজের তথ্য মুছে ফেলা কিল-সুইচেও চলে।
    this.#guest(actor);
    this.#body(body, ["visitorKey"]);
    const site = this.#site(actor, siteId);
    const visitorHash = this.#visitorHash(site, body.visitorKey);
    let removedEvents = 0;
    for (const [eventId, ev] of site.events)
      if (ev.visitorHash === visitorHash) {
        site.events.delete(eventId); removedEvents += 1;
      }
    site.consents.set(visitorHash, { status: "withdrawn" });
    return { siteId, removedEvents, consentStatus: "withdrawn",
      auditChain: false, live: false };
  }

  async recordEvent(actor, body) {
    this.#guest(actor); this.#writable();
    this.#body(body, ["siteId", "eventId", "eventKind", "pageRef",
      "languageLabel", "deviceLabel", "visitorKey"]);
    if (!ID_RE.test(body.siteId ?? "")
      || !ID_RE.test(body.eventId ?? "")) fail("VALIDATION");
    if (!EVENT_KINDS.includes(body.eventKind)
      || !LANGUAGE_LABELS.includes(body.languageLabel)
      || !DEVICE_LABELS.includes(body.deviceLabel))
      fail("VALIDATION");
    // pageRef শুধু সাইটের ভেতরের পথ; প্রশ্ন-চিহ্নের পরের অংশে
    // ব্যক্তিগত তথ্য থাকতে পারে বলে পুরোটাই বাতিল।
    if (!PAGE_RE.test(body.pageRef ?? "")
      || body.pageRef.includes("..")) fail("VALIDATION");
    const site = this.#site(actor, body.siteId);
    const visitorHash = this.#visitorHash(site, body.visitorKey);
    const consent = site.consents.get(visitorHash);
    if (!consent) fail("CONSENT_REQUIRED", 403);
    if (consent.status !== "granted")
      fail("CONSENT_WITHDRAWN", 403);
    const prior = site.events.get(body.eventId);
    if (prior) {
      // দ্বৈত জমা: একই বিবরণে একবারের ফল, ভিন্ন বিবরণে সংঘর্ষ;
      // ভাষা বদলালেও দ্বৈত গণনা হয় না।
      if (prior.eventKind === body.eventKind
        && prior.pageRef === body.pageRef
        && prior.languageLabel === body.languageLabel
        && prior.deviceLabel === body.deviceLabel
        && prior.visitorHash === visitorHash)
        return { siteId: body.siteId, eventId: body.eventId,
          accepted: true, duplicate: true,
          auditChain: false, live: false };
      fail("EVENT_CONFLICT", 409);
    }
    if (!this.collectionPortBound())
      fail("COLLECTION_UNAVAILABLE", 503);
    const verdict = await this.#callPort(this.collectionPort,
      { tenantId: actor.tenantId, siteId: body.siteId,
        eventKind: body.eventKind, pageRef: body.pageRef });
    if (verdict?.automated === true) fail("BOT_EVENT", 422);
    if (!verdict || verdict.verified !== true
      || !isText(verdict.sourceRef, 1, 200)
      || !isText(verdict.dayLabel, 1, 32))
      fail("COLLECTION_UNAVAILABLE", 503);
    if (site.events.size >= this.maxEventsPerSite)
      fail("LIMIT_REACHED", 409);
    const mine = [...site.events.values()]
      .filter((e) => e.visitorHash === visitorHash).length;
    if (mine >= this.maxEventsPerVisitor)
      fail("LIMIT_REACHED", 409);
    site.events.set(body.eventId, { eventId: body.eventId,
      eventKind: body.eventKind, pageRef: body.pageRef,
      languageLabel: body.languageLabel,
      deviceLabel: body.deviceLabel, visitorHash,
      dayLabel: verdict.dayLabel, seq: ++site.seq });
    return { siteId: body.siteId, eventId: body.eventId,
      accepted: true, duplicate: false,
      auditChain: false, live: false };
  }

  // k=5 suppression: ১–৪ স্বতন্ত্র দর্শকের কোষে সংখ্যা null;
  // শূন্য ঘটনায় সৎ শূন্য (সংগ্রহ সংযুক্ত থাকলে)।
  #cell(events) {
    const visitors = new Set(events.map((e) => e.visitorHash)).size;
    if (events.length > 0 && visitors < SUPPRESSION_K)
      return { views: null, visitors: null, suppressed: true };
    return { views: events.length, visitors, suppressed: false };
  }
  #breakdown(events, keyOf) {
    const groups = new Map();
    for (const e of events) {
      const k = keyOf(e);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    return [...groups.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0)
      .map(([label, evs]) => ({ label, ...this.#cell(evs) }));
  }
  #unavailable(siteId) {
    return { siteId, dataStatus: "unavailable",
      views: null, visitors: null, suppressed: false,
      byLanguage: null, byDevice: null, byDay: null,
      goals: null, auditChain: false, live: false };
  }
  summary(actor, siteId) {
    this.#actor(actor);
    const site = this.#require(actor, siteId, "summary.view");
    if (!this.collectionPortBound())
      return this.#unavailable(siteId);
    const events = [...site.events.values()];
    const pageViews = events.filter(
      (e) => e.eventKind === "page_view");
    return { siteId,
      dataStatus: events.length ? "collecting" : "empty",
      ...this.#cell(pageViews),
      byLanguage: this.#breakdown(pageViews, (e) => e.languageLabel),
      byDevice: this.#breakdown(pageViews, (e) => e.deviceLabel),
      byDay: this.#breakdown(pageViews, (e) => e.dayLabel),
      goals: this.#goalCounts(site, events),
      suppressionK: SUPPRESSION_K,
      auditChain: false, live: false };
  }
  pages(actor, siteId) {
    this.#actor(actor);
    const site = this.#require(actor, siteId, "pages.view");
    if (!this.collectionPortBound())
      return { siteId, dataStatus: "unavailable", pages: null,
        auditChain: false, live: false };
    const pageViews = [...site.events.values()]
      .filter((e) => e.eventKind === "page_view");
    return { siteId,
      dataStatus: pageViews.length ? "collecting" : "empty",
      pages: this.#breakdown(pageViews, (e) => e.pageRef)
        .map(({ label, ...rest }) => ({ pageRef: label, ...rest })),
      suppressionK: SUPPRESSION_K,
      auditChain: false, live: false };
  }
  #goalCounts(site, events) {
    return [...site.goals.values()].map((g) => {
      const evs = events.filter((e) => e.eventKind === g.eventKind);
      const cell = this.#cell(evs);
      return { goalId: g.goalId, nameBn: g.nameBn,
        nameEn: g.nameEn, eventKind: g.eventKind,
        completions: cell.views, visitors: cell.visitors,
        suppressed: cell.suppressed };
    });
  }
  createGoal(actor, siteId, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["goalId", "nameBn", "nameEn", "eventKind"]);
    const site = this.#require(actor, siteId, "goals.manage");
    if (!ID_RE.test(body.goalId ?? "")
      || !EVENT_KINDS.includes(body.eventKind)
      || body.eventKind === "page_view") fail("VALIDATION");
    const nameBn = this.#plain(body.nameBn, 1, 160);
    const nameEn = this.#plain(body.nameEn, 1, 160);
    const existing = site.goals.get(body.goalId);
    if (existing) {
      if (existing.nameBn === nameBn && existing.nameEn === nameEn
        && existing.eventKind === body.eventKind)
        return { siteId, ...existing, alreadyExists: true,
          auditChain: false, live: false };
      fail("GOAL_EXISTS", 409);
    }
    if (site.goals.size >= this.maxGoalsPerSite)
      fail("LIMIT_REACHED", 409);
    const goal = { goalId: body.goalId, nameBn, nameEn,
      eventKind: body.eventKind };
    site.goals.set(body.goalId, goal);
    this.#audit(actor, "goal_created", siteId);
    return { siteId, ...goal, alreadyExists: false,
      auditChain: false, live: false };
  }
  deleteGoal(actor, siteId, goalId) {
    this.#actor(actor);
    const site = this.#require(actor, siteId, "goals.manage");
    if (!site.goals.delete(goalId)) fail("NOT_FOUND", 404);
    this.#audit(actor, "goal_deleted", siteId);
    return { siteId, goalId, deleted: true,
      auditChain: false, live: false };
  }
  listGoals(actor, siteId) {
    this.#actor(actor);
    const site = this.#require(actor, siteId, "goals.view");
    if (!this.collectionPortBound())
      return { siteId, dataStatus: "unavailable", goals: null,
        auditChain: false, live: false };
    return { siteId, dataStatus: "collecting",
      goals: this.#goalCounts(site, [...site.events.values()]),
      suppressionK: SUPPRESSION_K,
      auditChain: false, live: false };
  }
  // রপ্তানি শুধু সমষ্টি: visitorHash, কাঁচা চাবি বা ব্যক্তিগত তথ্য
  // কখনো নয়; ছোট কোষ suppressed; প্রতিটি রপ্তানি অডিটে।
  exportReport(actor, siteId) {
    this.#actor(actor);
    const site = this.#require(actor, siteId, "export.create");
    if (!this.collectionPortBound())
      return { siteId, dataStatus: "unavailable", report: null,
        auditChain: false, live: false };
    const events = [...site.events.values()];
    const pageViews = events.filter(
      (e) => e.eventKind === "page_view");
    const report = { siteId, aggregateOnly: true,
      suppressionK: SUPPRESSION_K,
      total: this.#cell(pageViews),
      pages: this.#breakdown(pageViews, (e) => e.pageRef)
        .map(({ label, ...rest }) => ({ pageRef: label, ...rest })),
      byLanguage: this.#breakdown(pageViews, (e) => e.languageLabel),
      byDevice: this.#breakdown(pageViews, (e) => e.deviceLabel),
      byDay: this.#breakdown(pageViews, (e) => e.dayLabel),
      goals: this.#goalCounts(site, events) };
    site.exports.push({ seq: ++site.seq,
      exportedBy: actor.actorId });
    this.#audit(actor, "report_exported", siteId);
    return { siteId, dataStatus: "collecting", report,
      exportCount: site.exports.length,
      auditChain: false, live: false };
  }
  eraseSiteData(actor, siteId) {
    // মুছে ফেলা কিল-সুইচেও চলে; শুধু মালিক।
    this.#actor(actor);
    const site = this.#require(actor, siteId, "data.erase");
    const removedEvents = site.events.size;
    const removedConsents = site.consents.size;
    site.events.clear(); site.consents.clear();
    this.#audit(actor, "site_data_erased", siteId);
    return { siteId, removedEvents, removedConsents,
      auditChain: false, live: false };
  }
  // audit/stats অবশ্যই নিজের ভাড়াটে+সাইটের সারিতে ছাঁকা।
  auditLog(actor, siteId) {
    this.#actor(actor);
    this.#require(actor, siteId, "privacy.review");
    const rows = this.audit.filter(
      (r) => r.tenantId === actor.tenantId && r.siteId === siteId);
    return { siteId, rows: structuredClone(rows),
      rowCount: rows.length, dropped: this.auditDropped,
      auditChain: false, live: false };
  }
  stats(actor, siteId) {
    this.#actor(actor);
    const site = this.#require(actor, siteId, "privacy.review");
    const auditRows = this.audit.filter(
      (r) => r.tenantId === actor.tenantId
        && r.siteId === siteId).length;
    const consents = [...site.consents.values()];
    return { siteId, memberCount: site.members.size,
      goalCount: site.goals.size,
      consentGranted: consents
        .filter((c) => c.status === "granted").length,
      consentWithdrawn: consents
        .filter((c) => c.status === "withdrawn").length,
      exportCount: site.exports.length, auditRows,
      collectionPortBound: this.collectionPortBound(),
      ownershipPortBound: this.ownershipPortBound(),
      writesFrozen: this.#frozen(),
      customers: 0, revenue: 0, pilot: 0,
      auditChain: false, live: false };
  }
  screenData(actor, siteId = null) {
    this.#actor(actor);
    const base = { collectionPortBound: this.collectionPortBound(),
      ownershipPortBound: this.ownershipPortBound(),
      writesFrozen: this.#frozen(),
      auditChain: false, live: false };
    if (!siteId)
      return { ...base, site: null,
        sites: this.listSites(actor).sites,
        summary: null, pages: [], goals: [] };
    const site = this.#site(actor, siteId);
    if (!site.members.has(actor.actorId)) fail("NOT_FOUND", 404);
    const perms = this.#permissionsOf(site, actor.actorId);
    return { ...base, site: this.#siteView(actor, site),
      sites: [this.#siteView(actor, site)],
      summary: perms.includes("summary.view")
        ? this.summary(actor, siteId) : null,
      pages: perms.includes("pages.view")
        ? (this.pages(actor, siteId).pages ?? []) : [],
      goals: perms.includes("goals.view")
        ? (this.listGoals(actor, siteId).goals ?? []) : [] };
  }
}
