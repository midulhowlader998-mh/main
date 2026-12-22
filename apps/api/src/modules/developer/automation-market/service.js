// ধাপ ৬৫১–৬৫৫ অটোমেশন বাজার সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা:
// পর্দা ও পথ সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া হয়নি।
//
// সততার ভিত্তি:
// - ছাঁচ পুরোপুরি declarative: একটি trigger ও ক্রমিক action-ধাপ,
//   দুটোই নির্দিষ্ট allowlist থেকে, প্রতিটির নির্দিষ্ট param-তালিকা।
//   কোড/script/URL/গোপন তথ্য ছাঁচে থাকতে পারে না; webhook গন্তব্য
//   শুধু ইনস্টলকারীর নিজের সেটিংয়ের চাবি (destinationKey), URL নয়।
// - অনুমতি derived: trigger ও action-এর ঘোষিত অনুমতির মিলনই ছাঁচের
//   অনুমতি; হাতে লেখা permissions দেহে পাঠানো নিষিদ্ধ। সম্মতি হুবহু
//   সেই সেটের সঙ্গে মিলতে হবে।
// - বাজারে শুধু public + approved + published + অনুমোদন-প্রমাণ থাকা
//   ছাঁচ; private/draft/rejected/yanked/withdrawn কখনো নয়, আর
//   সরাসরি ঠিকানাতেও একই NOT_FOUND (অস্তিত্ব ফাঁস নয়)।
// - শিশু-নিরাপত্তা: বয়স-শ্রেণি everyone/teen/adult; দর্শকের
//   বয়স-ব্যান্ড হোস্ট অধিবেশন থেকে। অজানা বয়স ও শিশু শুধু everyone,
//   বয়স-অনুপযুক্ত ছাঁচে একই NOT_FOUND। everyone ছাঁচে শুধু নিরাপদ
//   অনুমতি; teen ছাঁচে payments.request/payments.read/network.external
//   নিষিদ্ধ।
// - মূল্য free/paid আসল তথ্য থেকে; paid অধিকার entitlement port
//   অসংযুক্ত থাকলে "pending" — ভুয়া owned কখনো নয়, ইনস্টলও নয়।
// - install port অসংযুক্ত থাকলে সৎ ৫০৩ INSTALL_UNBOUND; runtime port
//   অসংযুক্ত থাকলে সৎ ৫০৩ RUNTIME_UNBOUND — ভুয়া "ইনস্টল হয়েছে" বা
//   "চলছে" কখনো নয়, কোনো রেকর্ডও তৈরি হয় না। ব্যর্থ run ব্যর্থই
//   লেখা হয়। সংস্করণ/অনুমতি বদলালে পুনঃসম্মতি ছাড়া run নয়।
// - রেটিং/পর্যালোচনা শুধু যাচাইকৃত ইনস্টল থেকে; যাচাই port অসংযুক্ত
//   থাকলে রেটিং unavailable ও সংখ্যা null। ইনস্টল/run-এর সংখ্যা
//   প্রকাশ্যে দেখানো হয় না (উৎস নেই, ভুয়া সংখ্যা নয়)।
// - ঠিকানা শুধু স্লাগ দিয়ে; কাঁচা পরিচয়-সংখ্যা URL-এ নেই।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const MARKET_ROLES = Object.freeze(
  ["visitor", "member", "developer", "market_manager", "super_admin"]);
export const REVIEW_STATES = Object.freeze(["draft", "approved", "rejected"]);
export const PUBLISH_STATES = Object.freeze(
  ["unpublished", "published", "yanked", "withdrawn"]);
export const AGE_RATINGS = Object.freeze(["everyone", "teen", "adult"]);
export const AGE_BANDS = Object.freeze(["child", "teen", "adult", "unknown"]);
export const REPORT_REASONS = Object.freeze(
  ["spam", "malware", "copyright", "misleading", "broken", "child_safety", "other"]);
export const SORTS = Object.freeze(["name", "newest", "price_asc", "price_desc", "rating"]);
export const RUN_STATES = Object.freeze(["queued", "running", "completed", "failed"]);
export const MAX_STEPS = 20;

// অনুমতির তালিকা: ঝুঁকির স্তরসহ। সংবেদনশীল অনুমতি সম্মতি-পর্দায়
// আলাদা সতর্কতায় দেখায়; everyone ছাঁচে এগুলো (ও মাঝারিগুলো) নিষিদ্ধ।
export const AUTOMATION_PERMISSIONS = Object.freeze({
  "automation.schedule": { risk: "safe", bn: "নির্ধারিত সময়ে নিজে থেকে চলা", en: "Run automatically on a schedule" },
  "notifications.send": { risk: "safe", bn: "বিজ্ঞপ্তি পাঠানো", en: "Send notifications" },
  "forms.read": { risk: "moderate", bn: "জমা দেওয়া ফর্মের তথ্য পড়া", en: "Read submitted form data" },
  "orders.read": { risk: "moderate", bn: "অর্ডারের তথ্য পড়া", en: "Read order data" },
  "messages.read": { risk: "moderate", bn: "আসা বার্তা পড়া", en: "Read incoming messages" },
  "webhooks.receive": { risk: "moderate", bn: "বাইরে থেকে সংকেত নেওয়া", en: "Receive signals from outside" },
  "records.write": { risk: "moderate", bn: "আপনার রেকর্ড তৈরি বা বদলানো", en: "Create or change your records" },
  "email.send": { risk: "moderate", bn: "আপনার হয়ে ইমেইল পাঠানো", en: "Send email on your behalf" },
  "messages.send": { risk: "moderate", bn: "আপনার হয়ে বার্তা পাঠানো", en: "Send messages on your behalf" },
  "ai.invoke": { risk: "moderate", bn: "AI সেবা ব্যবহার করা", en: "Use the AI service" },
  "files.write": { risk: "moderate", bn: "আপনার জায়গায় ফাইল তৈরি করা", en: "Create files in your space" },
  "files.read": { risk: "sensitive", bn: "আপনার ফাইল পড়া", en: "Read your files" },
  "payments.read": { risk: "sensitive", bn: "টাকা পাওয়ার তথ্য পড়া", en: "Read payment-received data" },
  "network.external": { risk: "sensitive", bn: "আপনার ঠিক করা বাইরের গন্তব্যে তথ্য পাঠানো", en: "Send data to an external destination you configured" },
  "payments.request": { risk: "sensitive", bn: "টাকা দেওয়ার অনুরোধ করা", en: "Request payments" },
});
const TEEN_FORBIDDEN = new Set(["payments.request", "payments.read", "network.external"]);

// param-বিশেষ: token (ছোট চাবি-নাম), enum, int (সীমাসহ),
// value (সীমিত আদিম মান; URL/কোড নয়)।
const T = { type: "token" };
export const AUTOMATION_TRIGGERS = Object.freeze({
  "schedule.daily": { bn: "প্রতিদিন নির্ধারিত সময়ে", en: "Every day at a set time",
    permissions: ["automation.schedule"],
    params: { timeOfDay: { type: "enum", values: ["morning", "noon", "evening"], required: true } } },
  "schedule.weekly": { bn: "প্রতি সপ্তাহে নির্ধারিত দিনে", en: "Every week on a set day",
    permissions: ["automation.schedule"],
    params: { weekday: { type: "enum", required: true,
      values: ["sat", "sun", "mon", "tue", "wed", "thu", "fri"] } } },
  "form.submitted": { bn: "ফর্ম জমা পড়লে", en: "When a form is submitted",
    permissions: ["forms.read"], params: { formKey: { ...T, required: true } } },
  "order.created": { bn: "নতুন অর্ডার এলে", en: "When a new order arrives",
    permissions: ["orders.read"], params: {} },
  "message.received": { bn: "বার্তা এলে", en: "When a message arrives",
    permissions: ["messages.read"], params: {} },
  "file.uploaded": { bn: "ফাইল আপলোড হলে", en: "When a file is uploaded",
    permissions: ["files.read"], params: {} },
  "payment.received": { bn: "টাকা এলে", en: "When a payment is received",
    permissions: ["payments.read"], params: {} },
  "webhook.received": { bn: "বাইরের সংকেত এলে", en: "When an external signal arrives",
    permissions: ["webhooks.receive"], params: { sourceKey: { ...T, required: true } } },
});
export const AUTOMATION_ACTIONS = Object.freeze({
  "notification.send": { bn: "বিজ্ঞপ্তি পাঠানো", en: "Send a notification",
    permissions: ["notifications.send"], params: { messageKey: { ...T, required: true } } },
  "delay.wait": { bn: "কিছুক্ষণ অপেক্ষা", en: "Wait a while",
    permissions: [], params: { minutes: { type: "int", min: 1, max: 10080, required: true } } },
  "condition.check": { bn: "শর্ত যাচাই", en: "Check a condition",
    permissions: [], params: { field: { ...T, required: true },
      operator: { type: "enum", values: ["eq", "neq", "gt", "lt", "contains"], required: true },
      value: { type: "value", required: true } } },
  "record.create": { bn: "রেকর্ড তৈরি", en: "Create a record",
    permissions: ["records.write"], params: { collection: { ...T, required: true } } },
  "record.update": { bn: "রেকর্ড বদলানো", en: "Update a record",
    permissions: ["records.write"],
    params: { collection: { ...T, required: true }, field: { ...T, required: true } } },
  "email.send": { bn: "ইমেইল পাঠানো", en: "Send an email",
    permissions: ["email.send"], params: { templateKey: { ...T, required: true } } },
  "message.send": { bn: "বার্তা পাঠানো", en: "Send a message",
    permissions: ["messages.send"], params: { templateKey: { ...T, required: true } } },
  "ai.summarize": { bn: "AI দিয়ে সারসংক্ষেপ", en: "Summarize with AI",
    permissions: ["ai.invoke"],
    params: { style: { type: "enum", values: ["short", "detailed"], required: true } } },
  "file.create": { bn: "ফাইল তৈরি", en: "Create a file",
    permissions: ["files.write"],
    params: { format: { type: "enum", values: ["txt", "csv", "pdf"], required: true } } },
  "webhook.call": { bn: "আপনার ঠিক করা গন্তব্যে সংকেত পাঠানো", en: "Send a signal to a destination you configured",
    permissions: ["network.external"], params: { destinationKey: { ...T, required: true } } },
  "payment.request": { bn: "টাকা দেওয়ার অনুরোধ", en: "Request a payment",
    permissions: ["payments.request"],
    params: { amountMinor: { type: "int", min: 1, max: 100_000_000, required: true },
      currency: { type: "enum", values: ["BDT", "USD", "EUR", "GBP"], required: true } } },
});

const RESERVED_SLUGS = new Set(["categories", "developers", "private", "admin", "api",
  "automation-market", "reports", "reviews", "my-reports", "my-installs",
  "my-runs", "stats", "audit"]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "ageBand", "age_band", "rating", "ratings", "reviewCount", "downloads",
  "downloadCount", "installs", "installCount", "runCount", "runs", "owned",
  "entitlement", "verifiedInstall", "installed", "running", "runtimeState",
  "permissions", "code", "script", "eval", "url", "webhookUrl", "secret",
  "apiKey", "isAdmin", "superAdmin"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOKEN_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const cleanSlug = (v) =>
  typeof v === "string" && v.length >= 3 && v.length <= 64 && SLUG_RE.test(v)
    && !RESERVED_SLUGS.has(v) ? v : null;
const cleanTokens = (v, maxItems) => {
  if (!Array.isArray(v) || v.length > maxItems) return null;
  const out = [];
  for (const item of v) {
    if (typeof item !== "string" || item.length < 2 || item.length > 40
      || !TOKEN_RE.test(item) || out.includes(item)) return null;
    out.push(item);
  }
  return out;
};
const cleanParam = (spec, v) => {
  if (spec.type === "token")
    return typeof v === "string" && v.length >= 2 && v.length <= 64
      && TOKEN_RE.test(v) ? v : undefined;
  if (spec.type === "enum") return spec.values.includes(v) ? v : undefined;
  if (spec.type === "int")
    return Number.isSafeInteger(v) && v >= spec.min && v <= spec.max ? v : undefined;
  // value: সীমিত আদিম মান; URL, কোড-চিহ্ন বা গোপন-জাতীয় লেখা নয়।
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") {
    const t = v.trim();
    return t.length >= 1 && t.length <= 100 && !/[<>{}();`$\\]/.test(t)
      && !t.includes("://") && !/^(javascript|data):/i.test(t) ? t : undefined;
  }
  return undefined;
};
const cleanParams = (specs, params) => {
  if (params == null) params = {};
  if (typeof params !== "object" || Array.isArray(params)) return null;
  for (const k of Object.keys(params)) if (!(k in specs)) return null;
  const out = {};
  for (const [k, spec] of Object.entries(specs)) {
    if (params[k] === undefined) {
      if (spec.required) return null;
      continue;
    }
    const v = cleanParam(spec, params[k]);
    if (v === undefined) return null;
    out[k] = v;
  }
  return out;
};
// ছাঁচের সংজ্ঞা যাচাই ও derived অনুমতি। ব্যর্থ হলে null।
export const cleanDefinition = (trigger, steps, ageRating) => {
  if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) return null;
  if (Object.keys(trigger).some((k) => !["type", "params"].includes(k))) return null;
  const trig = AUTOMATION_TRIGGERS[trigger.type];
  if (!trig) return null;
  const triggerParams = cleanParams(trig.params, trigger.params);
  if (!triggerParams) return null;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS)
    return null;
  const seen = new Set(), cleanSteps = [], perms = new Set(trig.permissions);
  for (const step of steps) {
    if (!step || typeof step !== "object" || Array.isArray(step)) return null;
    if (Object.keys(step).some((k) => !["id", "action", "params"].includes(k)))
      return null;
    if (typeof step.id !== "string" || !TOKEN_RE.test(step.id)
      || step.id.length > 40 || seen.has(step.id)) return null;
    seen.add(step.id);
    const act = AUTOMATION_ACTIONS[step.action];
    if (!act) return null;
    const params = cleanParams(act.params, step.params);
    if (!params) return null;
    cleanSteps.push({ id: step.id, action: step.action, params });
    for (const p of act.permissions) perms.add(p);
  }
  const permissions = Object.keys(AUTOMATION_PERMISSIONS)
    .filter((p) => perms.has(p));
  // শিশু-নিরাপত্তার কঠিন সীমা: everyone ছাঁচে শুধু নিরাপদ অনুমতি;
  // teen ছাঁচে টাকা ও বাইরে-পাঠানোর অনুমতি নয়।
  if (ageRating === "everyone"
    && permissions.some((p) => AUTOMATION_PERMISSIONS[p].risk !== "safe"))
    return null;
  if (ageRating === "teen" && permissions.some((p) => TEEN_FORBIDDEN.has(p)))
    return null;
  return { trigger: { type: trigger.type, params: triggerParams },
    steps: cleanSteps, permissions };
};
export const isPublicListing = (l) => Boolean(l)
  && l.visibility === "public" && l.reviewState === "approved"
  && l.publishState === "published" && Boolean(l.approvalRef);
// অজানা বয়স = সবচেয়ে সীমাবদ্ধ; শিশুও তাই।
export const ageAllows = (ageBand, ageRating) => {
  if (ageRating === "everyone") return true;
  if (ageRating === "teen") return ageBand === "teen" || ageBand === "adult";
  return ageBand === "adult";
};

export class AutomationMarketService {
  // পোর্ট: entitlementChecker (কেনার অধিকার), installPort (আসল ইনস্টল),
  // runtimePort (আসল চালানো), installVerifier (পর্যালোচনার যাচাই)।
  // অসংযুক্ত থাকলে সৎ pending / ৫০৩ / unavailable; ভুয়া owned/ইনস্টল/
  // চলছে/রেটিং কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    entitlementChecker = null, installPort = null, runtimePort = null,
    installVerifier = null, maxReportsPerWindow = 10, reportWindowSec = 3600,
    maxAuditRows = 5000, maxHistoryRows = 100 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.entitlementChecker = entitlementChecker;
    this.installPort = installPort;
    this.runtimePort = runtimePort;
    this.installVerifier = installVerifier;
    this.maxReportsPerWindow = maxReportsPerWindow;
    this.reportWindowSec = reportWindowSec;
    this.maxAuditRows = maxAuditRows; this.maxHistoryRows = maxHistoryRows;
    this.listings = new Map();  // slug -> record (স্লাগ বিশ্বব্যাপী অনন্য)
    this.reports = new Map();   // reportRef -> record
    this.reviews = new Map();   // reviewRef -> record
    this.installs = new Map();  // installRef -> record (শুধু আসল সফল ইনস্টল)
    this.runs = new Map();      // runRef -> record (শুধু port-নিশ্চিত run)
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor, { required = true } = {}) {
    const ageBand = AGE_BANDS.includes(actor?.ageBand) ? actor.ageBand : "unknown";
    if (!actor || actor.role === "visitor" || actor.role == null) {
      if (required) fail("FORBIDDEN", 403);
      return { tenantId: null, actorId: null, role: "visitor",
        developerSlug: null, ageBand };
    }
    if (!ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !MARKET_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role,
      developerSlug: cleanSlug(actor.developerSlug), ageBand };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #audit(tenantId, actorId, action, targetSlug, outcome) {
    this.audit.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, targetSlug, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #history(listing, event, detail = {}) {
    listing.history.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      event, ...detail });
    if (listing.history.length > this.maxHistoryRows)
      listing.history.splice(0, listing.history.length - this.maxHistoryRows);
    listing.updatedSeq = this.seq;
  }
  #visibleListing(a, slug) {
    const l = this.listings.get(slug);
    if (!isPublicListing(l) || !ageAllows(a.ageBand, l.ageRating))
      fail("NOT_FOUND", 404);
    return l;
  }

  // ---- ছাঁচ sync (অনুমোদিত সিদ্ধান্তের প্রতিফলন, হাতে ঢোকানো নয়) ----
  syncListing(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const slug = cleanSlug(body.slug);
    const titleBn = cleanText(body.titleBn, 120), titleEn = cleanText(body.titleEn, 120);
    const summaryBn = cleanText(body.summaryBn, 500), summaryEn = cleanText(body.summaryEn, 500);
    const categories = cleanTokens(body.categories ?? [], 5);
    const tags = cleanTokens(body.tags ?? [], 10);
    const devSlug = cleanSlug(body.developer?.slug);
    const devName = cleanText(body.developer?.displayName, 80);
    const ownerActorId = body.developer?.actorId == null ? null
      : (ID_RE.test(body.developer.actorId) ? body.developer.actorId : undefined);
    if (!slug || !titleBn || !titleEn || !summaryBn || !summaryEn
      || !categories || !tags || !devSlug || !devName || ownerActorId === undefined)
      fail("VALIDATION");
    if (!["public", "private"].includes(body.visibility ?? "public")) fail("VALIDATION");
    if (!REVIEW_STATES.includes(body.reviewState)) fail("VALIDATION");
    if (!PUBLISH_STATES.includes(body.publishState)) fail("VALIDATION");
    if (!AGE_RATINGS.includes(body.ageRating)) fail("VALIDATION");
    const definition = cleanDefinition(body.trigger, body.steps, body.ageRating);
    if (!definition) fail("INVALID_TEMPLATE");
    const approvalRef = body.approvalRef == null ? null : cleanText(body.approvalRef, 128);
    if (body.approvalRef != null && !approvalRef) fail("VALIDATION");
    if (body.reviewState === "approved" && !approvalRef) fail("APPROVAL_REQUIRED", 409);
    if (body.reviewState !== "approved" && approvalRef) fail("VALIDATION");
    if (body.publishState === "published" && body.reviewState !== "approved")
      fail("APPROVAL_REQUIRED", 409);
    if (typeof body.version !== "string" || !VERSION_RE.test(body.version)) fail("VALIDATION");
    const price = body.price ?? {};
    let cleanPrice;
    if (price.type === "free") {
      if (price.amountMinor != null && price.amountMinor !== 0) fail("VALIDATION");
      cleanPrice = { type: "free", amountMinor: 0, currency: null };
    } else if (price.type === "paid") {
      if (!Number.isSafeInteger(price.amountMinor) || price.amountMinor < 1
        || price.amountMinor > 100_000_000 || !/^[A-Z]{3}$/.test(price.currency ?? ""))
        fail("VALIDATION");
      cleanPrice = { type: "paid", amountMinor: price.amountMinor, currency: price.currency };
    } else fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");

    const existing = this.listings.get(slug);
    if (existing && existing.tenantId !== a.tenantId) fail("SLUG_CONFLICT", 409);
    if (existing && idem && existing.lastIdempotencyKey === idem)
      return { slug, duplicate: true, public: isPublicListing(existing) };
    const record = existing ?? { slug, tenantId: a.tenantId, history: [],
      createdSeq: ++this.seq, updatedSeq: this.seq, withdrawReason: null };
    const before = existing ? { price: existing.price, version: existing.version,
      publishState: existing.publishState, permissions: existing.permissions,
      ageRating: existing.ageRating,
      definition: JSON.stringify([existing.trigger, existing.steps]) } : null;
    Object.assign(record, { titleBn, titleEn, summaryBn, summaryEn,
      categories, tags, trigger: definition.trigger, steps: definition.steps,
      permissions: definition.permissions, ageRating: body.ageRating,
      visibility: body.visibility ?? "public",
      reviewState: body.reviewState, publishState: body.publishState,
      approvalRef, version: body.version, price: cleanPrice,
      developer: { slug: devSlug, displayName: devName }, ownerActorId,
      lastIdempotencyKey: idem ?? record.lastIdempotencyKey ?? null });
    if (record.publishState !== "withdrawn") record.withdrawReason = null;
    this.listings.set(slug, record);
    if (!existing) this.#history(record, "created", { version: record.version });
    else {
      if (before.version !== record.version)
        this.#history(record, "version", { from: before.version, to: record.version });
      if (JSON.stringify(before.price) !== JSON.stringify(record.price))
        this.#history(record, "price", { from: before.price, to: record.price });
      if (JSON.stringify(before.permissions) !== JSON.stringify(record.permissions))
        this.#history(record, "permissions",
          { from: before.permissions, to: record.permissions });
      if (before.definition !== JSON.stringify([record.trigger, record.steps]))
        this.#history(record, "definition", {});
      if (before.ageRating !== record.ageRating)
        this.#history(record, "age_rating",
          { from: before.ageRating, to: record.ageRating });
      if (before.publishState !== record.publishState)
        this.#history(record, "state", { from: before.publishState, to: record.publishState });
      if (before.version === record.version
        && JSON.stringify(before.price) === JSON.stringify(record.price)
        && JSON.stringify(before.permissions) === JSON.stringify(record.permissions)
        && before.definition === JSON.stringify([record.trigger, record.steps])
        && before.ageRating === record.ageRating
        && before.publishState === record.publishState)
        this.#history(record, "updated", { version: record.version });
    }
    this.#audit(a.tenantId, a.actorId, "listing.sync", slug, "ok");
    return { slug, duplicate: false, public: isPublicListing(record) };
  }
  withdrawListing(actor, slug, reason) {
    const a = this.#actor(actor);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const clean = cleanText(reason, 300);
    if (!clean) fail("VALIDATION");
    const l = this.listings.get(slug);
    if (!l || l.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    if (l.publishState === "withdrawn")
      return { slug, withdrawn: true, duplicate: true };
    // প্রত্যাহার kill-switch-এর বাইরেও চলবে: ক্ষতিকর ছাঁচ সরানো নিরাপত্তা-কাজ।
    l.publishState = "withdrawn"; l.withdrawReason = clean;
    this.#history(l, "withdrawn", {});
    this.#audit(a.tenantId, a.actorId, "listing.withdraw", slug, "ok");
    return { slug, withdrawn: true, duplicate: false };
  }

  // ---- অধিকার, রেটিং, ইনস্টল/runtime অবস্থা (আসল port ছাড়া সৎ অবস্থা) ----
  async #entitlement(actor, listing) {
    if (listing.price.type === "free") return { state: "free" };
    if (!actor || actor.role === "visitor") return { state: "sign_in" };
    if (typeof this.entitlementChecker !== "function") return { state: "pending" };
    try {
      const r = await this.entitlementChecker(
        { tenantId: actor.tenantId, actorId: actor.actorId, slug: listing.slug });
      if (r && r.owned === true) return { state: "owned" };
      if (r && r.owned === false) return { state: "not_owned" };
      return { state: "pending" };
    } catch { return { state: "pending" }; }
  }
  #ratingSummary(slug) {
    if (typeof this.installVerifier !== "function")
      return { state: "unavailable", average: null, count: null, distribution: null };
    const rows = [...this.reviews.values()]
      .filter((r) => r.slug === slug && !r.hidden);
    if (!rows.length)
      return { state: "empty", average: null, count: 0,
        distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let sum = 0;
    for (const r of rows) { distribution[r.stars] += 1; sum += r.stars; }
    return { state: "rated", count: rows.length,
      average: Math.round((sum / rows.length) * 10) / 10, distribution };
  }
  #myInstall(a, slug) {
    if (!a || a.role === "visitor") return null;
    return [...this.installs.values()].find((i) => i.slug === slug
      && i.tenantId === a.tenantId && i.actorId === a.actorId) ?? null;
  }
  #permissionSummary(l) {
    return l.permissions.map((code) => ({ code,
      risk: AUTOMATION_PERMISSIONS[code].risk,
      sensitive: AUTOMATION_PERMISSIONS[code].risk === "sensitive",
      labelBn: AUTOMATION_PERMISSIONS[code].bn,
      labelEn: AUTOMATION_PERMISSIONS[code].en }));
  }
  #definitionView(l) {
    const trig = AUTOMATION_TRIGGERS[l.trigger.type];
    return { trigger: { type: l.trigger.type, params: { ...l.trigger.params },
        labelBn: trig.bn, labelEn: trig.en },
      steps: l.steps.map((s) => ({ id: s.id, action: s.action,
        params: { ...s.params },
        labelBn: AUTOMATION_ACTIONS[s.action].bn,
        labelEn: AUTOMATION_ACTIONS[s.action].en,
        permissions: [...AUTOMATION_ACTIONS[s.action].permissions] })) };
  }
  // ইনস্টল হালনাগাদ কিনা: সংস্করণ ও অনুমতি দুটোই সম্মতির সঙ্গে মিললে।
  #installCurrent(install, l) {
    return Boolean(install) && install.version === l.version
      && JSON.stringify([...install.permissions].sort())
        === JSON.stringify([...l.permissions].sort());
  }
  async #publicView(actor, l, { detail = false } = {}) {
    const entitlement = await this.#entitlement(actor, l);
    const mine = this.#myInstall(actor, l.slug);
    const current = this.#installCurrent(mine, l);
    const view = { slug: l.slug, url: `/automation-market/${l.slug}`,
      titleBn: l.titleBn, titleEn: l.titleEn,
      summaryBn: l.summaryBn, summaryEn: l.summaryEn,
      categories: [...l.categories], tags: [...l.tags],
      ageRating: l.ageRating, ...this.#definitionView(l),
      permissions: this.#permissionSummary(l),
      price: { ...l.price }, version: l.version,
      developer: { slug: l.developer.slug, displayName: l.developer.displayName,
        url: `/automation-market/developers/${l.developer.slug}` },
      rating: this.#ratingSummary(l.slug), entitlement,
      // অবস্থা সৎ: আসল রেকর্ড থাকলেই installed; ছাঁচ বদলে গেলে
      // reconsent; port অসংযুক্ত থাকলে unavailable।
      installState: mine && current ? "installed"
        : mine ? "reconsent_required"
        : actor.role === "visitor" ? "sign_in"
        : entitlement.state === "pending" ? "entitlement_pending"
        : entitlement.state === "not_owned" ? "not_owned"
        : typeof this.installPort !== "function" ? "unavailable" : "ready",
      // runtime অবস্থা কখনো "running" নয় এখানে: চলমান অবস্থা শুধু
      // আসল run-রেকর্ডে, port-এর নিশ্চিত উত্তরে।
      runtimeState: !mine ? "not_installed"
        : !current ? "reconsent_required"
        : mine.state === "paused" ? "paused"
        : typeof this.runtimePort !== "function" ? "unavailable" : "ready" };
    if (detail) view.history = l.history
      .filter((h) => ["created", "version", "price", "permissions",
        "definition", "age_rating"].includes(h.event))
      .map((h) => ({ event: h.event, at: h.at,
        ...(h.from !== undefined ? { from: h.from, to: h.to } : {}),
        ...(h.version ? { version: h.version } : {}) }));
    return view;
  }

  // ---- প্রকাশ্য পাঠ: বিভাগ/ট্যাগ/খোঁজ/ছাঁকনি/ক্রম আসল, বয়স-ছাঁকা তথ্য থেকে ----
  #visibleListings(a) {
    return [...this.listings.values()]
      .filter((l) => isPublicListing(l) && ageAllows(a.ageBand, l.ageRating));
  }
  categories(actor) {
    const a = this.#actor(actor, { required: false });
    const counts = new Map(), tagCounts = new Map(), ageCounts = new Map(),
      triggerCounts = new Map(), actionCounts = new Map();
    let free = 0, paid = 0;
    for (const l of this.#visibleListings(a)) {
      for (const c of l.categories) counts.set(c, (counts.get(c) ?? 0) + 1);
      for (const t of l.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      ageCounts.set(l.ageRating, (ageCounts.get(l.ageRating) ?? 0) + 1);
      triggerCounts.set(l.trigger.type, (triggerCounts.get(l.trigger.type) ?? 0) + 1);
      for (const s of l.steps)
        actionCounts.set(s.action, (actionCounts.get(s.action) ?? 0) + 1);
      if (l.price.type === "free") free += 1; else paid += 1;
    }
    const sorted = (m) => [...m.entries()].map(([name, count]) => ({ name, count }))
      .sort((x, y) => y.count - x.count || x.name.localeCompare(y.name));
    return { categories: sorted(counts), tags: sorted(tagCounts),
      ageRatings: sorted(ageCounts), triggers: sorted(triggerCounts),
      actions: sorted(actionCounts), prices: { free, paid },
      total: this.#visibleListings(a).length };
  }
  async listListings(actor, query = {}) {
    const a = this.#actor(actor, { required: false });
    const q = query.q == null || query.q === "" ? null : cleanText(String(query.q), 100);
    if (query.q && !q) fail("VALIDATION");
    for (const [key, allowed] of [["price", ["free", "paid"]],
      ["ageRating", AGE_RATINGS]])
      if (query[key] != null && query[key] !== "" && !allowed.includes(query[key]))
        fail("VALIDATION");
    for (const key of ["category", "tag"])
      if (query[key] != null && query[key] !== ""
        && !TOKEN_RE.test(String(query[key]))) fail("VALIDATION");
    if (query.permission != null && query.permission !== ""
      && !AUTOMATION_PERMISSIONS[query.permission]) fail("VALIDATION");
    if (query.trigger != null && query.trigger !== ""
      && !AUTOMATION_TRIGGERS[query.trigger]) fail("VALIDATION");
    if (query.action != null && query.action !== ""
      && !AUTOMATION_ACTIONS[query.action]) fail("VALIDATION");
    const sort = query.sort ?? "name";
    if (!SORTS.includes(sort)) fail("VALIDATION");
    const limit = query.limit == null ? 20 : Number(query.limit);
    const offset = query.offset == null ? 0 : Number(query.offset);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50
      || !Number.isSafeInteger(offset) || offset < 0) fail("VALIDATION");
    let rows = this.#visibleListings(a);
    if (query.category) rows = rows.filter((l) => l.categories.includes(query.category));
    if (query.tag) rows = rows.filter((l) => l.tags.includes(query.tag));
    if (query.price) rows = rows.filter((l) => l.price.type === query.price);
    if (query.ageRating) rows = rows.filter((l) => l.ageRating === query.ageRating);
    if (query.permission)
      rows = rows.filter((l) => l.permissions.includes(query.permission));
    if (query.trigger) rows = rows.filter((l) => l.trigger.type === query.trigger);
    if (query.action)
      rows = rows.filter((l) => l.steps.some((s) => s.action === query.action));
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((l) => [l.titleBn, l.titleEn, l.summaryBn, l.summaryEn,
        l.slug, l.developer.displayName, ...l.tags, ...l.categories]
        .some((s) => s.toLowerCase().includes(needle)));
    }
    const byName = (x, y) => x.titleEn.localeCompare(y.titleEn)
      || x.slug.localeCompare(y.slug);
    if (sort === "name") rows.sort(byName);
    else if (sort === "newest") rows.sort((x, y) => y.updatedSeq - x.updatedSeq || byName(x, y));
    else if (sort === "price_asc")
      rows.sort((x, y) => x.price.amountMinor - y.price.amountMinor || byName(x, y));
    else if (sort === "price_desc")
      rows.sort((x, y) => y.price.amountMinor - x.price.amountMinor || byName(x, y));
    else rows.sort((x, y) => {
      const rx = this.#ratingSummary(x.slug), ry = this.#ratingSummary(y.slug);
      const ax = rx.average ?? -1, ay = ry.average ?? -1;
      return ay - ax || (ry.count ?? 0) - (rx.count ?? 0) || byName(x, y);
    });
    const total = rows.length;
    const page = rows.slice(offset, offset + limit);
    const listings = [];
    for (const l of page) listings.push(await this.#publicView(a, l));
    return { listings, total, limit, offset, sort, facets: this.categories(a) };
  }
  async getListing(actor, slug) {
    const a = this.#actor(actor, { required: false });
    return this.#publicView(a, this.#visibleListing(a, slug), { detail: true });
  }
  async developerProfile(actor, developerSlug) {
    const a = this.#actor(actor, { required: false });
    const rows = this.#visibleListings(a)
      .filter((l) => l.developer.slug === developerSlug)
      .sort((x, y) => x.titleEn.localeCompare(y.titleEn));
    if (!rows.length) fail("NOT_FOUND", 404);
    const listings = [];
    for (const l of rows) listings.push(await this.#publicView(a, l));
    return { developer: { slug: developerSlug,
      displayName: rows[0].developer.displayName,
      url: `/automation-market/developers/${developerSlug}` },
      listings, total: rows.length };
  }

  // ---- ব্যক্তিগত দৃশ্য: নিজ ভাড়াটের বাইরে অস্তিত্বও ফাঁস নয় ----
  #privateView(a, l) {
    const staff = a.role === "market_manager" || a.role === "super_admin";
    return { slug: l.slug, url: `/automation-market/${l.slug}`,
      titleBn: l.titleBn, titleEn: l.titleEn, visibility: l.visibility,
      reviewState: l.reviewState, publishState: l.publishState,
      public: isPublicListing(l), version: l.version, price: { ...l.price },
      ageRating: l.ageRating, ...this.#definitionView(l),
      permissions: [...l.permissions],
      categories: [...l.categories], tags: [...l.tags],
      developer: { ...l.developer,
        url: `/automation-market/developers/${l.developer.slug}` },
      withdrawReason: l.withdrawReason,
      ...(staff ? { approvalRef: l.approvalRef } : {}) };
  }
  #canPrivate(a, l) {
    if (!l || l.tenantId !== a.tenantId) return false;
    if (a.role === "market_manager" || a.role === "super_admin") return true;
    return a.role === "developer"
      && (l.ownerActorId === a.actorId
        || (a.developerSlug && l.developer.slug === a.developerSlug));
  }
  listPrivate(actor) {
    const a = this.#actor(actor);
    if (!["developer", "market_manager", "super_admin"].includes(a.role))
      fail("FORBIDDEN", 403);
    const rows = [...this.listings.values()].filter((l) => this.#canPrivate(a, l))
      .sort((x, y) => x.slug.localeCompare(y.slug));
    return { listings: rows.map((l) => this.#privateView(a, l)), total: rows.length };
  }
  getPrivate(actor, slug) {
    const a = this.#actor(actor);
    const l = this.listings.get(slug);
    if (!this.#canPrivate(a, l)) {
      this.#audit(a.tenantId, a.actorId, "listing.private_read", slug ?? null, "denied");
      fail("NOT_FOUND", 404);
    }
    return this.#privateView(a, l);
  }

  // ---- ইনস্টল: অনুমতির সারাংশ → স্পষ্ট সম্মতি → অধিকার → আসল port ----
  async consentSummary(actor, slug) {
    const a = this.#actor(actor);
    const l = this.#visibleListing(a, slug);
    const view = await this.#publicView(a, l);
    return { slug: l.slug, url: view.url, titleBn: l.titleBn, titleEn: l.titleEn,
      ageRating: l.ageRating, price: { ...l.price }, version: l.version,
      ...this.#definitionView(l),
      entitlement: view.entitlement, installState: view.installState,
      runtimeState: view.runtimeState,
      permissions: this.#permissionSummary(l),
      sensitivePermissions: l.permissions
        .filter((p) => AUTOMATION_PERMISSIONS[p].risk === "sensitive"),
      consentRequired: true };
  }
  async install(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.#visibleListing(a, slug);
    const existing = this.#myInstall(a, slug);
    if (existing && this.#installCurrent(existing, l))
      return { slug, installed: true, duplicate: true, installRef: existing.ref,
        version: existing.version, state: existing.state };
    if (body.consent !== true) fail("CONSENT_REQUIRED", 409);
    const ack = body.acknowledgedPermissions;
    if (!Array.isArray(ack) || ack.length !== l.permissions.length
      || ack.some((p) => !l.permissions.includes(p))
      || new Set(ack).size !== ack.length)
      fail("PERMISSION_MISMATCH", 409);
    const entitlement = await this.#entitlement(a, l);
    if (entitlement.state === "pending") fail("ENTITLEMENT_PENDING", 409);
    if (entitlement.state === "not_owned") fail("NOT_OWNED", 403);
    if (typeof this.installPort !== "function") {
      this.#audit(a.tenantId, a.actorId, "listing.install", slug, "unbound");
      fail("INSTALL_UNBOUND", 503);
    }
    let result;
    try {
      result = await this.installPort({ tenantId: a.tenantId, actorId: a.actorId,
        slug, version: l.version, trigger: structuredClone(l.trigger),
        steps: structuredClone(l.steps), permissions: [...l.permissions],
        upgrade: Boolean(existing) });
    } catch { fail("INSTALL_UNBOUND", 503); }
    if (!result || result.installed !== true) fail("INSTALL_UNBOUND", 503);
    if (existing) {
      // upgrade: নতুন সংস্করণ/অনুমতিতে পুনঃসম্মতির পরেই রেকর্ড বদলায়।
      existing.version = l.version;
      existing.permissions = [...l.permissions];
      existing.updatedSeq = ++this.seq;
      this.#audit(a.tenantId, a.actorId, "listing.install_upgrade", slug, "ok");
      return { slug, installed: true, duplicate: false, upgraded: true,
        installRef: existing.ref, version: existing.version, state: existing.state };
    }
    const ref = "ins_" + randomBytes(9).toString("base64url");
    this.installs.set(ref, { ref, slug, listingTenantId: l.tenantId,
      tenantId: a.tenantId, actorId: a.actorId, version: l.version,
      permissions: [...l.permissions], state: "active",
      createdSeq: ++this.seq, updatedSeq: this.seq });
    this.#audit(a.tenantId, a.actorId, "listing.install", slug, "ok");
    return { slug, installed: true, duplicate: false, upgraded: false,
      installRef: ref, version: l.version, state: "active" };
  }
  // বিরতি/আনইনস্টল kill-switch-এর বাইরেও চলবে: নিজের অটোমেশন থামানো
  // নিরাপত্তা-কাজ।
  setInstallState(actor, slug, state) {
    const a = this.#actor(actor);
    if (!["active", "paused"].includes(state)) fail("VALIDATION");
    const mine = this.#myInstall(a, slug);
    if (!mine) fail("NOT_INSTALLED", 409);
    const duplicate = mine.state === state;
    mine.state = state; mine.updatedSeq = ++this.seq;
    this.#audit(a.tenantId, a.actorId, `install.${state}`, slug, "ok");
    return { slug, state, duplicate };
  }
  uninstall(actor, slug) {
    const a = this.#actor(actor);
    const mine = this.#myInstall(a, slug);
    if (!mine) return { slug, installed: false, duplicate: true };
    this.installs.delete(mine.ref);
    this.#audit(a.tenantId, a.actorId, "install.uninstall", slug, "ok");
    return { slug, installed: false, duplicate: false };
  }
  myInstalls(actor) {
    const a = this.#actor(actor);
    const rows = [...this.installs.values()]
      .filter((i) => i.tenantId === a.tenantId && i.actorId === a.actorId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { installs: rows.map((i) => {
      const l = this.listings.get(i.slug);
      return { installRef: i.ref, slug: i.slug,
        url: `/automation-market/${i.slug}`, version: i.version,
        state: i.state, permissions: [...i.permissions],
        reconsentRequired: l ? !this.#installCurrent(i, l) : true,
        listingAvailable: isPublicListing(l) };
    }), total: rows.length };
  }

  // ---- run: শুধু নিজের সক্রিয়, হালনাগাদ ইনস্টল; port ছাড়া সৎ ৫০৩ ----
  async run(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.#visibleListing(a, slug);
    const mine = this.#myInstall(a, slug);
    if (!mine) fail("NOT_INSTALLED", 409);
    if (!this.#installCurrent(mine, l)) fail("CONSENT_REQUIRED", 409);
    if (mine.state === "paused") fail("INVALID_STATE", 409);
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = [...this.runs.values()].find((r) => r.slug === slug
        && r.tenantId === a.tenantId && r.actorId === a.actorId
        && r.idempotencyKey === idem);
      if (prior) return { runRef: prior.ref, slug, status: prior.status,
        duplicate: true };
    }
    if (typeof this.runtimePort !== "function") {
      this.#audit(a.tenantId, a.actorId, "listing.run", slug, "unbound");
      fail("RUNTIME_UNBOUND", 503);
    }
    let result;
    try {
      result = await this.runtimePort({ tenantId: a.tenantId, actorId: a.actorId,
        slug, version: l.version, installRef: mine.ref,
        trigger: structuredClone(l.trigger), steps: structuredClone(l.steps),
        permissions: [...mine.permissions], idempotencyKey: idem });
    } catch { fail("RUNTIME_UNBOUND", 503); }
    // port-এর নিশ্চিত উত্তর ছাড়া কোনো run-রেকর্ড নয়, "চলছে" তো নয়ই।
    if (!result || result.accepted !== true || !RUN_STATES.includes(result.status)) {
      this.#audit(a.tenantId, a.actorId, "listing.run", slug, "unconfirmed");
      fail("RUNTIME_UNBOUND", 503);
    }
    const ref = "run_" + randomBytes(9).toString("base64url");
    this.runs.set(ref, { ref, slug, listingTenantId: l.tenantId,
      tenantId: a.tenantId, actorId: a.actorId, installRef: mine.ref,
      version: l.version, status: result.status, idempotencyKey: idem,
      createdSeq: ++this.seq });
    this.#audit(a.tenantId, a.actorId, "listing.run", slug, result.status);
    return { runRef: ref, slug, status: result.status, duplicate: false };
  }
  myRuns(actor) {
    const a = this.#actor(actor);
    const rows = [...this.runs.values()]
      .filter((r) => r.tenantId === a.tenantId && r.actorId === a.actorId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { runs: rows.map((r) => ({ runRef: r.ref, slug: r.slug,
      url: `/automation-market/${r.slug}`, version: r.version,
      status: r.status })), total: rows.length };
  }

  // ---- পর্যালোচনা: শুধু যাচাইকৃত ইনস্টল ----
  async submitReview(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.#visibleListing(a, slug);
    if (!Number.isSafeInteger(body.stars) || body.stars < 1 || body.stars > 5)
      fail("VALIDATION");
    const text = body.text == null || body.text === "" ? null : cleanText(body.text, 1000);
    if (body.text && !text) fail("VALIDATION");
    if (typeof this.installVerifier !== "function") fail("INSTALL_UNBOUND", 503);
    let verified = false;
    try {
      const r = await this.installVerifier(
        { tenantId: a.tenantId, actorId: a.actorId, slug });
      if (!r || typeof r.verifiedInstall !== "boolean") fail("INSTALL_UNBOUND", 503);
      verified = r.verifiedInstall;
    } catch (e) {
      if (e?.code === "INSTALL_UNBOUND") throw e;
      fail("INSTALL_UNBOUND", 503);
    }
    if (!verified) fail("REVIEW_NOT_VERIFIED", 403);
    if (l.ownerActorId === a.actorId && l.tenantId === a.tenantId)
      fail("SELF_REVIEW", 403);
    const existing = [...this.reviews.values()].find((r) => r.slug === slug
      && r.tenantId === a.tenantId && r.actorId === a.actorId);
    if (existing) {
      existing.stars = body.stars; existing.text = text;
      existing.updatedSeq = ++this.seq;
      this.#audit(a.tenantId, a.actorId, "review.update", slug, "ok");
      return { reviewRef: existing.ref, slug, stars: existing.stars, duplicate: true,
        rating: this.#ratingSummary(slug) };
    }
    const ref = "rev_" + randomBytes(9).toString("base64url");
    this.reviews.set(ref, { ref, slug, listingTenantId: l.tenantId,
      tenantId: a.tenantId, actorId: a.actorId, stars: body.stars, text,
      hidden: false, createdSeq: ++this.seq, updatedSeq: this.seq });
    this.#audit(a.tenantId, a.actorId, "review.create", slug, "ok");
    return { reviewRef: ref, slug, stars: body.stars, duplicate: false,
      rating: this.#ratingSummary(slug) };
  }
  listReviews(actor, slug) {
    const a = this.#actor(actor, { required: false });
    this.#visibleListing(a, slug);
    if (typeof this.installVerifier !== "function")
      return { slug, rating: this.#ratingSummary(slug), reviews: [], total: null };
    const rows = [...this.reviews.values()]
      .filter((r) => r.slug === slug && !r.hidden)
      .sort((x, y) => y.updatedSeq - x.updatedSeq);
    return { slug, rating: this.#ratingSummary(slug), total: rows.length,
      reviews: rows.map((r) => ({ stars: r.stars, text: r.text,
        reviewer: { bn: "যাচাইকৃত ইনস্টলকারী", en: "Verified installer" } })) };
  }
  hideReview(actor, slug, reviewRef, hidden = true) {
    const a = this.#actor(actor);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const r = this.reviews.get(reviewRef);
    if (!r || r.slug !== slug || r.listingTenantId !== a.tenantId) fail("NOT_FOUND", 404);
    r.hidden = hidden === true;
    this.#audit(a.tenantId, a.actorId, "review.hide", slug, r.hidden ? "hidden" : "shown");
    return { slug, hidden: r.hidden, rating: this.#ratingSummary(slug) };
  }

  // ---- তালিকা রিপোর্ট ----
  reportListing(actor, slug, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const l = this.#visibleListing(a, slug);
    if (!REPORT_REASONS.includes(body.reason)) fail("VALIDATION");
    const details = body.details == null || body.details === ""
      ? null : cleanText(body.details, 1000);
    if (body.details && !details) fail("VALIDATION");
    const open = [...this.reports.values()].find((r) => r.slug === slug
      && r.tenantId === a.tenantId && r.actorId === a.actorId
      && r.reason === body.reason && r.status === "open");
    if (open) return { reportRef: open.ref, slug, status: open.status, duplicate: true };
    const cutoff = this.now() - this.reportWindowSec * 1000;
    const recent = [...this.reports.values()].filter((r) => r.tenantId === a.tenantId
      && r.actorId === a.actorId && r.createdAtMs > cutoff).length;
    if (recent >= this.maxReportsPerWindow) fail("RATE_LIMITED", 429);
    const ref = "rep_" + randomBytes(9).toString("base64url");
    this.reports.set(ref, { ref, slug, listingTenantId: l.tenantId,
      tenantId: a.tenantId, actorId: a.actorId, reason: body.reason, details,
      status: "open", resolutionNote: null,
      createdAtMs: this.now(), createdSeq: ++this.seq });
    this.#audit(a.tenantId, a.actorId, "listing.report", slug, "ok");
    return { reportRef: ref, slug, status: "open", duplicate: false };
  }
  myReports(actor) {
    const a = this.#actor(actor);
    const rows = [...this.reports.values()]
      .filter((r) => r.tenantId === a.tenantId && r.actorId === a.actorId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { reports: rows.map((r) => ({ reportRef: r.ref, slug: r.slug,
      reason: r.reason, status: r.status })), total: rows.length };
  }
  listReports(actor) {
    const a = this.#actor(actor);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = [...this.reports.values()]
      .filter((r) => r.listingTenantId === a.tenantId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { reports: rows.map((r) => ({ reportRef: r.ref, slug: r.slug,
      reason: r.reason, details: r.details, status: r.status,
      resolutionNote: r.resolutionNote })), total: rows.length };
  }
  resolveReport(actor, reportRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    if (!["reviewed", "actioned", "dismissed"].includes(body.status)) fail("VALIDATION");
    const note = body.note == null || body.note === "" ? null : cleanText(body.note, 500);
    if (body.note && !note) fail("VALIDATION");
    const r = this.reports.get(reportRef);
    if (!r || r.listingTenantId !== a.tenantId) fail("NOT_FOUND", 404);
    if (r.status !== "open") fail("INVALID_STATE", 409);
    r.status = body.status; r.resolutionNote = note;
    this.#audit(a.tenantId, a.actorId, "report.resolve", r.slug, body.status);
    return { reportRef: r.ref, slug: r.slug, status: r.status };
  }

  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "market_manager" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = [...this.listings.values()].filter((l) => l.tenantId === a.tenantId);
    return { tenantId: a.tenantId, listings: mine.length,
      publicListings: mine.filter(isPublicListing).length,
      withdrawn: mine.filter((l) => l.publishState === "withdrawn").length,
      openReports: [...this.reports.values()]
        .filter((r) => r.listingTenantId === a.tenantId && r.status === "open").length,
      entitlementBound: typeof this.entitlementChecker === "function",
      installBound: typeof this.installPort === "function",
      runtimeBound: typeof this.runtimePort === "function",
      installVerifyBound: typeof this.installVerifier === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
