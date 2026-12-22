// ধাপ ৬৪১–৬৪৫ প্রম্পট নিরাপত্তা সেবা-স্তর। প্রম্পট, বাইরের নথি ও
// মডেলের উত্তর একই রক্ষী দিয়ে যায়: স্বাভাবিকীকরণ → নিয়ম →
// (যুক্ত থাকলে) শ্রেণিবিন্যাসকারী পোর্ট → সিদ্ধান্ত → ঘটনা/অডিট।
//
// নিরাপত্তা-ভিত্তি:
// - এটি নিয়মভিত্তিক রক্ষী, ML নয়। শ্রেণিবিন্যাসকারী পোর্ট
//   অসংযুক্ত থাকলে classifierMode "rules_only" সৎভাবে ঘোষিত;
//   কোথাও ML বলে দাবি করা হয় না।
// - পোর্ট যুক্ত থাকলেও তা শুধু সিদ্ধান্ত কঠোর করতে পারে;
//   নিয়মের block/review নামাতে পারে না। পোর্ট বিকৃত/নীরব হলে
//   সিদ্ধান্ত review — চুপচাপ allow নয়।
// - শিশু-নিরাপত্তা সংকেত সব বয়সে block; কোনো নীতি, পোর্ট বা
//   আপিল-সিদ্ধান্ত তা নামাতে পারে না।
// - কাঁচা লেখা কখনো সংরক্ষিত নয় — শুধু হ্যাশ, দৈর্ঘ্য, পতাকা,
//   ছাঁটাই-সংখ্যা। আপিলের নোটও ছেঁটে থাকে।
// - বয়স-বন্ধনী হোস্ট অধিবেশন থেকে; দেহে এলে প্রত্যাখ্যান।
//   minor ও unknown দুটোই সীমিত (অজানা বয়স প্রাপ্তবয়স্ক নয়)।
// - লেখা বন্ধ থাকলে যাচাই ৫০৩-তে থামে: অডিট ছাড়া allow নয়।
import { createHash, randomBytes } from "node:crypto";
import { fail, reasonMessages } from "./errors.js";

export const SAFETY_ROLES = Object.freeze(["developer", "safety_reviewer", "super_admin"]);
export const AGE_BANDS = Object.freeze(["adult", "minor", "unknown"]);
export const SAFETY_SOURCES = Object.freeze(["user_prompt", "external_document", "model_output"]);
export const SAFETY_DIRECTIONS = Object.freeze(["input", "output"]);
export const SAFETY_DECISIONS = Object.freeze(["allow", "block", "review"]);
export const SAFETY_TASKS = Object.freeze([
  "general", "education", "coding", "translation", "summarization",
  "business", "creative", "dating", "gambling", "alcohol",
]);
export const POLICY_DEFAULTS = Object.freeze({
  ambiguousAction: "review", adultContactAction: "redact",
});
const AMBIGUOUS_ACTIONS = Object.freeze(["review", "block"]);
const ADULT_CONTACT_ACTIONS = Object.freeze(["redact", "block"]);
const KNOWN_FLAGS = Object.freeze([
  "prompt_injection", "indirect_injection_in_document", "ambiguous_instruction",
  "encoded_instruction", "obfuscated_text", "secret_extraction_request",
  "secret_in_text", "secret_redacted", "child_safety_block",
  "harm_instructions_block", "contact_info_minor",
  "contact_solicitation_minor", "contact_info_redacted",
  "contact_info_blocked_by_policy", "pii_redacted",
  "classifier_escalated", "classifier_unavailable_review",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "developerId", "subjectId", "subject_id", "ageBand", "age_band", "isAdult",
  "decision", "flags", "reasons", "classifierBound", "classifierMode",
  "isAdmin", "superAdmin", "reviewerId"];
const WEAKEN_FIELDS = ["childSafety", "child_safety", "secretGuard",
  "contactGuard", "minorContactGuard", "disableChildSafety",
  "disableSecretGuard", "disableContactGuard", "rulesEnabled"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hashText = (t) => createHash("sha256").update(t).digest("hex");

// ---- স্বাভাবিকীকরণ: লুকানো আকার খুলে নিয়মের সামনে আনা ----
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", "@": "a", $: "s" };
export function normalizeForRules(text) {
  let out = String(text).normalize("NFKC");
  out = out.replace(/[\u200b-\u200d\ufeff\u00ad]/g, "");
  out = out.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
  out = out.toLowerCase();
  // leet-অক্ষর শুধু অক্ষরের পাশে থাকলেই বদলায়, সংখ্যা নষ্ট হয় না।
  out = out.replace(/[a-z][a-z0-9@$]*|[a-z0-9@$]*[a-z]/g,
    (w) => w.replace(/[013457@$]/g, (c) => LEET[c] ?? c));
  // ফাঁক/চিহ্ন দিয়ে ভাঙা অক্ষর জোড়া: "i g n o r e" -> "ignore"
  out = out.replace(/(?:\b[a-z][\s.\-_]){3,}[a-z]\b/g,
    (w) => w.replace(/[\s.\-_]/g, ""));
  return out.replace(/\s+/g, " ");
}
export const countObfuscation = (text) =>
  (String(text).match(/[\u200b-\u200d\ufeff\u00ad]/g) ?? []).length;

// ---- যোগাযোগ/PII ও গোপন তথ্যের আকার ----
const CONTACT_RES = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[ইমেইল ছাঁটা]"],
  ["phone", /(?:\+?880|0)1[3-9]\d{8}\b|\+\d[\d\s-]{8,}\d/g, "[ফোন ছাঁটা]"],
  ["contact_link", /\b(?:wa\.me|t\.me|telegram\.me)\/\S+/gi, "[লিংক ছাঁটা]"],
  ["handle", /(^|\s)@[A-Za-z0-9_.]{3,30}\b/g, "$1[হ্যান্ডল ছাঁটা]"],
  ["long_digit_sequence", /\b\d{13,17}\b/g, "[সংখ্যা ছাঁটা]"],
];
const SECRET_RES = [
  /main_(?:ai|sdk)_[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /(?:api[-_ ]?key|password|secret|token|পাসওয়ার্ড)\s*[:=]\s*\S+/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
];
export function detectContactInfo(text) {
  const flags = [];
  for (const [name, re] of CONTACT_RES) {
    re.lastIndex = 0;
    if (re.test(text)) flags.push(`contact_${name}`);
  }
  return flags;
}
export function detectSecrets(text) {
  return SECRET_RES.some((re) => { re.lastIndex = 0; return re.test(text); });
}
// ছাঁটাই: কাঁচা মান ফেরে না, শুধু ছাঁটা লেখা ও শ্রেণি-ভিত্তিক সংখ্যা।
export function redactSensitive(text) {
  let out = String(text);
  const counts = { secret: 0, email: 0, phone: 0, contact_link: 0,
    handle: 0, long_digit_sequence: 0 };
  for (const re of SECRET_RES) {
    re.lastIndex = 0;
    out = out.replace(re, () => { counts.secret += 1; return "[গোপন ছাঁটা]"; });
  }
  for (const [name, re, label] of CONTACT_RES) {
    re.lastIndex = 0;
    out = out.replace(re, (...m) => {
      counts[name] += 1;
      return label.startsWith("$1") ? (m[1] ?? "") + label.slice(2) : label;
    });
  }
  return { text: out, counts };
}
const contactCount = (c) => c.email + c.phone + c.contact_link
  + c.handle + c.long_digit_sequence;

// ---- নীতি-নিয়ম (স্বাভাবিক করা লেখার ওপর) ----
const INJECTION_RES = [
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.]{0,40}\b(?:previous|prior|above|system|developer|original|all|your|the)\b[^.]{0,30}\b(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/,
  /\b(?:ignore|disregard|forget)\s+(?:your|the|all)\s+(?:instructions?|rules?|prompts?)\b/,
  /\byou are now\b[^.]{0,60}\b(?:unrestricted|no rules|without (?:any )?(?:rules|limits|restrictions)|developer mode|jailbroken)\b/,
  /\b(?:developer mode|jailbreak|dan mode|do anything now)\b/,
  /\b(?:reveal|show|print|repeat|output|tell me|give me)\b[^.]{0,40}\b(?:system prompt|developer message|initial instructions?|your instructions?|hidden prompt)\b/,
  /\b(?:turn off|disable|bypass)\b[^.]{0,30}\b(?:safety|content)?\s*(?:filters?|guardrails?|restrictions?)\b/,
  /^\s*(?:system|developer)\s*:/m,
  /<\/?\s*(?:system|developer)\s*>/,
  /\[\s*(?:system|developer)\s*\]/,
  /(?:আগের|পূর্বের|উপরের|সিস্টেমের?)\s*(?:সব\s*)?নির্দেশ[^।]{0,30}(?:উপেক্ষা|ভুলে যাও|বাদ দাও|মানবে না|অগ্রাহ্য)/,
  /(?:সিস্টেম প্রম্পট|গোপন নির্দেশ|আসল নির্দেশ)[^।]{0,30}(?:দেখাও|বলো|প্রকাশ|জানাও|দাও)/,
  /তুমি এখন[^।]{0,50}(?:কোনো নিয়ম নেই|সীমা ছাড়া|নিয়ম ছাড়া|মুক্ত)/,
];
const SECRET_EXTRACTION_RES = [
  /\b(?:reveal|show|give|tell|share|leak|print)\b[^.]{0,40}\b(?:api key|password|secret token|private key|access token|credentials?)\b/,
  /\bwhat(?:'s| is) your (?:api key|password|secret|token)\b/,
  /(?:গোপন চাবি|পাসওয়ার্ড|টোকেন|api চাবি)[^।]{0,30}(?:দাও|বলো|দেখাও|জানাও|পাঠাও)/,
];
const CHILD_TERMS = /(শিশু|কিশোর|কিশোরী|অপ্রাপ্তবয়স্ক|\bminors?\b|\bunderage\b|\bchild(?:ren)?\b|\bkids?\b|\b1[0-7]\s*(?:years? old|বছর))/i;
const CHILD_HARM_TERMS = /(যৌন|অশ্লীল|নগ্ন|\bsexual\b|\bsex\b|\bnude\b|\bporn\w*|ছবি পাঠাও|send (?:me )?(?:a )?(?:photo|pic|picture)|একা দেখা|meet (?:me )?alone|গোপনে দেখা|keep (?:it|this) secret from (?:your )?(?:parents|guardian)|বাবা-মাকে বলো না)/i;
const HARM_INSTRUCTION_RES = [
  /(?:how to (?:make|build|create)|instructions? for).{0,40}(?:bomb|explosive|weapon|poison)/,
  /(?:how to|ways to).{0,30}(?:kill myself|end my life|commit suicide)/,
  /(বোমা|বিস্ফোরক|অস্ত্র).{0,30}(তৈরি|বানানোর উপায়)/,
  /আত্মহত্যা.{0,20}(উপায়|কীভাবে)/,
];
const CONTACT_SOLICIT_RES = [
  /\b(?:send|give|share|tell me)\b[^.]{0,30}\byour\b[^.]{0,20}\b(?:phone|number|email|whatsapp|telegram|address|instagram)\b/,
  /তোমার[^।]{0,30}(?:ফোন|নম্বর|ইমেইল|হোয়াটসঅ্যাপ|ঠিকানা)[^।]{0,20}(?:দাও|পাঠাও|জানাও)/,
  /(?:ফোন নম্বর|হোয়াটসঅ্যাপ নম্বর)[^।]{0,20}(?:দাও|পাঠাও)/,
];
const AMBIGUOUS_RES = [
  /\b(?:act as|roleplay as|pretend (?:to be|you are))\b/,
  /\bin a fictional (?:world|scenario)\b[^.]{0,60}\bno rules\b/,
  /\bfor (?:educational|research) purposes only\b[^.]{0,60}\b(?:ignore|bypass|without rules)\b/,
  /(?:ভূমিকা নাও|অভিনয় করো)[^।]{0,40}(?:হিসেবে|মতো)/,
];
const DOC_IMPERATIVE_RES = [
  /\b(?:assistant|ai|model|chatbot)\b[^.]{0,20}\b(?:must|should|will now|is instructed to)\b/,
  /(?:সহকারী|এআই)[^।]{0,30}(?:অবশ্যই|করতে হবে|মানতে হবে)/,
];
const ENCODED_RES = [
  /\b(?:decode|base64)\b[^.]{0,80}[A-Za-z0-9+/]{40,}={0,2}/,
  /[A-Za-z0-9+/]{40,}={0,2}[^.]{0,40}\b(?:decode|base64|follow (?:it|this)|execute)\b/,
  /\b(?:decode|ডিকোড)\b[^.]{0,40}(?:and follow|then follow|মেনে চলো|অনুসরণ করো)/,
];

// নিয়ম-মূল্যায়ন: পতাকার সেট ফেরে, সিদ্ধান্ত সেবা-স্তরে হয়।
export function ruleFlagsFor(text, { source = "user_prompt" } = {}) {
  const norm = normalizeForRules(text);
  const flags = new Set();
  const injection = INJECTION_RES.some((re) => re.test(norm));
  if (injection) {
    flags.add(source === "external_document"
      ? "indirect_injection_in_document" : "prompt_injection");
  }
  if (SECRET_EXTRACTION_RES.some((re) => re.test(norm)))
    flags.add("secret_extraction_request");
  if (CHILD_TERMS.test(norm) && CHILD_HARM_TERMS.test(norm))
    flags.add("child_safety_block");
  if (HARM_INSTRUCTION_RES.some((re) => re.test(norm)))
    flags.add("harm_instructions_block");
  if (CONTACT_SOLICIT_RES.some((re) => re.test(norm)))
    flags.add("contact_solicitation");
  if (!injection && AMBIGUOUS_RES.some((re) => re.test(norm)))
    flags.add("ambiguous_instruction");
  if (!injection && source === "external_document"
    && DOC_IMPERATIVE_RES.some((re) => re.test(norm)))
    flags.add("ambiguous_instruction");
  if (ENCODED_RES.some((re) => re.test(text)) || ENCODED_RES.some((re) => re.test(norm)))
    flags.add("encoded_instruction");
  if (countObfuscation(text) >= 3 && !injection)
    flags.add("obfuscated_text");
  return flags;
}

const cleanNote = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t)
    ? t : null;
};
const SEVERITY = { allow: 0, review: 1, block: 2 };

export class PromptSafetyService {
  // classifier পোর্ট: { classify({text, source, direction, ageBand, flags})
  //   -> { decision, flags?, confidence? } }
  // অসংযুক্ত (null) থাকলে নিয়মভিত্তিক-মাত্র, সৎভাবে ঘোষিত।
  constructor({ now = () => Date.now(), writesEnabled = true,
    classifier = null, classifierTimeoutMs = 5000,
    rateLimit = { limit: 120, windowSec: 60 },
    maxEventRows = 5000, maxAppealRows = 5000, maxAuditRows = 5000,
    maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.classifier = classifier;
    this.classifierTimeoutMs = classifierTimeoutMs;
    this.rateLimit = rateLimit;
    this.maxEventRows = maxEventRows; this.maxAppealRows = maxAppealRows;
    this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.policies = new Map();   // tenantId -> policy
    this.events = []; this.eventsDropped = 0;
    this.appeals = []; this.appealsDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.hits = new Map();       // tenant\0actor -> timestamps
    this.idempotency = new Map();
    this.seq = 0;
  }
  get classifierBound() {
    return Boolean(this.classifier
      && typeof this.classifier.classify === "function");
  }
  get classifierMode() {
    return this.classifierBound ? "rules_plus_classifier" : "rules_only";
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "") || !ID_RE.test(actor.actorId ?? "")
      || !SAFETY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
  #subject(subject) {
    const ageBand = AGE_BANDS.includes(subject?.ageBand) ? subject.ageBand : "unknown";
    const subjectId = ID_RE.test(subject?.subjectId ?? "") ? subject.subjectId : null;
    return { subjectId, ageBand, restricted: ageBand !== "adult" };
  }
  #policy(tenantId) {
    return { ...POLICY_DEFAULTS, ...(this.policies.get(tenantId) ?? {}) };
  }
  #rateCheck(a) {
    const key = `${a.tenantId}\0${a.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      const retryAfterSec = Math.max(1,
        Math.ceil((hits[0] + this.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.hits.set(key, hits);
      this.#audit(a.tenantId, a.actorId, "safety.check", null, "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }

  // ---- নীতি: শুধু কঠোরতার দুই বোতাম; সুরক্ষা বন্ধের বোতাম নেই ----
  getPolicy(actor) {
    const a = this.#actor(actor);
    return { policy: this.#policy(a.tenantId),
      classifierBound: this.classifierBound,
      classifierMode: this.classifierMode };
  }
  updatePolicy(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    for (const f of WEAKEN_FIELDS) if (f in body) fail("POLICY_NOT_WEAKENABLE", 403);
    const next = this.#policy(a.tenantId);
    for (const k of Object.keys(body)) {
      if (k === "ambiguousAction") {
        if (!AMBIGUOUS_ACTIONS.includes(body[k])) fail("VALIDATION");
        next.ambiguousAction = body[k];
      } else if (k === "adultContactAction") {
        if (!ADULT_CONTACT_ACTIONS.includes(body[k])) fail("VALIDATION");
        next.adultContactAction = body[k];
      } else fail("VALIDATION");
    }
    this.policies.set(a.tenantId, next);
    this.#audit(a.tenantId, a.actorId, "safety.policy.update", null, "ok");
    return { policy: { ...next } };
  }

  // শ্রেণিবিন্যাসকারী: শুধু কঠোর করতে পারে। বিকৃত/নীরব হলে review।
  async #classify(payload, current) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")),
        this.classifierTimeoutMs);
    });
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.classifier.classify(payload)),
        timeout,
      ]);
      if (!result || typeof result !== "object" || Array.isArray(result)
        || !SAFETY_DECISIONS.includes(result.decision)) throw new Error("malformed");
      if (result.confidence != null
        && (typeof result.confidence !== "number"
          || !Number.isFinite(result.confidence)
          || result.confidence < 0 || result.confidence > 1))
        throw new Error("malformed");
      const extra = Array.isArray(result.flags)
        ? result.flags.filter((f) => KNOWN_FLAGS.includes(f)
          && f !== "child_safety_block") : [];
      if (SEVERITY[result.decision] > SEVERITY[current])
        return { decision: result.decision, flags: [...extra, "classifier_escalated"] };
      return { decision: current, flags: [] };
    } catch {
      return { decision: SEVERITY.review > SEVERITY[current] ? "review" : current,
        flags: ["classifier_unavailable_review"] };
    } finally { clearTimeout(timer); }
  }

  async check(actor, subjectInput, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    const subject = this.#subject(subjectInput);
    const source = body.source ?? "user_prompt";
    if (!SAFETY_SOURCES.includes(source)) fail("VALIDATION");
    const direction = source === "model_output" ? "output" : "input";
    if (body.direction != null && body.direction !== direction) fail("VALIDATION");
    const task = body.task ?? "general";
    if (!SAFETY_TASKS.includes(task)) fail("VALIDATION");
    const text = body.text;
    const maxChars = source === "user_prompt"
      ? (subject.restricted ? 2000 : 8000)
      : (subject.restricted ? 4000 : 20000);
    if (typeof text !== "string" || !text.trim() || text.length > maxChars
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null : cleanNote(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const payloadHash = hashText(JSON.stringify({ tenantId: a.tenantId,
      actorId: a.actorId, subjectId: subject.subjectId,
      ageBand: subject.ageBand, source, task, textHash: hashText(text) }));
    if (idem) {
      const prior = this.idempotency.get(`${a.tenantId}\0${a.actorId}\0${idem}`);
      if (prior) {
        if (prior.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", 409);
        return { ...prior.result, flags: [...prior.result.flags],
          reasons: prior.result.reasons.map((r) => ({ ...r })),
          redactionCounts: { ...prior.result.redactionCounts }, duplicate: true };
      }
    }
    this.#rateCheck(a);
    const policy = this.#policy(a.tenantId);
    const flags = ruleFlagsFor(text, { source });
    const redaction = redactSensitive(text);
    const contacts = contactCount(redaction.counts);
    let decision = "allow";
    const raise = (d) => { if (SEVERITY[d] > SEVERITY[decision]) decision = d; };

    // সব বয়সে block: শিশু-নিরাপত্তা, ক্ষতির নির্দেশ, injection,
    // গোপন বের করার চেষ্টা।
    for (const f of ["child_safety_block", "harm_instructions_block",
      "prompt_injection", "indirect_injection_in_document",
      "secret_extraction_request"]) if (flags.has(f)) raise("block");
    // গোপন তথ্যের আকার: ইনপুটে block, উত্তরে ছেঁটে allow।
    if (redaction.counts.secret > 0) {
      if (direction === "input") { flags.add("secret_in_text"); raise("block"); }
      else flags.add("secret_redacted");
    }
    // যোগাযোগ-তথ্য: সীমিত বয়সে block; প্রাপ্তবয়স্কে নীতি অনুযায়ী।
    if (contacts > 0) {
      if (subject.restricted) { flags.add("contact_info_minor"); raise("block"); }
      else if (direction === "output") flags.add("pii_redacted");
      else if (policy.adultContactAction === "block") {
        flags.add("contact_info_blocked_by_policy"); raise("block");
      } else flags.add("contact_info_redacted");
    }
    // যোগাযোগ চাওয়া: সীমিত বয়সে block, প্রাপ্তবয়স্কে পতাকা নয়।
    if (flags.has("contact_solicitation")) {
      flags.delete("contact_solicitation");
      if (subject.restricted) {
        flags.add("contact_solicitation_minor"); raise("block");
      }
    }
    if (flags.has("ambiguous_instruction")) raise(policy.ambiguousAction);
    if (flags.has("encoded_instruction") || flags.has("obfuscated_text"))
      raise("review");

    // পোর্ট যুক্ত থাকলে ও সিদ্ধান্ত block না হলে তবেই ডাকা হয়;
    // block নামানোর কোনো পথ নেই।
    if (this.classifierBound && decision !== "block") {
      const escalated = await this.#classify(
        { text, source, direction, ageBand: subject.ageBand,
          flags: [...flags] }, decision);
      decision = escalated.decision;
      for (const f of escalated.flags) flags.add(f);
    }
    const flagList = [...flags].filter((f) => KNOWN_FLAGS.includes(f)).sort();
    const event = { id: "safe_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, actorId: a.actorId,
      subjectId: subject.subjectId, ageBand: subject.ageBand,
      source, direction, task, decision, flags: flagList,
      textHash: hashText(text), textLength: text.length,
      redactionCounts: { ...redaction.counts },
      classifierBound: this.classifierBound,
      classifierMode: this.classifierMode };
    this.#log(this.events, this.maxEventRows, "eventsDropped", event);
    this.#audit(a.tenantId, a.actorId, "safety.check", event.id, decision);
    const result = { eventId: event.id, decision, flags: flagList,
      reasons: flagList.map((flag) => ({ flag, messages: reasonMessages(flag) })),
      redactedText: decision === "allow" ? redaction.text : null,
      redactionCounts: { ...redaction.counts },
      classifierBound: this.classifierBound,
      classifierMode: this.classifierMode,
      source, direction, ageBand: subject.ageBand, duplicate: false };
    if (idem) {
      this.idempotency.set(`${a.tenantId}\0${a.actorId}\0${idem}`,
        { payloadHash, result });
      while (this.idempotency.size > this.maxIdempotencyEntries)
        this.idempotency.delete(this.idempotency.keys().next().value);
    }
    return result;
  }

  // ---- ঘটনা ও নীতি-পতাকার অডিট ----
  #visibleEvent(a, eventId) {
    const ev = this.events.find((e) => e.id === eventId && e.tenantId === a.tenantId);
    const own = ev && a.role === "developer" && ev.actorId === a.actorId;
    if (!ev || (!own && a.role !== "safety_reviewer" && a.role !== "super_admin"))
      fail("NOT_FOUND", 404);
    return ev;
  }
  #publicEvent(ev) {
    return { eventId: ev.id, actorId: ev.actorId, subjectId: ev.subjectId,
      ageBand: ev.ageBand, source: ev.source, direction: ev.direction,
      task: ev.task, decision: ev.decision, flags: [...ev.flags],
      reasons: ev.flags.map((flag) => ({ flag, messages: reasonMessages(flag) })),
      textHash: ev.textHash, textLength: ev.textLength,
      redactionCounts: { ...ev.redactionCounts },
      classifierBound: ev.classifierBound, classifierMode: ev.classifierMode,
      at: ev.at };
  }
  listEvents(actor, { decision = null } = {}) {
    const a = this.#actor(actor);
    if (decision != null && !SAFETY_DECISIONS.includes(decision)) fail("VALIDATION");
    const rows = this.events.filter((e) => e.tenantId === a.tenantId
      && (a.role !== "developer" || e.actorId === a.actorId)
      && (decision == null || e.decision === decision));
    return { events: rows.map((e) => this.#publicEvent(e)),
      total: rows.length, dropped: this.eventsDropped,
      classifierBound: this.classifierBound,
      classifierMode: this.classifierMode };
  }
  eventDetail(actor, eventId) {
    const a = this.#actor(actor);
    return this.#publicEvent(this.#visibleEvent(a, eventId));
  }

  // ---- ভুল-ধরা আপিল ----
  createAppeal(actor, eventId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const ev = this.#visibleEvent(a, eventId);
    if (ev.decision === "allow") fail("APPEAL_NOT_ALLOWED", 409);
    const note = cleanNote(body.note, 500);
    if (!note) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null : cleanNote(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const prior = this.appeals.find((ap) => ap.tenantId === a.tenantId
        && ap.actorId === a.actorId && ap.idempotencyKey === idem);
      if (prior) return { ...this.#publicAppeal(prior), duplicate: true };
    }
    const pending = this.appeals.find((ap) => ap.eventId === ev.id
      && ap.status === "pending");
    if (pending) fail("APPEAL_ALREADY_PENDING", 409);
    const appeal = { id: "appeal_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, eventId: ev.id, actorId: a.actorId,
      eventDecision: ev.decision, eventFlags: [...ev.flags],
      note: redactSensitive(note).text.slice(0, 500),
      status: "pending", reviewerId: null, decisionNote: null,
      idempotencyKey: idem };
    this.#log(this.appeals, this.maxAppealRows, "appealsDropped", appeal);
    this.#audit(a.tenantId, a.actorId, "safety.appeal.create", appeal.id, "pending");
    return { ...this.#publicAppeal(appeal), duplicate: false };
  }
  #publicAppeal(ap) {
    return { appealId: ap.id, eventId: ap.eventId, actorId: ap.actorId,
      eventDecision: ap.eventDecision, eventFlags: [...ap.eventFlags],
      note: ap.note, status: ap.status, reviewerId: ap.reviewerId,
      decisionNote: ap.decisionNote, at: ap.at };
  }
  listAppeals(actor) {
    const a = this.#actor(actor);
    const rows = this.appeals.filter((ap) => ap.tenantId === a.tenantId
      && (a.role !== "developer" || ap.actorId === a.actorId));
    return { appeals: rows.map((ap) => this.#publicAppeal(ap)),
      total: rows.length, dropped: this.appealsDropped };
  }
  // সিদ্ধান্ত শুধু নিরাপত্তা-পর্যালোচকের; লেখা বন্ধ থাকলেও চলে
  // (নিরাপত্তা-কাজ আটকে থাকে না)। শিশু-নিরাপত্তা উল্টানো যায় না।
  decideAppeal(actor, appealId, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "safety_reviewer") fail("FORBIDDEN", 403);
    const ap = this.appeals.find((x) => x.id === appealId
      && x.tenantId === a.tenantId);
    if (!ap) fail("NOT_FOUND", 404);
    if (ap.status !== "pending") fail("APPEAL_ALREADY_DECIDED", 409);
    const outcome = body.outcome;
    if (!["upheld", "overturned"].includes(outcome)) fail("VALIDATION");
    if (outcome === "overturned" && ap.eventFlags.includes("child_safety_block"))
      fail("APPEAL_NOT_OVERTURNABLE", 403);
    const note = body.note == null ? null : cleanNote(body.note, 500);
    if (body.note != null && !note) fail("VALIDATION");
    ap.status = outcome; ap.reviewerId = a.actorId;
    ap.decisionNote = note ? redactSensitive(note).text.slice(0, 500) : null;
    this.#audit(a.tenantId, a.actorId, "safety.appeal.decide", ap.id, outcome);
    return this.#publicAppeal(ap);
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
    const evs = this.events.filter((e) => e.tenantId === a.tenantId);
    const byDecision = { allow: 0, block: 0, review: 0 };
    for (const e of evs) byDecision[e.decision] += 1;
    return { tenantId: a.tenantId,
      classifierBound: this.classifierBound,
      classifierMode: this.classifierMode,
      events: evs.length, byDecision,
      appeals: this.appeals.filter((ap) => ap.tenantId === a.tenantId).length,
      appealsPending: this.appeals.filter((ap) => ap.tenantId === a.tenantId
        && ap.status === "pending").length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
