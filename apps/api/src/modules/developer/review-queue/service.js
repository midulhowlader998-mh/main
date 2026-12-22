// ধাপ ৫৭৭–৫৮০ পর্যালোচনা সারি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও দরজার নিয়মই চুক্তি।
// অবস্থা: queued -> in_review -> approved|rejected|changes_requested
//         in_review -> second_opinion -> approved|rejected|changes_requested
//         changes_requested -> queued (পুনর্জমা, round+1); যেকোনো খোলা
//         অবস্থা -> withdrawn (জমাদাতা নিজে)। প্রকাশের কোনো পথ এখানে নেই:
//         অনুমোদনই শেষ কথা, প্রকাশ আলাদা ব্যবস্থার কাজ — সারি এড়িয়ে
//         সরাসরি প্রকাশের দরজা এই মডিউলে বানানো হয়নি।
// ক্রম SLA-মুক্ত: অগ্রাধিকার-স্তর, তারপর round, তারপর আসার ক্রম (seq)।
// কোনো সময়-প্রতিশ্রুতি, শেষ-সময় বা অপেক্ষার হিসাব কোথাও রাখা হয় না।
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const ROLES = Object.freeze(["developer", "reviewer", "senior_reviewer", "super_admin"]);
export const KINDS = Object.freeze(["theme", "plugin", "vendor_application"]);
export const PRIORITY_TIERS = Object.freeze(["urgent", "high", "normal", "low"]);
export const STATES = Object.freeze([
  "queued", "in_review", "second_opinion",
  "changes_requested", "approved", "rejected", "withdrawn",
]);
const OPEN_STATES = ["queued", "in_review", "second_opinion", "changes_requested"];
const TIER_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

// যাচাই-তালিকা: ধরন অনুযায়ী নির্দিষ্ট; সব 항목 বাধ্যতামূলক। অনুমোদনে
// সবকটি pass লাগবে; একটি fail থাকলে অনুমোদন অসম্ভব (প্রত্যাখ্যান বা
// সংশোধন চাওয়া যেতে পারে, কারণসহ)।
export const CHECKLISTS = Object.freeze({
  theme: Object.freeze([
    { key: "originality", bn: "মৌলিক কাজ, অন্যের নকল নয়", en: "Original work, not a copy of another's" },
    { key: "declarative_only", bn: "শুধু ঘোষণামূলক বিন্যাস, কোড বা স্ক্রিপ্ট নেই", en: "Declarative layout only, no code or scripts" },
    { key: "accessibility_labels", bn: "ছবি ও উপাদানে পাঠযোগ্য বিবরণ আছে", en: "Images and components carry readable labels" },
    { key: "license_declared", bn: "লাইসেন্স ঘোষণা করা আছে", en: "Licence is declared" },
    { key: "preview_honest", bn: "পূর্বরূপ আসল রূপের সঙ্গে মেলে", en: "The preview matches the real appearance" },
  ]),
  plugin: Object.freeze([
    { key: "originality", bn: "মৌলিক কাজ, অন্যের নকল নয়", en: "Original work, not a copy of another's" },
    { key: "capability_minimal", bn: "চাওয়া ক্ষমতা প্রয়োজনের বেশি নয়", en: "Requested capabilities are no more than needed" },
    { key: "sandbox_limits", bn: "স্যান্ডবক্সের সীমার ভিতরে থাকে", en: "Stays within sandbox limits" },
    { key: "license_declared", bn: "লাইসেন্স ঘোষণা করা আছে", en: "Licence is declared" },
    { key: "data_handling", bn: "তথ্য ব্যবহারের বিবরণ সৎ ও সম্পূর্ণ", en: "Data-use description is honest and complete" },
  ]),
  vendor_application: Object.freeze([
    { key: "identity_documents", bn: "পরিচয়ের কাগজ যাচাই হয়েছে", en: "Identity documents were checked" },
    { key: "business_details", bn: "ব্যবসার বিবরণ সম্পূর্ণ ও মিলে যায়", en: "Business details are complete and consistent" },
    { key: "payout_consistent", bn: "টাকা পাওয়ার বিবরণ আবেদনকারীর নিজের", en: "Payout details belong to the applicant" },
    { key: "policy_accepted", bn: "নীতিমালা মেনে নেওয়ার ঘোষণা আছে", en: "Policy acceptance is declared" },
  ]),
});

const BODY_ACTOR_FIELDS = [
  "tenantId", "tenant_id", "actorId", "actor_id", "role", "submitterId",
  "submitter_id", "reviewerId", "state", "status", "approved", "decisionBy",
  "priority", "priorityTier", "sla", "dueAt", "due_at", "deadline",
  "grant", "granted", "isReviewer", "notificationSent",
];
const isText = (v, min, max) => typeof v === "string" && v.trim().length >= min && v.length <= max;
const REF_RE = /^[a-z][a-z0-9-]{2,79}$/;

export class ReviewQueueService {
  constructor({
    now = () => new Date().toISOString(),
    idGen = () => randomUUID(),
    writesEnabled = true,
    // পর্যালোচকের অনুমতি-যাচাই পোর্ট: অযুক্ত থাকলে পর্যালোচকের সব কাজ সৎ
    // ভাবে প্রত্যাখ্যাত (REVIEWER_GRANT_UNBOUND)। ভূমিকার দাবি একা যথেষ্ট
    // নয়; কেউ নিজে নিজেকে পর্যালোচক বানাতে পারে না।
    reviewerGrantVerifier = null,
    // বিজ্ঞপ্তি পোর্ট: অযুক্ত থাকলে বিজ্ঞপ্তি not_sent হিসেবে লেখা থাকে,
    // পাঠানো হয়েছে বলে কখনো দাবি হয় না।
    notificationPort = null,
    maxOpenPerDeveloper = 20,
  } = {}) {
    this.now = now; this.idGen = idGen; this.writesEnabled = writesEnabled;
    this.reviewerGrantVerifier = reviewerGrantVerifier;
    this.notificationPort = notificationPort;
    this.maxOpenPerDeveloper = maxOpenPerDeveloper;
    this.items = new Map();       // id -> item
    this.idempotency = new Map(); // `${tenantId}:${actorId}:${key}` -> {hash, itemId}
    this.audit = [];
    this.seq = 0;
    this.queueCounter = 0;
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
    if (!this.writesEnabled) fail("MODULE_DISABLED", "new review writes are disabled", 503);
  }
  #log(actor, action, detail) {
    this.audit.push({
      seq: ++this.seq, at: this.now(), tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, ...detail,
    });
  }

  // পর্যালোচকের অনুমতি: reviewer/senior_reviewer-এর জন্য পোর্টের উত্তরই
  // প্রমাণ। super_admin প্ল্যাটফর্ম-মালিকের ভূমিকা (হোস্ট অধিবেশন থেকে),
  // তবু চার-চোখ ও স্বার্থ-সংঘাতের নিয়ম তাঁর ক্ষেত্রেও একই।
  async #grant(actor, kind = null) {
    if (actor.role === "super_admin") return { granted: true, kinds: [...KINDS] };
    if (!this.reviewerGrantVerifier)
      fail("REVIEWER_GRANT_UNBOUND", "reviewer grant checking is not connected", 503);
    let verdict = null;
    try {
      verdict = await this.reviewerGrantVerifier({
        actorId: actor.actorId, role: actor.role, tenantId: actor.tenantId, kind,
      });
    } catch { verdict = null; }
    if (!verdict || verdict.granted !== true
      || (verdict.actorId !== undefined && verdict.actorId !== actor.actorId))
      fail("REVIEWER_NOT_GRANTED", "no verified reviewer grant for this actor", 403);
    const kinds = Array.isArray(verdict.kinds) ? verdict.kinds.filter((k) => KINDS.includes(k)) : [...KINDS];
    if (kind && !kinds.includes(kind))
      fail("REVIEWER_NOT_GRANTED", `reviewer grant does not cover ${kind}`, 403);
    return { granted: true, kinds };
  }
  async #assigneeGrant(assigneeId, assigneeRole, kind) {
    if (!this.reviewerGrantVerifier)
      fail("REVIEWER_GRANT_UNBOUND", "reviewer grant checking is not connected", 503);
    let verdict = null;
    try {
      verdict = await this.reviewerGrantVerifier({
        actorId: assigneeId, role: assigneeRole, tenantId: null, kind,
      });
    } catch { verdict = null; }
    if (!verdict || verdict.granted !== true
      || (verdict.actorId !== undefined && verdict.actorId !== assigneeId))
      fail("ASSIGNEE_NOT_GRANTED", "assignee has no verified reviewer grant", 403);
    const kinds = Array.isArray(verdict.kinds) ? verdict.kinds : [...KINDS];
    if (!kinds.includes(kind))
      fail("ASSIGNEE_NOT_GRANTED", `assignee grant does not cover ${kind}`, 403);
  }

  #item(id) {
    const item = this.items.get(id);
    if (!item) fail("NOT_FOUND", "review item not found", 404);
    return item;
  }
  // জমাদাতার চোখে: নিজের ভাড়াটে ও নিজের জমা ছাড়া সবই নেই।
  #ownItem(actor, id) {
    const item = this.items.get(id);
    if (!item || item.tenantId !== actor.tenantId || item.submitterId !== actor.actorId)
      fail("NOT_FOUND", "review item not found", 404);
    return item;
  }
  #fourEyes(actor, item) {
    if (item.submitterId === actor.actorId)
      fail("SELF_REVIEW", "the submitter can never review their own submission", 403);
  }
  #notRecused(actor, item) {
    if (item.recused.includes(actor.actorId))
      fail("COI_CONFLICT", "this reviewer declared a conflict on this item", 403);
  }

  // বিজ্ঞপ্তি: পোর্ট অযুক্ত বা ব্যর্থ হলে not_sent লিখে রাখা হয়; সিদ্ধান্ত
  // তাতে বদলায় না, কিন্তু পাঠানোর ভুয়া দাবিও হয় না।
  async #notify(item, event, recipientType, recipientId) {
    const record = { event, recipientType, status: "not_sent", reason: "port_unbound", at: this.now() };
    if (this.notificationPort) {
      try {
        const res = await this.notificationPort({
          event, itemId: item.id, kind: item.kind, state: item.state,
          recipientType, recipientId,
        });
        if (res && res.delivered === true) {
          record.status = "sent"; record.reason = null;
          if (isText(res.id, 1, 120)) record.deliveryRef = res.id;
        } else record.reason = "port_declined";
      } catch { record.reason = "port_failed"; }
    }
    item.notifications.push(record);
    return { status: record.status, reason: record.reason };
  }

  // ---- সারিতে প্রবেশ (জমাদাতা ডেভেলপার) ----
  enqueue(actor, body = {}) {
    this.#role(actor, "developer"); this.#rejectBodyActor(body); this.#writes();
    if (!KINDS.includes(body.kind)) fail("VALIDATION", `kind must be one of: ${KINDS.join(", ")}`);
    if (!isText(body.submissionRef, 3, 80) || !REF_RE.test(body.submissionRef))
      fail("VALIDATION", "submissionRef must be a lowercase slug");
    if (!isText(body.versionRef, 1, 40)) fail("VALIDATION", "versionRef is required");
    if (!isText(body.titleBn, 1, 160) && !isText(body.titleEn, 1, 160))
      fail("VALIDATION", "titleBn or titleEn is required");
    // স্বয়ংক্রিয় যাচাইয়ের ফল জমা-ব্যবস্থা থেকে আসে (হোস্ট যুক্ত করবে);
    // ব্যর্থ বস্তু সারিতে ঢোকে না, প্রতিবেদনের উল্লেখ ছাড়াও ঢোকে না।
    const ac = body.automatedCheck;
    if (!ac || typeof ac !== "object" || !isText(ac.reportRef, 1, 120))
      fail("VALIDATION", "automatedCheck.reportRef is required");
    if (ac.result !== "passed")
      fail("AUTO_CHECK_FAILED", "automated checks did not pass; the item does not enter the queue", 422);
    if (body.securitySensitive !== undefined && typeof body.securitySensitive !== "boolean")
      fail("VALIDATION", "securitySensitive must be a boolean");
    if (body.idempotencyKey !== undefined && !isText(body.idempotencyKey, 1, 120))
      fail("VALIDATION", "idempotencyKey must be 1-120 chars");

    const payloadHash = JSON.stringify({
      kind: body.kind, submissionRef: body.submissionRef, versionRef: body.versionRef,
      titleBn: body.titleBn ?? null, titleEn: body.titleEn ?? null,
      securitySensitive: body.securitySensitive === true,
    });
    if (body.idempotencyKey) {
      const prior = this.idempotency.get(`${actor.tenantId}:${actor.actorId}:${body.idempotencyKey}`);
      if (prior) {
        if (prior.hash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", "same idempotency key with different details", 409);
        return { ...this.#developerView(this.#item(prior.itemId)), alreadyQueued: true };
      }
    }
    for (const other of this.items.values()) {
      if (other.tenantId !== actor.tenantId || other.submitterId !== actor.actorId) continue;
      if (other.submissionRef !== body.submissionRef || !OPEN_STATES.includes(other.state)) continue;
      if (other.versionRef === body.versionRef)
        fail("DUPLICATE_IN_QUEUE", "this version is already in the queue", 409);
      fail("VERSION_IN_QUEUE", "an earlier version of this submission is still in the queue", 409);
    }
    const openMine = [...this.items.values()]
      .filter((i) => i.tenantId === actor.tenantId && i.submitterId === actor.actorId
        && OPEN_STATES.includes(i.state)).length;
    if (openMine >= this.maxOpenPerDeveloper) fail("LIMIT_REACHED", "open review item limit reached", 409);

    const item = {
      id: this.idGen(), tenantId: actor.tenantId, submitterId: actor.actorId,
      kind: body.kind, submissionRef: body.submissionRef, versionRef: body.versionRef,
      titleBn: body.titleBn ?? null, titleEn: body.titleEn ?? null,
      securitySensitive: body.securitySensitive === true,
      automatedCheckRef: ac.reportRef,
      state: "queued", priorityTier: "normal", round: 1, queueSeq: ++this.queueCounter,
      assigneeId: null, assigneeRole: null, firstReviewerId: null,
      coiNoneBy: [], recused: [], coiDeclarations: [],
      decisions: [], comments: [], notifications: [], history: [],
    };
    this.items.set(item.id, item);
    if (body.idempotencyKey)
      this.idempotency.set(`${actor.tenantId}:${actor.actorId}:${body.idempotencyKey}`,
        { hash: payloadHash, itemId: item.id });
    item.history.push({ action: "enqueued", round: 1, at: this.now() });
    this.#log(actor, "review.enqueued", { itemId: item.id, kind: item.kind, round: 1 });
    return { ...this.#developerView(item), alreadyQueued: false };
  }

  // ---- দৃশ্য: পর্যালোচকের দৃশ্যে জমাদাতার পরিচয়/ভাড়াটে থাকে না ----
  #queueView(item) {
    return {
      id: item.id, kind: item.kind, submissionRef: item.submissionRef,
      versionRef: item.versionRef, titleBn: item.titleBn, titleEn: item.titleEn,
      securitySensitive: item.securitySensitive, state: item.state,
      priorityTier: item.priorityTier, round: item.round,
      assigneeId: item.assigneeId, assigneeRole: item.assigneeRole,
      checklist: CHECKLISTS[item.kind].map((c) => ({ ...c })),
      decisions: item.decisions.map((d) => ({
        round: d.round, decision: d.decision, reason: d.reason,
        reviewerRole: d.reviewerRole, provisional: d.provisional,
        checklist: structuredClone(d.checklist),
      })),
      comments: structuredClone(item.comments),
    };
  }
  // জমাদাতার দৃশ্য: পর্যালোচকের পরিচয় নয়, ভূমিকা মাত্র; ভিতরের মন্তব্য নয়।
  #developerView(item) {
    return {
      id: item.id, kind: item.kind, submissionRef: item.submissionRef,
      versionRef: item.versionRef, titleBn: item.titleBn, titleEn: item.titleEn,
      state: item.state, round: item.round,
      decisions: item.decisions.map((d) => ({
        round: d.round, decision: d.decision, reason: d.reason,
        reviewerRole: d.reviewerRole, provisional: d.provisional,
        checklist: structuredClone(d.checklist),
      })),
      feedback: item.comments.filter((c) => c.visibility === "developer")
        .map((c) => ({ text: c.text, authorRole: c.authorRole, round: c.round })),
      notifications: item.notifications
        .filter((n) => n.recipientType === "submitter")
        .map((n) => ({ event: n.event, status: n.status, reason: n.reason })),
    };
  }

  #ordered(items) {
    return [...items].sort((a, b) =>
      TIER_RANK[a.priorityTier] - TIER_RANK[b.priorityTier]
      || b.round - a.round
      || a.queueSeq - b.queueSeq);
  }

  async listQueue(actor, { state, kind, limit = 50, offset = 0 } = {}) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    const grant = await this.#grant(actor);
    if (state !== undefined && !STATES.includes(state)) fail("VALIDATION", "unknown state filter");
    if (kind !== undefined && !KINDS.includes(kind)) fail("VALIDATION", "unknown kind filter");
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const off = Math.max(Number(offset) || 0, 0);
    const visible = this.#ordered([...this.items.values()]
      .filter((i) => grant.kinds.includes(i.kind))
      .filter((i) => !state || i.state === state)
      .filter((i) => !kind || i.kind === kind));
    return {
      items: visible.slice(off, off + lim).map((i) => this.#queueView(i)),
      total: visible.length, limit: lim, offset: off,
      ordering: "priority_tier_then_round_then_arrival",
    };
  }

  async getQueueItem(actor, id) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    return this.#queueView(item);
  }

  // ---- স্বার্থের সংঘাত ঘোষণা ----
  async declareCoi(actor, id, body = {}) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body);
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    this.#fourEyes(actor, item);
    if (!["none", "conflict"].includes(body.declaration))
      fail("VALIDATION", "declaration must be none or conflict");
    if (body.declaration === "conflict" && !isText(body.detail, 3, 500))
      fail("REASON_REQUIRED", "a declared conflict needs a short detail");
    if (!OPEN_STATES.includes(item.state) || item.state === "changes_requested")
      fail("INVALID_STATE", `cannot declare conflict of interest in state ${item.state}`, 409);
    item.coiDeclarations.push({
      reviewerId: actor.actorId, declaration: body.declaration,
      detail: body.detail ?? null, at: this.now(),
    });
    if (body.declaration === "conflict") {
      if (!item.recused.includes(actor.actorId)) item.recused.push(actor.actorId);
      item.coiNoneBy = item.coiNoneBy.filter((x) => x !== actor.actorId);
      // দায়িত্বে থাকলে সঙ্গে সঙ্গে ছেড়ে দেওয়া হয়; বস্তু সারিতে ফেরে।
      if (item.assigneeId === actor.actorId) {
        item.assigneeId = null; item.assigneeRole = null;
        item.state = item.state === "second_opinion" ? "second_opinion" : "queued";
        item.queueSeq = ++this.queueCounter;
      }
      item.history.push({ action: "coi_conflict_declared", at: this.now() });
      this.#log(actor, "review.coi_conflict", { itemId: item.id });
      return { ...this.#queueView(item), recused: true };
    }
    this.#notRecused(actor, item);
    if (!item.coiNoneBy.includes(actor.actorId)) item.coiNoneBy.push(actor.actorId);
    this.#log(actor, "review.coi_none", { itemId: item.id });
    return { ...this.#queueView(item), recused: false };
  }

  // ---- দায়িত্ব নেওয়া / দেওয়া / ছাড়া ----
  async claim(actor, id, body = {}) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body); this.#writes();
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    this.#fourEyes(actor, item);
    this.#notRecused(actor, item);
    if (item.assigneeId === actor.actorId && ["in_review", "second_opinion"].includes(item.state))
      return { ...this.#queueView(item), alreadyClaimed: true };
    if (!["queued", "second_opinion"].includes(item.state) || item.assigneeId)
      fail(item.assigneeId ? "ALREADY_CLAIMED" : "INVALID_STATE",
        item.assigneeId ? "another reviewer holds this item" : `cannot claim from state ${item.state}`, 409);
    if (item.state === "second_opinion" && item.firstReviewerId === actor.actorId)
      fail("SAME_REVIEWER", "the first reviewer cannot take the second opinion", 403);
    // দায়িত্ব নেওয়ার সঙ্গে স্বার্থ-সংঘাতের ঘোষণা বাধ্যতামূলক।
    if (body.coiDeclaration === "conflict") {
      await this.declareCoi(actor, id, { declaration: "conflict", detail: body.coiDetail });
      fail("COI_CONFLICT", "declared conflict; the item stays in the queue", 403);
    }
    if (body.coiDeclaration !== "none" && !item.coiNoneBy.includes(actor.actorId))
      fail("COI_DECLARATION_REQUIRED", "declare conflict of interest before claiming");
    if (!item.coiNoneBy.includes(actor.actorId)) {
      item.coiNoneBy.push(actor.actorId);
      item.coiDeclarations.push({ reviewerId: actor.actorId, declaration: "none", detail: null, at: this.now() });
    }
    item.assigneeId = actor.actorId; item.assigneeRole = actor.role;
    if (item.state === "queued") item.state = "in_review";
    item.history.push({ action: "claimed", round: item.round, at: this.now() });
    this.#log(actor, "review.claimed", { itemId: item.id, round: item.round });
    return { ...this.#queueView(item), alreadyClaimed: false };
  }

  async assign(actor, id, body = {}) {
    this.#role(actor, "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body); this.#writes();
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    if (!isText(body.assigneeId, 1, 80)) fail("VALIDATION", "assigneeId is required");
    const assigneeRole = body.assigneeRole ?? "reviewer";
    if (!["reviewer", "senior_reviewer"].includes(assigneeRole))
      fail("VALIDATION", "assigneeRole must be reviewer or senior_reviewer");
    if (body.assigneeId === item.submitterId)
      fail("SELF_REVIEW", "the submitter can never be assigned their own submission", 403);
    if (item.recused.includes(body.assigneeId))
      fail("COI_CONFLICT", "the assignee declared a conflict on this item", 403);
    if (item.state === "second_opinion" && item.firstReviewerId === body.assigneeId)
      fail("SAME_REVIEWER", "the first reviewer cannot take the second opinion", 403);
    const reassign = Boolean(item.assigneeId) && item.assigneeId !== body.assigneeId;
    if (!["queued", "in_review", "second_opinion"].includes(item.state))
      fail("INVALID_STATE", `cannot assign in state ${item.state}`, 409);
    if (reassign && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED", "reassignment requires a reason");
    await this.#assigneeGrant(body.assigneeId, assigneeRole, item.kind);
    item.assigneeId = body.assigneeId; item.assigneeRole = assigneeRole;
    if (item.state === "queued") item.state = "in_review";
    item.history.push({ action: reassign ? "reassigned" : "assigned", round: item.round, at: this.now() });
    this.#log(actor, reassign ? "review.reassigned" : "review.assigned",
      { itemId: item.id, assigneeId: body.assigneeId, round: item.round });
    const notification = await this.#notify(item, "review.assigned", "assignee", body.assigneeId);
    return { ...this.#queueView(item), notification };
  }

  async release(actor, id, body = {}) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body);
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    if (!item.assigneeId) fail("INVALID_STATE", "this item has no assignee to release", 409);
    const mine = item.assigneeId === actor.actorId;
    if (!mine && actor.role === "reviewer")
      fail("NOT_ASSIGNEE", "only the assignee or a senior reviewer can release this item", 403);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "releasing requires a reason");
    item.assigneeId = null; item.assigneeRole = null;
    if (item.state === "in_review") item.state = "queued";
    item.queueSeq = ++this.queueCounter;
    item.history.push({ action: "released", round: item.round, at: this.now() });
    this.#log(actor, "review.released", { itemId: item.id, round: item.round });
    return this.#queueView(item);
  }

  async setPriority(actor, id, body = {}) {
    this.#role(actor, "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body); this.#writes();
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    // অগ্রাধিকার শুধু জ্যেষ্ঠ পর্যালোচক বদলাতে পারেন, কারণসহ; জমাদাতা
    // নিজের বস্তু এগিয়ে নিতে পারেন না। স্তর মানে ক্রম, সময়ের প্রতিশ্রুতি নয়।
    if (!PRIORITY_TIERS.includes(body.tier)) fail("VALIDATION", `tier must be one of: ${PRIORITY_TIERS.join(", ")}`);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "a priority change requires a reason");
    if (!OPEN_STATES.includes(item.state))
      fail("INVALID_STATE", `cannot set priority in state ${item.state}`, 409);
    item.priorityTier = body.tier;
    item.history.push({ action: "priority_set", tier: body.tier, at: this.now() });
    this.#log(actor, "review.priority_set", { itemId: item.id, tier: body.tier });
    return this.#queueView(item);
  }

  // ---- মন্তব্য: জমাদাতার জন্য প্রতিক্রিয়া, ভিতরের নোট আলাদা ----
  async comment(actor, id, body = {}) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body); this.#writes();
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    this.#fourEyes(actor, item);
    if (!isText(body.text, 1, 2000)) fail("VALIDATION", "comment text is required (max 2000 chars)");
    if (!["developer", "internal"].includes(body.visibility))
      fail("VALIDATION", "visibility must be developer or internal");
    if (item.assigneeId !== actor.actorId && actor.role === "reviewer")
      fail("NOT_ASSIGNEE", "only the assignee or a senior reviewer can comment", 403);
    if (!OPEN_STATES.includes(item.state))
      fail("INVALID_STATE", `cannot comment in state ${item.state}`, 409);
    const entry = {
      text: body.text, visibility: body.visibility,
      authorRole: actor.role, round: item.round, at: this.now(),
    };
    item.comments.push(entry);
    this.#log(actor, "review.commented", { itemId: item.id, visibility: body.visibility });
    return this.#queueView(item);
  }

  // ---- দ্বিতীয় মতামতে পাঠানো (বিতর্কিত সিদ্ধান্ত) ----
  async escalate(actor, id, body = {}) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body); this.#writes();
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    this.#fourEyes(actor, item);
    if (item.state !== "in_review" || item.assigneeId !== actor.actorId)
      fail(item.assigneeId !== actor.actorId ? "NOT_ASSIGNEE" : "INVALID_STATE",
        "only the assignee in review can escalate", 409);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", "escalation requires a reason");
    item.firstReviewerId = actor.actorId;
    item.assigneeId = null; item.assigneeRole = null;
    item.state = "second_opinion"; item.queueSeq = ++this.queueCounter;
    item.history.push({ action: "escalated_second_opinion", round: item.round, at: this.now() });
    this.#log(actor, "review.escalated", { itemId: item.id, round: item.round });
    return this.#queueView(item);
  }

  // ---- সিদ্ধান্ত: কারণ ও যাচাই-তালিকা সব সিদ্ধান্তেই বাধ্যতামূলক ----
  async decide(actor, id, body = {}) {
    this.#role(actor, "reviewer", "senior_reviewer", "super_admin");
    this.#rejectBodyActor(body); this.#writes();
    const item = this.#item(id);
    await this.#grant(actor, item.kind);
    this.#fourEyes(actor, item);
    this.#notRecused(actor, item);
    if (!["in_review", "second_opinion"].includes(item.state))
      fail("INVALID_STATE", `cannot decide in state ${item.state}`, 409);
    if (item.assigneeId !== actor.actorId)
      fail("NOT_ASSIGNEE", "only the assigned reviewer can decide this item", 403);
    if (item.state === "second_opinion" && item.firstReviewerId === actor.actorId)
      fail("SAME_REVIEWER", "the first reviewer cannot give the second opinion", 403);
    if (!item.coiNoneBy.includes(actor.actorId))
      fail("COI_DECLARATION_REQUIRED", "declare conflict of interest before deciding");
    if (!["approved", "rejected", "changes_requested"].includes(body.decision))
      fail("VALIDATION", "decision must be approved, rejected or changes_requested");
    if (!isText(body.reason, 3, 1000))
      fail("REASON_REQUIRED", "every decision requires a reason");
    const required = CHECKLISTS[item.kind].map((c) => c.key);
    const given = body.checklist;
    if (!given || typeof given !== "object" || Array.isArray(given))
      fail("CHECKLIST_INCOMPLETE", "a completed checklist is required", 422);
    for (const key of Object.keys(given))
      if (!required.includes(key)) fail("VALIDATION", `unknown checklist item: ${key}`);
    for (const key of required)
      if (!["pass", "fail"].includes(given[key]))
        fail("CHECKLIST_INCOMPLETE", `checklist item ${key} must be pass or fail`, 422);
    if (body.decision === "approved" && required.some((k) => given[k] === "fail"))
      fail("CHECKLIST_FAILED", "a failed mandatory check blocks approval", 422);

    // নিরাপত্তা-সংবেদনশীল বস্তুর অনুমোদনে দ্বিতীয় জোড়া চোখ বাধ্যতামূলক:
    // প্রথম অনুমোদন সাময়িক, দ্বিতীয় পর্যালোচকই চূড়ান্ত করেন।
    const provisional = body.decision === "approved"
      && item.securitySensitive && item.state === "in_review";
    const record = {
      round: item.round, decision: body.decision, reason: body.reason,
      reviewerId: actor.actorId, reviewerRole: actor.role,
      checklist: Object.fromEntries(required.map((k) => [k, given[k]])),
      provisional, at: this.now(),
    };
    item.decisions.push(record);
    item.assigneeId = null; item.assigneeRole = null;
    if (provisional) {
      item.firstReviewerId = actor.actorId;
      item.state = "second_opinion"; item.queueSeq = ++this.queueCounter;
    } else {
      item.state = body.decision;
      item.firstReviewerId = null;
    }
    item.history.push({
      action: provisional ? "provisional_approval_second_opinion" : `decision_${body.decision}`,
      round: item.round, at: this.now(),
    });
    this.#log(actor, provisional ? "review.second_opinion_requested" : `review.${body.decision}`,
      { itemId: item.id, round: item.round });
    const notification = provisional
      ? { status: "not_sent", reason: "awaiting_second_opinion" }
      : await this.#notify(item, `review.${body.decision}`, "submitter", item.submitterId);
    return { ...this.#queueView(item), notification, provisional };
  }

  // ---- সংশোধন চাওয়ার পর পুনর্জমা ও প্রত্যাহার (জমাদাতা) ----
  resubmit(actor, id, body = {}) {
    this.#role(actor, "developer"); this.#rejectBodyActor(body); this.#writes();
    const item = this.#ownItem(actor, id);
    if (item.state !== "changes_requested")
      fail("INVALID_STATE", `cannot resubmit in state ${item.state}`, 409);
    if (!isText(body.versionRef, 1, 40)) fail("VALIDATION", "the new versionRef is required");
    if (body.versionRef === item.versionRef)
      fail("VALIDATION", "resubmission must carry a new versionRef");
    if (!isText(body.note, 3, 1000))
      fail("REASON_REQUIRED", "resubmission needs a note saying what changed");
    const ac = body.automatedCheck;
    if (!ac || typeof ac !== "object" || !isText(ac.reportRef, 1, 120))
      fail("VALIDATION", "automatedCheck.reportRef is required");
    if (ac.result !== "passed")
      fail("AUTO_CHECK_FAILED", "automated checks did not pass; the item stays out of the queue", 422);
    item.versionRef = body.versionRef;
    item.automatedCheckRef = ac.reportRef;
    item.round += 1;
    item.state = "queued"; item.assigneeId = null; item.assigneeRole = null;
    item.firstReviewerId = null; item.queueSeq = ++this.queueCounter;
    item.comments.push({
      text: body.note, visibility: "developer",
      authorRole: "developer", round: item.round, at: this.now(),
    });
    item.history.push({ action: "resubmitted", round: item.round, at: this.now() });
    this.#log(actor, "review.resubmitted", { itemId: item.id, round: item.round });
    return this.#developerView(item);
  }

  withdraw(actor, id, body = {}) {
    this.#role(actor, "developer"); this.#rejectBodyActor(body);
    const item = this.#ownItem(actor, id);
    if (!OPEN_STATES.includes(item.state))
      fail("INVALID_STATE", `cannot withdraw in state ${item.state}`, 409);
    item.state = "withdrawn"; item.assigneeId = null; item.assigneeRole = null;
    item.history.push({ action: "withdrawn", round: item.round, at: this.now() });
    this.#log(actor, "review.withdrawn", { itemId: item.id, round: item.round });
    return this.#developerView(item);
  }

  feedback(actor, id) {
    this.#role(actor, "developer");
    return this.#developerView(this.#ownItem(actor, id));
  }
  myItems(actor) {
    this.#role(actor, "developer");
    const mine = this.#ordered([...this.items.values()]
      .filter((i) => i.tenantId === actor.tenantId && i.submitterId === actor.actorId));
    return { items: mine.map((i) => this.#developerView(i)), total: mine.length };
  }

  // ---- অডিট ও গণনা: আসল সংখ্যাই, বাড়ানো নয় ----
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { entries: structuredClone(this.audit), total: this.audit.length, auditChain: false };
  }
  myAudit(actor) {
    this.#actor(actor);
    const entries = this.audit.filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries), total: entries.length, auditChain: false };
  }
  async stats(actor) {
    this.#role(actor, "senior_reviewer", "super_admin");
    await this.#grant(actor);
    const byState = Object.fromEntries(STATES.map((s) => [s, 0]));
    const byKind = Object.fromEntries(KINDS.map((k) => [k, 0]));
    const byTier = Object.fromEntries(PRIORITY_TIERS.map((t) => [t, 0]));
    let decisions = 0, notificationsNotSent = 0, notificationsSent = 0, recused = 0;
    for (const item of this.items.values()) {
      byState[item.state]++; byKind[item.kind]++;
      if (OPEN_STATES.includes(item.state)) byTier[item.priorityTier]++;
      decisions += item.decisions.length;
      recused += item.recused.length;
      for (const n of item.notifications)
        if (n.status === "sent") notificationsSent++; else notificationsNotSent++;
    }
    return {
      total: this.items.size, byState, byKind, openByTier: byTier,
      decisions, recusedReviewers: recused,
      notificationsSent, notificationsNotSent,
      auditChain: false, customers: 0, revenueMinor: 0, pilotSites: 0,
    };
  }
}
