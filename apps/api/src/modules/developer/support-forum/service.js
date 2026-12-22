import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Steps 696-700 developer support forum: fixed developer Q&A categories,
 * tenant-private or asker-private questions, answers, one accepted answer
 * chosen only by the asker, real-data search, reports/moderation/appeals.
 * Not a social feed and not a copy of community/forum: no votes, views,
 * likes or reputation exist here, so no count can be faked or seeded;
 * every count is derived from rows visible to the actor. Guests cannot
 * read; writing and reading require a host-verified adult. Contact data,
 * off-platform contact solicitation, secret keys, child-safety
 * solicitation, money-for-answer and link-flood spam are blocked before
 * storage. Moderator work needs a grant port (unbound = honest 503);
 * super_admin acts only inside their own tenant. In-memory reference
 * store; the migration is the durable model, not applied to a live
 * database. Ordering uses a sequence number only: no date claim anywhere.
 */
export const SUPPORT_CATEGORIES = Object.freeze([
  { key: "api", bn: "API", en: "API" },
  { key: "sdk_cli", bn: "SDK ও CLI", en: "SDK and CLI" },
  { key: "themes", bn: "থিম", en: "Themes" },
  { key: "plugins", bn: "প্লাগইন", en: "Plugins" },
  { key: "mini_apps", bn: "মিনি-অ্যাপ", en: "Mini-apps" },
  { key: "publishing_review", bn: "প্রকাশ ও পর্যালোচনা", en: "Publishing and review" },
  { key: "payments_payouts", bn: "পেমেন্ট ও পেআউট", en: "Payments and payouts" },
  { key: "account_access", bn: "অ্যাকাউন্ট ও প্রবেশ", en: "Account and access" },
  { key: "other", bn: "অন্যান্য", en: "Other" },
]);
export const CATEGORY_KEYS = Object.freeze(SUPPORT_CATEGORIES.map((c) => c.key));
export const VISIBILITIES = Object.freeze(["tenant", "private"]);
export const ROLES = Object.freeze(["developer", "moderator", "super_admin"]);
export const REPORT_REASONS = Object.freeze(
  ["spam", "harassment", "personal_info", "child_safety", "misinformation", "secret_exposed", "other"]);
export const REPORT_DECISIONS = Object.freeze(["dismiss", "hide", "close_question"]);
const AUDIT_TEXT = {
  question_created: ["প্রশ্ন তৈরি হয়েছে।", "Question created."],
  question_edited: ["প্রশ্ন সম্পাদনা হয়েছে; আগের রূপ ইতিহাসে আছে।", "Question edited; the previous form is in history."],
  question_deleted: ["প্রশ্ন লেখক সরিয়েছেন।", "Question removed by its author."],
  answer_created: ["উত্তর যোগ হয়েছে।", "Answer added."],
  answer_edited: ["উত্তর সম্পাদনা হয়েছে; আগের রূপ ইতিহাসে আছে।", "Answer edited; the previous form is in history."],
  answer_deleted: ["উত্তর লেখক সরিয়েছেন।", "Answer removed by its author."],
  answer_accepted: ["উত্তর গৃহীত হয়েছে।", "Answer accepted."],
  answer_unaccepted: ["গৃহীত উত্তর প্রত্যাহার হয়েছে।", "Accepted answer withdrawn."],
  question_pinned: ["প্রশ্ন পিন করা হয়েছে।", "Question pinned."],
  question_unpinned: ["প্রশ্নের পিন সরানো হয়েছে।", "Question unpinned."],
  question_closed: ["প্রশ্ন বন্ধ করা হয়েছে।", "Question closed."],
  question_reopened: ["প্রশ্ন আবার খোলা হয়েছে।", "Question reopened."],
  content_hidden: ["লেখা মডারেশনে লুকানো হয়েছে।", "Content hidden by moderation."],
  content_restored: ["লুকানো লেখা ফিরিয়ে আনা হয়েছে।", "Hidden content restored."],
  report_filed: ["অভিযোগ জমা হয়েছে; অভিযোগই প্রমাণ নয়।", "Report filed; a report alone is not proof."],
  report_decided: ["অভিযোগের সিদ্ধান্ত হয়েছে।", "Report decided."],
  appeal_filed: ["আপিল জমা হয়েছে।", "Appeal filed."],
  appeal_decided: ["আপিলের সিদ্ধান্ত হয়েছে।", "Appeal decided."],
  safety_flag: ["শিশু-নিরাপত্তা পর্যালোচনার চিহ্ন তৈরি হয়েছে।", "Child-safety review flag created."],
};
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hash = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (s) => new Set(normalize(s).split(" ").filter((w) => w.length > 1));

export function createSupportForumService(options = {}) {
  const questions = new Map(); const answers = new Map();
  const reports = new Map(); const appeals = new Map();
  const safetyFlags = []; const audit = [];
  const counters = new Map(); const seenContent = new Set(); const idempotency = new Map();
  let seq = 0; let enabled = options.enabled !== false;
  const limits = { questionsPerActor: 200, answersPerActor: 1000, answersPerQuestion: 2000,
    reportsPerActor: 200, ...(options.limits ?? {}) };
  const idFactory = options.idFactory ?? (() => randomUUID());
  const key = (t, id) => `${t}\0${id}`;

  function ctx(actor = {}) {
    if (!isStr(actor.actorId, 128)) fail("AUTH_REQUIRED", "guest", 401);
    if (!isStr(actor.tenantId, 128) || !ROLES.includes(actor.role))
      fail("FORBIDDEN", "a valid tenant, actor and role are required from the host session", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role,
      ageBand: ["adult", "minor", "unknown"].includes(actor.ageBand) ? actor.ageBand : "unknown" };
  }
  function requireAdult(c) {
    if (c.ageBand !== "adult") fail("AGE_RESTRICTED", "adult only", 403);
  }
  function allowOnly(body, fields) {
    for (const f of Object.keys(body ?? {}))
      if (!fields.includes(f)) fail("FORBIDDEN_FIELD", f, 422);
  }
  function requireEnabled() { if (!enabled) fail("MODULE_DISABLED", "disabled", 503); }
  function bump(kind, c, cap) {
    const k = `${kind}\0${c.tenantId}\0${c.actorId}`; const n = (counters.get(k) ?? 0) + 1;
    if (n > cap) fail("RATE_LIMITED", kind, 429); counters.set(k, n);
  }
  function log(tenantId, action, actorId, ref = {}, reason = null) {
    const [bn, en] = AUDIT_TEXT[action];
    audit.push({ seq: ++seq, tenantId, action, actorId, questionId: ref.questionId ?? null,
      answerId: ref.answerId ?? null, category: ref.category ?? null, reason,
      messageBn: bn, messageEn: en });
  }
  // Moderator grant: role claim alone is never enough. Unbound port fails
  // closed with an honest 503 for moderator work; for ordinary reads a
  // moderator without a grant is simply not privileged (no existence leak).
  async function moderatorGrant(c, { throwUnbound = false } = {}) {
    if (c.role === "super_admin") return true;
    if (c.role !== "moderator") return false;
    if (!options.moderatorGrantChecker) {
      if (throwUnbound) fail("MODERATOR_GRANT_UNBOUND", "moderator grant checking is not connected", 503);
      return false;
    }
    let r = null;
    try {
      r = await options.moderatorGrantChecker(
        { tenantId: c.tenantId, actorId: c.actorId, role: c.role });
    } catch { r = null; } // a failing port never grants
    const granted = r === true || (r?.granted === true
      && (r.tenantId === undefined || r.tenantId === c.tenantId)
      && (r.actorId === undefined || r.actorId === c.actorId));
    if (!granted && throwUnbound) fail("MODERATOR_NOT_GRANTED", "no verified moderator grant", 403);
    return granted;
  }
  async function requireModerator(c) {
    requireAdult(c);
    if (c.role === "developer") fail("FORBIDDEN", "moderator only", 403);
    await moderatorGrant(c, { throwUnbound: true });
  }
  // Content screening before storage: contact data, off-platform contact
  // solicitation, secret keys, child-safety solicitation, money-for-answer
  // and link-flood spam never become posts. Technical discussion of e.g.
  // the Telegram API is allowed; soliciting contact there is not.
  function screenText(text, opts = {}) {
    const t = text ?? "";
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t) || /(?:\+?880|0)1[3-9]\d{8}/.test(t.replace(/[\s-]/g, ""))
      || /\b\d[\d\s-]{9,}\d\b/.test(t)) fail("PERSONAL_INFO", "contact data", 422);
    const low = t.toLowerCase();
    const offPlatform = /(whatsapp|telegram|imo|messenger|হোয়াটসঅ্যাপ|টেলিগ্রাম)/.test(low)
      && /(message me|contact me|dm me|inbox|যোগাযোগ|মেসেজ (কর|দিন|দাও)|নক (কর|দিন)|@[\w.]{3,})/.test(low);
    if (offPlatform || /(contact me (privately|outside|directly)|message me privately|ব্যক্তিগতভাবে যোগাযোগ|বাইরে যোগাযোগ কর|আলাদা করে যোগাযোগ)/.test(low))
      fail("PERSONAL_INFO", "off-platform contact solicitation", 422);
    if (/(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|bearer\s+[A-Za-z0-9._-]{16,}|(api[_ -]?key|secret|password|পাসওয়ার্ড)\s*[:=]\s*\S{6,})/i.test(t))
      fail("SECRET_EXPOSED", "secret key", 422);
    if (opts.contactOnly) return;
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
  function flagSafety(c, category) {
    safetyFlags.push({ id: idFactory(), tenantId: c.tenantId, actorId: c.actorId, category,
      kind: "child_safety_blocked", seq: ++seq }); // no content copy is kept
    log(c.tenantId, "safety_flag", c.actorId, { category });
  }
  function reasonOf(body) {
    const r = clean(body?.reason);
    if (!r || r.length > 1000) fail("REASON_REQUIRED", "reason", 422);
    screenText(r, { contactOnly: true });
    return r;
  }
  function bilingual(body, bnField, enField, max, required = true) {
    const bn = clean(body[bnField]); const en = clean(body[enField]);
    if (required && !bn && !en) fail("VALIDATION", bnField);
    if ((bn?.length ?? 0) > max || (en?.length ?? 0) > max) fail("VALIDATION", `${bnField} too long`);
    return { bn, en };
  }
  function findQuestion(tenantId, id) {
    const q = questions.get(key(tenantId, id));
    if (!q) fail("NOT_FOUND", "question", 404);
    return q;
  }
  function findAnswer(tenantId, id) {
    const a = answers.get(key(tenantId, id));
    if (!a) fail("NOT_FOUND", "answer", 404);
    return a;
  }
  async function canSee(c, q) {
    if (q.visibility === "tenant") return true;
    if (q.authorId === c.actorId) return true;
    return moderatorGrant(c);
  }
  async function visibleQuestion(c, id) {
    const q = findQuestion(c.tenantId, id);
    if (!(await canSee(c, q))) fail("NOT_FOUND", "question", 404); // existence not revealed
    return q;
  }
  const questionAnswers = (q) => [...answers.values()]
    .filter((a) => a.tenantId === q.tenantId && a.questionId === q.id);
  const liveAnswers = (q) => questionAnswers(q).filter((a) => !a.deleted && !a.hidden);
  async function privileged(c, authorId) {
    return c.actorId === authorId || moderatorGrant(c);
  }
  async function answerView(a, c, q) {
    const gone = a.hidden || a.deleted;
    const priv = await privileged(c, a.authorId);
    return { id: a.id, questionId: a.questionId,
      authorId: gone && !priv ? null : a.authorId,
      bodyBn: gone && !priv ? null : a.bodyBn, bodyEn: gone && !priv ? null : a.bodyEn,
      state: a.deleted ? "deleted" : a.hidden ? "hidden" : "visible",
      hiddenReason: a.hidden && priv ? a.hiddenReason : null,
      accepted: q.acceptedAnswerId === a.id,
      editedAfterAccept: q.acceptedAnswerId === a.id && a.editedAfterAccept,
      editCount: a.history.length, version: a.version, seq: a.seq };
  }
  async function questionView(q, c, withAnswers = false) {
    const gone = q.hidden || q.deleted;
    const priv = await privileged(c, q.authorId);
    const view = { id: q.id, slug: q.slug, category: q.category, visibility: q.visibility,
      authorId: gone && !priv ? null : q.authorId,
      titleBn: gone && !priv ? null : q.titleBn, titleEn: gone && !priv ? null : q.titleEn,
      bodyBn: gone && !priv ? null : q.bodyBn, bodyEn: gone && !priv ? null : q.bodyEn,
      state: q.deleted ? "deleted" : q.hidden ? "hidden" : q.state, pinned: q.pinned,
      solved: Boolean(q.acceptedAnswerId), acceptedAnswerId: q.acceptedAnswerId,
      answerCount: liveAnswers(q).length,
      editCount: q.history.length, version: q.version, seq: q.seq,
      lastActivitySeq: Math.max(q.seq, ...questionAnswers(q).map((a) => a.seq)),
      hiddenReason: q.hidden && priv ? q.hiddenReason : null };
    if (withAnswers) {
      const list = questionAnswers(q)
        .filter((a) => !a.deleted || a.authorId === c.actorId || q.authorId === c.actorId);
      view.answers = [];
      for (const a of list) view.answers.push(await answerView(a, c, q));
      view.answers.sort((x, y) => Number(y.accepted) - Number(x.accepted) || x.seq - y.seq);
    }
    return view;
  }
  function slugOf(titleBn, titleEn, tenantId) {
    const base = normalize(titleEn ?? titleBn ?? "question").replaceAll(" ", "-").slice(0, 60)
      || "question";
    let slug = base; let n = 1;
    const taken = new Set([...questions.values()]
      .filter((q) => q.tenantId === tenantId).map((q) => q.slug));
    while (taken.has(slug)) slug = `${base}-${++n}`;
    return slug;
  }
  function idemReplay(c, body, digest) {
    if (body.idempotencyKey === undefined) return null;
    if (!isStr(body.idempotencyKey, 120)) fail("VALIDATION", "idempotencyKey");
    const prior = idempotency.get(`${c.tenantId}\0${c.actorId}\0${body.idempotencyKey}`);
    if (!prior) return null;
    if (prior.digest !== digest) fail("IDEMPOTENCY_CONFLICT", "same key, different details", 409);
    return prior;
  }
  function idemStore(c, body, digest, ref) {
    if (body.idempotencyKey !== undefined)
      idempotency.set(`${c.tenantId}\0${c.actorId}\0${body.idempotencyKey}`, { digest, ...ref });
  }

  async function listCategories(actor) {
    const c = ctx(actor); requireAdult(c);
    const categories = [];
    for (const cat of SUPPORT_CATEGORIES) {
      let questionCount = 0; let answerCount = 0; let solvedCount = 0;
      for (const q of questions.values()) {
        if (q.tenantId !== c.tenantId || q.category !== cat.key
          || q.deleted || q.hidden) continue;
        if (!(await canSee(c, q))) continue; // private rows never inflate others' counts
        questionCount += 1; answerCount += liveAnswers(q).length;
        if (q.acceptedAnswerId) solvedCount += 1;
      }
      categories.push({ key: cat.key, titleBn: cat.bn, titleEn: cat.en,
        questionCount, answerCount, solvedCount });
    }
    return { categories, total: categories.length };
  }

  async function suggestSimilar(actor, body = {}) {
    const c = ctx(actor); requireAdult(c);
    allowOnly(body, ["category", "titleBn", "titleEn"]);
    const title = bilingual(body, "titleBn", "titleEn", 160);
    const wanted = tokens(`${title.bn ?? ""} ${title.en ?? ""}`);
    const suggestions = [];
    for (const q of questions.values()) {
      if (q.tenantId !== c.tenantId || q.deleted || q.hidden) continue;
      if (body.category !== undefined && q.category !== body.category) continue;
      if (!(await canSee(c, q))) continue;
      const have = tokens(`${q.titleBn ?? ""} ${q.titleEn ?? ""}`);
      const overlap = [...wanted].filter((w) => have.has(w)).length;
      const score = wanted.size && have.size
        ? overlap / Math.max(wanted.size, have.size) : 0;
      if (score >= 0.5) suggestions.push({ ...(await questionView(q, c)), similarity: score });
    }
    suggestions.sort((a, b) => b.similarity - a.similarity || b.seq - a.seq);
    return { suggestions: suggestions.slice(0, 10), total: suggestions.length };
  }

  async function createQuestion(actor, body = {}) {
    const c = ctx(actor); requireAdult(c); requireEnabled();
    allowOnly(body, ["category", "visibility", "titleBn", "titleEn", "bodyBn", "bodyEn",
      "confirmDuplicate", "idempotencyKey"]);
    if (!CATEGORY_KEYS.includes(body.category)) fail("VALIDATION", "category");
    const visibility = body.visibility ?? "tenant";
    if (!VISIBILITIES.includes(visibility)) fail("VALIDATION", "visibility");
    const title = bilingual(body, "titleBn", "titleEn", 160);
    const text = bilingual(body, "bodyBn", "bodyEn", 8000);
    const digest = hash(JSON.stringify([body.category, visibility, title, text]));
    const replay = idemReplay(c, body, digest);
    if (replay) return questionView(findQuestion(c.tenantId, replay.questionId), c, true);
    let contentHash;
    try {
      screenText(`${title.bn ?? ""} ${title.en ?? ""}`);
      contentHash = screenAndRemember(c, `${text.bn ?? ""} ${text.en ?? ""}`);
    } catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, body.category); throw e; }
    if (body.confirmDuplicate !== true) {
      const { suggestions } = await suggestSimilar(actor,
        { category: body.category, titleBn: title.bn ?? undefined, titleEn: title.en ?? undefined });
      const near = suggestions.filter((s) => s.similarity >= 0.9);
      if (near.length) fail("DUPLICATE_SUGGESTED", "similar question exists", 409,
        { suggestionIds: near.map((s) => s.id) });
    }
    bump("questions", c, limits.questionsPerActor);
    const q = { id: idFactory(), tenantId: c.tenantId, authorId: c.actorId,
      category: body.category, visibility, slug: slugOf(title.bn, title.en, c.tenantId),
      titleBn: title.bn, titleEn: title.en, bodyBn: text.bn, bodyEn: text.en,
      state: "open", pinned: false, acceptedAnswerId: null,
      hidden: false, hiddenReason: null, deleted: false,
      history: [], version: 1, seq: ++seq };
    questions.set(key(c.tenantId, q.id), q);
    seenContent.add(contentHash);
    idemStore(c, body, digest, { questionId: q.id });
    log(c.tenantId, "question_created", c.actorId, { questionId: q.id, category: q.category });
    return questionView(q, c, true);
  }

  async function listQuestions(actor, query = {}) {
    const c = ctx(actor); requireAdult(c);
    allowOnly(query, ["category", "solved", "limit"]);
    if (query.category !== undefined && !CATEGORY_KEYS.includes(query.category))
      fail("VALIDATION", "category");
    const limit = query.limit === undefined ? 50 : query.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail("VALIDATION", "limit");
    const mine = [];
    for (const q of questions.values()) {
      if (q.tenantId !== c.tenantId || q.deleted || q.hidden) continue;
      if (query.category !== undefined && q.category !== query.category) continue;
      if (query.solved !== undefined && Boolean(q.acceptedAnswerId) !== (query.solved === true)) continue;
      if (!(await canSee(c, q))) continue;
      mine.push(q);
    }
    mine.sort((a, b) => Number(b.pinned) - Number(a.pinned)
      || Math.max(b.seq, ...questionAnswers(b).map((x) => x.seq))
        - Math.max(a.seq, ...questionAnswers(a).map((x) => x.seq)));
    const page = mine.slice(0, limit);
    const items = [];
    for (const q of page) items.push(await questionView(q, c));
    return { questions: items, total: mine.length,
      emptyState: mine.length ? null : "no_questions" };
  }

  async function getQuestion(actor, id) {
    const c = ctx(actor); requireAdult(c);
    const q = await visibleQuestion(c, id);
    if ((q.hidden || q.deleted) && !(await privileged(c, q.authorId)))
      fail("NOT_FOUND", "question", 404);
    return questionView(q, c, true);
  }

  async function search(actor, query = {}) {
    const c = ctx(actor); requireAdult(c);
    allowOnly(query, ["query", "category", "limit"]);
    if (!isStr(query.query, 200)) fail("VALIDATION", "query");
    if (query.category !== undefined && !CATEGORY_KEYS.includes(query.category))
      fail("VALIDATION", "category");
    const limit = query.limit === undefined ? 50 : query.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail("VALIDATION", "limit");
    const wanted = tokens(query.query);
    const results = [];
    for (const q of questions.values()) {
      if (q.tenantId !== c.tenantId || q.deleted || q.hidden) continue;
      if (query.category !== undefined && q.category !== query.category) continue;
      if (!(await canSee(c, q))) continue; // search reads real visible rows only
      const titleTokens = tokens(`${q.titleBn ?? ""} ${q.titleEn ?? ""}`);
      const bodyTokens = tokens(`${q.bodyBn ?? ""} ${q.bodyEn ?? ""} ${
        liveAnswers(q).map((a) => `${a.bodyBn ?? ""} ${a.bodyEn ?? ""}`).join(" ")}`);
      const titleHits = [...wanted].filter((w) => titleTokens.has(w)).length;
      const bodyHits = [...wanted].filter((w) => bodyTokens.has(w)).length;
      if (!titleHits && !bodyHits) continue;
      results.push({ q, rank: titleHits * 3 + bodyHits + (q.acceptedAnswerId ? 1 : 0) });
    }
    results.sort((a, b) => b.rank - a.rank || b.q.seq - a.q.seq);
    const items = [];
    for (const r of results.slice(0, limit)) items.push(await questionView(r.q, c));
    return { results: items, total: results.length,
      emptyState: results.length ? null : "no_results",
      searchIndex: options.searchIndex ? "connected" : "not_connected" };
  }

  async function editQuestion(actor, id, body = {}) {
    const c = ctx(actor); requireAdult(c); requireEnabled();
    allowOnly(body, ["titleBn", "titleEn", "bodyBn", "bodyEn", "expectedVersion"]);
    const q = await visibleQuestion(c, id);
    if (q.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (q.deleted || q.hidden) fail("INVALID_STATE", "gone", 409);
    if (body.expectedVersion !== undefined && body.expectedVersion !== q.version)
      fail("VERSION_CONFLICT", "changed", 409);
    const title = bilingual({ titleBn: body.titleBn ?? q.titleBn, titleEn: body.titleEn ?? q.titleEn },
      "titleBn", "titleEn", 160);
    const text = bilingual({ bodyBn: body.bodyBn ?? q.bodyBn, bodyEn: body.bodyEn ?? q.bodyEn },
      "bodyBn", "bodyEn", 8000);
    try {
      screenText(`${title.bn ?? ""} ${title.en ?? ""}`);
      screenText(`${text.bn ?? ""} ${text.en ?? ""}`);
    } catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, q.category); throw e; }
    q.history.push({ titleBn: q.titleBn, titleEn: q.titleEn, bodyBn: q.bodyBn, bodyEn: q.bodyEn,
      editorId: c.actorId, seq: ++seq });
    q.titleBn = title.bn; q.titleEn = title.en; q.bodyBn = text.bn; q.bodyEn = text.en;
    q.version += 1;
    log(c.tenantId, "question_edited", c.actorId, { questionId: q.id, category: q.category });
    return questionView(q, c, true);
  }

  async function deleteQuestion(actor, id) {
    const c = ctx(actor); requireAdult(c); // removing own content works while disabled
    const q = await visibleQuestion(c, id);
    if (q.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (!q.deleted) {
      q.deleted = true; q.pinned = false; q.version += 1;
      log(c.tenantId, "question_deleted", c.actorId, { questionId: q.id, category: q.category });
    }
    return questionView(q, c, true);
  }

  async function createAnswer(actor, questionId, body = {}) {
    const c = ctx(actor); requireAdult(c); requireEnabled();
    allowOnly(body, ["bodyBn", "bodyEn", "idempotencyKey"]);
    const q = await visibleQuestion(c, questionId);
    if (q.deleted || q.hidden) fail("NOT_FOUND", "question", 404);
    if (q.state === "closed") fail("INVALID_STATE", "closed", 409);
    const text = bilingual(body, "bodyBn", "bodyEn", 8000);
    const digest = hash(JSON.stringify([questionId, text]));
    const replay = idemReplay(c, body, digest);
    if (replay) {
      const prior = findAnswer(c.tenantId, replay.answerId);
      return answerView(prior, c, q);
    }
    let contentHash;
    try { contentHash = screenAndRemember(c, `${text.bn ?? ""} ${text.en ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, q.category); throw e; }
    if (questionAnswers(q).length >= limits.answersPerQuestion)
      fail("RATE_LIMITED", "answer cap", 429);
    bump("answers", c, limits.answersPerActor);
    const a = { id: idFactory(), tenantId: c.tenantId, questionId: q.id, authorId: c.actorId,
      bodyBn: text.bn, bodyEn: text.en, hidden: false, hiddenReason: null, deleted: false,
      editedAfterAccept: false, history: [], version: 1, seq: ++seq };
    answers.set(key(c.tenantId, a.id), a);
    seenContent.add(contentHash);
    idemStore(c, body, digest, { answerId: a.id });
    log(c.tenantId, "answer_created", c.actorId,
      { questionId: q.id, answerId: a.id, category: q.category });
    return answerView(a, c, q);
  }

  async function editAnswer(actor, id, body = {}) {
    const c = ctx(actor); requireAdult(c); requireEnabled();
    allowOnly(body, ["bodyBn", "bodyEn", "expectedVersion"]);
    const a = findAnswer(c.tenantId, id);
    const q = await visibleQuestion(c, a.questionId);
    if (a.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (a.deleted || a.hidden) fail("INVALID_STATE", "gone", 409);
    if (body.expectedVersion !== undefined && body.expectedVersion !== a.version)
      fail("VERSION_CONFLICT", "changed", 409);
    const text = bilingual({ bodyBn: body.bodyBn ?? a.bodyBn, bodyEn: body.bodyEn ?? a.bodyEn },
      "bodyBn", "bodyEn", 8000);
    try { screenText(`${text.bn ?? ""} ${text.en ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, q.category); throw e; }
    a.history.push({ bodyBn: a.bodyBn, bodyEn: a.bodyEn, editorId: c.actorId, seq: ++seq });
    a.bodyBn = text.bn; a.bodyEn = text.en; a.version += 1;
    if (q.acceptedAnswerId === a.id) a.editedAfterAccept = true;
    log(c.tenantId, "answer_edited", c.actorId,
      { questionId: q.id, answerId: a.id, category: q.category });
    return answerView(a, c, q);
  }

  async function deleteAnswer(actor, id) {
    const c = ctx(actor); requireAdult(c);
    const a = findAnswer(c.tenantId, id);
    const q = await visibleQuestion(c, a.questionId);
    if (a.authorId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (!a.deleted) {
      a.deleted = true; a.version += 1;
      if (q.acceptedAnswerId === a.id) q.acceptedAnswerId = null; // solved mark cannot outlive it
      log(c.tenantId, "answer_deleted", c.actorId,
        { questionId: q.id, answerId: a.id, category: q.category });
    }
    return answerView(a, c, q);
  }

  async function acceptAnswer(actor, answerId) {
    const c = ctx(actor); requireAdult(c); requireEnabled();
    const a = findAnswer(c.tenantId, answerId);
    const q = await visibleQuestion(c, a.questionId);
    if (q.authorId !== c.actorId) fail("FORBIDDEN", "asker only", 403);
    if (a.authorId === c.actorId) fail("SELF_ACTION", "own answer", 422);
    if (a.deleted || a.hidden || q.deleted || q.hidden) fail("INVALID_STATE", "gone", 409);
    if (q.acceptedAnswerId !== a.id) {
      q.acceptedAnswerId = a.id; a.editedAfterAccept = false; q.version += 1;
      log(c.tenantId, "answer_accepted", c.actorId,
        { questionId: q.id, answerId: a.id, category: q.category });
    }
    return questionView(q, c, true);
  }

  async function unacceptAnswer(actor, answerId) {
    const c = ctx(actor); requireAdult(c); requireEnabled();
    const a = findAnswer(c.tenantId, answerId);
    const q = await visibleQuestion(c, a.questionId);
    if (q.authorId !== c.actorId) fail("FORBIDDEN", "asker only", 403);
    if (q.acceptedAnswerId === a.id) {
      q.acceptedAnswerId = null; a.editedAfterAccept = false; q.version += 1;
      log(c.tenantId, "answer_unaccepted", c.actorId,
        { questionId: q.id, answerId: a.id, category: q.category });
    }
    return questionView(q, c, true);
  }

  async function moderateQuestion(actor, id, body = {}) {
    const c = ctx(actor);
    allowOnly(body, ["action", "reason"]);
    const q = findQuestion(c.tenantId, id);
    await requireModerator(c);
    const reason = reasonOf(body);
    if (q.authorId === c.actorId && ["hide", "close"].includes(body.action))
      fail("CONFLICT_OF_INTEREST", "own question", 403);
    const actions = {
      pin: () => { if (q.deleted || q.hidden) fail("INVALID_STATE", "gone", 409); q.pinned = true; return "question_pinned"; },
      unpin: () => { q.pinned = false; return "question_unpinned"; },
      close: () => { if (q.deleted) fail("INVALID_STATE", "gone", 409); q.state = "closed"; return "question_closed"; },
      reopen: () => { if (q.deleted) fail("INVALID_STATE", "gone", 409); q.state = "open"; return "question_reopened"; },
      hide: () => { q.hidden = true; q.hiddenReason = reason; q.pinned = false; return "content_hidden"; },
      restore: () => { q.hidden = false; q.hiddenReason = null; return "content_restored"; },
    };
    if (!actions[body.action]) fail("VALIDATION", "action");
    const action = actions[body.action]();
    q.version += 1;
    log(c.tenantId, action, c.actorId, { questionId: q.id, category: q.category }, reason);
    return questionView(q, c, true);
  }

  async function moderateAnswer(actor, id, body = {}) {
    const c = ctx(actor);
    allowOnly(body, ["action", "reason"]);
    const a = findAnswer(c.tenantId, id);
    const q = findQuestion(c.tenantId, a.questionId);
    await requireModerator(c);
    const reason = reasonOf(body);
    if (!["hide", "restore"].includes(body.action)) fail("VALIDATION", "action");
    if (body.action === "hide" && a.authorId === c.actorId)
      fail("CONFLICT_OF_INTEREST", "own answer", 403);
    if (body.action === "hide") {
      a.hidden = true; a.hiddenReason = reason;
      if (q.acceptedAnswerId === a.id) q.acceptedAnswerId = null;
      log(c.tenantId, "content_hidden", c.actorId,
        { questionId: q.id, answerId: a.id, category: q.category }, reason);
    } else {
      a.hidden = false; a.hiddenReason = null;
      log(c.tenantId, "content_restored", c.actorId,
        { questionId: q.id, answerId: a.id, category: q.category }, reason);
    }
    a.version += 1;
    return answerView(a, c, q);
  }

  async function reportContent(actor, body = {}) {
    const c = ctx(actor); requireAdult(c); // reporting works while writing is disabled
    allowOnly(body, ["questionId", "answerId", "reason", "detail"]);
    if (!REPORT_REASONS.includes(body.reason)) fail("VALIDATION", "reason");
    const detail = clean(body.detail);
    if (detail && detail.length > 1000) fail("VALIDATION", "detail");
    if (detail) screenText(detail, { contactOnly: true });
    let q; let a = null;
    if (body.answerId !== undefined && body.answerId !== null) {
      a = findAnswer(c.tenantId, body.answerId);
      q = await visibleQuestion(c, a.questionId);
      if (body.questionId !== undefined && body.questionId !== q.id)
        fail("VALIDATION", "questionId");
    } else if (body.questionId !== undefined) {
      q = await visibleQuestion(c, body.questionId);
    } else fail("VALIDATION", "target");
    const targetAuthor = a ? a.authorId : q.authorId;
    if (targetAuthor === c.actorId) fail("SELF_ACTION", "own content", 422);
    const existing = [...reports.values()].find((r) => r.tenantId === c.tenantId
      && r.reporterId === c.actorId && r.questionId === q.id
      && r.answerId === (a?.id ?? null) && r.status === "open");
    if (existing) return { ...existing }; // duplicate report is one report, not a louder one
    bump("reports", c, limits.reportsPerActor);
    const report = { id: idFactory(), tenantId: c.tenantId, reporterId: c.actorId,
      questionId: q.id, answerId: a?.id ?? null, category: q.category,
      reason: body.reason, detail, status: "open", decision: null,
      decidedBy: null, decisionReason: null, seq: ++seq };
    reports.set(key(c.tenantId, report.id), report);
    log(c.tenantId, "report_filed", c.actorId,
      { questionId: q.id, answerId: a?.id ?? null, category: q.category });
    return { ...report };
  }

  async function listReports(actor) {
    const c = ctx(actor); await requireModerator(c);
    const items = [...reports.values()].filter((r) => r.tenantId === c.tenantId)
      .sort((x, y) => x.seq - y.seq).map((r) => ({ ...r }));
    return { reports: items, total: items.length,
      openTotal: items.filter((r) => r.status === "open").length,
      emptyState: items.length ? null : "no_reports" };
  }

  async function decideReport(actor, reportId, body = {}) {
    const c = ctx(actor);
    allowOnly(body, ["decision", "reason"]);
    const report = reports.get(key(c.tenantId, reportId));
    if (!report) fail("NOT_FOUND", "report", 404);
    await requireModerator(c);
    if (!REPORT_DECISIONS.includes(body.decision)) fail("VALIDATION", "decision");
    const reason = reasonOf(body);
    if (report.status !== "open") fail("INVALID_STATE", "already decided", 409);
    const q = findQuestion(c.tenantId, report.questionId);
    const a = report.answerId ? findAnswer(c.tenantId, report.answerId) : null;
    const targetAuthor = a ? a.authorId : q.authorId;
    if (targetAuthor === c.actorId || report.reporterId === c.actorId)
      fail("CONFLICT_OF_INTEREST", "own content or own report", 403);
    if (body.decision === "hide") {
      if (a) {
        a.hidden = true; a.hiddenReason = reason; a.version += 1;
        if (q.acceptedAnswerId === a.id) q.acceptedAnswerId = null;
      } else { q.hidden = true; q.hiddenReason = reason; q.pinned = false; q.version += 1; }
    } else if (body.decision === "close_question") {
      q.state = "closed"; q.version += 1;
    }
    report.status = "decided"; report.decision = body.decision;
    report.decidedBy = c.actorId; report.decisionReason = reason;
    log(c.tenantId, "report_decided", c.actorId,
      { questionId: q.id, answerId: a?.id ?? null, category: q.category }, reason);
    return { ...report };
  }

  async function appealModeration(actor, reportId, body = {}) {
    const c = ctx(actor); requireAdult(c);
    allowOnly(body, ["grounds"]);
    const report = reports.get(key(c.tenantId, reportId));
    if (!report) fail("NOT_FOUND", "report", 404);
    const grounds = clean(body.grounds);
    if (!grounds || grounds.length > 1000) fail("VALIDATION", "grounds");
    screenText(grounds, { contactOnly: true });
    if (report.status !== "decided" || report.decision === "dismiss")
      fail("INVALID_STATE", "nothing to appeal", 409);
    const q = findQuestion(c.tenantId, report.questionId);
    const a = report.answerId ? findAnswer(c.tenantId, report.answerId) : null;
    const targetAuthor = a ? a.authorId : q.authorId;
    if (targetAuthor !== c.actorId) fail("FORBIDDEN", "content author only", 403);
    const existing = [...appeals.values()].find((x) => x.tenantId === c.tenantId
      && x.reportId === report.id && x.status === "open");
    if (existing) return { ...existing };
    const appeal = { id: idFactory(), tenantId: c.tenantId, reportId: report.id,
      appellantId: c.actorId, grounds, status: "open", outcome: null,
      decidedBy: null, seq: ++seq };
    appeals.set(key(c.tenantId, appeal.id), appeal);
    log(c.tenantId, "appeal_filed", c.actorId,
      { questionId: q.id, answerId: a?.id ?? null, category: q.category });
    return { ...appeal };
  }

  async function decideAppeal(actor, appealId, body = {}) {
    const c = ctx(actor);
    allowOnly(body, ["outcome", "reason"]);
    const appeal = appeals.get(key(c.tenantId, appealId));
    if (!appeal) fail("NOT_FOUND", "appeal", 404);
    await requireModerator(c);
    if (!["uphold", "overturn"].includes(body.outcome)) fail("VALIDATION", "outcome");
    const reason = reasonOf(body);
    if (appeal.status !== "open") fail("INVALID_STATE", "already decided", 409);
    const report = reports.get(key(c.tenantId, appeal.reportId));
    if (report.decidedBy === c.actorId || appeal.appellantId === c.actorId)
      fail("CONFLICT_OF_INTEREST", "a different moderator decides the appeal", 403);
    const q = findQuestion(c.tenantId, report.questionId);
    const a = report.answerId ? findAnswer(c.tenantId, report.answerId) : null;
    if (body.outcome === "overturn") {
      if (report.decision === "hide" && a) { a.hidden = false; a.hiddenReason = null; a.version += 1; }
      else if (report.decision === "hide") { q.hidden = false; q.hiddenReason = null; q.version += 1; }
      else if (report.decision === "close_question") { q.state = "open"; q.version += 1; }
    }
    appeal.status = "decided"; appeal.outcome = body.outcome; appeal.decidedBy = c.actorId;
    log(c.tenantId, "appeal_decided", c.actorId,
      { questionId: q.id, answerId: a?.id ?? null, category: q.category }, reason);
    return { ...appeal };
  }

  async function listSafetyFlags(actor) {
    const c = ctx(actor); await requireModerator(c);
    const flags = safetyFlags.filter((f) => f.tenantId === c.tenantId).map((f) => ({ ...f }));
    return { flags, total: flags.length, emptyState: flags.length ? null : "no_safety_flags" };
  }

  async function auditTrail(actor) {
    const c = ctx(actor); await requireModerator(c);
    return audit.filter((x) => x.tenantId === c.tenantId)
      .map(({ seq: s, action, actorId, questionId, answerId, category, reason, messageBn, messageEn }) =>
        ({ seq: s, action, actorId, questionId, answerId, category, reason, messageBn, messageEn }));
  }

  async function stats(actor) {
    const c = ctx(actor); await requireModerator(c);
    const qs = [...questions.values()].filter((q) => q.tenantId === c.tenantId);
    const live = qs.filter((q) => !q.deleted && !q.hidden);
    return {
      categories: SUPPORT_CATEGORIES.length,
      questions: live.length,
      privateQuestions: live.filter((q) => q.visibility === "private").length,
      answers: [...answers.values()].filter((a) => a.tenantId === c.tenantId
        && !a.deleted && !a.hidden).length,
      solved: live.filter((q) => q.acceptedAnswerId).length,
      openReports: [...reports.values()].filter((r) => r.tenantId === c.tenantId
        && r.status === "open").length,
      safetyFlags: safetyFlags.filter((f) => f.tenantId === c.tenantId).length,
      moderatorGrant: options.moderatorGrantChecker ? "connected" : "not_connected",
      searchIndex: options.searchIndex ? "connected" : "not_connected",
      customers: 0, revenue: 0, pilot: 0,
    };
  }

  async function editHistory(actor, body = {}) {
    const c = ctx(actor); requireAdult(c);
    allowOnly(body, ["questionId", "answerId"]);
    let target; let q;
    if (body.answerId !== undefined) {
      target = findAnswer(c.tenantId, body.answerId);
      q = await visibleQuestion(c, target.questionId);
    } else if (body.questionId !== undefined) {
      q = await visibleQuestion(c, body.questionId); target = q;
    } else fail("VALIDATION", "target");
    if (!(await privileged(c, target.authorId))) fail("FORBIDDEN", "author or moderator only", 403);
    return { history: target.history.map((h) => ({ ...h })), total: target.history.length };
  }

  return { listCategories, suggestSimilar, createQuestion, listQuestions, getQuestion, search,
    editQuestion, deleteQuestion, createAnswer, editAnswer, deleteAnswer,
    acceptAnswer, unacceptAnswer, moderateQuestion, moderateAnswer,
    reportContent, listReports, decideReport, appealModeration, decideAppeal,
    listSafetyFlags, auditTrail, stats, editHistory,
    setEnabled(v) { enabled = v !== false; }, isEnabled: () => enabled };
}
