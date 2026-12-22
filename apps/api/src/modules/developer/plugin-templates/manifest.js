// ধাপ ৬৭৬–৬৭৭: ঘোষণামূলক ছাঁচ-ঘোষণা (manifest) ও মৌলিক স্টার্টার।
// প্লাগইন ছাঁচে কোড থাকে না: শুধু ঘোষিত ক্ষমতা, হোস্ট-নিবন্ধিত
// হ্যান্ডলারের নামে বাঁধা হুক, আর ঘোষণামূলক কনফিগ-কাঠামো।
// সরাসরি ডেটাবেস, কাঁচা নেটওয়ার্ক, ফাইল, প্রসেস, গোপন তথ্য বা
// অর্থের ক্ষমতা কখনোই দেওয়া হয় না — নাম ধরে প্রত্যাখ্যান হয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// অনুমোদিত ক্ষমতা ও ঝুঁকির মাত্রা (plugin-sandbox-এর একই সীমানা)।
export const CAPABILITIES = Object.freeze({
  "site.read": { risk: "low" },
  "content.read": { risk: "low" },
  "media.read": { risk: "low" },
  "ui.block.render": { risk: "low" },
  "analytics.read.aggregate": { risk: "medium" },
  "storage.kv": { risk: "medium" },
  "content.write.draft": { risk: "high" },
  "notify.send": { risk: "high" },
});
// কখনোই নয়: নাম ধরে আলাদা ত্রুটিতে প্রত্যাখ্যান, যাতে ডেভেলপার
// সীমানা শেখেন, অনুমান না করেন।
export const NEVER_CAPABILITIES = Object.freeze([
  "db.direct", "db.read", "db.write", "network.raw", "network.fetch",
  "fs.read", "fs.write", "process.exec", "process.spawn", "env.read",
  "secrets.read", "payment.charge", "payment.refund", "identity.read",
  "identity.write", "tenant.cross", "plugin.read.other", "admin.act",
]);
export const CATEGORIES = Object.freeze([
  "content", "notice", "analytics", "media", "utility",
]);
export const CONFIG_TYPES = Object.freeze([
  "string", "number", "boolean", "enum",
]);
export const MAX_MANIFEST_BYTES = 16384;

const CODE_FIELDS = ["code", "script", "source", "eval", "command",
  "exec", "function", "handlerCode", "sql", "shell"];
const SECRET_FIELDS = ["secret", "password", "token", "apiKey",
  "api_key", "privateKey", "credential", "credentials"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const NAME = /^[a-z][a-z0-9_.]{2,63}$/;
const CONFIG_KEY = /^[a-z][a-zA-Z0-9_]{1,63}$/;

export const isObj = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;
export const byteLen = (v) =>
  Buffer.byteLength(JSON.stringify(v) ?? "", "utf8");

/** গভীর পরীক্ষা: কোড-ক্ষেত্র, গোপন-ক্ষেত্র, বিপজ্জনক চাবি ও ফাংশন
 *  যেকোনো স্তরে প্রত্যাখ্যান। */
export function assertClean(value, depth = 0) {
  if (depth > 8) fail("VALIDATION", 400);
  if (typeof value === "function") fail("CODE_NOT_ALLOWED", 422);
  if (Array.isArray(value)) {
    for (const v of value) assertClean(v, depth + 1);
    return;
  }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD", 400);
      if (CODE_FIELDS.includes(k)) fail("CODE_NOT_ALLOWED", 422);
      if (SECRET_FIELDS.includes(k)) fail("FORBIDDEN_FIELD", 400);
      assertClean(v, depth + 1);
    }
  }
}

export function validateCapabilities(list, { allowEmpty = false } = {}) {
  if (!Array.isArray(list) || (!allowEmpty && list.length === 0)
    || list.length > Object.keys(CAPABILITIES).length)
    fail("INVALID_MANIFEST", 422);
  const out = [];
  for (const c of list) {
    if (typeof c !== "string") fail("INVALID_MANIFEST", 422);
    if (NEVER_CAPABILITIES.includes(c)) fail("CAPABILITY_NEVER", 422);
    if (!Object.hasOwn(CAPABILITIES, c))
      fail("CAPABILITY_UNKNOWN", 422);
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

function validateConfigValue(field, value) {
  if (field.type === "string")
    return typeof value === "string" && value.length <= 500;
  if (field.type === "number")
    return typeof value === "number" && Number.isFinite(value);
  if (field.type === "boolean") return typeof value === "boolean";
  return field.options.includes(value); // enum
}

function validateConfigSchema(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 16)
    fail("INVALID_MANIFEST", 422);
  const seen = new Set();
  return list.map((f) => {
    if (!isObj(f) || !CONFIG_KEY.test(f.key ?? "")
      || !CONFIG_TYPES.includes(f.type) || seen.has(f.key)
      // গোপন তথ্যের নামে কনফিগ-চাবিও নয়: মান সংরক্ষণের পথই নেই।
      || /secret|password|token|api_?key|credential|private_?key/i
        .test(f.key))
      fail("INVALID_MANIFEST", 422);
    seen.add(f.key);
    const allowed = ["key", "type", "required", "default", "options",
      "labelBn", "labelEn"];
    for (const k of Object.keys(f))
      if (!allowed.includes(k)) fail("FORBIDDEN_FIELD", 400);
    const field = { key: f.key, type: f.type,
      required: f.required === true,
      labelBn: isText(f.labelBn, 1, 120) ? f.labelBn : null,
      labelEn: isText(f.labelEn, 1, 120) ? f.labelEn : null };
    if (f.type === "enum") {
      if (!Array.isArray(f.options) || f.options.length === 0
        || f.options.length > 16
        || f.options.some((o) => !isText(o, 1, 64))
        || new Set(f.options).size !== f.options.length)
        fail("INVALID_MANIFEST", 422);
      field.options = [...f.options];
    } else if (f.options !== undefined) fail("INVALID_MANIFEST", 422);
    if (f.default !== undefined) {
      if (!validateConfigValue(field, f.default))
        fail("INVALID_MANIFEST", 422);
      field.default = f.default;
    }
    return field;
  });
}

/** বসানোর সময় মালিকের দেওয়া কনফিগ-মান কাঠামোর বিপরীতে যাচাই। */
export function validateConfigValues(schema, values = {}) {
  if (!isObj(values)) fail("VALIDATION", 400);
  assertClean(values);
  const byKey = new Map(schema.map((f) => [f.key, f]));
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    const field = byKey.get(k);
    if (!field) fail("FORBIDDEN_FIELD", 400);
    if (!validateConfigValue(field, v)) fail("VALIDATION", 400);
    out[k] = v;
  }
  for (const f of schema) {
    if (out[f.key] === undefined && f.default !== undefined)
      out[f.key] = f.default;
    if (out[f.key] === undefined && f.required)
      fail("VALIDATION", 400);
  }
  return out;
}

const MANIFEST_FIELDS = ["slug", "version", "titleBn", "titleEn",
  "descriptionBn", "descriptionEn", "category",
  "declaredCapabilities", "hooks", "configSchema",
  "originalWorkAttestation", "sourceDeclaration"];

/** পুরো ঘোষণা যাচাই করে স্বাভাবিক (normalized) রূপ ফেরত দেয়।
 *  অজানা ক্ষেত্র প্রত্যাখ্যান — নীরবে উপেক্ষা নয়। */
export function validateManifest(body) {
  if (!isObj(body)) fail("INVALID_MANIFEST", 422);
  assertClean(body);
  if (byteLen(body) > MAX_MANIFEST_BYTES)
    fail("PAYLOAD_TOO_LARGE", 413);
  for (const k of Object.keys(body))
    if (!MANIFEST_FIELDS.includes(k)) fail("FORBIDDEN_FIELD", 400);
  if (!SLUG.test(body.slug ?? "")) fail("INVALID_MANIFEST", 422);
  if (!SEMVER.test(body.version ?? "")) fail("INVALID_MANIFEST", 422);
  if (!isText(body.titleBn, 2, 120) && !isText(body.titleEn, 2, 120))
    fail("INVALID_MANIFEST", 422);
  if (body.descriptionBn !== undefined
    && !isText(body.descriptionBn, 2, 1000)) fail("INVALID_MANIFEST", 422);
  if (body.descriptionEn !== undefined
    && !isText(body.descriptionEn, 2, 1000)) fail("INVALID_MANIFEST", 422);
  if (!CATEGORIES.includes(body.category))
    fail("INVALID_MANIFEST", 422);
  // মৌলিক কাজের ঘোষণা ও উৎস-বিবরণ ছাড়া ছাঁচই হয় না।
  if (body.originalWorkAttestation !== true
    || !isText(body.sourceDeclaration, 10, 500))
    fail("ATTESTATION_REQUIRED", 422);
  const caps = validateCapabilities(body.declaredCapabilities);
  if (!Array.isArray(body.hooks) || body.hooks.length === 0
    || body.hooks.length > 16) fail("INVALID_MANIFEST", 422);
  const hooks = body.hooks.map((h) => {
    if (!isObj(h) || !NAME.test(h.hook ?? "")
      || typeof h.handler !== "string" || !NAME.test(h.handler))
      fail("INVALID_MANIFEST", 422);
    for (const k of Object.keys(h))
      if (!["hook", "handler", "requires"].includes(k))
        fail("FORBIDDEN_FIELD", 400);
    const requires = validateCapabilities(h.requires ?? [],
      { allowEmpty: true });
    for (const c of requires)
      if (!caps.includes(c)) fail("CAPABILITY_NOT_DECLARED", 422);
    return { hook: h.hook, handler: h.handler, requires };
  });
  if (new Set(hooks.map((h) => h.hook)).size !== hooks.length)
    fail("INVALID_MANIFEST", 422);
  return {
    slug: body.slug, version: body.version,
    titleBn: isText(body.titleBn, 2, 120) ? body.titleBn : null,
    titleEn: isText(body.titleEn, 2, 120) ? body.titleEn : null,
    descriptionBn: body.descriptionBn ?? null,
    descriptionEn: body.descriptionEn ?? null,
    category: body.category,
    declaredCapabilities: caps,
    hooks,
    configSchema: validateConfigSchema(body.configSchema),
    originalWorkAttestation: true,
    sourceDeclaration: body.sourceDeclaration,
  };
}

/** কাঠামো-ছাপ: নাম/শিরোনাম/সংস্করণ বাদে কাঠামো। হুবহু মিল মানে
 *  নকল-সন্দেহ (প্রমাণ নয়) — পর্যালোচনা-বাধা বসে। */
export function templateFingerprint(m) {
  const canonical = {
    category: m.category,
    caps: [...m.declaredCapabilities].sort(),
    hooks: m.hooks.map((h) => ({
      hook: h.hook, handler: h.handler,
      requires: [...h.requires].sort(),
    })).sort((a, b) => a.hook.localeCompare(b.hook)),
    config: m.configSchema.map((f) => ({
      key: f.key, type: f.type, required: f.required,
      options: f.options ?? null,
      default: f.default ?? null,
    })).sort((a, b) => a.key.localeCompare(b.key)),
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical)).digest("hex");
}

export function compareVersion(a, b) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++)
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

const starter = (slug, category, titleBn, titleEn, descriptionBn,
  descriptionEn, declaredCapabilities, hooks, configSchema) => ({
  slug, version: "1.0.0", titleBn, titleEn, descriptionBn,
  descriptionEn, category, declaredCapabilities, hooks, configSchema,
  originalWorkAttestation: true,
  sourceDeclaration:
    "Platform-original starter template written for this system.",
});

// ছয়টি মৌলিক স্টার্টার ছাঁচ — সবই ঘোষণামূলক, নিজেদের লেখা,
// কোনো বাইরের ছাঁচের নকল নয়। হ্যান্ডলার হোস্টে যুক্ত না থাকলে
// আহ্বান সৎ HANDLER_UNBOUND-এ ব্যর্থ হয়।
export const STARTER_TEMPLATES = Object.freeze([
  starter("content-block-starter", "content",
    "বিষয়বস্তু ব্লক স্টার্টার", "Content block starter",
    "সাইটের বিষয়বস্তু থেকে একটি ব্লক পৃষ্ঠায় দেখানোর ছাঁচ।",
    "Starter for rendering a content block on a page.",
    ["site.read", "content.read", "ui.block.render"],
    [{ hook: "page.block.render", handler: "host.content_block",
      requires: ["content.read", "ui.block.render"] }],
    [{ key: "heading", type: "string", required: false,
      labelBn: "শিরোনাম", labelEn: "Heading" },
     { key: "maxItems", type: "number", required: false, default: 5,
      labelBn: "সর্বোচ্চ সংখ্যা", labelEn: "Maximum items" }]),
  starter("draft-helper-starter", "content",
    "খসড়া সহায়ক স্টার্টার", "Draft helper starter",
    "বিষয়বস্তু পড়ে খসড়া প্রস্তাব লেখার ছাঁচ।",
    "Starter for suggesting draft content from existing content.",
    ["content.read", "content.write.draft"],
    [{ hook: "content.draft.suggest", handler: "host.draft_helper",
      requires: ["content.read", "content.write.draft"] }],
    [{ key: "tone", type: "enum", required: false, default: "plain",
      options: ["plain", "formal"],
      labelBn: "ভঙ্গি", labelEn: "Tone" }]),
  starter("notice-digest-starter", "notice",
    "বিজ্ঞপ্তি সারসংক্ষেপ স্টার্টার", "Notice digest starter",
    "নতুন বিষয়বস্তুর সারসংক্ষেপ বিজ্ঞপ্তি পাঠানোর ছাঁচ।",
    "Starter for sending a digest notice of new content.",
    ["content.read", "notify.send"],
    [{ hook: "notice.digest.prepare", handler: "host.notice_digest",
      requires: ["content.read", "notify.send"] }],
    [{ key: "enabled", type: "boolean", required: false,
      default: true, labelBn: "চালু", labelEn: "Enabled" }]),
  starter("analytics-summary-starter", "analytics",
    "পরিসংখ্যান সারাংশ স্টার্টার", "Analytics summary starter",
    "সমষ্টিগত পরিসংখ্যানের সারাংশ ব্লক দেখানোর ছাঁচ।",
    "Starter for an aggregate analytics summary block.",
    ["analytics.read.aggregate", "ui.block.render"],
    [{ hook: "analytics.summary.render",
      handler: "host.analytics_summary",
      requires: ["analytics.read.aggregate", "ui.block.render"] }],
    [{ key: "range", type: "enum", required: true, default: "week",
      options: ["day", "week", "month"],
      labelBn: "সময়সীমা", labelEn: "Range" }]),
  starter("media-badge-starter", "media",
    "মিডিয়া ব্যাজ স্টার্টার", "Media badge starter",
    "মিডিয়ার ওপর ব্যাজ ব্লক দেখানোর ছাঁচ।",
    "Starter for a badge block over media.",
    ["media.read", "ui.block.render"],
    [{ hook: "media.badge.render", handler: "host.media_badge",
      requires: ["media.read", "ui.block.render"] }],
    [{ key: "badgeText", type: "string", required: true,
      labelBn: "ব্যাজের লেখা", labelEn: "Badge text" }]),
  starter("kv-counter-starter", "utility",
    "গণনা সংরক্ষণ স্টার্টার", "KV counter starter",
    "নিজের আলাদা জায়গায় গণনা রেখে ব্লকে দেখানোর ছাঁচ।",
    "Starter for an isolated counter shown in a block.",
    ["storage.kv", "ui.block.render"],
    [{ hook: "counter.increment", handler: "host.kv_counter",
      requires: ["storage.kv"] },
     { hook: "counter.render", handler: "host.kv_counter_render",
      requires: ["storage.kv", "ui.block.render"] }],
    [{ key: "label", type: "string", required: false,
      labelBn: "নাম", labelEn: "Label" }]),
].map((m) => Object.freeze(validateManifest(m))));
