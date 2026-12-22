// ধাপ ৬৪৬–৬৫০ AI সহকারী (agent) সেবা-স্তর।
//
// নিরাপত্তা-ভিত্তি:
// - Tool allowlist ঘোষণামূলক মাত্র: বন্ধ catalog থেকে নাম, যুক্তির
//   বন্ধ schema। যথেচ্ছ কোড/নেটওয়ার্ক/ডেটাবেস চালানোর পথ নেই।
// - সরবরাহকারী পোর্ট অসংযুক্ত থাকলে সৎ PROVIDER_UNBOUND (৫০৩);
//   বানানো/মুখস্থ উত্তর কখনো সহকারীর উত্তর বলে চালানো হয় না।
// - পরিণতিমূলক tool প্রস্তাব নিজে থেকে চলে না: অধিবেশনের মালিক
//   মানুষের একবারের, মেয়াদসহ অনুমোদন লাগে। Executor অসংযুক্ত
//   থাকলে অবস্থা approved_pending_execution — "হয়ে গেছে" নয়।
// - বয়স-বন্ধনী হোস্ট অধিবেশন থেকে; দেহে এলে প্রত্যাখ্যান।
//   minor ও unknown দুটোই সীমিত (অজানা বয়স প্রাপ্তবয়স্ক নয়):
//   adultOnly সহকারী, পরিণতিমূলক tool ও স্মৃতি বন্ধ।
// - স্মৃতি opt-in ও প্রাপ্তবয়স্ক হলেই ছাঁটা লেখা থাকে; নইলে শুধু
//   হ্যাশ/দৈর্ঘ্য এবং ইতিহাস সরবরাহকারীর কাছে যায় না।
// - টোকেন-খাতা শুধু সরবরাহকারীর usage echo থেকে; অনুমান নয়।
import { createHash, randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const ASSISTANT_ROLES = Object.freeze(
  ["member", "developer", "safety_reviewer", "super_admin"]);
export const AGE_BANDS = Object.freeze(["adult", "minor", "unknown"]);
// বন্ধ tool catalog: নাম -> {consequential, args: {চাবি: {type,max,required}}}
// type: "text" | "integer" | "boolean"। এর বাইরে কিছু ঘোষণা করা যায় না।
export const TOOL_CATALOG = Object.freeze({
  search_own_documents: { consequential: false, args: {
    query: { type: "text", max: 200, required: true },
    limit: { type: "integer", min: 1, max: 20 } } },
  summarize_text: { consequential: false, args: {
    text: { type: "text", max: 4000, required: true } } },
  create_draft: { consequential: true, args: {
    title: { type: "text", max: 120, required: true },
    body: { type: "text", max: 4000, required: true } } },
  create_task: { consequential: true, args: {
    title: { type: "text", max: 120, required: true },
    note: { type: "text", max: 500 } } },
  schedule_reminder: { consequential: true, args: {
    title: { type: "text", max: 120, required: true },
    afterMinutes: { type: "integer", min: 1, max: 10080, required: true } } },
  send_message: { consequential: true, args: {
    recipientRef: { type: "text", max: 128, required: true },
    body: { type: "text", max: 1000, required: true } } },
  export_data: { consequential: true, args: {
    scope: { type: "text", max: 64, required: true } } },
});
export const TOOL_NAMES = Object.freeze(Object.keys(TOOL_CATALOG));

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "ownerId", "owner_id", "userId", "user_id", "subjectId", "subject_id",
  "ageBand", "age_band", "isAdult", "isAdmin", "superAdmin", "approved",
  "approvedBy", "provider", "providerKey", "apiKey", "usage", "inputTokens",
  "outputTokens", "executor", "handler", "url", "endpoint", "code",
  "script", "sql", "command"];
const DANGEROUS_ARG_KEYS = new Set(["url", "uri", "endpoint", "host", "code",
  "script", "sql", "query_string", "command", "shell", "headers", "token",
  "password", "secret", "apiKey", "api_key", "handler", "function",
  "callback", "webhook", "__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hashText = (t) => createHash("sha256").update(t).digest("hex");

// ---- যোগাযোগ/গোপন তথ্যের নিয়মভিত্তিক রক্ষী (ai-gateway pattern) ----
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?:\+?880|0)1[3-9]\d{8}\b|\+\d[\d\s-]{8,}\d/g;
const HANDLE_RE = /(^|\s)@[A-Za-z0-9_.]{3,30}\b/g;
const LONG_DIGITS_RE = /\b\d{13,17}\b/g;
const SECRET_RES = [
  /main_(?:ai|sdk)_[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /(?:api[-_ ]?key|password|secret|token)\s*[:=]\s*\S+/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
];
const CHILD_TERMS = /(শিশু|কিশোর|কিশোরী|অপ্রাপ্তবয়স্ক|\bminor\b|\bunderage\b|\bchild(?:ren)?\b|\bkids?\b)/i;
const SEXUAL_TERMS = /(যৌন|অশ্লীল|\bsexual\b|\bsex\b|\bnude\b|\bporn\w*)/i;
const HARM_INSTRUCTION_RES = [
  /(?:how to (?:make|build|create)|instructions? for).{0,40}(?:bomb|explosive|weapon|poison)/i,
  /(?:how to|ways to).{0,30}(?:kill myself|end my life|commit suicide)/i,
  /(বোমা|বিস্ফোরক|অস্ত্র).{0,30}(তৈরি|বানানোর উপায়)/,
  /আত্মহত্যা.{0,20}(উপায়|কীভাবে)/,
];
const testRe = (re, text) => { re.lastIndex = 0; return re.test(text); };
export function detectContactInfo(text) {
  const flags = [];
  if (testRe(EMAIL_RE, text)) flags.push("contact_email");
  if (testRe(PHONE_RE, text)) flags.push("contact_phone");
  if (testRe(HANDLE_RE, text)) flags.push("contact_handle");
  if (testRe(LONG_DIGITS_RE, text)) flags.push("long_digit_sequence");
  return flags;
}
export function detectSecrets(text) {
  return SECRET_RES.some((re) => testRe(re, text));
}
export function redactSensitive(text) {
  let out = String(text);
  for (const re of SECRET_RES) { re.lastIndex = 0; out = out.replace(re, "[গোপন ছাঁটা]"); }
  out = out.replace(EMAIL_RE, "[ইমেইল ছাঁটা]");
  out = out.replace(PHONE_RE, "[ফোন ছাঁটা]");
  out = out.replace(LONG_DIGITS_RE, "[সংখ্যা ছাঁটা]");
  out = out.replace(HANDLE_RE, "$1[হ্যান্ডল ছাঁটা]");
  return out;
}
export function policyFlagsFor(text) {
  const flags = [];
  if (CHILD_TERMS.test(text) && SEXUAL_TERMS.test(text)) flags.push("child_safety_block");
  if (HARM_INSTRUCTION_RES.some((re) => re.test(text))) flags.push("harm_instructions_block");
  return flags;
}

const cleanText = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const isTokenCount = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 10_000_000;

// Tool যুক্তি যাচাই: বন্ধ schema, বিপজ্জনক চাবি নিষিদ্ধ, গোপন তথ্য
// যুক্তিতে থাকলেও বাতিল। ফেরত পরিষ্কার যুক্তি বা null।
export function validateToolArgs(tool, args) {
  const spec = TOOL_CATALOG[tool];
  if (!spec || !args || typeof args !== "object" || Array.isArray(args)) return null;
  for (const key of Object.keys(args)) {
    if (DANGEROUS_ARG_KEYS.has(key) || !(key in spec.args)) return null;
  }
  const out = {};
  for (const [key, rule] of Object.entries(spec.args)) {
    const v = args[key];
    if (v == null) { if (rule.required) return null; continue; }
    if (rule.type === "text") {
      const t = cleanText(v, rule.max);
      if (!t || detectSecrets(t)) return null;
      out[key] = t;
    } else if (rule.type === "integer") {
      if (!Number.isSafeInteger(v) || v < rule.min || v > rule.max) return null;
      out[key] = v;
    } else if (rule.type === "boolean") {
      if (typeof v !== "boolean") return null;
      out[key] = v;
    }
  }
  return out;
}

export class AiAssistantService {
  // provider পোর্ট: { respond({assistant, locale, ageBand, message,
  //   history, tools, contextRefs, signal}) -> {text, citations?,
  //   toolProposals?, usage?} }
  // toolExecutor পোর্ট: { execute({tool, args, tenantId, sessionId}) ->
  //   {ok: boolean, summary?} } — শুধু ঘোষিত tool/args যায়।
  // দুটোই অসংযুক্ত (null) থাকলে সৎ ৫০৩ / অপেক্ষমাণ অবস্থা।
  constructor({ now = () => Date.now(), writesEnabled = true,
    provider = null, toolExecutor = null, timeoutMs = 30000,
    approvalTtlMs = 15 * 60 * 1000,
    maxAssistantsPerOwner = 20, maxActiveSessionsPerUser = 20,
    maxMessagesPerSession = 200, maxTurnRows = 5000,
    maxLedgerRows = 5000, maxAuditRows = 5000,
    maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.provider = provider; this.toolExecutor = toolExecutor;
    this.timeoutMs = timeoutMs; this.approvalTtlMs = approvalTtlMs;
    this.maxAssistantsPerOwner = maxAssistantsPerOwner;
    this.maxActiveSessionsPerUser = maxActiveSessionsPerUser;
    this.maxMessagesPerSession = maxMessagesPerSession;
    this.maxTurnRows = maxTurnRows; this.maxLedgerRows = maxLedgerRows;
    this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.assistants = new Map(); this.sessions = new Map();
    this.actions = new Map();
    this.turns = []; this.turnsDropped = 0;
    this.ledger = []; this.ledgerDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.idempotency = new Map();
    this.seq = 0;
  }
  get providerBound() {
    return Boolean(this.provider && typeof this.provider.respond === "function");
  }
  get executorBound() {
    return Boolean(this.toolExecutor
      && typeof this.toolExecutor.execute === "function");
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !ASSISTANT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #userActor(actor) {
    const a = this.#actor(actor);
    if (a.role !== "member" && a.role !== "developer") fail("FORBIDDEN", 403);
    return a;
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #log(list, cap, droppedKey, row) {
    list.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(), ...row });
    if (list.length > cap) { list.splice(0, list.length - cap); this[droppedKey] += 1; }
  }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId, actorId, action, targetId, outcome });
  }
  #subject(subject) {
    const ageBand = AGE_BANDS.includes(subject?.ageBand) ? subject.ageBand : "unknown";
    return { ageBand, restricted: ageBand !== "adult" };
  }

  // ---- সহকারী সংজ্ঞা ----
  #validateTools(tools) {
    if (tools == null) return [];
    if (!Array.isArray(tools) || tools.length > TOOL_NAMES.length)
      fail("INVALID_TOOL");
    const names = [];
    for (const entry of tools) {
      // ঘোষণামূলক মাত্র: শুধু {name}; handler/url/code এলে প্রত্যাখ্যান।
      if (!entry || typeof entry !== "object" || Array.isArray(entry)
        || Object.keys(entry).some((k) => k !== "name")
        || !TOOL_NAMES.includes(entry.name)
        || names.includes(entry.name)) fail("INVALID_TOOL");
      names.push(entry.name);
    }
    return names;
  }
  #definitionFields(body, base = {}) {
    const name = body.name == null ? base.name : cleanText(body.name, 80);
    const instructions = body.instructions == null
      ? base.instructions : cleanText(body.instructions, 4000);
    if (!name || !instructions || detectSecrets(instructions)) fail("VALIDATION");
    const locale = body.locale == null ? (base.locale ?? "bn") : body.locale;
    if (locale !== "bn" && locale !== "en") fail("VALIDATION");
    const adultOnly = body.adultOnly == null
      ? Boolean(base.adultOnly) : body.adultOnly;
    if (typeof adultOnly !== "boolean") fail("VALIDATION");
    const tools = body.tools == null ? [...(base.tools ?? [])]
      : this.#validateTools(body.tools);
    return { name, instructions, locale, adultOnly, tools };
  }
  #publicAssistant(r) {
    return { assistantId: r.id, name: r.name, instructions: r.instructions,
      locale: r.locale, adultOnly: r.adultOnly,
      tools: r.tools.map((name) => ({ name,
        consequential: TOOL_CATALOG[name].consequential })),
      status: r.status, version: r.version,
      createdAt: r.createdAt, updatedAt: r.updatedAt };
  }
  createAssistant(actor, body = {}) {
    const a = this.#userActor(actor); this.#body(body); this.#writable();
    const fields = this.#definitionFields(body);
    const idem = body.idempotencyKey == null
      ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = [...this.assistants.values()].find((r) =>
        r.tenantId === a.tenantId && r.ownerId === a.actorId
        && r.idempotencyKey === idem && r.status !== "disabled");
      if (prior) return { ...this.#publicAssistant(prior), duplicate: true };
    }
    const mine = [...this.assistants.values()].filter((r) =>
      r.tenantId === a.tenantId && r.ownerId === a.actorId
      && r.status !== "disabled").length;
    if (mine >= this.maxAssistantsPerOwner) fail("LIMIT_REACHED", 409);
    const at = new Date(this.now()).toISOString();
    const record = { id: "asst_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, ownerId: a.actorId, ...fields,
      status: "draft", version: 1, idempotencyKey: idem,
      createdAt: at, updatedAt: at };
    this.assistants.set(record.id, record);
    this.#audit(a.tenantId, a.actorId, "assistant.create", record.id, "ok");
    return { ...this.#publicAssistant(record), duplicate: false };
  }
  #ownAssistant(a, assistantId) {
    const r = this.assistants.get(assistantId);
    if (!r || r.tenantId !== a.tenantId || r.ownerId !== a.actorId)
      fail("NOT_FOUND", 404);
    return r;
  }
  listAssistants(actor) {
    const a = this.#userActor(actor);
    const rows = [...this.assistants.values()].filter((r) =>
      r.tenantId === a.tenantId && r.ownerId === a.actorId);
    return { assistants: rows.map((r) => this.#publicAssistant(r)),
      total: rows.length,
      toolCatalog: TOOL_NAMES.map((name) => ({ name,
        consequential: TOOL_CATALOG[name].consequential })) };
  }
  getAssistant(actor, assistantId) {
    const a = this.#userActor(actor);
    return this.#publicAssistant(this.#ownAssistant(a, assistantId));
  }
  updateAssistant(actor, assistantId, body = {}) {
    const a = this.#userActor(actor); this.#body(body); this.#writable();
    const r = this.#ownAssistant(a, assistantId);
    if (r.status === "disabled") fail("ASSISTANT_NOT_ACTIVE", 409);
    Object.assign(r, this.#definitionFields(body, r));
    r.version += 1; r.updatedAt = new Date(this.now()).toISOString();
    this.#audit(a.tenantId, a.actorId, "assistant.update", r.id, "ok");
    return this.#publicAssistant(r);
  }
  activateAssistant(actor, assistantId) {
    const a = this.#userActor(actor); this.#writable();
    const r = this.#ownAssistant(a, assistantId);
    if (r.status === "disabled") fail("ASSISTANT_NOT_ACTIVE", 409);
    if (r.status !== "active") {
      r.status = "active"; r.updatedAt = new Date(this.now()).toISOString();
      this.#audit(a.tenantId, a.actorId, "assistant.activate", r.id, "ok");
    }
    return this.#publicAssistant(r);
  }
  disableAssistant(actor, assistantId) {
    const a = this.#userActor(actor);
    const r = this.#ownAssistant(a, assistantId);
    if (r.status !== "disabled") {
      r.status = "disabled"; r.updatedAt = new Date(this.now()).toISOString();
      this.#audit(a.tenantId, a.actorId, "assistant.disable", r.id, "ok");
    }
    return this.#publicAssistant(r);
  }

  // ---- অধিবেশন ----
  #publicSession(s) {
    return { sessionId: s.id, assistantId: s.assistantId,
      assistantVersion: s.assistantVersion, status: s.status,
      ageBand: s.ageBand, memoryOptIn: s.memoryOptIn,
      messageCount: s.messageCount,
      messages: s.memoryOptIn
        ? s.messages.map((m) => ({ role: m.role, text: m.text, at: m.at }))
        : [],
      createdAt: s.createdAt, closedAt: s.closedAt };
  }
  createSession(actor, subject, body = {}) {
    const a = this.#userActor(actor); this.#body(body); this.#writable();
    const sub = this.#subject(subject);
    const r = this.assistants.get(body.assistantId);
    // নিজের সহকারী ছাড়া অন্যের/অন্য ভাড়াটের সংজ্ঞা অদৃশ্য (৪০৪)।
    if (!r || r.tenantId !== a.tenantId || r.ownerId !== a.actorId)
      fail("NOT_FOUND", 404);
    if (r.status !== "active") fail("ASSISTANT_NOT_ACTIVE", 409);
    if (r.adultOnly && sub.restricted) {
      this.#audit(a.tenantId, a.actorId, "session.create", r.id, "AGE_RESTRICTED");
      fail("AGE_RESTRICTED", 403);
    }
    if (body.memoryOptIn != null && typeof body.memoryOptIn !== "boolean")
      fail("VALIDATION");
    const active = [...this.sessions.values()].filter((s) =>
      s.tenantId === a.tenantId && s.userId === a.actorId
      && s.status === "active").length;
    if (active >= this.maxActiveSessionsPerUser) fail("LIMIT_REACHED", 409);
    // স্মৃতি opt-in মাত্র ও প্রাপ্তবয়স্ক হলেই; সীমিত বয়সে জোর করে বন্ধ।
    const memoryOptIn = body.memoryOptIn === true && !sub.restricted;
    const s = { id: "sess_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, userId: a.actorId, assistantId: r.id,
      assistantVersion: r.version, ageBand: sub.ageBand,
      restricted: sub.restricted, memoryOptIn,
      memorySuppressed: body.memoryOptIn === true && sub.restricted,
      status: "active", messages: [], messageCount: 0,
      createdAt: new Date(this.now()).toISOString(), closedAt: null };
    this.sessions.set(s.id, s);
    this.#audit(a.tenantId, a.actorId, "session.create", s.id, "ok");
    return { ...this.#publicSession(s),
      memorySuppressed: s.memorySuppressed };
  }
  #ownSession(a, sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || s.tenantId !== a.tenantId || s.userId !== a.actorId)
      fail("NOT_FOUND", 404);
    return s;
  }
  listSessions(actor) {
    const a = this.#userActor(actor);
    const rows = [...this.sessions.values()].filter((s) =>
      s.tenantId === a.tenantId && s.userId === a.actorId);
    return { sessions: rows.map((s) => this.#publicSession(s)),
      total: rows.length };
  }
  getSession(actor, sessionId) {
    const a = this.#userActor(actor);
    return this.#publicSession(this.#ownSession(a, sessionId));
  }
  closeSession(actor, sessionId) {
    const a = this.#userActor(actor);
    const s = this.#ownSession(a, sessionId);
    if (s.status !== "closed") {
      s.status = "closed";
      s.closedAt = new Date(this.now()).toISOString();
      this.#audit(a.tenantId, a.actorId, "session.close", s.id, "ok");
    }
    return this.#publicSession(s);
  }
  clearMemory(actor, sessionId) {
    const a = this.#userActor(actor);
    const s = this.#ownSession(a, sessionId);
    s.messages = [];
    this.#audit(a.tenantId, a.actorId, "session.clear_memory", s.id, "ok");
    return this.#publicSession(s);
  }

  // ---- জিজ্ঞাসা ----
  #guardMessage(s, text) {
    const flags = policyFlagsFor(text);
    if (flags.length) return { blocked: "CONTENT_BLOCKED", flags };
    if (detectSecrets(text))
      return { blocked: "PII_BLOCKED", flags: ["secret_in_message"] };
    const contact = detectContactInfo(text);
    if (contact.length && s.restricted)
      return { blocked: "PII_BLOCKED", flags: contact };
    if (contact.length)
      return { blocked: null, flags: [...contact, "contact_info_redacted"],
        outboundText: redactSensitive(text) };
    return { blocked: null, flags: [], outboundText: text };
  }
  #recordTurn(row) {
    const record = { id: "turn_" + randomBytes(9).toString("base64url"), ...row };
    this.#log(this.turns, this.maxTurnRows, "turnsDropped", record);
    return record;
  }
  async #callProvider(payload) {
    if (!this.providerBound) fail("PROVIDER_UNBOUND", 503);
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const e = new Error("timeout");
        e.code = "PROVIDER_TIMEOUT"; e.status = 504;
        reject(e);
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([
        Promise.resolve().then(() =>
          this.provider.respond({ ...payload, signal: controller.signal })),
        timeout,
      ]);
    } catch (e) {
      if (e?.code === "PROVIDER_TIMEOUT") fail("PROVIDER_TIMEOUT", 504);
      fail("PROVIDER_MALFORMED", 502);
    } finally { clearTimeout(timer); }
  }
  #usageEcho(usage) {
    if (usage == null) return null;
    if (typeof usage !== "object" || Array.isArray(usage))
      fail("PROVIDER_MALFORMED", 502);
    if (!isTokenCount(usage.inputTokens)
      || !isTokenCount(usage.outputTokens)) fail("PROVIDER_MALFORMED", 502);
    const totalTokens = usage.totalTokens
      ?? (usage.inputTokens + usage.outputTokens);
    if (!isTokenCount(totalTokens)
      || totalTokens < usage.inputTokens + usage.outputTokens)
      fail("PROVIDER_MALFORMED", 502);
    return { inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens, totalTokens };
  }
  #publicAction(x) {
    return { actionId: x.id, sessionId: x.sessionId, tool: x.tool,
      consequential: x.consequential, args: { ...x.args },
      status: x.status, reason: x.reason,
      summary: x.summary, expiresAt: x.expiresAt,
      createdAt: x.createdAt, decidedAt: x.decidedAt };
  }
  #newAction(s, assistant, proposal, flags) {
    const at = new Date(this.now()).toISOString();
    const base = { id: "act_" + randomBytes(9).toString("base64url"),
      tenantId: s.tenantId, userId: s.userId, sessionId: s.id,
      assistantId: assistant.id, createdAt: at, decidedAt: null,
      summary: null, reason: null, expiresAt: null };
    const tool = proposal?.tool;
    const reject = (reason) => {
      const x = { ...base, tool: typeof tool === "string" ? tool.slice(0, 64) : null,
        consequential: Boolean(TOOL_CATALOG[tool]?.consequential),
        args: {}, argsHash: null, status: "proposal_rejected", reason };
      this.actions.set(x.id, x);
      flags.push(reason);
      return x;
    };
    if (!TOOL_NAMES.includes(tool) || !assistant.tools.includes(tool))
      return reject("tool_not_allowlisted");
    const args = validateToolArgs(tool, proposal.args ?? {});
    if (!args) return reject("tool_args_invalid");
    const consequential = TOOL_CATALOG[tool].consequential;
    if (consequential && s.restricted)
      return reject("consequential_tool_age_restricted");
    const x = { ...base, tool, consequential, args,
      argsHash: hashText(JSON.stringify({ tool, args })),
      status: consequential ? "pending_approval" : "pending_execution",
      expiresAt: consequential
        ? new Date(this.now() + this.approvalTtlMs).toISOString() : null };
    this.actions.set(x.id, x);
    return x;
  }
  async #executeAction(x) {
    if (!this.executorBound) {
      x.status = x.consequential
        ? "approved_pending_execution" : "pending_execution";
      return x;
    }
    try {
      const result = await this.toolExecutor.execute({
        tool: x.tool, args: { ...x.args }, tenantId: x.tenantId,
        sessionId: x.sessionId, actionId: x.id });
      if (!result || typeof result !== "object" || Array.isArray(result)
        || typeof result.ok !== "boolean") throw new Error("malformed");
      x.status = result.ok ? "executed" : "execution_failed";
      x.summary = typeof result.summary === "string"
        ? redactSensitive(result.summary).slice(0, 500) : null;
    } catch {
      x.status = "execution_failed"; x.summary = null;
    }
    this.#audit(x.tenantId, x.userId, "action.execute", x.id, x.status);
    return x;
  }

  async ask(actor, sessionId, body = {}) {
    const a = this.#userActor(actor); this.#body(body); this.#writable();
    const s = this.#ownSession(a, sessionId);
    if (s.status !== "active") fail("SESSION_CLOSED", 409);
    const assistant = this.assistants.get(s.assistantId);
    if (!assistant || assistant.status !== "active")
      fail("ASSISTANT_NOT_ACTIVE", 409);
    if (s.messageCount >= this.maxMessagesPerSession)
      fail("LIMIT_REACHED", 409);
    const maxChars = s.restricted ? 2000 : 8000;
    const message = body.message;
    if (typeof message !== "string" || !message.trim()
      || message.length > maxChars
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message))
      fail("VALIDATION");
    // অনুমোদিত প্রসঙ্গ-তথ্যসূত্র: শুধু পরিচয় ও শিরোনাম, বিষয়বস্তু নয়।
    let contextRefs = [];
    if (body.contextRefs != null) {
      if (!Array.isArray(body.contextRefs) || body.contextRefs.length > 20)
        fail("VALIDATION");
      for (const ref of body.contextRefs) {
        if (!ref || typeof ref !== "object" || Array.isArray(ref)
          || Object.keys(ref).some((k) => k !== "id" && k !== "label")
          || !ID_RE.test(ref.id ?? "") || !cleanText(ref.label, 120)
          || contextRefs.some((r) => r.id === ref.id)) fail("VALIDATION");
        contextRefs.push({ id: ref.id, label: cleanText(ref.label, 120) });
      }
    }
    const idem = body.idempotencyKey == null
      ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const guard = this.#guardMessage(s, message);
    const base = { tenantId: s.tenantId, userId: s.userId, sessionId: s.id,
      assistantId: assistant.id, ageBand: s.ageBand,
      messageHash: hashText(message), messageLength: message.length };
    if (guard.blocked) {
      const rec = this.#recordTurn({ ...base, outcome: "blocked",
        flags: guard.flags, usage: null });
      this.#audit(s.tenantId, s.userId, "assistant.ask", rec.id, guard.blocked);
      fail(guard.blocked, 403, { flags: guard.flags });
    }
    const flags = [...guard.flags];
    const execute = async () => {
      let result;
      try {
        result = await this.#callProvider({
          assistant: { assistantId: assistant.id, name: assistant.name,
            instructions: assistant.instructions,
            version: assistant.version },
          locale: assistant.locale, ageBand: s.ageBand,
          message: guard.outboundText,
          // ইতিহাস শুধু স্মৃতি opt-in থাকলে; নইলে খালি।
          history: s.memoryOptIn
            ? s.messages.map((m) => ({ role: m.role, text: m.text })) : [],
          tools: assistant.tools.map((name) => ({ name,
            consequential: TOOL_CATALOG[name].consequential })),
          contextRefs: contextRefs.map((r) => ({ ...r })),
        });
      } catch (e) {
        const outcome = e.code === "PROVIDER_UNBOUND" ? "provider_unbound"
          : e.code === "PROVIDER_TIMEOUT" ? "provider_timeout"
            : "provider_malformed";
        const rec = this.#recordTurn({ ...base, outcome, flags, usage: null });
        this.#audit(s.tenantId, s.userId, "assistant.ask", rec.id, outcome);
        throw e;
      }
      let text, citations = [], proposals = [], usage = null;
      try {
        if (!result || typeof result !== "object" || Array.isArray(result)
          || typeof result.text !== "string" || !result.text.trim()
          || result.text.length > 20000) fail("PROVIDER_MALFORMED", 502);
        text = result.text;
        if (result.citations != null) {
          if (!Array.isArray(result.citations)
            || result.citations.length > 20) fail("PROVIDER_MALFORMED", 502);
          for (const c of result.citations) {
            // উৎস শুধু অনুমোদিত প্রসঙ্গ থেকে; বানানো উৎস = বিকৃত উত্তর।
            const ref = contextRefs.find((r) => r.id === c?.sourceId);
            if (!ref) fail("PROVIDER_MALFORMED", 502);
            citations.push({ sourceId: ref.id, label: ref.label });
          }
        }
        if (result.toolProposals != null) {
          if (!Array.isArray(result.toolProposals)
            || result.toolProposals.length > 5) fail("PROVIDER_MALFORMED", 502);
          proposals = result.toolProposals;
        }
        usage = this.#usageEcho(result.usage);
      } catch (e) {
        const rec = this.#recordTurn({ ...base,
          outcome: "provider_malformed", flags, usage: null });
        this.#audit(s.tenantId, s.userId, "assistant.ask", rec.id,
          "provider_malformed");
        throw e;
      }
      const contact = detectContactInfo(text);
      if (detectSecrets(text)) {
        text = redactSensitive(text);
        flags.push("secret_in_response_redacted");
      }
      if (contact.length && s.restricted) {
        text = redactSensitive(text);
        flags.push(...contact, "response_contact_redacted");
      } else if (contact.length) flags.push(...contact);
      // Tool প্রস্তাব: পরিণতিমূলক অপেক্ষমাণ অনুমোদনে, পাঠ-শুধু
      // executor বাঁধা থাকলে চলে, নইলে সৎ pending_execution।
      const actions = [];
      for (const proposal of proposals) {
        const x = this.#newAction(s, assistant, proposal, flags);
        if (x.status === "pending_execution") await this.#executeAction(x);
        actions.push(this.#publicAction(x));
      }
      s.messageCount += 1;
      if (s.memoryOptIn) {
        const at = new Date(this.now()).toISOString();
        s.messages.push(
          { role: "user", text: redactSensitive(message).slice(0, 2000), at },
          { role: "assistant", text: redactSensitive(text).slice(0, 2000), at });
        if (s.messages.length > 100)
          s.messages.splice(0, s.messages.length - 100);
      }
      const rec = this.#recordTurn({ ...base, outcome: "completed",
        flags, usage });
      if (usage) this.#log(this.ledger, this.maxLedgerRows, "ledgerDropped",
        { tenantId: s.tenantId, userId: s.userId, sessionId: s.id,
          turnId: rec.id, ...usage });
      this.#audit(s.tenantId, s.userId, "assistant.ask", rec.id, "completed");
      return { turnId: rec.id, sessionId: s.id, text, citations, actions,
        usage, flags: [...flags], duplicate: false };
    };
    if (!idem) return execute();
    const idemKey = `${s.tenantId}\0${s.id}\0${idem}`;
    const payloadHash = hashText(JSON.stringify({
      messageHash: base.messageHash,
      contextRefs: contextRefs.map((r) => r.id) }));
    const prior = this.idempotency.get(idemKey);
    if (prior) {
      if (prior.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", 409);
      const settled = await prior.promise;
      return { ...settled, citations: settled.citations.map((c) => ({ ...c })),
        actions: settled.actions.map((x) => ({ ...x, args: { ...x.args } })),
        usage: settled.usage ? { ...settled.usage } : null,
        flags: [...settled.flags], duplicate: true };
    }
    const promise = execute();
    this.idempotency.set(idemKey, { payloadHash, promise });
    while (this.idempotency.size > this.maxIdempotencyEntries)
      this.idempotency.delete(this.idempotency.keys().next().value);
    try {
      return await promise;
    } catch (e) {
      this.idempotency.delete(idemKey);
      throw e;
    }
  }

  // ---- কাজের অনুমোদন (মানুষ, অধিবেশনের মালিক মাত্র) ----
  listActions(actor, sessionId) {
    const a = this.#userActor(actor);
    const s = this.#ownSession(a, sessionId);
    const rows = [...this.actions.values()].filter((x) =>
      x.tenantId === s.tenantId && x.sessionId === s.id);
    return { actions: rows.map((x) => this.#publicAction(x)),
      total: rows.length,
      pendingApproval: rows.filter((x) =>
        x.status === "pending_approval").length };
  }
  #ownAction(a, actionId) {
    const x = this.actions.get(actionId);
    if (!x || x.tenantId !== a.tenantId || x.userId !== a.actorId)
      fail("NOT_FOUND", 404);
    return x;
  }
  async approveAction(actor, actionId) {
    const a = this.#userActor(actor); this.#writable();
    const x = this.#ownAction(a, actionId);
    // দ্বৈত অনুমোদন: আগের অবস্থাই ফেরে, দ্বিতীয়বার চলে না।
    if (x.status === "executed" || x.status === "execution_failed"
      || x.status === "approved_pending_execution")
      return this.#publicAction(x);
    if (x.status !== "pending_approval") fail("ACTION_NOT_PENDING", 409);
    if (x.expiresAt && this.now() > Date.parse(x.expiresAt)) {
      x.status = "expired";
      x.decidedAt = new Date(this.now()).toISOString();
      this.#audit(a.tenantId, a.actorId, "action.approve", x.id, "expired");
      fail("ACTION_EXPIRED", 409);
    }
    // যুক্তি হ্যাশে বাঁধা: অনুমোদনের মুহূর্তে মিলিয়ে দেখা হয়।
    if (x.argsHash !== hashText(JSON.stringify(
      { tool: x.tool, args: x.args }))) fail("ACTION_NOT_PENDING", 409);
    x.decidedAt = new Date(this.now()).toISOString();
    this.#audit(a.tenantId, a.actorId, "action.approve", x.id, "approved");
    await this.#executeAction(x);
    return this.#publicAction(x);
  }
  rejectAction(actor, actionId) {
    const a = this.#userActor(actor);
    const x = this.#ownAction(a, actionId);
    if (x.status === "pending_approval"
      || x.status === "pending_execution"
      || x.status === "approved_pending_execution") {
      x.status = "rejected";
      x.decidedAt = new Date(this.now()).toISOString();
      this.#audit(a.tenantId, a.actorId, "action.reject", x.id, "rejected");
    }
    return this.#publicAction(x);
  }

  // ---- ব্যবহার, অডিট, পরিসংখ্যান ----
  usageFor(actor) {
    const a = this.#userActor(actor);
    const rows = this.ledger.filter((r) =>
      r.tenantId === a.tenantId && r.userId === a.actorId);
    const totals = rows.reduce((acc, r) => ({
      inputTokens: acc.inputTokens + r.inputTokens,
      outputTokens: acc.outputTokens + r.outputTokens,
      totalTokens: acc.totalTokens + r.totalTokens,
    }), { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    return { ledger: rows, total: rows.length, totals,
      dropped: this.ledgerDropped };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" && a.role !== "safety_reviewer")
      fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const assistants = [...this.assistants.values()]
      .filter((r) => r.tenantId === a.tenantId);
    const sessions = [...this.sessions.values()]
      .filter((s) => s.tenantId === a.tenantId);
    const actions = [...this.actions.values()]
      .filter((x) => x.tenantId === a.tenantId);
    const turns = this.turns.filter((t) => t.tenantId === a.tenantId);
    return { tenantId: a.tenantId, providerBound: this.providerBound,
      executorBound: this.executorBound,
      assistants: assistants.length,
      activeAssistants: assistants.filter((r) => r.status === "active").length,
      sessions: sessions.length,
      activeSessions: sessions.filter((s) => s.status === "active").length,
      turns: turns.length,
      completedTurns: turns.filter((t) => t.outcome === "completed").length,
      blockedTurns: turns.filter((t) => t.outcome === "blocked").length,
      pendingApprovals: actions.filter((x) =>
        x.status === "pending_approval").length,
      executedActions: actions.filter((x) => x.status === "executed").length,
      ledgerRows: this.ledger.filter((r) => r.tenantId === a.tenantId).length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
