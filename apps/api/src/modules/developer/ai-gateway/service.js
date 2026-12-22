// ধাপ ৬২৬–৬৩০ AI গেটওয়ে সেবা-স্তর। সব AI ডাক এক দরজা দিয়ে:
// প্রমাণীকরণ → নীতি-যাচাই → সরবরাহকারী পোর্ট → উত্তর-যাচাই → খাতা।
//
// নিরাপত্তা-ভিত্তি:
// - সরবরাহকারী পোর্ট অসংযুক্ত থাকলে সৎ PROVIDER_UNBOUND (৫০৩);
//   বানানো/মুখস্থ উত্তর কখনো AI উত্তর বলে চালানো হয় না।
// - টোকেন-খাতা শুধু সরবরাহকারীর usage echo থেকে; অনুমান নয়।
//   echo না থাকলে usage: null ও খাতায় ভুক্তি নেই।
// - API চাবি কাঁচা আকারে শুধু তৈরির উত্তরে একবার; সংরক্ষণে শুধু
//   SHA-256 হ্যাশ। স্কোপ বন্ধ তালিকা থেকে হুবহু মিল।
// - বয়স-বন্ধনী হোস্ট অধিবেশন থেকে; দেহে এলে প্রত্যাখ্যান।
//   minor ও unknown দুটোই সীমিত (অজানা বয়স প্রাপ্তবয়স্ক নয়)।
// - প্রম্পট/উত্তরের লেখা ডিফল্টে সংরক্ষিত নয়; opt-in + প্রাপ্তবয়স্ক
//   হলেই ছাঁটা লেখা থাকে। সীমিত বয়সে লগ কখনো নয়।
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

export const AI_SCOPES = Object.freeze(["ai.complete", "ai.embed", "ai.usage.read"]);
export const AI_ROLES = Object.freeze(["developer", "safety_reviewer", "super_admin"]);
export const AI_TASKS = Object.freeze([
  "general", "education", "coding", "translation", "summarization",
  "business", "creative", "dating", "gambling", "alcohol",
]);
// সীমিত বয়সে (minor/unknown) এই ধরনের কাজ বন্ধ।
export const ADULT_ONLY_TASKS = Object.freeze(["dating", "gambling", "alcohol"]);
export const AGE_BANDS = Object.freeze(["adult", "minor", "unknown"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "developerId", "subjectId", "subject_id", "ageBand", "age_band", "isAdult",
  "keyHash", "key_hash", "scopesGranted", "isAdmin", "superAdmin",
  "provider", "providerKey", "apiKey", "usage", "inputTokens", "outputTokens"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const hashKey = (raw) => createHash("sha256").update(raw).digest("hex");
const hashText = (t) => createHash("sha256").update(t).digest("hex");

// ---- যোগাযোগ/গোপন তথ্যের নিয়মভিত্তিক রক্ষী (শ্রেণিবিন্যাসকারী নয়) ----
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

export function detectContactInfo(text) {
  const flags = [];
  if (EMAIL_RE.test(text)) flags.push("contact_email");
  EMAIL_RE.lastIndex = 0;
  if (PHONE_RE.test(text)) flags.push("contact_phone");
  PHONE_RE.lastIndex = 0;
  if (HANDLE_RE.test(text)) flags.push("contact_handle");
  HANDLE_RE.lastIndex = 0;
  if (LONG_DIGITS_RE.test(text)) flags.push("long_digit_sequence");
  LONG_DIGITS_RE.lastIndex = 0;
  return flags;
}
export function detectSecrets(text) {
  return SECRET_RES.some((re) => { re.lastIndex = 0; return re.test(text); });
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
// নীতি-পতাকা: কোন নিয়ম কাজ করেছে তা রেকর্ডে থাকে, লেখা থাকে না।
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

export class AiGatewayService {
  // provider পোর্ট: { complete({model,task,prompt,maxTokens,temperature,signal}),
  //                   embed({model,task,input,signal}) }
  // অসংযুক্ত (null) থাকলে সৎ ৫০৩; ভুয়া সাফল্য কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true, provider = null,
    models = [], defaultModel = null, timeoutMs = 30000,
    maxActiveKeysPerDeveloper = 10, maxRequestRows = 5000,
    maxLedgerRows = 5000, maxAuditRows = 5000,
    maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.provider = provider;
    this.models = Object.freeze([...models]);
    this.defaultModel = defaultModel;
    this.timeoutMs = timeoutMs;
    this.maxActiveKeysPerDeveloper = maxActiveKeysPerDeveloper;
    this.maxRequestRows = maxRequestRows;
    this.maxLedgerRows = maxLedgerRows;
    this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.keys = new Map();       // keyId -> record (হ্যাশসহ, কাঁচা নয়)
    this.byHash = new Map();     // keyHash -> keyId
    this.requests = []; this.requestsDropped = 0;
    this.ledger = []; this.ledgerDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.idempotency = new Map(); // tenant\0keyId\0idem -> {payloadHash, promise}
    this.seq = 0;
  }
  get providerBound() {
    return Boolean(this.provider
      && (typeof this.provider.complete === "function"
        || typeof this.provider.embed === "function"));
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !AI_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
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
  // বিষয় হোস্ট থেকে; ভুল/অনুপস্থিত বয়স-বন্ধনী = unknown = সীমিত।
  #subject(subject) {
    const ageBand = AGE_BANDS.includes(subject?.ageBand) ? subject.ageBand : "unknown";
    const subjectId = ID_RE.test(subject?.subjectId ?? "") ? subject.subjectId : null;
    return { subjectId, ageBand, restricted: ageBand !== "adult" };
  }

  // ---- API চাবি ----
  createKey(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const name = cleanText(body.name, 80);
    if (!name) fail("VALIDATION");
    const scopes = body.scopes;
    if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length
      || scopes.some((s) => !AI_SCOPES.includes(s))) fail("INVALID_SCOPE");
    const limit = body.rateLimit?.limit ?? 120;
    const windowSec = body.rateLimit?.windowSec ?? 60;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000
      || !Number.isSafeInteger(windowSec) || windowSec < 1 || windowSec > 86400) fail("VALIDATION");
    let expiresAt = null;
    if (body.expiresAt != null) {
      const t = Date.parse(body.expiresAt);
      if (!Number.isFinite(t) || t <= this.now()) fail("VALIDATION");
      expiresAt = new Date(t).toISOString();
    }
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = [...this.keys.values()].find((k) => k.tenantId === a.tenantId
        && k.developerId === a.actorId && k.idempotencyKey === idem && !k.revokedAt);
      if (prior) return { keyId: prior.id, prefix: prior.prefix, rawKey: null,
        rawShownOnce: true, duplicate: true, scopes: [...prior.scopes] };
    }
    const active = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId
      && k.developerId === a.actorId && !k.revokedAt).length;
    if (active >= this.maxActiveKeysPerDeveloper) fail("KEY_LIMIT", 409);
    const rawKey = "main_ai_" + randomBytes(32).toString("base64url");
    const keyHash = hashKey(rawKey);
    const record = { id: "aikey_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, developerId: a.actorId, name,
      prefix: "main_ai_" + keyHash.slice(0, 8), keyHash,
      scopes: Object.freeze([...scopes]), rateLimit: { limit, windowSec },
      hits: [], expiresAt, revokedAt: null, idempotencyKey: idem,
      createdAt: new Date(this.now()).toISOString(), lastUsedAt: null };
    this.keys.set(record.id, record); this.byHash.set(keyHash, record.id);
    this.#audit(a.tenantId, a.actorId, "key.create", record.id, "ok");
    return { keyId: record.id, prefix: record.prefix, rawKey, rawShownOnce: true,
      duplicate: false, scopes: [...scopes], rateLimit: { ...record.rateLimit }, expiresAt };
  }
  #publicKey(k) {
    return { keyId: k.id, name: k.name, prefix: k.prefix, scopes: [...k.scopes],
      rateLimit: { ...k.rateLimit }, expiresAt: k.expiresAt,
      revoked: Boolean(k.revokedAt), createdAt: k.createdAt, lastUsedAt: k.lastUsedAt };
  }
  listKeys(actor) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId
      && (a.role === "super_admin" || k.developerId === a.actorId));
    return { keys: rows.map((k) => this.#publicKey(k)), total: rows.length };
  }
  revokeKey(actor, keyId) {
    const a = this.#actor(actor);
    const k = this.keys.get(keyId);
    if (!k || k.tenantId !== a.tenantId
      || (a.role !== "super_admin" && k.developerId !== a.actorId)) fail("NOT_FOUND", 404);
    if (!k.revokedAt) {
      k.revokedAt = new Date(this.now()).toISOString(); k.hits = [];
      this.#audit(a.tenantId, a.actorId, "key.revoke", k.id, "ok");
    }
    return { keyId: k.id, revoked: true };
  }
  // চাবি যাচাই + স্কোপ + হার-সীমা। ব্যর্থতার আসল কারণ শুধু অডিটে;
  // বাইরে একই সাধারণ INVALID_KEY। হার-সীমা স্কোপ-যাচাইয়ের আগে গোনা।
  authenticate(rawKey, { tenantId, scope, endpoint } = {}) {
    const deny = (reason, record = null) => {
      const ownerTenant = record?.tenantId ?? tenantId ?? null;
      this.#audit(ownerTenant ?? "unknown", record?.developerId ?? "unknown",
        "key.authenticate", record?.id ?? null, reason);
      fail("INVALID_KEY", 401);
    };
    if (typeof rawKey !== "string" || !rawKey.startsWith("main_ai_") || rawKey.length > 200
      || !ID_RE.test(tenantId ?? "") || !AI_SCOPES.includes(scope)) deny("malformed");
    const presented = Buffer.from(hashKey(rawKey));
    const keyId = this.byHash.get(presented.toString());
    const record = keyId ? this.keys.get(keyId) : null;
    if (!record) deny("mismatch");
    const stored = Buffer.from(record.keyHash);
    if (presented.length !== stored.length || !timingSafeEqual(presented, stored)) deny("mismatch", record);
    if (record.tenantId !== tenantId) deny("cross_tenant", record);
    if (record.revokedAt) deny("revoked", record);
    if (record.expiresAt && this.now() > Date.parse(record.expiresAt)) deny("expired", record);
    const cutoff = this.now() - record.rateLimit.windowSec * 1000;
    record.hits = record.hits.filter((t) => t > cutoff);
    if (record.hits.length >= record.rateLimit.limit) {
      const retryAfterSec = Math.max(1,
        Math.ceil((record.hits[0] + record.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.#audit(tenantId, record.developerId, "key.rate_limit", record.id, "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    record.hits.push(this.now());
    if (!record.scopes.includes(scope)) {
      this.#audit(tenantId, record.developerId, "key.scope", record.id, "scope_denied");
      fail("SCOPE_DENIED", 403);
    }
    record.lastUsedAt = new Date(this.now()).toISOString();
    return { keyId: record.id, tenantId: record.tenantId,
      developerId: record.developerId, scopes: [...record.scopes] };
  }

  // ---- একক AI ডাক ----
  #validateCall(op, subject, body) {
    this.#body(body);
    const task = body.task ?? "general";
    if (!AI_TASKS.includes(task)) fail("UNKNOWN_TASK");
    const model = body.model ?? this.defaultModel;
    if (typeof model !== "string" || !MODEL_RE.test(model)
      || !this.models.includes(model)) fail("UNKNOWN_MODEL");
    const textField = op === "complete" ? "prompt" : "input";
    const text = body[textField];
    const maxChars = subject.restricted ? 2000 : 8000;
    if (typeof text !== "string" || !text.trim() || text.length > maxChars
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) fail("VALIDATION");
    let maxTokens = null, temperature = null;
    if (op === "complete") {
      maxTokens = body.maxTokens ?? (subject.restricted ? 400 : 1000);
      const cap = subject.restricted ? 800 : 2000;
      if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > cap) fail("VALIDATION");
      temperature = body.temperature ?? 0.7;
      if (typeof temperature !== "number" || !Number.isFinite(temperature)
        || temperature < 0 || temperature > 2) fail("VALIDATION");
    }
    const logContent = body.logContent === true;
    const idem = body.idempotencyKey == null ? null : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    return { task, model, text, maxTokens, temperature, logContent, idem };
  }
  // নীতি-যাচাই: ফেরত {flags, outboundText} বা fail। গোপন তথ্য সব
  // বয়সে বন্ধ; যোগাযোগ-তথ্য সীমিত বয়সে বন্ধ, প্রাপ্তবয়স্কে ছাঁটা।
  #guardPrompt(subject, task, text) {
    const flags = policyFlagsFor(text);
    if (flags.length) return { blocked: "CONTENT_BLOCKED", flags };
    if (subject.restricted && ADULT_ONLY_TASKS.includes(task))
      return { blocked: "AGE_RESTRICTED", flags: ["adult_only_task"] };
    if (detectSecrets(text)) return { blocked: "PII_BLOCKED", flags: ["secret_in_prompt"] };
    const contact = detectContactInfo(text);
    if (contact.length && subject.restricted)
      return { blocked: "PII_BLOCKED", flags: contact };
    if (contact.length) {
      return { blocked: null, flags: [...contact, "contact_info_redacted"],
        outboundText: redactSensitive(text) };
    }
    return { blocked: null, flags: [], outboundText: text };
  }
  #recordRequest(row) {
    const record = { id: "aireq_" + randomBytes(9).toString("base64url"), ...row };
    this.#log(this.requests, this.maxRequestRows, "requestsDropped", record);
    return record;
  }
  async #callProvider(op, payload) {
    const fn = this.provider?.[op];
    if (typeof fn !== "function") fail("PROVIDER_UNBOUND", 503);
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const e = new Error("timeout"); e.code = "PROVIDER_TIMEOUT"; e.status = 504;
        reject(e);
      }, this.timeoutMs);
    });
    try {
      // সরবরাহকারীর ব্যতিক্রমের বিবরণ বাইরে যায় না: সাধারণ ৫০২।
      return await Promise.race([
        Promise.resolve().then(() => fn({ ...payload, signal: controller.signal })),
        timeout,
      ]);
    } catch (e) {
      if (e?.code === "PROVIDER_TIMEOUT") fail("PROVIDER_TIMEOUT", 504);
      fail("PROVIDER_MALFORMED", 502);
    } finally { clearTimeout(timer); }
  }
  // usage echo যাচাই: অনুপস্থিত = null (খাতা নেই); বিকৃত = ৫০২।
  #usageEcho(op, usage) {
    if (usage == null) return null;
    if (typeof usage !== "object" || Array.isArray(usage)) fail("PROVIDER_MALFORMED", 502);
    if (!isTokenCount(usage.inputTokens)) fail("PROVIDER_MALFORMED", 502);
    const outputTokens = usage.outputTokens ?? (op === "embed" ? 0 : undefined);
    if (!isTokenCount(outputTokens)) fail("PROVIDER_MALFORMED", 502);
    const totalTokens = usage.totalTokens ?? (usage.inputTokens + outputTokens);
    if (!isTokenCount(totalTokens) || totalTokens < usage.inputTokens + outputTokens)
      fail("PROVIDER_MALFORMED", 502);
    return { inputTokens: usage.inputTokens, outputTokens, totalTokens };
  }

  async #run(op, rawKey, tenantId, subjectInput, body) {
    const scope = op === "complete" ? "ai.complete" : "ai.embed";
    const auth = this.authenticate(rawKey, { tenantId, scope, endpoint: op });
    this.#writable();
    const subject = this.#subject(subjectInput);
    const call = this.#validateCall(op, subject, body ?? {});
    const guard = this.#guardPrompt(subject, call.task, call.text);
    const base = { tenantId: auth.tenantId, keyId: auth.keyId,
      developerId: auth.developerId, subjectId: subject.subjectId,
      ageBand: subject.ageBand, op, model: call.model, task: call.task,
      promptHash: hashText(call.text), promptLength: call.text.length };
    if (guard.blocked) {
      const rec = this.#recordRequest({ ...base, outcome: "blocked",
        flags: guard.flags, usage: null, loggedPrompt: null, loggedResponse: null });
      this.#audit(auth.tenantId, auth.developerId, `ai.${op}`, rec.id, guard.blocked);
      fail(guard.blocked, 403, { flags: guard.flags });
    }
    const flags = [...guard.flags];
    const logAllowed = call.logContent && !subject.restricted;
    if (call.logContent && subject.restricted) flags.push("logging_suppressed_minor");

    const execute = async () => {
      let result;
      try {
        result = await this.#callProvider(op, op === "complete"
          ? { model: call.model, task: call.task, prompt: guard.outboundText,
              maxTokens: call.maxTokens, temperature: call.temperature }
          : { model: call.model, task: call.task, input: guard.outboundText });
      } catch (e) {
        const outcome = e.code === "PROVIDER_UNBOUND" ? "provider_unbound"
          : e.code === "PROVIDER_TIMEOUT" ? "provider_timeout" : "provider_malformed";
        const rec = this.#recordRequest({ ...base, outcome, flags, usage: null,
          loggedPrompt: null, loggedResponse: null });
        this.#audit(auth.tenantId, auth.developerId, `ai.${op}`, rec.id, outcome);
        throw e;
      }
      // উত্তর-যাচাই: আকার, মডেল echo, usage echo — বিকৃত হলে ৫০২।
      let output, responseText = null, usage = null;
      try {
        if (!result || typeof result !== "object" || Array.isArray(result))
          fail("PROVIDER_MALFORMED", 502);
        if (result.model != null && result.model !== call.model) {
          if (!this.models.includes(result.model)) fail("PROVIDER_MALFORMED", 502);
          flags.push("model_mismatch");
        }
        if (op === "complete") {
          if (typeof result.text !== "string" || !result.text.trim()
            || result.text.length > 20000) fail("PROVIDER_MALFORMED", 502);
          responseText = result.text;
          if (detectSecrets(responseText)) {
            responseText = redactSensitive(responseText);
            flags.push("secret_in_response_redacted");
          }
          const contact = detectContactInfo(responseText);
          if (contact.length && subject.restricted) {
            responseText = redactSensitive(responseText);
            flags.push(...contact, "response_contact_redacted");
          } else if (contact.length) flags.push(...contact);
          output = { text: responseText };
        } else {
          const v = result.embedding;
          if (!Array.isArray(v) || !v.length || v.length > 4096
            || v.some((n) => typeof n !== "number" || !Number.isFinite(n)))
            fail("PROVIDER_MALFORMED", 502);
          output = { embedding: [...v], dimensions: v.length };
        }
        usage = this.#usageEcho(op, result.usage);
      } catch (e) {
        const rec = this.#recordRequest({ ...base, outcome: "provider_malformed",
          flags, usage: null, loggedPrompt: null, loggedResponse: null });
        this.#audit(auth.tenantId, auth.developerId, `ai.${op}`, rec.id, "provider_malformed");
        throw e;
      }
      const rec = this.#recordRequest({ ...base, outcome: "completed", flags,
        usage, loggedPrompt: logAllowed ? redactSensitive(call.text).slice(0, 2000) : null,
        loggedResponse: logAllowed && responseText
          ? redactSensitive(responseText).slice(0, 2000) : null });
      // খাতা শুধু echo থাকলেই; অনুমান-টোকেন কখনো নয়।
      if (usage) this.#log(this.ledger, this.maxLedgerRows, "ledgerDropped",
        { tenantId: auth.tenantId, keyId: auth.keyId, requestId: rec.id,
          model: call.model, op, ...usage });
      this.#audit(auth.tenantId, auth.developerId, `ai.${op}`, rec.id, "completed");
      return { requestId: rec.id, op, model: call.model, task: call.task,
        ...output, usage, flags: [...flags], duplicate: false };
    };

    if (!call.idem) return execute();
    const idemKey = `${auth.tenantId}\0${auth.keyId}\0${call.idem}`;
    const payloadHash = hashText(JSON.stringify({ op, model: call.model,
      task: call.task, promptHash: base.promptHash, maxTokens: call.maxTokens,
      temperature: call.temperature, logContent: call.logContent,
      subjectId: subject.subjectId, ageBand: subject.ageBand }));
    const prior = this.idempotency.get(idemKey);
    if (prior) {
      if (prior.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", 409);
      const settled = await prior.promise;
      return { ...settled, flags: [...settled.flags],
        usage: settled.usage ? { ...settled.usage } : null,
        ...(settled.embedding ? { embedding: [...settled.embedding] } : {}),
        duplicate: true };
    }
    const promise = execute();
    this.idempotency.set(idemKey, { payloadHash, promise });
    // স্মৃতি-সীমা: পুরনো ভুক্তি ঝরে যায়; ঝরা চাবির দ্বৈত জমা নতুন
    // ডাক হতে পারে — সেই সীমা নথিতে ঘোষিত।
    while (this.idempotency.size > this.maxIdempotencyEntries)
      this.idempotency.delete(this.idempotency.keys().next().value);
    try {
      return await promise;
    } catch (e) {
      // সরবরাহকারী-ব্যর্থতা idempotency আটকে রাখে না; আবার চেষ্টা চলবে।
      this.idempotency.delete(idemKey);
      throw e;
    }
  }
  complete(rawKey, tenantId, subject, body) {
    return this.#run("complete", rawKey, tenantId, subject, body);
  }
  embed(rawKey, tenantId, subject, body) {
    return this.#run("embed", rawKey, tenantId, subject, body);
  }

  // ---- ব্যবহার-খাতা ও বিবরণ (চাবি বা অধিবেশন) ----
  #ownKeyIds(a) {
    return new Set([...this.keys.values()]
      .filter((k) => k.tenantId === a.tenantId
        && (a.role === "super_admin" || k.developerId === a.actorId)).map((k) => k.id));
  }
  #usageSummary(tenantId, keyIds) {
    const rows = this.ledger.filter((r) => r.tenantId === tenantId && keyIds.has(r.keyId));
    const totals = rows.reduce((acc, r) => ({
      inputTokens: acc.inputTokens + r.inputTokens,
      outputTokens: acc.outputTokens + r.outputTokens,
      totalTokens: acc.totalTokens + r.totalTokens,
    }), { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    return { ledger: rows, total: rows.length, totals, dropped: this.ledgerDropped };
  }
  usageFor(actor) {
    const a = this.#actor(actor);
    if (a.role !== "developer" && a.role !== "super_admin") fail("FORBIDDEN", 403);
    return this.#usageSummary(a.tenantId, this.#ownKeyIds(a));
  }
  usageByKey(rawKey, tenantId) {
    const auth = this.authenticate(rawKey,
      { tenantId, scope: "ai.usage.read", endpoint: "usage" });
    return this.#usageSummary(auth.tenantId, new Set([auth.keyId]));
  }
  requestDetail(actor, requestId) {
    const a = this.#actor(actor);
    const rec = this.requests.find((r) => r.id === requestId && r.tenantId === a.tenantId);
    const own = rec && a.role === "developer" && rec.developerId === a.actorId;
    if (!rec || (!own && a.role !== "safety_reviewer" && a.role !== "super_admin"))
      fail("NOT_FOUND", 404);
    const { loggedPrompt, loggedResponse, ...meta } = rec;
    // ছাঁটা লেখা শুধু মালিক ডেভেলপার ও নিরাপত্তা-পর্যালোচক দেখেন।
    const showLogged = own || a.role === "safety_reviewer";
    return { ...meta, loggedPrompt: showLogged ? loggedPrompt : null,
      loggedResponse: showLogged ? loggedResponse : null };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" && a.role !== "safety_reviewer") fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const keys = [...this.keys.values()].filter((k) => k.tenantId === a.tenantId);
    const reqs = this.requests.filter((r) => r.tenantId === a.tenantId);
    return { tenantId: a.tenantId, providerBound: this.providerBound,
      models: [...this.models],
      activeKeys: keys.filter((k) => !k.revokedAt).length,
      revokedKeys: keys.filter((k) => k.revokedAt).length,
      requests: reqs.length,
      completed: reqs.filter((r) => r.outcome === "completed").length,
      blocked: reqs.filter((r) => r.outcome === "blocked").length,
      ledgerRows: this.ledger.filter((r) => r.tenantId === a.tenantId).length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
