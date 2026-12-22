// ধাপ ৫৫১ থিম চুক্তি: থিম ঘোষণামূলক — বিন্যাস, উপাদান, টোকেন ও সেটিংস-
// কাঠামো মাত্র। সার্ভার-কোড, স্ক্রিপ্ট, কাঁচা HTML/CSS, পেমেন্ট বা অনুমতির
// নিয়ম থিম কখনো পায় না। এটি স্যান্ডবক্সের সৎ সীমা: পূর্ণ স্বাধীন কোড
// চালানোর প্রতিশ্রুতি এখানে নেই, এবং এই যাচাই কোনো প্রক্রিয়া-বিচ্ছিন্নতা
// (process isolation) নয় — ঘোষণা ছাড়া কিছু চালানোই হয় না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const SITE_TYPES = Object.freeze([
  "institution", "course", "ebook", "shop", "creator", "community",
  "portfolio", "event", "general",
]);
export const REGIONS = Object.freeze([
  "header", "nav", "hero", "main", "sidebar", "footer", "banner",
]);
export const COMPONENT_TYPES = Object.freeze([
  "header", "footer", "nav", "hero", "banner", "card", "list",
  "text", "media", "button", "form_shell",
]);
export const SETTING_TYPES = Object.freeze([
  "color", "text", "boolean", "enum", "number", "url",
]);
const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
const ID = /^[a-z][a-z0-9_-]{1,39}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const TOKEN_NAME = /^--[a-z][a-z0-9-]{1,40}$/;
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const LENGTH = /^(?:0|\d+(?:\.\d+)?(?:px|rem|em|%))$/;
const FONT = /^[A-Za-z0-9 ,'-]{1,60}$/;
const FORBIDDEN_KEYS = new Set([
  "script", "scripts", "servercode", "server_code", "code", "html",
  "rawhtml", "raw_html", "css", "rawcss", "raw_css", "permissions",
  "payment", "payments", "priceoverride", "role", "roles", "tenantid",
  "tenant_id", "actorid", "actor_id", "ownerid", "owner_id", "status",
  "approved", "review", "entitlement", "onload", "onclick", "href_js",
]);
const DANGEROUS = /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|url\s*\(|expression\s*\(|@import|\.\.\/)/i;

export const parseVersion = (v) => {
  const m = typeof v === "string" && v.match(SEMVER);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};
export const compareVersion = (a, b) => {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) fail("VALIDATION", "version must be x.y.z");
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};

function scanForbidden(value, path, errors) {
  if (typeof value === "string") {
    if (DANGEROUS.test(value)) errors.push(`${path}: dangerous content is not allowed in a declarative theme`);
    return;
  }
  if (Array.isArray(value)) { value.forEach((v, i) => scanForbidden(v, `${path}[${i}]`, errors)); return; }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase())) errors.push(`${path}.${k}: field is not allowed in a theme manifest`);
      scanForbidden(v, `${path}.${k}`, errors);
    }
  }
}

const isText = (v, min, max) => typeof v === "string" && v.trim().length >= min && v.length <= max;

export function validateSettingValue(def, value) {
  switch (def.type) {
    case "color": return typeof value === "string" && HEX.test(value);
    case "text": return typeof value === "string" && value.length <= (def.maxLength ?? 120) && !/[<>]/.test(value);
    case "boolean": return typeof value === "boolean";
    case "enum": return Array.isArray(def.options) && def.options.includes(value);
    case "number":
      return Number.isFinite(value)
        && (def.min === undefined || value >= def.min)
        && (def.max === undefined || value <= def.max);
    case "url": {
      if (typeof value !== "string" || value.length > 300) return false;
      try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password; }
      catch { return false; }
    }
    default: return false;
  }
}

/** সেটিংস যাচাই + পূর্বনির্ধারিত মান মেলানো; অজানা চাবি প্রত্যাখ্যান। */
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
export function validateThemeManifest(m) {
  const errors = [];
  if (!m || typeof m !== "object" || Array.isArray(m))
    return { ok: false, errors: ["manifest must be an object"] };
  scanForbidden(m, "manifest", errors);
  if (typeof m.slug !== "string" || !SLUG.test(m.slug) || m.slug.includes("--") || m.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  if (!isText(m.nameBn, 2, 80) && !isText(m.nameEn, 2, 80))
    errors.push("nameBn or nameEn (2-80 chars) is required");
  if ((m.nameBn !== undefined && !isText(m.nameBn, 2, 80)) || (m.nameEn !== undefined && !isText(m.nameEn, 2, 80)))
    errors.push("names must be 2-80 chars");
  if (!parseVersion(m.version)) errors.push("version must be x.y.z");
  if (!["public", "private"].includes(m.visibility ?? "public"))
    errors.push("visibility must be public or private");
  if (m.originalWorkAttestation !== true)
    errors.push("originalWorkAttestation must be true: only original work may be submitted");
  if (!isText(m.sourceDeclaration, 10, 500))
    errors.push("sourceDeclaration (10-500 chars) must state how the theme was originally created");
  if (!isText(m.license, 2, 60)) errors.push("license is required");
  if (!parseVersion(m.minPlatformVersion)) errors.push("minPlatformVersion must be x.y.z");
  if (m.maxPlatformVersion !== undefined && m.maxPlatformVersion !== null) {
    if (!parseVersion(m.maxPlatformVersion)) errors.push("maxPlatformVersion must be x.y.z");
    else if (parseVersion(m.minPlatformVersion)
      && compareVersion(m.maxPlatformVersion, m.minPlatformVersion) < 0)
      errors.push("maxPlatformVersion must not be below minPlatformVersion");
  }
  if (!Array.isArray(m.supportedSiteTypes) || m.supportedSiteTypes.length === 0
    || m.supportedSiteTypes.some((t) => !SITE_TYPES.includes(t))
    || new Set(m.supportedSiteTypes).size !== m.supportedSiteTypes.length)
    errors.push(`supportedSiteTypes must be a unique non-empty subset of: ${SITE_TYPES.join(", ")}`);

  const layouts = Array.isArray(m.layouts) ? m.layouts : [];
  if (layouts.length < 1 || layouts.length > 12) errors.push("layouts must contain 1-12 entries");
  const layoutIds = new Set();
  for (const l of layouts) {
    if (!l || typeof l !== "object" || !ID.test(l.id ?? "")) { errors.push("each layout needs a valid id"); continue; }
    if (layoutIds.has(l.id)) errors.push(`duplicate layout id: ${l.id}`);
    layoutIds.add(l.id);
    if (!Array.isArray(l.regions) || l.regions.length === 0
      || l.regions.some((r) => !REGIONS.includes(r))
      || new Set(l.regions).size !== l.regions.length)
      errors.push(`layout ${l.id}: regions must be a unique non-empty subset of known regions`);
    if (Array.isArray(l.regions) && !l.regions.includes("main"))
      errors.push(`layout ${l.id}: a main region is required so content is never hidden by a theme`);
  }
  const components = Array.isArray(m.components) ? m.components : [];
  if (components.length < 1 || components.length > 40) errors.push("components must contain 1-40 entries");
  const compIds = new Set();
  for (const c of components) {
    if (!c || typeof c !== "object" || !ID.test(c.id ?? "")) { errors.push("each component needs a valid id"); continue; }
    if (compIds.has(c.id)) errors.push(`duplicate component id: ${c.id}`);
    compIds.add(c.id);
    if (!COMPONENT_TYPES.includes(c.type)) errors.push(`component ${c.id}: unknown type ${c.type}`);
    if (c.region !== undefined && !REGIONS.includes(c.region))
      errors.push(`component ${c.id}: unknown region ${c.region}`);
  }
  const templates = Array.isArray(m.templates) ? m.templates : [];
  if (templates.length < 1 || templates.length > 24) errors.push("templates must contain 1-24 entries");
  const tplIds = new Set();
  for (const t of templates) {
    if (!t || typeof t !== "object" || !ID.test(t.id ?? "")) { errors.push("each template needs a valid id"); continue; }
    if (tplIds.has(t.id)) errors.push(`duplicate template id: ${t.id}`);
    tplIds.add(t.id);
    if (!layoutIds.has(t.layoutId)) errors.push(`template ${t.id}: unknown layoutId ${t.layoutId}`);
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
  const schema = m.settingsSchema ?? [];
  if (!Array.isArray(schema) || schema.length > 30) errors.push("settingsSchema must be an array of at most 30 entries");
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
    if (typeof m.currency !== "string" || !/^[A-Z]{3}$/.test(m.currency))
      errors.push("currency must be ISO 4217 alpha-3 when priceMinor is set");
  }
  if (m.screenshotAltBn !== undefined && !isText(m.screenshotAltBn, 2, 160))
    errors.push("screenshotAltBn must be 2-160 chars");
  if (m.screenshotAltEn !== undefined && !isText(m.screenshotAltEn, 2, 160))
    errors.push("screenshotAltEn must be 2-160 chars");
  return { ok: errors.length === 0, errors };
}

const canonical = (v) => {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
};
/**
 * কাঠামোগত আঙুলছাপ: বিন্যাস/উপাদান/টোকেন/টেমপ্লেটের হুবহু মিল ধরতে।
 * সৎ সীমা: এটি নকল প্রমাণ করে না, শুধু পর্যালোচনায় পাঠায়; রঙ বদলে
 * নকল করা ধরার দাবি এখানে করা হয় না — সিদ্ধান্ত মানুষের পর্যালোচনায়।
 */
export function themeFingerprint(m) {
  const shape = canonical({
    layouts: m.layouts, components: m.components,
    tokens: m.tokens ?? {}, templates: m.templates,
  });
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex");
}

/** সাইটের সঙ্গে মিল: ধরন ও প্ল্যাটফর্ম-সংস্করণ দুটোই। */
export function checkCompatibility(manifest, site) {
  const reasons = [];
  if (!manifest.supportedSiteTypes.includes(site.siteType))
    reasons.push(`site type ${site.siteType} is not supported`);
  if (compareVersion(site.platformVersion, manifest.minPlatformVersion) < 0)
    reasons.push(`platform ${site.platformVersion} is below minimum ${manifest.minPlatformVersion}`);
  if (manifest.maxPlatformVersion
    && compareVersion(site.platformVersion, manifest.maxPlatformVersion) > 0)
    reasons.push(`platform ${site.platformVersion} is above maximum ${manifest.maxPlatformVersion}`);
  return { ok: reasons.length === 0, reasons };
}
