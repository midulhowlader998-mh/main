// Freelance work postings (steps 431-435): a client's fully digital
// job goes draft -> published -> proposals_closed -> in_progress ->
// completed, with moderation_hold / expired / cancelled. Distinct
// from the freelance core beside it (read-only here), which has no
// bn/en job fields, contact-info moderation, payment-verification
// publish gate, escrow-terms honesty, version history or proposer
// notification outbox — those gaps are this submodule.
//
// Honest money/hiring: this module never collects money, never funds
// escrow and never hires. Publishing needs the host payment-
// verification port; starting work needs the host hire/escrow port
// to confirm funding; completing needs the host completion port.
// An unbound port is an honest 503 and the state does not move.
// Proposals themselves are the next topic: proposer counts/ids come
// from the host proposal-stats port, and notices to proposers are
// outbox rows with status pending_delivery, never "sent".
// In-memory reference store; migrations/ mirrors it in PostgreSQL
// (not yet run live). Actor, tenant, role and adult verification
// come from the host session argument only, never the payload.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const JOB_STATUSES = Object.freeze([
  "draft", "published", "proposals_closed", "in_progress",
  "completed", "cancelled", "moderation_hold", "expired",
]);
export const BUDGET_TYPES = Object.freeze(["fixed", "hourly_cap"]);
export const JOB_CATEGORIES = Object.freeze([
  "software-development", "web-design", "mobile-app-development",
  "graphic-design", "logo-and-branding", "ui-ux-design",
  "writing-and-translation", "copywriting", "digital-marketing",
  "seo-and-content-strategy", "social-media-management",
  "video-and-animation", "audio-and-music", "voice-over-remote",
  "data-and-ai", "data-entry-and-research", "cybersecurity-remote",
  "ecommerce-setup", "online-tutoring", "course-creation",
  "business-consulting-remote", "virtual-assistance",
  "accounting-and-finance-remote", "legal-documents-remote",
]);
const CLIENT_ROLES = new Set(["client", "institution_admin", "owner"]);
const MODERATOR_ROLES = new Set(["moderator", "ops", "platform_admin", "owner"]);
const PHYSICAL_FIELDS = [
  "shippingAddress", "deliveryAddress", "postalAddress", "address",
  "location", "onSite", "inPerson", "physicalDelivery", "shipping",
  "meetInPerson", "siteVisit", "travelRequired", "deliveryMode",
];
// Fake demand / payment secrets are rejected loudly, never stored.
const FORBIDDEN_FIELDS = [
  "proposalCount", "applicantCount", "rating", "ratingCount",
  "reviewCount", "viewCount", "hiredCount", "escrowFunded",
  "paymentVerified", "cardNumber", "card", "bankAccount",
  "accountNumber", "password", "otp",
];
const EDITABLE = [
  "titleBn", "titleEn", "descriptionBn", "descriptionEn",
  "deliveryCriteriaBn", "deliveryCriteriaEn", "category", "skills",
  "languages", "budgetType", "budgetMinor", "hourlyRateMinor",
  "maxHours", "currency", "milestones", "proposalDeadline",
  "deliveryDeadline",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SKILL_RE = /^[a-z0-9][a-z0-9+#.-]{0,39}$/;
const LANG_RE = /^[a-z]{2,3}(-[a-z]{2})?$/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
const ACTIVE = new Set(["draft", "published", "proposals_closed", "moderation_hold"]);

const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
const norm = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

// Moderation scan over every public text field. Returns reason codes;
// the offending text itself is never echoed back or stored.
const CONTACT_PATTERNS = [
  /[^\s@]+@[^\s@]+\.[^\s@]{2,}/,                       // email
  /https?:\/\/|www\./i,                                // link
  /(?:\+?\d[\s-]?){9,}\d/,                             // phone-like digit run
  /\b(whatsapp|telegram|imo|viber|signal|messenger)\b/i,
  /হোয়াটসঅ্যাপ|টেলিগ্রাম|ইমো|মেসেঞ্জার/,
  /\b(contact|call|text|message|email)\s+(me|us|directly)\b/i,
  /\b(send|share|give)\s+(me\s+)?(your\s+)?(phone|mobile|email|whatsapp|cv|resume|contact)\b/i,
  /যোগাযোগ\s*করুন|কল\s*করুন|মেসেজ\s*করুন|নম্বরে\s*কল|নম্বর\s*পাঠান|ইমেইল\s*পাঠান/,
  /\b(outside|off)[-\s]?platform\b|\bpay(ment)?\s+(outside|directly|in cash)\b/i,
  /প্ল্যাটফর্মের\s*বাইরে|বাইরে\s*টাকা|সরাসরি\s*টাকা|ক্যাশে\s*টাকা/,
];
const ILLEGAL_PATTERNS = [
  /\b(exam|homework|assignment)\s+(answers?|cheat|doing for)\b|\bdo my (exam|homework|assignment)\b/i,
  /পরীক্ষার\s*উত্তর|নকল\s*করে|অ্যাসাইনমেন্ট\s*করে\s*দিন/,
  /\b(fake|forged)\s+(certificate|document|id|passport|degree)\b/i,
  /ভুয়া\s*(সার্টিফিকেট|নথি|ডিগ্রি)/,
  /\b(hack|break into|steal)\s+(an?\s+)?(account|password|facebook|gmail)\b/i,
  /অ্যাকাউন্ট\s*হ্যাক|পাসওয়ার্ড\s*চুরি/,
];
const CHILD_SAFETY_PATTERNS = [
  /\b(under[-\s]?1[0-7]|minor|child|children|teenager|school\s*(boy|girl|student)s?)\b[^.]{0,60}\b(work|hire|contact|message|chat|photo|video|model)/i,
  /\b(hire|recruit|looking for)\b[^.]{0,40}\b(under[-\s]?1[0-7]|minor|child|teenager)/i,
  /(অপ্রাপ্তবয়স্ক|শিশু|কিশোর|কিশোরী)[^.।]{0,40}(কাজ|যোগাযোগ|ছবি|ভিডিও|মেসেজ)/,
  /\b(adult|sexual|erotic)\b[^.]{0,40}\b(minor|child|under[-\s]?1[0-7])\b/i,
];

export function scanModeration(texts) {
  const joined = texts.filter(Boolean).join("\n");
  const codes = [];
  if (CHILD_SAFETY_PATTERNS.some((p) => p.test(joined))) codes.push("child_safety");
  if (CONTACT_PATTERNS.some((p) => p.test(joined))) codes.push("off_platform_contact");
  if (ILLEGAL_PATTERNS.some((p) => p.test(joined))) codes.push("illegal_work");
  return codes;
}

function rejectForbidden(input) {
  if (!input || typeof input !== "object") return;
  for (const f of PHYSICAL_FIELDS)
    if (input[f] !== undefined && input[f] !== null && input[f] !== false
        && !(f === "deliveryMode" && ["digital", "remote-digital"].includes(String(input[f]).toLowerCase())))
      fail("DIGITAL_ONLY");
  for (const f of FORBIDDEN_FIELDS)
    if (input[f] !== undefined) fail("VALIDATION");
}
function optString(v, max) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optMoney(v) {
  if (v === undefined || v === null) return null;
  if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION");
  return v;
}
function slugList(v, re, max) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max) fail("VALIDATION");
  const out = [];
  for (const raw of v) {
    const s = typeof raw === "string" ? raw.trim().toLowerCase().replace(/\s+/g, "-") : "";
    if (!re.test(s)) fail("VALIDATION");
    if (!out.includes(s)) out.push(s);
  }
  return out;
}
function optDate(v) {
  if (v === undefined || v === null) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) fail("VALIDATION");
  return d.toISOString();
}
function parseMilestones(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20) fail("VALIDATION");
  return v.map((m, i) => {
    if (!m || typeof m !== "object") fail("VALIDATION");
    rejectForbidden(m);
    const titleBn = optString(m.titleBn, 200);
    const titleEn = optString(m.titleEn, 200);
    const criteriaBn = optString(m.criteriaBn, 1000);
    const criteriaEn = optString(m.criteriaEn, 1000);
    const amountMinor = optMoney(m.amountMinor);
    if (!titleBn || !titleEn || !criteriaBn || !criteriaEn || amountMinor === null)
      fail("VALIDATION");
    return { seq: i + 1, titleBn, titleEn, criteriaBn, criteriaEn, amountMinor };
  });
}

const AUDIT_LABELS = {
  job_created: ["কাজের খসড়া তৈরি", "Job draft created"],
  job_updated: ["কাজ হালনাগাদ", "Job updated"],
  job_published: ["কাজ প্রকাশিত", "Job published"],
  job_closed: ["প্রস্তাব গ্রহণ বন্ধ", "Proposals closed"],
  job_reopened: ["প্রস্তাব গ্রহণ আবার খোলা", "Proposals reopened"],
  job_cancelled: ["কাজ বাতিল", "Job cancelled"],
  job_held: ["মডারেশনে আটকানো", "Held by moderation"],
  job_released: ["মডারেশন থেকে ছাড়", "Released from moderation"],
  job_started: ["কাজ চলমান (এসক্রো নিশ্চিত)", "Work started (escrow confirmed)"],
  job_completed: ["কাজ সম্পন্ন (যাচাইকৃত)", "Job completed (verified)"],
  job_expired: ["কাজের মেয়াদ শেষ", "Job expired"],
};

export class FreelanceWorkService {
  constructor({
    auditSink = null, paymentVerification = null, escrow = null,
    completion = null, proposalStats = null, proposerConsent = null,
    now = () => Date.now(), largeBudgetMinor = 5_000_000,
    maxActivePublishedPerClient = 20,
  } = {}) {
    if (!Number.isSafeInteger(largeBudgetMinor) || largeBudgetMinor < 1) fail("VALIDATION");
    if (!Number.isSafeInteger(maxActivePublishedPerClient) || maxActivePublishedPerClient < 1)
      fail("VALIDATION");
    this.auditSink = auditSink;
    this.paymentVerification = paymentVerification;
    this.escrow = escrow;
    this.completion = completion;
    this.proposalStats = proposalStats;
    this.proposerConsent = proposerConsent;
    this.now = now;
    this.largeBudgetMinor = largeBudgetMinor;
    this.maxActivePublishedPerClient = maxActivePublishedPerClient;
    this.state = { jobs: [], versions: [], audit: [], outbox: [], idempotency: [] };
    this.rate = new Map();
  }

  // ---------- actor / plumbing ----------
  #actor(actor, { guestOk = false } = {}) {
    if (!actor || typeof actor.tenantId !== "string" || !ID_RE.test(actor.tenantId))
      fail("UNAUTHENTICATED");
    if (!guestOk && (typeof actor.accountId !== "string" || !ID_RE.test(actor.accountId)))
      fail("UNAUTHENTICATED");
    return {
      tenantId: actor.tenantId,
      accountId: actor.accountId ?? null,
      role: typeof actor.role === "string" ? actor.role : "guest",
      adultVerified: actor.adultVerified === true,
    };
  }
  #rate(a) {
    const key = `${a.tenantId}:${a.accountId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Every mutation runs against a snapshot: any failure (including a
  // failing audit sink) restores the exact prior state — no half writes.
  #mutate(fn) {
    const snapshot = structuredClone(this.state);
    try { return fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  async #mutateAsync(fn) {
    const snapshot = structuredClone(this.state);
    try { return await fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  #audit(a, action, jobId, detail = {}) {
    const [bn, en] = AUDIT_LABELS[action] ?? [action, action];
    const row = {
      id: `audit_${randomUUID()}`, tenantId: a.tenantId, actorId: a.accountId,
      action, label: { bn, en }, jobId, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
    return row;
  }
  #idempotent(a, operation, key, payload, fn) {
    if (key === undefined || key === null) return { value: fn(), duplicate: false };
    if (typeof key !== "string" || !ID_RE.test(key)) fail("VALIDATION");
    const hash = fingerprint(payload);
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.accountId &&
      r.operation === operation && r.key === key);
    if (prior) {
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT");
      return { value: structuredClone(prior.result), duplicate: true };
    }
    const value = fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.accountId, operation, key, hash,
      result: structuredClone(value),
    });
    return { value, duplicate: false };
  }
  #job(a, id) {
    if (typeof id !== "string" || !ID_RE.test(id)) fail("NOT_FOUND");
    const j = this.state.jobs.find((x) => x.tenantId === a.tenantId && x.id === id);
    if (!j) fail("NOT_FOUND");
    return j;
  }
  #isPublic(j) {
    return j.status === "published" || j.status === "proposals_closed";
  }
  #pastDeadline(j) {
    return j.proposalDeadline !== null && Date.parse(j.proposalDeadline) <= this.now();
  }
  // Who may see this job at all; everyone else gets NOT_FOUND so the
  // existence of drafts/holds/other tenants' jobs never leaks.
  #visible(a, j) {
    if (a.accountId && j.clientId === a.accountId) return "owner";
    if (MODERATOR_ROLES.has(a.role) && a.accountId && j.status !== "draft")
      return "moderator";
    if (this.#isPublic(j) && !this.#pastDeadline(j)) return "public";
    if (j.status === "in_progress" || j.status === "completed") {
      // A filled job is not public demand; only owner/moderator above.
      fail("NOT_FOUND");
    }
    fail("NOT_FOUND");
  }
  #owner(a, j) {
    if (j.clientId !== a.accountId) fail("NOT_FOUND");
  }
  #checkVersion(j, input) {
    if (input?.expectedVersion !== undefined && input.expectedVersion !== j.version)
      fail("VERSION_CONFLICT");
  }
  async #proposers(j) {
    if (!this.proposalStats) return { count: 0, proposerIds: [], known: false };
    const s = await this.proposalStats.stats({ tenantId: j.tenantId, jobId: j.id });
    const ids = Array.isArray(s?.proposerIds)
      ? s.proposerIds.filter((x) => typeof x === "string" && ID_RE.test(x)) : [];
    const count = Number.isSafeInteger(s?.count) && s.count >= 0 ? s.count : ids.length;
    return { count, proposerIds: [...new Set(ids)], known: true };
  }
  #notify(j, recipientIds, kind, detail = {}) {
    for (const recipientId of [...new Set(recipientIds)]) {
      this.state.outbox.push({
        id: `outbox_${randomUUID()}`, tenantId: j.tenantId, jobId: j.id,
        recipientId, kind, detail, status: "pending_delivery",
        at: new Date(this.now()).toISOString(),
      });
    }
  }

  // ---------- field handling ----------
  #parseFields(input, base = null) {
    rejectForbidden(input);
    const pick = (f) => (input[f] !== undefined ? input[f] : base?.[f]);
    const j = {
      titleBn: optString(pick("titleBn"), 200),
      titleEn: optString(pick("titleEn"), 200),
      descriptionBn: optString(pick("descriptionBn"), 8000),
      descriptionEn: optString(pick("descriptionEn"), 8000),
      deliveryCriteriaBn: optString(pick("deliveryCriteriaBn"), 2000),
      deliveryCriteriaEn: optString(pick("deliveryCriteriaEn"), 2000),
      category: optString(pick("category"), 80),
      skills: slugList(pick("skills"), SKILL_RE, 15),
      languages: slugList(pick("languages"), LANG_RE, 10),
      budgetType: optString(pick("budgetType"), 20) ?? "fixed",
      budgetMinor: optMoney(pick("budgetMinor")),
      hourlyRateMinor: optMoney(pick("hourlyRateMinor")),
      maxHours: pick("maxHours") ?? null,
      currency: optString(pick("currency"), 3)?.toUpperCase() ?? null,
      milestones: input.milestones !== undefined
        ? parseMilestones(input.milestones)
        : structuredClone(base?.milestones ?? []),
      proposalDeadline: optDate(pick("proposalDeadline")),
      deliveryDeadline: optDate(pick("deliveryDeadline")),
    };
    if (j.category !== null && !JOB_CATEGORIES.includes(j.category)) fail("VALIDATION");
    if (!BUDGET_TYPES.includes(j.budgetType)) fail("VALIDATION");
    if (j.currency !== null && !/^[A-Z]{3}$/.test(j.currency)) fail("VALIDATION");
    if (j.maxHours !== null &&
        (!Number.isSafeInteger(j.maxHours) || j.maxHours < 1 || j.maxHours > 10000))
      fail("VALIDATION");
    const codes = scanModeration([
      j.titleBn, j.titleEn, j.descriptionBn, j.descriptionEn,
      j.deliveryCriteriaBn, j.deliveryCriteriaEn,
      ...j.milestones.flatMap((m) => [m.titleBn, m.titleEn, m.criteriaBn, m.criteriaEn]),
    ]);
    if (codes.includes("child_safety")) fail("CHILD_SAFETY_BLOCKED", { codes });
    if (codes.length) fail("MODERATION_BLOCKED", { codes });
    return j;
  }
  #totalBudget(j) {
    if (j.budgetType === "fixed") return j.budgetMinor;
    if (j.hourlyRateMinor === null || j.maxHours === null) return null;
    const total = j.hourlyRateMinor * j.maxHours;
    return Number.isSafeInteger(total) ? total : null;
  }
  #warnings(j) {
    const w = [];
    const total = this.#totalBudget(j);
    if (total !== null && total >= this.largeBudgetMinor && j.milestones.length < 2)
      w.push("large_job_few_milestones");
    if (j.milestones.length === 0) w.push("no_milestones");
    return w;
  }
  completeness(actor, id) {
    const a = this.#actor(actor);
    const j = this.#job(a, id);
    this.#owner(a, j);
    return this.#completeness(j);
  }
  #completeness(j) {
    const missing = [];
    for (const f of ["titleBn", "titleEn", "descriptionBn", "descriptionEn",
      "deliveryCriteriaBn", "deliveryCriteriaEn", "category", "currency",
      "proposalDeadline", "deliveryDeadline"])
      if (!j[f]) missing.push(f);
    if (!j.skills.length) missing.push("skills");
    if (!j.languages.length) missing.push("languages");
    if (j.budgetType === "fixed" && j.budgetMinor === null) missing.push("budgetMinor");
    if (j.budgetType === "hourly_cap") {
      if (j.hourlyRateMinor === null) missing.push("hourlyRateMinor");
      if (j.maxHours === null) missing.push("maxHours");
    }
    return { complete: missing.length === 0, missing, warnings: this.#warnings(j) };
  }
  #assertPublishable(j, input) {
    const { missing, warnings } = this.#completeness(j);
    if (missing.length) fail("PUBLISH_GATE_FAILED", { missing });
    const total = this.#totalBudget(j);
    if (total === null) fail("PUBLISH_GATE_FAILED", { missing: ["budget"] });
    if (j.milestones.length) {
      const sum = j.milestones.reduce((s, m) => s + m.amountMinor, 0);
      if (j.budgetType === "fixed" && sum !== total) fail("MILESTONE_SUM_MISMATCH");
      if (j.budgetType === "hourly_cap" && sum > total) fail("MILESTONE_SUM_MISMATCH");
    }
    const now = this.now();
    if (Date.parse(j.proposalDeadline) <= now ||
        Date.parse(j.deliveryDeadline) <= Date.parse(j.proposalDeadline))
      fail("PUBLISH_GATE_FAILED", { missing: ["deadlines_in_future_and_ordered"] });
    if (warnings.includes("large_job_few_milestones") &&
        input?.acknowledgeMilestoneWarning !== true)
      fail("MILESTONE_WARNING_UNACKNOWLEDGED", { warnings });
    return warnings;
  }
  #assertNoDuplicate(a, fields, exceptId = null) {
    if (!fields.titleEn || !fields.descriptionEn) return;
    const key = `${norm(fields.titleEn)}|${norm(fields.descriptionEn)}`;
    const dup = this.state.jobs.some((x) =>
      x.tenantId === a.tenantId && x.clientId === a.accountId &&
      x.id !== exceptId && ACTIVE.has(x.status) &&
      x.titleEn && x.descriptionEn &&
      `${norm(x.titleEn)}|${norm(x.descriptionEn)}` === key);
    if (dup) fail("DUPLICATE_JOB");
  }
  #snapshotVersion(a, j, kind) {
    const snapshot = {};
    for (const f of EDITABLE) snapshot[f] = structuredClone(j[f]);
    snapshot.status = j.status;
    this.state.versions.push({
      tenantId: j.tenantId, jobId: j.id, versionNo: j.version, kind,
      snapshot, hash: fingerprint(snapshot), actorId: a.accountId,
      at: new Date(this.now()).toISOString(),
    });
  }

  // ---------- views ----------
  #view(a, j, rel) {
    const total = this.#totalBudget(j);
    const base = {
      id: j.id, status: j.status, version: j.version,
      titleBn: j.titleBn, titleEn: j.titleEn,
      descriptionBn: j.descriptionBn, descriptionEn: j.descriptionEn,
      deliveryCriteriaBn: j.deliveryCriteriaBn,
      deliveryCriteriaEn: j.deliveryCriteriaEn,
      category: j.category, skills: [...j.skills], languages: [...j.languages],
      budgetType: j.budgetType, budgetMinor: j.budgetMinor,
      hourlyRateMinor: j.hourlyRateMinor, maxHours: j.maxHours,
      totalBudgetMinor: total, currency: j.currency,
      milestones: structuredClone(j.milestones),
      proposalDeadline: j.proposalDeadline,
      deliveryDeadline: j.deliveryDeadline,
      acceptProposals: j.status === "published" && !this.#pastDeadline(j),
      escrow: {
        terms: "milestone_escrow_required_before_work",
        fundingStatus: j.escrowFundingStatus,
        note: {
          bn: "কাজ শুরুর আগে মাইলফলক এসক্রোতে অর্থ আটকাতে হবে; এখানে অর্থ আটকানো হয়েছে দাবি করা হয় না।",
          en: "Milestone escrow must be funded before work starts; no funding is claimed here.",
        },
      },
      warnings: this.#warnings(j),
      publishedAt: j.publishedAt, createdAt: j.createdAt, updatedAt: j.updatedAt,
    };
    if (rel === "owner" || rel === "moderator") {
      base.clientId = j.clientId;
      base.paymentVerified = j.paymentVerified;
      base.completeness = this.#completeness(j);
    }
    if (rel === "moderator") {
      base.holdReasonCode = j.holdReasonCode;
      base.heldFromStatus = j.heldFromStatus;
    }
    return base;
  }

  // ---------- commands ----------
  createJob(actor, input = {}) {
    const a = this.#actor(actor);
    if (!CLIENT_ROLES.has(a.role)) fail("FORBIDDEN");
    this.#rate(a);
    return this.#mutate(() => {
      const { value, duplicate } = this.#idempotent(
        a, "create", input.idempotencyKey, input, () => {
          const fields = this.#parseFields(input);
          this.#assertNoDuplicate(a, fields);
          const at = new Date(this.now()).toISOString();
          const j = {
            id: `job_${randomUUID()}`, tenantId: a.tenantId,
            clientId: a.accountId, status: "draft", version: 1,
            ...fields, paymentVerified: false, paymentRef: null,
            escrowFundingStatus: "pending_not_connected",
            holdReasonCode: null, heldFromStatus: null,
            publishedAt: null, createdAt: at, updatedAt: at,
          };
          this.state.jobs.push(j);
          this.#snapshotVersion(a, j, "created");
          this.#audit(a, "job_created", j.id);
          return this.#view(a, j, "owner");
        });
      return { ...value, duplicate };
    });
  }

  async updateJob(actor, id, input = {}) {
    const a = this.#actor(actor);
    this.#rate(a);
    return this.#mutateAsync(async () => {
      const j = this.#job(a, id);
      this.#owner(a, j);
      this.#checkVersion(j, input);
      if (!["draft", "published", "proposals_closed"].includes(j.status))
        fail("JOB_LOCKED");
      const fields = this.#parseFields(input, j);
      this.#assertNoDuplicate(a, fields, j.id);
      const wasPublic = this.#isPublic(j);
      if (wasPublic) {
        // A public job must stay publishable after any edit.
        this.#assertPublishable({ ...j, ...fields },
          { acknowledgeMilestoneWarning: true });
        const oldTotal = this.#totalBudget(j);
        const newTotal = this.#totalBudget({ ...j, ...fields });
        const { count, proposerIds } = await this.#proposers(j);
        if (count > 0 && newTotal !== null && oldTotal !== null && newTotal < oldTotal) {
          if (!this.proposerConsent) fail("CONSENT_NOT_CONFIGURED");
          const r = await this.proposerConsent.verifyConsent({
            tenantId: j.tenantId, jobId: j.id, proposerIds,
            oldBudgetMinor: oldTotal, newBudgetMinor: newTotal,
          });
          if (r?.consented !== true) fail("CONSENT_NOT_GIVEN");
        }
        if (newTotal !== null && oldTotal !== null && newTotal > oldTotal) {
          if (!this.paymentVerification)
            fail("PAYMENT_VERIFICATION_NOT_CONFIGURED");
          const r = await this.paymentVerification.verify({
            tenantId: j.tenantId, clientId: j.clientId, jobId: j.id,
            totalBudgetMinor: newTotal, currency: fields.currency,
          });
          if (r?.verified !== true) fail("PAYMENT_NOT_VERIFIED");
          j.paymentRef = typeof r.reference === "string" && ID_RE.test(r.reference)
            ? r.reference : j.paymentRef;
        }
        Object.assign(j, fields);
        j.version += 1;
        j.updatedAt = new Date(this.now()).toISOString();
        this.#snapshotVersion(a, j, "material_edit");
        if (count > 0)
          this.#notify(j, proposerIds, "job_materially_changed",
            { version: j.version });
      } else {
        Object.assign(j, fields);
        j.version += 1;
        j.updatedAt = new Date(this.now()).toISOString();
        this.#snapshotVersion(a, j, "draft_edit");
      }
      this.#audit(a, "job_updated", j.id, { version: j.version });
      return this.#view(a, j, "owner");
    });
  }

  async publishJob(actor, id, input = {}) {
    const a = this.#actor(actor);
    this.#rate(a);
    return this.#mutateAsync(async () => {
      const { value, duplicate } = await this.#idempotentAsync(
        a, `publish:${id}`, input.idempotencyKey, input, async () => {
          const j = this.#job(a, id);
          this.#owner(a, j);
          this.#checkVersion(j, input);
          if (!CLIENT_ROLES.has(a.role)) fail("FORBIDDEN");
          if (!a.adultVerified) fail("ADULT_VERIFICATION_REQUIRED");
          if (j.status !== "draft") fail("INVALID_TRANSITION");
          this.#assertNoDuplicate(a, j, j.id);
          const activePublished = this.state.jobs.filter((x) =>
            x.tenantId === a.tenantId && x.clientId === a.accountId &&
            (x.status === "published" || x.status === "proposals_closed")).length;
          if (activePublished >= this.maxActivePublishedPerClient)
            fail("LIMIT_EXCEEDED");
          const warnings = this.#assertPublishable(j, input);
          if (!this.paymentVerification)
            fail("PAYMENT_VERIFICATION_NOT_CONFIGURED");
          const r = await this.paymentVerification.verify({
            tenantId: j.tenantId, clientId: j.clientId, jobId: j.id,
            totalBudgetMinor: this.#totalBudget(j), currency: j.currency,
          });
          if (r?.verified !== true) fail("PAYMENT_NOT_VERIFIED");
          j.paymentVerified = true;
          j.paymentRef = typeof r.reference === "string" && ID_RE.test(r.reference)
            ? r.reference : null;
          j.escrowFundingStatus = this.escrow
            ? "not_funded" : "pending_not_connected";
          j.status = "published";
          j.publishedAt = new Date(this.now()).toISOString();
          j.version += 1;
          j.updatedAt = j.publishedAt;
          this.#snapshotVersion(a, j, "published");
          this.#audit(a, "job_published", j.id, { warnings });
          return this.#view(a, j, "owner");
        });
      return { ...value, duplicate };
    });
  }
  async #idempotentAsync(a, operation, key, payload, fn) {
    if (key === undefined || key === null) return { value: await fn(), duplicate: false };
    if (typeof key !== "string" || !ID_RE.test(key)) fail("VALIDATION");
    const hash = fingerprint(payload);
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.accountId &&
      r.operation === operation && r.key === key);
    if (prior) {
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT");
      return { value: structuredClone(prior.result), duplicate: true };
    }
    const value = await fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.accountId, operation, key, hash,
      result: structuredClone(value),
    });
    return { value, duplicate: false };
  }

  async #transition(actor, id, input, { from, to, action, notifyKind = null }) {
    const a = this.#actor(actor);
    this.#rate(a);
    return this.#mutateAsync(async () => {
      const { value, duplicate } = await this.#idempotentAsync(
        a, `${action}:${id}`, input?.idempotencyKey, input ?? {}, async () => {
          const j = this.#job(a, id);
          this.#owner(a, j);
          this.#checkVersion(j, input);
          if (!from.includes(j.status)) fail("INVALID_TRANSITION");
          if (to === "published" && this.#pastDeadline(j))
            fail("INVALID_TRANSITION");
          const { count, proposerIds } = notifyKind
            ? await this.#proposers(j) : { count: 0, proposerIds: [] };
          j.status = to;
          j.version += 1;
          j.updatedAt = new Date(this.now()).toISOString();
          this.#snapshotVersion(a, j, action);
          if (notifyKind && count > 0)
            this.#notify(j, proposerIds, notifyKind, { version: j.version });
          this.#audit(a, action, j.id, { proposersNotified: notifyKind ? count : 0 });
          return this.#view(a, j, "owner");
        });
      return { ...value, duplicate };
    });
  }
  closeJob(actor, id, input = {}) {
    return this.#transition(actor, id, input, {
      from: ["published"], to: "proposals_closed",
      action: "job_closed", notifyKind: "job_proposals_closed",
    });
  }
  reopenJob(actor, id, input = {}) {
    return this.#transition(actor, id, input, {
      from: ["proposals_closed"], to: "published", action: "job_reopened",
    });
  }
  cancelJob(actor, id, input = {}) {
    // In-progress work cannot be cancelled here; that is the dispute path.
    return this.#transition(actor, id, input, {
      from: ["draft", "published", "proposals_closed", "expired"],
      to: "cancelled", action: "job_cancelled",
      notifyKind: "job_cancelled",
    });
  }

  holdJob(actor, id, input = {}) {
    const a = this.#actor(actor);
    this.#rate(a);
    return this.#mutate(() => {
      const j = this.#job(a, id);
      if (!MODERATOR_ROLES.has(a.role)) fail("FORBIDDEN");
      if (j.clientId === a.accountId) fail("SELF_MODERATION_FORBIDDEN");
      this.#checkVersion(j, input);
      if (!["published", "proposals_closed"].includes(j.status))
        fail("INVALID_TRANSITION");
      const code = optString(input.reasonCode, 80);
      const reason = optString(input.reason, 1000);
      if (!code || !reason) fail("REASON_REQUIRED");
      j.heldFromStatus = j.status;
      j.holdReasonCode = code;
      j.status = "moderation_hold";
      j.version += 1;
      j.updatedAt = new Date(this.now()).toISOString();
      this.#notify(j, [j.clientId], "job_held", { reasonCode: code });
      this.#audit(a, "job_held", j.id, { reasonCode: code });
      return this.#view(a, j, "moderator");
    });
  }
  releaseHold(actor, id, input = {}) {
    const a = this.#actor(actor);
    this.#rate(a);
    return this.#mutate(() => {
      const j = this.#job(a, id);
      if (!MODERATOR_ROLES.has(a.role)) fail("FORBIDDEN");
      if (j.clientId === a.accountId) fail("SELF_MODERATION_FORBIDDEN");
      this.#checkVersion(j, input);
      if (j.status !== "moderation_hold") fail("INVALID_TRANSITION");
      j.status = this.#pastDeadline(j) ? "expired" : (j.heldFromStatus ?? "published");
      j.heldFromStatus = null;
      j.holdReasonCode = null;
      j.version += 1;
      j.updatedAt = new Date(this.now()).toISOString();
      this.#notify(j, [j.clientId], "job_released", {});
      this.#audit(a, "job_released", j.id);
      return this.#view(a, j, "moderator");
    });
  }

  // Starting work = a real hire behind funded escrow. Only the host
  // port can confirm that; without it this is an honest 503.
  async markInProgress(actor, id, input = {}) {
    const a = this.#actor(actor);
    this.#rate(a);
    return this.#mutateAsync(async () => {
      const j = this.#job(a, id);
      this.#owner(a, j);
      this.#checkVersion(j, input);
      if (!["published", "proposals_closed"].includes(j.status))
        fail("INVALID_TRANSITION");
      if (!this.escrow) fail("ESCROW_NOT_CONNECTED");
      const r = await this.escrow.verifyFunded({
        tenantId: j.tenantId, jobId: j.id, clientId: j.clientId,
        totalBudgetMinor: this.#totalBudget(j), currency: j.currency,
        hireRef: typeof input.hireRef === "string" ? input.hireRef : null,
      });
      if (r?.funded !== true || r?.hireConfirmed !== true)
        fail("ESCROW_NOT_FUNDED");
      j.escrowFundingStatus = "funded_confirmed_by_host";
      j.status = "in_progress";
      j.version += 1;
      j.updatedAt = new Date(this.now()).toISOString();
      this.#snapshotVersion(a, j, "job_started");
      this.#audit(a, "job_started", j.id);
      return this.#view(a, j, "owner");
    });
  }
  async completeJob(actor, id, input = {}) {
    const a = this.#actor(actor);
    this.#rate(a);
    return this.#mutateAsync(async () => {
      const j = this.#job(a, id);
      this.#owner(a, j);
      this.#checkVersion(j, input);
      if (j.status !== "in_progress") fail("INVALID_TRANSITION");
      if (!this.completion) fail("COMPLETION_NOT_CONFIGURED");
      const r = await this.completion.verify({
        tenantId: j.tenantId, jobId: j.id, clientId: j.clientId,
      });
      if (r?.completed !== true) fail("COMPLETION_NOT_VERIFIED");
      j.status = "completed";
      j.version += 1;
      j.updatedAt = new Date(this.now()).toISOString();
      this.#snapshotVersion(a, j, "job_completed");
      this.#audit(a, "job_completed", j.id);
      return this.#view(a, j, "owner");
    });
  }
  async expireSweep(actor) {
    const a = this.#actor(actor);
    if (!MODERATOR_ROLES.has(a.role)) fail("FORBIDDEN");
    return this.#mutateAsync(async () => {
      let expired = 0;
      for (const j of this.state.jobs) {
        if (j.tenantId !== a.tenantId) continue;
        if (!["published", "proposals_closed"].includes(j.status)) continue;
        if (!this.#pastDeadline(j)) continue;
        const { proposerIds } = await this.#proposers(j);
        j.status = "expired";
        j.version += 1;
        j.updatedAt = new Date(this.now()).toISOString();
        this.#notify(j, [j.clientId, ...proposerIds], "job_expired", {});
        this.#audit(a, "job_expired", j.id);
        expired += 1;
      }
      return { expired };
    });
  }

  // ---------- queries ----------
  getJob(actor, id) {
    const a = this.#actor(actor, { guestOk: true });
    const j = this.#job(a, id);
    const rel = this.#visible(a, j);
    return this.#view(a, j, rel);
  }
  listJobs(actor, query = {}) {
    const a = this.#actor(actor, { guestOk: true });
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 50);
    const offset = Math.max(Number(query.offset) || 0, 0);
    let rows = this.state.jobs.filter((j) =>
      j.tenantId === a.tenantId && this.#isPublic(j) && !this.#pastDeadline(j));
    if (query.category) rows = rows.filter((j) => j.category === query.category);
    if (query.skill) rows = rows.filter((j) => j.skills.includes(String(query.skill).toLowerCase()));
    if (query.language) rows = rows.filter((j) => j.languages.includes(String(query.language).toLowerCase()));
    if (query.budgetType) rows = rows.filter((j) => j.budgetType === query.budgetType);
    if (query.minBudgetMinor !== undefined)
      rows = rows.filter((j) => (this.#totalBudget(j) ?? 0) >= Number(query.minBudgetMinor));
    if (query.maxBudgetMinor !== undefined)
      rows = rows.filter((j) => (this.#totalBudget(j) ?? Infinity) <= Number(query.maxBudgetMinor));
    if (query.acceptingOnly === true || query.acceptingOnly === "true")
      rows = rows.filter((j) => j.status === "published");
    rows.sort((x, y) => y.createdAt.localeCompare(x.createdAt) || x.id.localeCompare(y.id));
    const total = rows.length;
    return {
      items: rows.slice(offset, offset + limit).map((j) => this.#view(a, j, "public")),
      total, limit, offset,
    };
  }
  searchJobs(actor, query = {}) {
    const a = this.#actor(actor, { guestOk: true });
    const q = norm(String(query.q ?? ""));
    if (!q) return this.listJobs(actor, query);
    // Search over the tenant's public set, then paginate honestly.
    let rows = this.state.jobs.filter((j) =>
      j.tenantId === a.tenantId && this.#isPublic(j) && !this.#pastDeadline(j) &&
      norm([j.titleBn, j.titleEn, j.descriptionBn, j.descriptionEn,
        j.category, ...j.skills].filter(Boolean).join(" ")).includes(q));
    if (query.category) rows = rows.filter((j) => j.category === query.category);
    if (query.skill) rows = rows.filter((j) => j.skills.includes(String(query.skill).toLowerCase()));
    if (query.language) rows = rows.filter((j) => j.languages.includes(String(query.language).toLowerCase()));
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 50);
    const offset = Math.max(Number(query.offset) || 0, 0);
    return {
      items: rows.slice(offset, offset + limit).map((j) => this.#view(a, j, "public")),
      total: rows.length, limit, offset,
    };
  }
  myJobs(actor, query = {}) {
    const a = this.#actor(actor);
    const rows = this.state.jobs.filter((j) =>
      j.tenantId === a.tenantId && j.clientId === a.accountId &&
      (!query.status || j.status === query.status));
    return { items: rows.map((j) => this.#view(a, j, "owner")), total: rows.length };
  }
  moderationQueue(actor) {
    const a = this.#actor(actor);
    if (!MODERATOR_ROLES.has(a.role)) fail("FORBIDDEN");
    const rows = this.state.jobs.filter((j) =>
      j.tenantId === a.tenantId && j.status === "moderation_hold" &&
      j.clientId !== a.accountId);
    return { items: rows.map((j) => this.#view(a, j, "moderator")), total: rows.length };
  }
  listVersions(actor, id) {
    const a = this.#actor(actor, { guestOk: true });
    const j = this.#job(a, id);
    const rel = this.#visible(a, j);
    if (rel === "public") fail("FORBIDDEN");
    return {
      items: this.state.versions
        .filter((v) => v.tenantId === a.tenantId && v.jobId === id)
        .map((v) => ({
          versionNo: v.versionNo, kind: v.kind, hash: v.hash, at: v.at,
          status: v.snapshot.status,
          changedFields: EDITABLE.filter((f) =>
            JSON.stringify(v.snapshot[f]) !== JSON.stringify(j[f])),
        })),
    };
  }
  listAudit(actor, id) {
    const a = this.#actor(actor, { guestOk: true });
    const j = this.#job(a, id);
    const rel = this.#visible(a, j);
    if (rel === "public") fail("FORBIDDEN");
    return {
      items: this.state.audit
        .filter((x) => x.tenantId === a.tenantId && x.jobId === id)
        .map((x) => ({
          id: x.id, action: x.action, label: x.label, at: x.at,
          actorId: rel === "moderator" ? x.actorId : undefined,
        })),
    };
  }
  listOutbox(actor, id) {
    const a = this.#actor(actor, { guestOk: true });
    const j = this.#job(a, id);
    const rel = this.#visible(a, j);
    if (rel === "public") fail("FORBIDDEN");
    return {
      items: this.state.outbox
        .filter((x) => x.tenantId === a.tenantId && x.jobId === id)
        .map((x) => ({
          id: x.id, kind: x.kind, status: x.status, at: x.at,
          recipientId: rel === "moderator" ? x.recipientId : undefined,
        })),
    };
  }
}
