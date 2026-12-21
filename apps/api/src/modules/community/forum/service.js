import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Steps 486-490 forum: categories, topics, replies, votes, one accepted
 * answer, duplicate suggestion, derived search, reports/moderation/appeals.
 * This is a knowledge base, not a social feed. Counts, scores, solved and
 * activity order are derived only from real rows created through this
 * service; there is no seed/sample activity and no field accepts views,
 * likes, reputation or activity from a client. Public writing is
 * adults-only (host supplies ageBand; unknown is treated as not adult);
 * minors need a separate supervised surface, which this module is not.
 * In-memory reference store; the migration is the durable model and is
 * not applied to a live database. Ordering uses a sequence number, so no
 * clock claim is made anywhere in this module.
 */
export const CATEGORY_VISIBILITIES = Object.freeze(["public", "members", "private_group"]);
export const TOPIC_STATES = Object.freeze(["open", "closed", "merged", "hidden", "deleted"]);
export const REPORT_REASONS = Object.freeze(["spam", "harassment", "personal_info", "child_safety", "misinformation", "other"]);
const FORBIDDEN = ["authorId", "ownerId", "views", "viewCount", "likes", "likeCount", "score", "voteCount",
  "reputation", "points", "replyCount", "topicCount", "solved", "isSolved", "acceptedReplyId", "pinned",
  "status", "activity", "lastActivity", "followers", "price", "payment", "verified", "hidden", "mergedIntoId", "editHistory", "reportCount"];
const AUDIT_TEXT = {
  category_created: ["শ্রেণি তৈরি হয়েছে।", "Category created."],
  category_archived: ["শ্রেণি সংরক্ষণে গেছে।", "Category archived."],
  topic_created: ["বিষয় তৈরি হয়েছে।", "Topic created."],
  topic_edited: ["বিষয় সম্পাদনা হয়েছে; আগের রূপ ইতিহাসে আছে।", "Topic edited; the previous form is in history."],
  topic_deleted: ["বিষয় লেখক সরিয়েছেন।", "Topic removed by its author."],
  reply_created: ["জবাব যোগ হয়েছে।", "Reply added."],
  reply_edited: ["জবাব সম্পাদনা হয়েছে; আগের রূপ ইতিহাসে আছে।", "Reply edited; the previous form is in history."],
  reply_deleted: ["জবাব লেখক সরিয়েছেন।", "Reply removed by its author."],
  vote_cast: ["ভোট দেওয়া হয়েছে।", "Vote cast."],
  vote_removed: ["ভোট প্রত্যাহার হয়েছে।", "Vote removed."],
  answer_accepted: ["উত্তর গৃহীত হয়েছে।", "Answer accepted."],
  answer_unaccepted: ["গৃহীত উত্তর প্রত্যাহার হয়েছে।", "Accepted answer withdrawn."],
  topic_pinned: ["বিষয় পিন করা হয়েছে।", "Topic pinned."],
  topic_unpinned: ["বিষয়ের পিন সরানো হয়েছে।", "Topic unpinned."],
  topic_closed: ["বিষয় বন্ধ করা হয়েছে।", "Topic closed."],
  topic_reopened: ["বিষয় আবার খোলা হয়েছে।", "Topic reopened."],
  topic_merged: ["বিষয় একীভূত করা হয়েছে; পুরোনো ঠিকানা নতুনটিতে যাবে।", "Topic merged; the old address leads to the new one."],
  content_hidden: ["লেখা মডারেশনে লুকানো হয়েছে।", "Content hidden by moderation."],
  content_restored: ["লুকানো লেখা ফিরিয়ে আনা হয়েছে।", "Hidden content restored."],
  report_filed: ["অভিযোগ জমা হয়েছে; অভিযোগই প্রমাণ নয়।", "Report filed; a report alone is not proof."],
  report_dismissed: ["অভিযোগ পর্যালোচনা করে খারিজ হয়েছে।", "Report reviewed and dismissed."],
  appeal_filed: ["আপিল জমা হয়েছে।", "Appeal filed."],
  appeal_decided: ["আপিলের সিদ্ধান্ত হয়েছে।", "Appeal decided."],
  safety_flag: ["শিশু-নিরাপত্তা পর্যালোচনার চিহ্ন তৈরি হয়েছে।", "Child-safety review flag created."],
};
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hash = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (s) => new Set(normalize(s).split(" ").filter((w) => w.length > 1));

export function createForumService(options = {}) {
  const categories = new Map(); const topics = new Map(); const replies = new Map();
  const votes = new Map(); const reports = new Map(); const appeals = new Map();
  const safetyFlags = []; const audit = []; const idem = new Map();
  const counters = new Map(); const seenContent = new Set();
  let seq = 0; let enabled = options.enabled !== false;
  const limits = { categoriesPerTenant: 200, topicsPerCategory: 10000, repliesPerTopic: 2000,
    topicsPerActor: 200, repliesPerActor: 1000, votesPerActor: 5000, reportsPerActor: 200,
    ...(options.limits ?? {}) };
  const idFactory = options.idFactory ?? (() => randomUUID());
  const key = (t, id) => `${t}\0${id}`;

  function ctx(input = {}) {
    if (!isStr(input.tenantId, 128)) fail("VALIDATION", "tenant required");
    return { tenantId: input.tenantId, actorId: isStr(input.actorId, 128) ? input.actorId : null,
      isModerator: input.isModerator === true, isPlatformModerator: input.isPlatformModerator === true,
      ageBand: ["adult", "minor", "unknown"].includes(input.ageBand) ? input.ageBand : "unknown" };
  }
  function requireAdultWriter(c) {
    if (!c.actorId) fail("AUTH_REQUIRED", "guest", 401);
    if (c.ageBand !== "adult") fail("AGE_RESTRICTED", "adult only", 403);
  }
  function requireModerator(c) {
    if (!c.actorId) fail("AUTH_REQUIRED", "guest", 401);
    if (c.ageBand !== "adult") fail("AGE_RESTRICTED", "adult only", 403);
    if (!c.isModerator && !c.isPlatformModerator) fail("FORBIDDEN", "moderator only", 403);
  }
  function rejectForbidden(input) {
    for (const f of FORBIDDEN) if (f in (input ?? {})) fail("FORBIDDEN_FIELD", f, 422);
  }
  function requireEnabled() { if (!enabled) fail("MODULE_DISABLED", "disabled", 503); }
  function bump(kind, c, cap) {
    const k = `${kind}\0${c.tenantId}\0${c.actorId}`; const n = (counters.get(k) ?? 0) + 1;
    if (n > cap) fail("RATE_LIMITED", kind, 429); counters.set(k, n);
  }
  function log(tenantId, action, actorId, ref = {}, reason = null) {
    const [bn, en] = AUDIT_TEXT[action];
    audit.push({ seq: ++seq, tenantId, action, actorId, topicId: ref.topicId ?? null,
      replyId: ref.replyId ?? null, categoryId: ref.categoryId ?? null, reason, messageBn: bn, messageEn: en });
  }
  function reasonOf(input) {
    const r = clean(input?.reason);
    if (!r || r.length > 1000) fail("REASON_REQUIRED", "reason", 422);
    screenText(r, { personalOnly: true });
    return r;
  }
  // Content screening: personal contact data, child-safety solicitation,
  // money-for-answer and link-flood spam never reach storage as posts.
  function screenText(text, opts = {}) {
    const t = text ?? "";
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t) || /(?:\+?880|0)1[3-9]\d{8}/.test(t.replace(/[\s-]/g, ""))
      || /\b\d[\d\s-]{9,}\d\b/.test(t)) fail("PERSONAL_INFO", "contact data", 422);
    if (opts.personalOnly) return;
    const low = t.toLowerCase();
    const childRef = /(শিশু|কিশোর|কিশোরী|অপ্রাপ্তবয়স্ক|\bminor\b|\bunderage\b|\bchild\b)/.test(low);
    const solicit = /(ছবি পাঠা|দেখা কর|একা এসো|send (a )?(photo|pic)|meet (me )?alone|secret chat|গোপনে কথা)/.test(low);
    if (childRef && solicit) fail("CHILD_SAFETY", "solicitation", 422);
    if (/(টাকা দেব|টাকা দিব|পেমেন্ট করব|অর্থ দেব|\bpay you\b|\bpayment for (the )?answer\b|\bpaid answer\b)/.test(low))
      fail("MONEY_NOT_ALLOWED", "money", 422);
    const links = (t.match(/https?:\/\//gi) ?? []).length;
    if (links > 2 || /(javascript:|data:text\/html)/i.test(t)) fail("SPAM", "links", 422);
  }
  function screenAndRemember(c, text) {
    screenText(text);
    const h = hash(`${c.tenantId}\0${c.actorId}\0${normalize(text)}`);
    if (seenContent.has(h)) fail("SPAM", "identical repeat", 422);
    return h;
  }
  function flagSafety(c, categoryId) {
    safetyFlags.push({ id: idFactory(), tenantId: c.tenantId, actorId: c.actorId, categoryId,
      kind: "child_safety_blocked", seq: ++seq }); // no content copy is kept
    log(c.tenantId, "safety_flag", c.actorId, { categoryId });
  }
  async function canReadCategory(c, cat) {
    if (cat.visibility === "public") return true;
    if (!c.actorId) return false;
    if (cat.visibility === "members") return true;
    if (c.isPlatformModerator) return true; // safety moderation only; audited actions
    if (!options.membershipChecker) return false; // fail closed, never guess membership
    const r = await options.membershipChecker({ tenantId: c.tenantId, groupId: cat.groupId, actorId: c.actorId });
    return r === true || (r?.member === true && (r.tenantId === undefined || r.tenantId === c.tenantId));
  }
  function findCategory(tenantId, id) {
    const cat = categories.get(key(tenantId, id));
    if (!cat) fail("NOT_FOUND", "category", 404);
    return cat;
  }
  function findTopic(tenantId, id) {
    const t = topics.get(key(tenantId, id));
    if (!t) fail("NOT_FOUND", "topic", 404);
    return t;
  }
  function findReply(tenantId, id) {
    const r = replies.get(key(tenantId, id));
    if (!r) fail("NOT_FOUND", "reply", 404);
    return r;
  }
  async function readableTopic(c, topicId) {
    const t = findTopic(c.tenantId, topicId);
    const cat = findCategory(c.tenantId, t.categoryId);
    if (!(await canReadCategory(c, cat))) fail("NOT_FOUND", "topic", 404); // existence not revealed
    return { t, cat };
  }
  function topicReplies(t) {
    return [...replies.values()].filter((r) => r.tenantId === t.tenantId && r.topicId === t.id);
  }
  function scoreOf(replyId, tenantId) {
    let s = 0;
    for (const v of votes.values()) if (v.tenantId === tenantId && v.replyId === replyId) s += v.value;
    return s;
  }
  function replyView(r, c, t) {
    const gone = r.hidden || r.deleted;
    const privileged = c.actorId === r.authorId || c.isModerator || c.isPlatformModerator;
    return { id: r.id, topicId: r.topicId, originalTopicId: r.originalTopicId,
      authorId: gone && !privileged ? null : r.authorId,
      bodyBn: gone && !privileged ? null : r.bodyBn, bodyEn: gone && !privileged ? null : r.bodyEn,
      state: r.deleted ? "deleted" : r.hidden ? "hidden" : "visible",
      hiddenReason: r.hidden && privileged ? r.hiddenReason : null,
      score: scoreOf(r.id, r.tenantId), accepted: t.acceptedReplyId === r.id,
      editedAfterAccept: t.acceptedReplyId === r.id && r.editedAfterAccept,
      editCount: r.history.length, version: r.version, seq: r.seq,
      myVote: c.actorId ? (votes.get(key(r.tenantId, `${r.id}\0${c.actorId}`))?.value ?? 0) : 0 };
  }
  function topicView(t, c, withReplies = false) {
    const rs = topicReplies(t).filter((r) => !r.deleted || c.isModerator || c.isPlatformModerator || c.actorId === r.authorId);
    const gone = t.hidden || t.deleted;
    const privileged = c.actorId === t.authorId || c.isModerator || c.isPlatformModerator;
    const view = { id: t.id, categoryId: t.categoryId, authorId: gone && !privileged ? null : t.authorId,
      titleBn: gone && !privileged ? null : t.titleBn, titleEn: gone && !privileged ? null : t.titleEn,
      bodyBn: gone && !privileged ? null : t.bodyBn, bodyEn: gone && !privileged ? null : t.bodyEn,
      state: t.deleted ? "deleted" : t.hidden ? "hidden" : t.state, pinned: t.pinned,
      solved: Boolean(t.acceptedReplyId), acceptedReplyId: t.acceptedReplyId,
      mergedIntoId: t.mergedIntoId, redirectTo: t.state === "merged" ? t.mergedIntoId : null,
      replyCount: topicReplies(t).filter((r) => !r.deleted && !r.hidden).length,
      editCount: t.history.length, version: t.version, seq: t.seq,
      lastActivitySeq: Math.max(t.seq, ...topicReplies(t).map((r) => r.seq)),
      hiddenReason: t.hidden && privileged ? t.hiddenReason : null };
    if (withReplies) {
      view.replies = rs.map((r) => replyView(r, c, t))
        .sort((a, b) => Number(b.accepted) - Number(a.accepted) || b.score - a.score || a.seq - b.seq);
    }
    return view;
  }
  function categoryView(cat, c) {
    const ts = [...topics.values()].filter((t) => t.tenantId === cat.tenantId && t.categoryId === cat.id
      && !t.deleted && !t.hidden && t.state !== "merged");
    return { id: cat.id, slug: cat.slug, titleBn: cat.titleBn, titleEn: cat.titleEn,
      descriptionBn: cat.descriptionBn, descriptionEn: cat.descriptionEn,
      visibility: cat.visibility, groupId: cat.visibility === "private_group" ? cat.groupId : null,
      archived: cat.archived, topicCount: ts.length,
      replyCount: ts.reduce((n, t) => n + topicReplies(t).filter((r) => !r.deleted && !r.hidden).length, 0),
      solvedCount: ts.filter((t) => t.acceptedReplyId).length,
      lastActivitySeq: ts.length ? Math.max(...ts.map((t) => Math.max(t.seq, ...topicReplies(t).map((r) => r.seq)))) : null };
  }
  async function notifySearch(event) {
    if (!options.searchIndex) return "not_connected"; // internal derived search still works
    await options.searchIndex(event); return "sent_to_port";
  }
  async function notifyReputation(event) {
    if (!options.reputationLedger) return "not_connected"; // no points are invented here
    await options.reputationLedger(event); return "sent_to_port";
  }
  function bilingual(input, bnField, enField, max, required = true) {
    const bn = clean(input[bnField]); const en = clean(input[enField]);
    if (required && !bn && !en) fail("VALIDATION", bnField);
    if ((bn?.length ?? 0) > max || (en?.length ?? 0) > max) fail("VALIDATION", `${bnField} too long`);
    return { bn, en };
  }

  async function createCategory(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input); requireEnabled();
    const title = bilingual(input, "titleBn", "titleEn", 120);
    const desc = bilingual(input, "descriptionBn", "descriptionEn", 1000, false);
    const slug = clean(input.slug)?.toLowerCase();
    if (!slug || !/^[a-z0-9][a-z0-9-]{1,60}$/.test(slug)) fail("VALIDATION", "slug");
    if (!CATEGORY_VISIBILITIES.includes(input.visibility)) fail("VALIDATION", "visibility");
    if (input.visibility === "private_group" && !isStr(input.groupId, 128)) fail("VALIDATION", "groupId");
    const mine = [...categories.values()].filter((x) => x.tenantId === c.tenantId);
    if (mine.length >= limits.categoriesPerTenant) fail("RATE_LIMITED", "category cap", 429);
    if (mine.some((x) => x.slug === slug)) fail("VALIDATION", "slug already used in this tenant", 409);
    screenText(`${title.bn ?? ""} ${title.en ?? ""} ${desc.bn ?? ""} ${desc.en ?? ""}`);
    const cat = { tenantId: c.tenantId, id: idFactory(), slug, titleBn: title.bn, titleEn: title.en,
      descriptionBn: desc.bn, descriptionEn: desc.en, visibility: input.visibility,
      groupId: input.visibility === "private_group" ? input.groupId : null, archived: false, seq: ++seq };
    categories.set(key(c.tenantId, cat.id), cat);
    log(c.tenantId, "category_created", c.actorId, { categoryId: cat.id });
    return categoryView(cat, c);
  }
  async function archiveCategory(input = {}) {
    const c = ctx(input); requireModerator(c);
    const cat = findCategory(c.tenantId, input.categoryId);
    if (cat.visibility === "private_group" && !(await canReadCategory(c, cat))) fail("NOT_FOUND", "category", 404);
    cat.archived = true; log(c.tenantId, "category_archived", c.actorId, { categoryId: cat.id }, reasonOf(input));
    return categoryView(cat, c);
  }
  async function listCategories(input = {}) {
    const c = ctx(input);
    const out = [];
    for (const cat of categories.values()) {
      if (cat.tenantId !== c.tenantId) continue;
      if (await canReadCategory(c, cat)) out.push(categoryView(cat, c));
    }
    return { categories: out.sort((a, b) => a.slug.localeCompare(b.slug)),
      emptyState: out.length ? null : "no_categories" }; // honest empty, no sample category
  }

  async function suggestSimilar(input = {}) {
    const c = ctx(input);
    const cat = findCategory(c.tenantId, input.categoryId);
    if (!(await canReadCategory(c, cat))) fail("NOT_FOUND", "category", 404);
    const want = tokens(`${input.titleBn ?? ""} ${input.titleEn ?? ""}`);
    if (!want.size) fail("VALIDATION", "title");
    const scored = [];
    for (const t of topics.values()) {
      if (t.tenantId !== c.tenantId || t.categoryId !== cat.id || t.deleted || t.hidden || t.state === "merged") continue;
      const have = tokens(`${t.titleBn ?? ""} ${t.titleEn ?? ""}`);
      const overlap = [...want].filter((w) => have.has(w)).length;
      const similarity = overlap / Math.max(want.size, have.size, 1);
      if (similarity >= 0.5) scored.push({ topic: topicView(t, c), similarity: Math.round(similarity * 100) / 100 });
    }
    return { suggestions: scored.sort((a, b) => b.similarity - a.similarity).slice(0, 5) };
  }

  async function createTopic(input = {}) {
    const c = ctx(input); requireAdultWriter(c); rejectForbidden(input); requireEnabled();
    const cat = findCategory(c.tenantId, input.categoryId);
    if (!(await canReadCategory(c, cat))) fail("NOT_FOUND", "category", 404);
    if (cat.archived) fail("INVALID_STATE", "category archived", 409);
    const title = bilingual(input, "titleBn", "titleEn", 200);
    const body = bilingual(input, "bodyBn", "bodyEn", 20000);
    if (input.idempotencyKey !== undefined && !isStr(input.idempotencyKey, 128)) fail("VALIDATION", "idempotencyKey");
    const ik = input.idempotencyKey ? key(c.tenantId, `${c.actorId}\0topic\0${input.idempotencyKey}`) : null;
    if (ik && idem.has(ik)) return topicView(findTopic(c.tenantId, idem.get(ik)), c, true);
    let contentHash;
    try { contentHash = screenAndRemember(c, `${title.bn ?? ""} ${title.en ?? ""} ${body.bn ?? ""} ${body.en ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, cat.id); throw e; }
    const similar = (await suggestSimilar({ ...input, tenantId: c.tenantId, actorId: c.actorId,
      isModerator: c.isModerator, isPlatformModerator: c.isPlatformModerator, ageBand: c.ageBand })).suggestions;
    const exact = similar.some((s) => s.similarity >= 0.9);
    if (exact && input.confirmDuplicate !== true)
      fail("DUPLICATE_SUGGESTED", "similar exists", 409, { suggestions: similar.map((s) => s.topic.id) });
    bump("topic", c, limits.topicsPerActor);
    const inCat = [...topics.values()].filter((t) => t.tenantId === c.tenantId && t.categoryId === cat.id && !t.deleted);
    if (inCat.length >= limits.topicsPerCategory) fail("RATE_LIMITED", "topic cap", 429);
    const t = { tenantId: c.tenantId, id: idFactory(), categoryId: cat.id, authorId: c.actorId,
      titleBn: title.bn, titleEn: title.en, bodyBn: body.bn, bodyEn: body.en, state: "open",
      pinned: false, acceptedReplyId: null, mergedIntoId: null, hidden: false, hiddenReason: null,
      deleted: false, history: [], version: 1, seq: ++seq };
    topics.set(key(c.tenantId, t.id), t); seenContent.add(contentHash);
    if (ik) idem.set(ik, t.id);
    log(c.tenantId, "topic_created", c.actorId, { topicId: t.id, categoryId: cat.id });
    const searchIndexStatus = await notifySearch({ kind: "topic_created", tenantId: c.tenantId, topicId: t.id });
    return { ...topicView(t, c, true), similarSuggestions: similar.map((s) => s.topic.id), searchIndexStatus };
  }

  async function listTopics(input = {}) {
    const c = ctx(input);
    const cat = findCategory(c.tenantId, input.categoryId);
    if (!(await canReadCategory(c, cat))) fail("NOT_FOUND", "category", 404);
    if (input.solved !== undefined && typeof input.solved !== "boolean") fail("VALIDATION", "solved");
    const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), 100);
    const all = [...topics.values()].filter((t) => t.tenantId === c.tenantId && t.categoryId === cat.id
      && !t.deleted && !t.hidden && t.state !== "merged"
      && (input.solved === undefined || Boolean(t.acceptedReplyId) === input.solved))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned)
        || Math.max(b.seq, ...topicReplies(b).map((r) => r.seq)) - Math.max(a.seq, ...topicReplies(a).map((r) => r.seq)));
    return { category: categoryView(cat, c), topics: all.slice(0, limit).map((t) => topicView(t, c)),
      total: all.length, emptyState: all.length ? null : "no_topics" };
  }
  async function getTopic(input = {}) {
    const c = ctx(input); const { t } = await readableTopic(c, input.topicId);
    if ((t.hidden || t.deleted) && c.actorId !== t.authorId && !c.isModerator && !c.isPlatformModerator)
      fail("NOT_FOUND", "topic", 404);
    return topicView(t, c, true);
  }
  async function search(input = {}) {
    const c = ctx(input);
    const q = normalize(input.query ?? "");
    if (!q) fail("VALIDATION", "query");
    const out = [];
    for (const t of topics.values()) {
      if (t.tenantId !== c.tenantId || t.deleted || t.hidden || t.state === "merged") continue;
      const cat = findCategory(c.tenantId, t.categoryId);
      if (!(await canReadCategory(c, cat))) continue;
      const hay = normalize(`${t.titleBn ?? ""} ${t.titleEn ?? ""} ${t.bodyBn ?? ""} ${t.bodyEn ?? ""} `
        + topicReplies(t).filter((r) => !r.deleted && !r.hidden).map((r) => `${r.bodyBn ?? ""} ${r.bodyEn ?? ""}`).join(" "));
      if (q.split(" ").every((w) => hay.includes(w))) out.push(topicView(t, c));
    }
    return { results: out.slice(0, 50), total: out.length, emptyState: out.length ? null : "no_results" };
  }

  async function editTopic(input = {}) {
    const c = ctx(input); requireAdultWriter(c); rejectForbidden(input); requireEnabled();
    const { t } = await readableTopic(c, input.topicId);
    if (t.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (t.state === "merged" || t.deleted || t.hidden) fail("INVALID_STATE", t.state, 409);
    if (input.expectedVersion !== undefined && input.expectedVersion !== t.version) fail("VERSION_CONFLICT", "version", 409);
    const title = bilingual({ titleBn: input.titleBn !== undefined ? input.titleBn : t.titleBn,
      titleEn: input.titleEn !== undefined ? input.titleEn : t.titleEn }, "titleBn", "titleEn", 200);
    const body = bilingual({ bodyBn: input.bodyBn !== undefined ? input.bodyBn : t.bodyBn,
      bodyEn: input.bodyEn !== undefined ? input.bodyEn : t.bodyEn }, "bodyBn", "bodyEn", 20000);
    try { screenText(`${title.bn ?? ""} ${title.en ?? ""} ${body.bn ?? ""} ${body.en ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, t.categoryId); throw e; }
    t.history.push({ seq: ++seq, editorId: c.actorId, titleBn: t.titleBn, titleEn: t.titleEn, bodyBn: t.bodyBn, bodyEn: t.bodyEn });
    Object.assign(t, { titleBn: title.bn, titleEn: title.en, bodyBn: body.bn, bodyEn: body.en });
    t.version += 1; log(c.tenantId, "topic_edited", c.actorId, { topicId: t.id });
    await notifySearch({ kind: "topic_edited", tenantId: c.tenantId, topicId: t.id });
    return topicView(t, c, true);
  }
  async function deleteTopic(input = {}) {
    const c = ctx(input); requireAdultWriter(c);
    const { t } = await readableTopic(c, input.topicId);
    if (t.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (t.deleted) fail("INVALID_STATE", "deleted", 409);
    t.deleted = true; t.pinned = false; t.version += 1;
    log(c.tenantId, "topic_deleted", c.actorId, { topicId: t.id });
    await notifySearch({ kind: "topic_removed", tenantId: c.tenantId, topicId: t.id });
    return { deleted: true, topicId: t.id };
  }

  async function createReply(input = {}) {
    const c = ctx(input); requireAdultWriter(c); rejectForbidden(input); requireEnabled();
    const { t, cat } = await readableTopic(c, input.topicId);
    if (t.state === "merged") fail("INVALID_STATE", "merged", 409, { redirectTo: t.mergedIntoId });
    if (t.state === "closed" || t.hidden || t.deleted) fail("INVALID_STATE", t.state, 409);
    if (cat.archived) fail("INVALID_STATE", "category archived", 409);
    const body = bilingual(input, "bodyBn", "bodyEn", 20000);
    if (input.idempotencyKey !== undefined && !isStr(input.idempotencyKey, 128)) fail("VALIDATION", "idempotencyKey");
    const ik = input.idempotencyKey ? key(c.tenantId, `${c.actorId}\0reply\0${input.idempotencyKey}`) : null;
    if (ik && idem.has(ik)) return replyView(findReply(c.tenantId, idem.get(ik)), c, t);
    let contentHash;
    try { contentHash = screenAndRemember(c, `${body.bn ?? ""} ${body.en ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, cat.id); throw e; }
    bump("reply", c, limits.repliesPerActor);
    if (topicReplies(t).length >= limits.repliesPerTopic) fail("RATE_LIMITED", "reply cap", 429);
    const r = { tenantId: c.tenantId, id: idFactory(), topicId: t.id, originalTopicId: t.id,
      authorId: c.actorId, bodyBn: body.bn, bodyEn: body.en, hidden: false, hiddenReason: null,
      deleted: false, history: [], editedAfterAccept: false, version: 1, seq: ++seq };
    replies.set(key(c.tenantId, r.id), r); seenContent.add(contentHash);
    if (ik) idem.set(ik, r.id);
    log(c.tenantId, "reply_created", c.actorId, { topicId: t.id, replyId: r.id });
    const searchIndexStatus = await notifySearch({ kind: "reply_created", tenantId: c.tenantId, topicId: t.id, replyId: r.id });
    return { ...replyView(r, c, t), searchIndexStatus };
  }
  async function editReply(input = {}) {
    const c = ctx(input); requireAdultWriter(c); rejectForbidden(input); requireEnabled();
    const r = findReply(c.tenantId, input.replyId);
    const { t } = await readableTopic(c, r.topicId);
    if (r.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (r.deleted || r.hidden) fail("INVALID_STATE", "gone", 409);
    if (input.expectedVersion !== undefined && input.expectedVersion !== r.version) fail("VERSION_CONFLICT", "version", 409);
    const body = bilingual({ bodyBn: input.bodyBn !== undefined ? input.bodyBn : r.bodyBn,
      bodyEn: input.bodyEn !== undefined ? input.bodyEn : r.bodyEn }, "bodyBn", "bodyEn", 20000);
    try { screenText(`${body.bn ?? ""} ${body.en ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, t.categoryId); throw e; }
    r.history.push({ seq: ++seq, editorId: c.actorId, bodyBn: r.bodyBn, bodyEn: r.bodyEn });
    r.bodyBn = body.bn; r.bodyEn = body.en; r.version += 1;
    if (t.acceptedReplyId === r.id) r.editedAfterAccept = true; // meaning cannot silently change
    log(c.tenantId, "reply_edited", c.actorId, { topicId: t.id, replyId: r.id });
    return replyView(r, c, t);
  }
  async function deleteReply(input = {}) {
    const c = ctx(input); requireAdultWriter(c);
    const r = findReply(c.tenantId, input.replyId);
    const { t } = await readableTopic(c, r.topicId);
    if (r.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (r.deleted) fail("INVALID_STATE", "deleted", 409);
    r.deleted = true; r.version += 1;
    if (t.acceptedReplyId === r.id) t.acceptedReplyId = null;
    log(c.tenantId, "reply_deleted", c.actorId, { topicId: t.id, replyId: r.id });
    return { deleted: true, replyId: r.id, solved: Boolean(t.acceptedReplyId) };
  }
  async function editHistory(input = {}) {
    const c = ctx(input);
    if (input.replyId) {
      const r = findReply(c.tenantId, input.replyId); await readableTopic(c, r.topicId);
      const privileged = c.actorId === r.authorId || c.isModerator || c.isPlatformModerator;
      return { replyId: r.id, editCount: r.history.length,
        history: privileged ? r.history.map((h) => ({ ...h })) : [] };
    }
    const { t } = await readableTopic(c, input.topicId);
    const privileged = c.actorId === t.authorId || c.isModerator || c.isPlatformModerator;
    return { topicId: t.id, editCount: t.history.length,
      history: privileged ? t.history.map((h) => ({ ...h })) : [] };
  }

  async function voteReply(input = {}) {
    const c = ctx(input); requireAdultWriter(c); rejectForbidden(input); requireEnabled();
    if (![1, -1, 0].includes(input.value)) fail("VALIDATION", "value");
    const r = findReply(c.tenantId, input.replyId);
    const { t } = await readableTopic(c, r.topicId);
    if (r.authorId === c.actorId) fail("SELF_ACTION", "own reply", 422);
    if (r.hidden || r.deleted || t.hidden || t.deleted || t.state !== "open") fail("INVALID_STATE", t.state, 409);
    bump("vote", c, limits.votesPerActor);
    const vk = key(c.tenantId, `${r.id}\0${c.actorId}`);
    const before = votes.get(vk)?.value ?? 0;
    if (input.value === 0) votes.delete(vk);
    else votes.set(vk, { tenantId: c.tenantId, replyId: r.id, voterId: c.actorId, value: input.value, seq: ++seq });
    log(c.tenantId, input.value === 0 ? "vote_removed" : "vote_cast", c.actorId, { topicId: t.id, replyId: r.id });
    // Manipulation signal for a human moderator; votes are never silently
    // erased on a heuristic, and sybil identity itself is the host's proof.
    const voters = [...votes.values()].filter((v) => v.tenantId === c.tenantId && v.replyId === r.id);
    const ringSignal = voters.length >= 5 && voters.every((v) => v.value === 1)
      && new Set(voters.map((v) => v.voterId)).size === voters.length
      && voters.filter((v) => [...votes.values()].filter((x) => x.voterId === v.voterId).length === 1).length >= 5;
    const reputationStatus = before === input.value ? "unchanged"
      : await notifyReputation({ kind: "forum_vote", tenantId: c.tenantId, replyId: r.id,
          recipientId: r.authorId, delta: input.value - before });
    return { replyId: r.id, score: scoreOf(r.id, c.tenantId), myVote: input.value,
      voteCount: voters.length, manipulationSignal: ringSignal ? "single_purpose_voters_review" : null,
      reputationStatus };
  }

  async function acceptReply(input = {}) {
    const c = ctx(input); requireAdultWriter(c); rejectForbidden(input); requireEnabled();
    const r = findReply(c.tenantId, input.replyId);
    const { t } = await readableTopic(c, r.topicId);
    if (r.hidden || r.deleted || t.hidden || t.deleted || t.state === "merged") fail("INVALID_STATE", t.state, 409);
    if (r.authorId === c.actorId) fail("SELF_ACTION", "own answer", 422);
    let byModerator = false;
    if (t.authorId !== c.actorId) {
      // Moderator may mark an answer only when the host proves the asker
      // is inactive; a client claim is never accepted (route sets the flag).
      requireModerator(c);
      let inactive = input.hostAuthorInactive === true;
      if (options.authorActivityChecker) {
        const res = await options.authorActivityChecker({ tenantId: c.tenantId, authorId: t.authorId, topicId: t.id });
        inactive = res === true || res?.inactive === true;
      }
      if (!inactive) fail("FORBIDDEN", "asker decides unless host proves inactivity", 403);
      byModerator = true;
    }
    const previous = t.acceptedReplyId;
    t.acceptedReplyId = r.id; r.editedAfterAccept = false; t.version += 1;
    log(c.tenantId, "answer_accepted", c.actorId, { topicId: t.id, replyId: r.id },
      byModerator ? reasonOf(input) : null);
    const reputationStatus = previous === r.id ? "unchanged"
      : await notifyReputation({ kind: "forum_answer_accepted", tenantId: c.tenantId,
          replyId: r.id, recipientId: r.authorId, topicId: t.id });
    return { topicId: t.id, acceptedReplyId: r.id, solved: true, byModerator, reputationStatus };
  }
  async function unacceptReply(input = {}) {
    const c = ctx(input); requireAdultWriter(c); requireEnabled();
    const r = findReply(c.tenantId, input.replyId);
    const { t } = await readableTopic(c, r.topicId);
    if (t.authorId !== c.actorId && !c.isModerator && !c.isPlatformModerator) fail("FORBIDDEN", "asker or moderator", 403);
    if (t.acceptedReplyId !== r.id) fail("INVALID_STATE", "not accepted", 409);
    t.acceptedReplyId = null; t.version += 1;
    log(c.tenantId, "answer_unaccepted", c.actorId, { topicId: t.id, replyId: r.id },
      t.authorId === c.actorId ? null : reasonOf(input));
    return { topicId: t.id, acceptedReplyId: null, solved: false };
  }

  async function moderateTopic(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input);
    const { t } = await readableTopic(c, input.topicId);
    const reason = reasonOf(input);
    const action = input.action;
    if (action === "pin" || action === "unpin") {
      if (t.state !== "open" || t.hidden || t.deleted) fail("INVALID_STATE", t.state, 409);
      t.pinned = action === "pin";
      log(c.tenantId, action === "pin" ? "topic_pinned" : "topic_unpinned", c.actorId, { topicId: t.id }, reason);
    } else if (action === "close" || action === "reopen") {
      if (t.deleted || t.hidden || t.state === "merged") fail("INVALID_STATE", t.state, 409);
      t.state = action === "close" ? "closed" : "open";
      log(c.tenantId, action === "close" ? "topic_closed" : "topic_reopened", c.actorId, { topicId: t.id }, reason);
    } else if (action === "hide" || action === "restore") {
      if (t.deleted) fail("INVALID_STATE", "deleted", 409);
      t.hidden = action === "hide"; t.hiddenReason = t.hidden ? reason : null;
      if (t.hidden) t.pinned = false;
      log(c.tenantId, action === "hide" ? "content_hidden" : "content_restored", c.actorId, { topicId: t.id }, reason);
      await notifySearch({ kind: t.hidden ? "topic_removed" : "topic_created", tenantId: c.tenantId, topicId: t.id });
    } else if (action === "merge") {
      const target = findTopic(c.tenantId, input.targetTopicId);
      await readableTopic(c, target.id);
      if (target.id === t.id || target.state !== "open" || target.hidden || target.deleted
        || t.state === "merged" || t.hidden || t.deleted || target.categoryId !== t.categoryId)
        fail("INVALID_STATE", "merge target", 409);
      for (const r of topicReplies(t)) { r.topicId = target.id; r.version += 1; }
      if (!target.acceptedReplyId && t.acceptedReplyId) target.acceptedReplyId = t.acceptedReplyId;
      t.acceptedReplyId = null; t.state = "merged"; t.mergedIntoId = target.id; t.pinned = false; t.version += 1;
      log(c.tenantId, "topic_merged", c.actorId, { topicId: t.id }, reason);
      return { merged: true, topicId: t.id, redirectTo: target.id, target: topicView(target, c, true) };
    } else fail("VALIDATION", "action");
    t.version += 1;
    return topicView(t, c, true);
  }
  async function hideReply(input = {}) {
    const c = ctx(input); requireModerator(c);
    const r = findReply(c.tenantId, input.replyId);
    const { t } = await readableTopic(c, r.topicId);
    const reason = reasonOf(input);
    if (input.restore === true) {
      if (!r.hidden) fail("INVALID_STATE", "not hidden", 409);
      r.hidden = false; r.hiddenReason = null;
      log(c.tenantId, "content_restored", c.actorId, { topicId: t.id, replyId: r.id }, reason);
    } else {
      if (r.deleted || r.hidden) fail("INVALID_STATE", "gone", 409);
      r.hidden = true; r.hiddenReason = reason;
      if (t.acceptedReplyId === r.id) t.acceptedReplyId = null;
      log(c.tenantId, "content_hidden", c.actorId, { topicId: t.id, replyId: r.id }, reason);
    }
    r.version += 1;
    return replyView(r, c, t);
  }

  async function reportContent(input = {}) {
    const c = ctx(input); requireAdultWriter(c); rejectForbidden(input);
    // Reporting stays open even when writing is disabled (safety path).
    if (!REPORT_REASONS.includes(input.reason)) fail("VALIDATION", "reason");
    let topicId = null; let replyId = null; let authorId = null; let categoryId = null;
    if (input.replyId) {
      const r = findReply(c.tenantId, input.replyId); const { t } = await readableTopic(c, r.topicId);
      topicId = t.id; replyId = r.id; authorId = r.authorId; categoryId = t.categoryId;
    } else if (input.topicId) {
      const { t } = await readableTopic(c, input.topicId);
      topicId = t.id; authorId = t.authorId; categoryId = t.categoryId;
    } else fail("VALIDATION", "target");
    if (authorId === c.actorId) fail("SELF_ACTION", "own content", 422);
    const detail = clean(input.detail);
    if (detail && detail.length > 2000) fail("VALIDATION", "detail");
    if (detail) screenText(detail, { personalOnly: true });
    const existing = [...reports.values()].find((x) => x.tenantId === c.tenantId && x.reporterId === c.actorId
      && x.topicId === topicId && x.replyId === replyId && x.status === "open");
    if (existing) return { ...existing };
    bump("report", c, limits.reportsPerActor);
    const report = { id: idFactory(), tenantId: c.tenantId, reporterId: c.actorId, topicId, replyId,
      categoryId, reason: input.reason, detail, status: "open", decidedBy: null, decision: null, seq: ++seq };
    reports.set(key(c.tenantId, report.id), report);
    log(c.tenantId, "report_filed", c.actorId, { topicId, replyId });
    return { ...report };
  }
  async function listReports(input = {}) {
    const c = ctx(input); requireModerator(c);
    const out = [];
    for (const r of reports.values()) {
      if (r.tenantId !== c.tenantId || r.status !== "open") continue;
      const cat = findCategory(c.tenantId, r.categoryId);
      if (await canReadCategory(c, cat)) out.push({ ...r });
    }
    return { reports: out.sort((a, b) => a.seq - b.seq), total: out.length,
      emptyState: out.length ? null : "no_open_reports" };
  }
  async function decideReport(input = {}) {
    const c = ctx(input); requireModerator(c);
    const report = reports.get(key(c.tenantId, input.reportId));
    if (!report) fail("NOT_FOUND", "report", 404);
    if (report.status !== "open") fail("INVALID_STATE", report.status, 409);
    const reason = reasonOf(input);
    const { t } = await readableTopic(c, report.topicId);
    const targetAuthor = report.replyId ? findReply(c.tenantId, report.replyId).authorId : t.authorId;
    if (targetAuthor === c.actorId || report.reporterId === c.actorId)
      fail("CONFLICT_OF_INTEREST", "own content or own report", 403);
    if (!["dismiss", "hide", "close_topic"].includes(input.decision)) fail("VALIDATION", "decision");
    if (input.decision === "hide") {
      if (report.replyId) await hideReply({ tenantId: c.tenantId, actorId: c.actorId, isModerator: c.isModerator,
        isPlatformModerator: c.isPlatformModerator, ageBand: c.ageBand, replyId: report.replyId, reason });
      else await moderateTopic({ tenantId: c.tenantId, actorId: c.actorId, isModerator: c.isModerator,
        isPlatformModerator: c.isPlatformModerator, ageBand: c.ageBand, topicId: t.id, action: "hide", reason });
    } else if (input.decision === "close_topic") {
      await moderateTopic({ tenantId: c.tenantId, actorId: c.actorId, isModerator: c.isModerator,
        isPlatformModerator: c.isPlatformModerator, ageBand: c.ageBand, topicId: t.id, action: "close", reason });
    }
    report.status = "decided"; report.decision = input.decision; report.decidedBy = c.actorId;
    if (input.decision === "dismiss")
      log(c.tenantId, "report_dismissed", c.actorId, { topicId: report.topicId, replyId: report.replyId }, reason);
    return { ...report };
  }
  async function appealModeration(input = {}) {
    const c = ctx(input); requireAdultWriter(c);
    const report = reports.get(key(c.tenantId, input.reportId));
    if (!report || report.status !== "decided" || report.decision === "dismiss") fail("NOT_FOUND", "appealable decision", 404);
    const { t } = await readableTopic(c, report.topicId);
    const targetAuthor = report.replyId ? findReply(c.tenantId, report.replyId).authorId : t.authorId;
    if (targetAuthor !== c.actorId) fail("FORBIDDEN", "content author only", 403);
    const grounds = clean(input.grounds);
    if (!grounds || grounds.length > 2000) fail("VALIDATION", "grounds");
    screenText(grounds, { personalOnly: true });
    const existing = [...appeals.values()].find((a) => a.tenantId === c.tenantId && a.reportId === report.id && a.status === "open");
    if (existing) return { ...existing };
    const appeal = { id: idFactory(), tenantId: c.tenantId, reportId: report.id, appellantId: c.actorId,
      grounds, status: "open", decidedBy: null, outcome: null, seq: ++seq };
    appeals.set(key(c.tenantId, appeal.id), appeal);
    log(c.tenantId, "appeal_filed", c.actorId, { topicId: report.topicId, replyId: report.replyId });
    return { ...appeal };
  }
  async function decideAppeal(input = {}) {
    const c = ctx(input); requireModerator(c);
    const appeal = appeals.get(key(c.tenantId, input.appealId));
    if (!appeal) fail("NOT_FOUND", "appeal", 404);
    if (appeal.status !== "open") fail("INVALID_STATE", appeal.status, 409);
    const report = reports.get(key(c.tenantId, appeal.reportId));
    if (report.decidedBy === c.actorId || appeal.appellantId === c.actorId)
      fail("CONFLICT_OF_INTEREST", "different moderator decides", 403);
    const reason = reasonOf(input);
    if (!["uphold", "overturn"].includes(input.outcome)) fail("VALIDATION", "outcome");
    if (input.outcome === "overturn") {
      const host = { tenantId: c.tenantId, actorId: c.actorId, isModerator: c.isModerator,
        isPlatformModerator: c.isPlatformModerator, ageBand: c.ageBand, reason };
      if (report.decision === "hide" && report.replyId) await hideReply({ ...host, replyId: report.replyId, restore: true });
      else if (report.decision === "hide") await moderateTopic({ ...host, topicId: report.topicId, action: "restore" });
      else if (report.decision === "close_topic") await moderateTopic({ ...host, topicId: report.topicId, action: "reopen" });
    }
    appeal.status = "decided"; appeal.outcome = input.outcome; appeal.decidedBy = c.actorId;
    log(c.tenantId, "appeal_decided", c.actorId, { topicId: report.topicId, replyId: report.replyId }, reason);
    return { ...appeal };
  }
  function listSafetyFlags(input = {}) {
    const c = ctx(input);
    if (!c.isPlatformModerator || c.ageBand !== "adult") fail("FORBIDDEN", "platform moderator only", 403);
    const out = safetyFlags.filter((f) => f.tenantId === c.tenantId).map((f) => ({ ...f }));
    return { flags: out, total: out.length, emptyState: out.length ? null : "no_safety_flags" };
  }
  function listAudit(input = {}) {
    const c = ctx(input); requireModerator(c);
    return audit.filter((a) => a.tenantId === c.tenantId)
      .map(({ seq: s, action, actorId, topicId, replyId, categoryId, reason, messageBn, messageEn }) =>
        ({ seq: s, action, actorId, topicId, replyId, categoryId, reason, messageBn, messageEn }));
  }

  return { createCategory, archiveCategory, listCategories, suggestSimilar, createTopic, listTopics,
    getTopic, search, editTopic, deleteTopic, createReply, editReply, deleteReply, editHistory,
    voteReply, acceptReply, unacceptReply, moderateTopic, hideReply, reportContent, listReports,
    decideReport, appealModeration, decideAppeal, listSafetyFlags, listAudit,
    setEnabled(v) { enabled = v !== false; }, isEnabled: () => enabled };
}
