// ধাপ ৬৭১ থিম ছাঁচের চুক্তি: স্টার্টার ছাঁচ পুরোপুরি ঘোষণামূলক —
// পৃষ্ঠা, অংশ, বিন্যাস, রঙের টোকেন ও সেটিংস-কাঠামো মাত্র। সার্ভার-কোড,
// স্ক্রিপ্ট, কাঁচা HTML/CSS, বাইরের ছবি/ঠিকানা, অনুমতি বা পেমেন্ট-নিয়ম
// ছাঁচ কখনো পায় না; অন্যের (বিশেষত পেইড) থিম হুবহু নকল করা এই
// মডিউলের পথ নয় — শুধু নিজের মৌলিক কাজ, ঘোষণাসহ। রঙের বৈপরীত্য
// (contrast) যাচাই হয় যাতে অপঠনযোগ্য পর্দা প্রকাশ না পায়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const CATEGORIES = Object.freeze([
  { code: "education", labelBn: "শিক্ষা", labelEn: "Education" },
  { code: "shop", labelBn: "দোকান", labelEn: "Shop" },
  { code: "portfolio", labelBn: "পরিচিতি", labelEn: "Portfolio" },
  { code: "community", labelBn: "সম্প্রদায়", labelEn: "Community" },
  { code: "creator", labelBn: "স্রষ্টা", labelEn: "Creator" },
  { code: "business", labelBn: "ব্যবসা", labelEn: "Business" },
  { code: "event", labelBn: "অনুষ্ঠান", labelEn: "Event" },
  { code: "general", labelBn: "সাধারণ", labelEn: "General" },
]);
export const CATEGORY_CODES = Object.freeze(CATEGORIES.map((c) => c.code));
export const SITE_TYPES = Object.freeze([
  "institution", "course", "ebook", "shop", "creator", "community",
  "portfolio", "event", "general",
]);
export const REGIONS = Object.freeze([
  "header", "nav", "hero", "main", "sidebar", "footer", "banner",
]);
export const SECTION_TYPES = Object.freeze([
  "hero", "text", "cards", "list", "gallery", "call_to_action",
  "form_shell", "faq", "notice",
]);
export const SETTING_TYPES = Object.freeze([
  "color", "text", "boolean", "enum", "number",
]);
const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
const ID = /^[a-z][a-z0-9_-]{1,39}$/;
const PAGE_PATH = /^\/(?:[a-z0-9][a-z0-9-]*)(?:\/[a-z0-9][a-z0-9-]*)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const TOKEN_NAME = /^--[a-z][a-z0-9-]{1,40}$/;
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const LENGTH = /^(?:0|\d+(?:\.\d+)?(?:px|rem|em|%))$/;
const FONT = /^[A-Za-z0-9 ,'-]{1,60}$/;
const ALLOWED_KEYS = new Set([
  "slug", "nameBn", "nameEn", "descriptionBn", "descriptionEn", "category",
  "version", "visibility", "originalWorkAttestation", "sourceDeclaration",
  "license", "siteTypes", "minPlatformVersion", "maxPlatformVersion",
  "priceMinor", "currency", "pages", "layout", "tokens", "contrastPairs",
  "settingsSchema", "screenshotAltBn", "screenshotAltEn",
]);
const FORBIDDEN_KEYS = new Set([
  "script", "scripts", "servercode", "server_code", "code", "html",
  "rawhtml", "raw_html", "css", "rawcss", "raw_css", "permissions",
  "payment", "payments", "role", "roles", "tenantid", "tenant_id",
  "actorid", "actor_id", "ownerid", "owner_id", "status", "approved",
  "review", "entitlement", "onload", "onclick", "imageurl", "image_url",
  "externalurl", "external_url", "src", "href", "action", "formaction",
]);
const DANGEROUS = /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|url\s*\(|expression\s*\(|@import|https?:\/\/|\.\.\/)/i;

export const parseVersion = (v) => {
  const m = typeof v === "string" && v.match(SEMVER);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
export const compareVersion = (a, b) => {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) fail("VALIDATION", "version must be x.y.z");
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

function scanForbidden(value, path, errors) {
  if (typeof value === "string") {
    if (DANGEROUS.test(value))
      errors.push(`${path}: dangerous or external content is not allowed in a declarative template`);
    return;
  }
  if (Array.isArray(value)) { value.forEach((v, i) => scanForbidden(v, `${path}[${i}]`, errors)); return; }
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase()))
        errors.push(`${path}.${k}: field is not allowed in a template manifest`);
      scanForbidden(v, `${path}.${k}`, errors);
    }
}

/** WCAG আপেক্ষিক উজ্জ্বলতা থেকে বৈপরীত্য অনুপাত (শুধু #rgb/#rrggbb)। */
export function contrastRatio(fg, bg) {
  const lum = (hex) => {
    let h = hex.slice(1);
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    const [r, g, b] = [0, 2, 4].map((i) => {
      const s = parseInt(h.slice(i, i + 2), 16) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

export function validateSettingValue(def, value) {
  switch (def.type) {
    case "color": return typeof value === "string" && HEX.test(value);
    case "text":
      return typeof value === "string" && value.length <= (def.maxLength ?? 120)
        && !/[<>]/.test(value) && !DANGEROUS.test(value);
    case "boolean": return typeof value === "boolean";
    case "enum": return Array.isArray(def.options) && def.options.includes(value);
    case "number":
      return Number.isFinite(value)
        && (def.min === undefined || value >= def.min)
        && (def.max === undefined || value <= def.max);
    default: return false;
  }
}
export function resolveSettings(schema, provided = {}) {
  if (!provided || typeof provided !== "object" || Array.isArray(provided))
    fail("INVALID_SETTINGS", "settings must be an object");
  const defs = new Map((schema ?? []).map((d) => [d.key, d]));
  for (const key of Object.keys(provided))
    if (!defs.has(key)) fail("INVALID_SETTINGS", `unknown setting: ${key}`);
  const out = {};
  for (const def of schema ?? []) {
    const value = Object.hasOwn(provided, def.key) ? provided[def.key] : def.default;
    if (!validateSettingValue(def, value))
      fail("INVALID_SETTINGS", `invalid value for setting: ${def.key}`);
    out[def.key] = value;
  }
  return out;
}

/** ঘোষণাপত্র যাচাই। {ok, errors} ফেরে; খারাপ ইনপুটে ছোড়ে না। */
export function validateTemplateManifest(m) {
  const errors = [];
  if (!m || typeof m !== "object" || Array.isArray(m))
    return { ok: false, errors: ["manifest must be an object"] };
  scanForbidden(m, "manifest", errors);
  for (const k of Object.keys(m))
    if (!ALLOWED_KEYS.has(k)) errors.push(`manifest.${k}: unknown field`);
  if (typeof m.slug !== "string" || !SLUG.test(m.slug) || m.slug.includes("--") || m.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  if (["screen", "categories", "sites", "admin"].includes(m.slug))
    errors.push("slug is reserved for the template routes");
  if (!isText(m.nameBn, 2, 80) && !isText(m.nameEn, 2, 80))
    errors.push("nameBn or nameEn (2-80 chars) is required");
  for (const f of ["nameBn", "nameEn"])
    if (m[f] !== undefined && !isText(m[f], 2, 80)) errors.push(`${f} must be 2-80 chars`);
  for (const f of ["descriptionBn", "descriptionEn"])
    if (m[f] !== undefined && !isText(m[f], 2, 300)) errors.push(`${f} must be 2-300 chars`);
  if (!CATEGORY_CODES.includes(m.category))
    errors.push(`category must be one of: ${CATEGORY_CODES.join(", ")}`);
  if (!parseVersion(m.version)) errors.push("version must be x.y.z");
  if (!["public", "private"].includes(m.visibility ?? "public"))
    errors.push("visibility must be public or private");
  if (m.originalWorkAttestation !== true)
    errors.push("originalWorkAttestation must be true: only original work may be submitted, never a copy of another (including paid) theme");
  if (!isText(m.sourceDeclaration, 10, 500))
    errors.push("sourceDeclaration (10-500 chars) must state how the template was originally created");
  if (!isText(m.license, 2, 60)) errors.push("license is required");
  if (!parseVersion(m.minPlatformVersion)) errors.push("minPlatformVersion must be x.y.z");
  if (m.maxPlatformVersion !== undefined && m.maxPlatformVersion !== null) {
    if (!parseVersion(m.maxPlatformVersion)) errors.push("maxPlatformVersion must be x.y.z");
    else if (parseVersion(m.minPlatformVersion)
      && compareVersion(m.maxPlatformVersion, m.minPlatformVersion) < 0)
      errors.push("maxPlatformVersion must not be below minPlatformVersion");
  }
  if (!Array.isArray(m.siteTypes) || m.siteTypes.length === 0
    || m.siteTypes.some((t) => !SITE_TYPES.includes(t))
    || new Set(m.siteTypes).size !== m.siteTypes.length)
    errors.push(`siteTypes must be a unique non-empty subset of: ${SITE_TYPES.join(", ")}`);

  const layout = m.layout && typeof m.layout === "object" && !Array.isArray(m.layout) ? m.layout : null;
  if (!layout) errors.push("layout object is required");
  else {
    if (!Array.isArray(layout.regions) || layout.regions.length === 0
      || layout.regions.some((r) => !REGIONS.includes(r))
      || new Set(layout.regions).size !== layout.regions.length)
      errors.push("layout.regions must be a unique non-empty subset of known regions");
    else if (!layout.regions.includes("main"))
      errors.push("layout.regions must include main so content is never hidden by a template");
    if (layout.mobileStack !== true)
      errors.push("layout.mobileStack must be true: sections stack on small screens");
    for (const k of Object.keys(layout))
      if (!["regions", "mobileStack", "maxWidth"].includes(k))
        errors.push(`layout.${k}: unknown field`);
    if (layout.maxWidth !== undefined
      && !(typeof layout.maxWidth === "string" && LENGTH.test(layout.maxWidth)))
      errors.push("layout.maxWidth must be a plain length");
  }

  const pages = Array.isArray(m.pages) ? m.pages : [];
  if (pages.length < 1 || pages.length > 12) errors.push("pages must contain 1-12 entries");
  const pageIds = new Set(), pagePaths = new Set();
  for (const p of pages) {
    if (!p || typeof p !== "object" || !ID.test(p.id ?? "")) { errors.push("each page needs a valid id"); continue; }
    if (pageIds.has(p.id)) errors.push(`duplicate page id: ${p.id}`);
    pageIds.add(p.id);
    if (typeof p.path !== "string" || (p.path !== "/" && !PAGE_PATH.test(p.path)))
      errors.push(`page ${p.id}: path must be a plain relative path`);
    else if (pagePaths.has(p.path)) errors.push(`duplicate page path: ${p.path}`);
    else pagePaths.add(p.path);
    if (!isText(p.titleBn, 1, 120) && !isText(p.titleEn, 1, 120))
      errors.push(`page ${p.id}: titleBn or titleEn is required`);
    for (const k of Object.keys(p))
      if (!["id", "path", "titleBn", "titleEn", "sections"].includes(k))
        errors.push(`page ${p.id}.${k}: unknown field`);
    const sections = Array.isArray(p.sections) ? p.sections : [];
    if (sections.length < 1 || sections.length > 12)
      errors.push(`page ${p.id}: sections must contain 1-12 entries`);
    const secIds = new Set();
    for (const s of sections) {
      if (!s || typeof s !== "object" || !ID.test(s.id ?? "")) { errors.push(`page ${p.id}: each section needs a valid id`); continue; }
      if (secIds.has(s.id)) errors.push(`page ${p.id}: duplicate section id: ${s.id}`);
      secIds.add(s.id);
      if (!SECTION_TYPES.includes(s.type))
        errors.push(`page ${p.id} section ${s.id}: unknown type ${s.type}`);
      for (const f of ["headingBn", "headingEn"])
        if (s[f] !== undefined && !isText(s[f], 1, 160))
          errors.push(`page ${p.id} section ${s.id}: ${f} must be 1-160 chars`);
      for (const k of Object.keys(s))
        if (!["id", "type", "headingBn", "headingEn"].includes(k))
          errors.push(`page ${p.id} section ${s.id}.${k}: unknown field`);
    }
  }

  const tokens = m.tokens ?? {};
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)
    || Object.keys(tokens).length > 60)
    errors.push("tokens must be an object with at most 60 entries");
  else for (const [k, v] of Object.entries(tokens)) {
    if (!TOKEN_NAME.test(k)) { errors.push(`invalid token name: ${k}`); continue; }
    if (typeof v !== "string" || !(HEX.test(v) || LENGTH.test(v) || FONT.test(v))
      || /[;{}<>]/.test(v))
      errors.push(`token ${k}: value must be a colour, length or font name only`);
  }
  const pairs = Array.isArray(m.contrastPairs) ? m.contrastPairs : null;
  if (!pairs || pairs.length < 1 || pairs.length > 12)
    errors.push("contrastPairs must contain 1-12 entries so readability is proven, not assumed");
  else for (const pair of pairs) {
    if (!pair || typeof pair !== "object"
      || !TOKEN_NAME.test(pair.foreground ?? "") || !TOKEN_NAME.test(pair.background ?? ""))
      { errors.push("each contrast pair needs foreground and background token names"); continue; }
    const fg = tokens?.[pair.foreground], bg = tokens?.[pair.background];
    if (typeof fg !== "string" || !HEX.test(fg) || typeof bg !== "string" || !HEX.test(bg))
      { errors.push(`contrast pair ${pair.foreground}/${pair.background}: both tokens must be hex colours`); continue; }
    const min = pair.largeText === true ? 3 : 4.5;
    if (contrastRatio(fg, bg) < min)
      errors.push(`contrast pair ${pair.foreground} on ${pair.background} is below ${min}:1 and would be unreadable`);
  }

  const schema = m.settingsSchema ?? [];
  if (!Array.isArray(schema) || schema.length > 30)
    errors.push("settingsSchema must be an array of at most 30 entries");
  const keys = new Set();
  for (const d of Array.isArray(schema) ? schema : []) {
    if (!d || typeof d !== "object" || !ID.test(d.key ?? "")) { errors.push("each setting needs a valid key"); continue; }
    if (keys.has(d.key)) errors.push(`duplicate setting key: ${d.key}`);
    keys.add(d.key);
    if (!SETTING_TYPES.includes(d.type)) { errors.push(`setting ${d.key}: unknown type ${d.type}`); continue; }
    if (d.type === "enum" && (!Array.isArray(d.options) || d.options.length < 2
      || d.options.some((o) => !isText(o, 1, 40))))
      errors.push(`setting ${d.key}: enum needs at least 2 text options`);
    if (d.type === "text" && d.maxLength !== undefined
      && (!Number.isInteger(d.maxLength) || d.maxLength < 1 || d.maxLength > 500))
      errors.push(`setting ${d.key}: maxLength must be 1-500`);
    if (d.type === "number" && d.min !== undefined && d.max !== undefined && d.min > d.max)
      errors.push(`setting ${d.key}: min must not exceed max`);
    if (!Object.hasOwn(d, "default") || !validateSettingValue(d, d.default))
      errors.push(`setting ${d.key}: a valid default is required`);
  }
  if (m.priceMinor !== undefined && m.priceMinor !== null) {
    if (!Number.isInteger(m.priceMinor) || m.priceMinor < 0)
      errors.push("priceMinor must be a non-negative integer (minor units)");
    if (Number.isInteger(m.priceMinor) && m.priceMinor > 0
      && (typeof m.currency !== "string" || !/^[A-Z]{3}$/.test(m.currency)))
      errors.push("currency must be ISO 4217 alpha-3 when priceMinor is positive");
  }
  for (const f of ["screenshotAltBn", "screenshotAltEn"])
    if (m[f] !== undefined && !isText(m[f], 2, 160)) errors.push(`${f} must be 2-160 chars`);
  return { ok: errors.length === 0, errors };
}

const canonical = (v) => {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
};
/**
 * কাঠামোগত আঙুলছাপ: নাম, লেখা ও রঙ বাদে শুধু কাঠামো — পৃষ্ঠা ও
 * অংশের ক্রম, বিন্যাস, টোকেনের নাম, সেটিংসের ধরন। তাই শুধু রঙ বা
 * নাম বদলে অন্যের ছাঁচ তুললেও মিল ধরা পড়ে ও নকল-আটক লাগে। সৎ
 * সীমা: মিল নকল প্রমাণ করে না (সাধারণ কাঠামো মিলতেই পারে), শুধু
 * মানুষের পর্যালোচনায় আটকে রাখে; সিদ্ধান্ত পর্যালোচকের।
 */
export function templateFingerprint(m) {
  const shape = canonical({
    category: m.category,
    pages: (m.pages ?? []).map((p) => (p.sections ?? []).map((s) => s.type)),
    layout: m.layout,
    tokenNames: Object.keys(m.tokens ?? {}).sort(),
    contrastPairs: (m.contrastPairs ?? []).map(
      (p) => `${p.foreground}>${p.background}:${p.largeText === true}`),
    settings: (m.settingsSchema ?? []).map((d) => `${d.key}:${d.type}`),
  });
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex");
}
export function checkCompatibility(manifest, site) {
  const reasons = [];
  if (!manifest.siteTypes.includes(site.siteType))
    reasons.push(`site type ${site.siteType} is not supported`);
  if (compareVersion(site.platformVersion, manifest.minPlatformVersion) < 0)
    reasons.push(`platform ${site.platformVersion} is below minimum ${manifest.minPlatformVersion}`);
  if (manifest.maxPlatformVersion
    && compareVersion(site.platformVersion, manifest.maxPlatformVersion) > 0)
    reasons.push(`platform ${site.platformVersion} is above maximum ${manifest.maxPlatformVersion}`);
  return { ok: reasons.length === 0, reasons };
}
