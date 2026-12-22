// ধাপ ৬০১ মিনি-অ্যাপ চুক্তি: শুধু ঘোষণামূলক কাঠামো — পৃষ্ঠা, উপাদান,
// ক্রিয়া ও তথ্য-বাঁধাই, সব অনুমোদিত তালিকার ভিতরে। কোড/স্ক্রিপ্ট/eval,
// কাঁচা HTML/CSS, বাইরের ঠিকানা বা যথেচ্ছ নেটওয়ার্ক ডাক এখানে নেই।
// সৎ সীমা: এটি প্রক্রিয়া-বিচ্ছিন্নতা নয়; চালানোর ব্যবস্থা আলাদা পোর্ট,
// অযুক্ত থাকলে সেবা সৎভাবে ব্যর্থ হয় — ঘোষণা ছাড়া কিছু চালানোই হয় না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const COMPONENT_TYPES = Object.freeze([
  "heading", "text", "card", "list", "button", "form_shell", "media",
  "divider", "badge", "progress",
]);
export const ACTION_TYPES = Object.freeze([
  "navigate", "submit_form", "refresh_binding", "show_message", "go_back",
]);
export const BINDING_SOURCES = Object.freeze([
  "app_storage", "tenant_public_profile", "catalog_items", "own_records",
]);
export const BINDING_MODES = Object.freeze(["read", "write_own"]);
export const VISIBILITIES = Object.freeze(["public", "private"]);
export const MAX_MANIFEST_BYTES = 65536;

const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
const ID = /^[a-z][a-z0-9_-]{1,39}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// কোড-ক্ষেত্র: নেস্টেড যেকোনো স্তরে এলেই আলাদা কোডে প্রত্যাখ্যান।
const CODE_KEYS = new Set([
  "code", "script", "scripts", "eval", "command", "exec", "function",
  "handlercode", "handler_code", "servercode", "server_code", "source_code",
  "html", "rawhtml", "raw_html", "css", "rawcss", "raw_css", "wasm",
  "bytecode", "url", "href", "src", "endpoint", "webhook", "fetch",
]);
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DANGEROUS_TEXT =
  /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|\beval\s*\(|expression\s*\(|@import)/i;

const TOP_KEYS = new Set([
  "slug", "nameBn", "nameEn", "version", "visibility",
  "originalWorkAttestation", "sourceDeclaration", "license",
  "entryPageId", "pages", "components", "actions", "dataBindings",
]);
const PAGE_KEYS = new Set(["id", "titleBn", "titleEn", "componentIds"]);
const COMPONENT_KEYS = new Set([
  "id", "type", "labelBn", "labelEn", "variant", "bindingId", "actionId",
]);
const ACTION_KEYS = new Set(["id", "type", "targetPageId", "bindingId", "messageBn", "messageEn"]);
const BINDING_KEYS = new Set(["id", "source", "mode"]);
const VARIANTS = new Set(["primary", "secondary", "plain", "accent", "muted"]);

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

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

/** কোড-ক্ষেত্র/বিপজ্জনক চাবি/লেখা স্ক্যান। {codeFields, dangerous} ফেরে। */
export function scanForbidden(value, depth = 0, acc = { codeFields: [], dangerous: [] }) {
  if (depth > 10) { acc.dangerous.push("nested too deep"); return acc; }
  if (typeof value === "string") {
    if (DANGEROUS_TEXT.test(value)) acc.dangerous.push("dangerous text content");
    return acc;
  }
  if (typeof value === "function") { acc.codeFields.push("function value"); return acc; }
  if (Array.isArray(value)) { for (const v of value) scanForbidden(v, depth + 1, acc); return acc; }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) acc.dangerous.push(`dangerous key: ${k}`);
      else if (CODE_KEYS.has(k.toLowerCase())) acc.codeFields.push(k);
      scanForbidden(v, depth + 1, acc);
    }
  }
  return acc;
}

function checkKeys(obj, allowed, path, errors) {
  for (const k of Object.keys(obj))
    if (!allowed.has(k)) errors.push(`${path}: unknown field ${k}`);
}

/** ঘোষণাপত্র যাচাই। {ok, errors} ফেরে; খারাপ ইনপুটে ছোড়ে না। */
export function validateMiniAppManifest(m) {
  const errors = [];
  if (!isObj(m)) return { ok: false, errors: ["manifest must be an object"] };
  if (Buffer.byteLength(JSON.stringify(m) ?? "", "utf8") > MAX_MANIFEST_BYTES)
    errors.push("manifest exceeds the byte limit");
  checkKeys(m, TOP_KEYS, "manifest", errors);
  if (typeof m.slug !== "string" || !SLUG.test(m.slug) || m.slug.includes("--") || m.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  if (!isText(m.nameBn, 2, 80) && !isText(m.nameEn, 2, 80))
    errors.push("nameBn or nameEn (2-80 chars) is required");
  if ((m.nameBn !== undefined && !isText(m.nameBn, 2, 80))
    || (m.nameEn !== undefined && !isText(m.nameEn, 2, 80)))
    errors.push("names must be 2-80 chars");
  if (!parseVersion(m.version)) errors.push("version must be x.y.z");
  if (!VISIBILITIES.includes(m.visibility ?? "public"))
    errors.push("visibility must be public or private");
  if (m.originalWorkAttestation !== true)
    errors.push("originalWorkAttestation must be true: only original work may be submitted");
  if (!isText(m.sourceDeclaration, 10, 500))
    errors.push("sourceDeclaration (10-500 chars) must state how the mini-app was originally created");
  if (!isText(m.license, 2, 60)) errors.push("license is required");

  // তথ্য-বাঁধাই আগে, যাতে উপাদান/ক্রিয়ার ইশারা মেলানো যায়।
  const bindings = Array.isArray(m.dataBindings) ? m.dataBindings : [];
  if (m.dataBindings !== undefined && !Array.isArray(m.dataBindings))
    errors.push("dataBindings must be an array");
  if (bindings.length > 40) errors.push("dataBindings must contain at most 40 entries");
  const bindingIds = new Set();
  for (const b of bindings) {
    if (!isObj(b) || !ID.test(b.id ?? "")) { errors.push("each data binding needs a valid id"); continue; }
    checkKeys(b, BINDING_KEYS, `binding ${b.id}`, errors);
    if (bindingIds.has(b.id)) errors.push(`duplicate binding id: ${b.id}`);
    bindingIds.add(b.id);
    if (!BINDING_SOURCES.includes(b.source))
      errors.push(`binding ${b.id}: source must be one of ${BINDING_SOURCES.join(", ")}`);
    if (!BINDING_MODES.includes(b.mode))
      errors.push(`binding ${b.id}: mode must be read or write_own`);
    if (b.mode === "write_own" && b.source !== "app_storage" && b.source !== "own_records")
      errors.push(`binding ${b.id}: write_own is only for app_storage or own_records`);
  }

  const components = Array.isArray(m.components) ? m.components : [];
  if (components.length < 1 || components.length > 60)
    errors.push("components must contain 1-60 entries");
  const componentIds = new Set();
  for (const c of components) {
    if (!isObj(c) || !ID.test(c.id ?? "")) { errors.push("each component needs a valid id"); continue; }
    checkKeys(c, COMPONENT_KEYS, `component ${c.id}`, errors);
    if (componentIds.has(c.id)) errors.push(`duplicate component id: ${c.id}`);
    componentIds.add(c.id);
    if (!COMPONENT_TYPES.includes(c.type))
      errors.push(`component ${c.id}: type must be one of ${COMPONENT_TYPES.join(", ")}`);
    if ((c.labelBn !== undefined && !isText(c.labelBn, 1, 160))
      || (c.labelEn !== undefined && !isText(c.labelEn, 1, 160)))
      errors.push(`component ${c.id}: labels must be 1-160 chars`);
    if (c.variant !== undefined && !VARIANTS.has(c.variant))
      errors.push(`component ${c.id}: unknown variant ${c.variant}`);
    if (c.bindingId !== undefined && !bindingIds.has(c.bindingId))
      errors.push(`component ${c.id}: unknown bindingId ${c.bindingId}`);
  }

  const pages = Array.isArray(m.pages) ? m.pages : [];
  if (pages.length < 1 || pages.length > 24) errors.push("pages must contain 1-24 entries");
  const pageIds = new Set();
  for (const p of pages) {
    if (!isObj(p) || !ID.test(p.id ?? "")) { errors.push("each page needs a valid id"); continue; }
    checkKeys(p, PAGE_KEYS, `page ${p.id}`, errors);
    if (pageIds.has(p.id)) errors.push(`duplicate page id: ${p.id}`);
    pageIds.add(p.id);
    if ((p.titleBn !== undefined && !isText(p.titleBn, 1, 120))
      || (p.titleEn !== undefined && !isText(p.titleEn, 1, 120)))
      errors.push(`page ${p.id}: titles must be 1-120 chars`);
    if (!Array.isArray(p.componentIds) || p.componentIds.length === 0 || p.componentIds.length > 40)
      errors.push(`page ${p.id}: componentIds must contain 1-40 entries`);
    else for (const cid of p.componentIds)
      if (!componentIds.has(cid)) errors.push(`page ${p.id}: unknown componentId ${cid}`);
  }
  if (!pageIds.has(m.entryPageId))
    errors.push("entryPageId must name one of the declared pages");

  const actions = Array.isArray(m.actions) ? m.actions : [];
  if (m.actions !== undefined && !Array.isArray(m.actions))
    errors.push("actions must be an array");
  if (actions.length > 40) errors.push("actions must contain at most 40 entries");
  const actionIds = new Set();
  for (const a of actions) {
    if (!isObj(a) || !ID.test(a.id ?? "")) { errors.push("each action needs a valid id"); continue; }
    checkKeys(a, ACTION_KEYS, `action ${a.id}`, errors);
    if (actionIds.has(a.id)) errors.push(`duplicate action id: ${a.id}`);
    actionIds.add(a.id);
    if (!ACTION_TYPES.includes(a.type))
      errors.push(`action ${a.id}: type must be one of ${ACTION_TYPES.join(", ")}`);
    if (a.type === "navigate" && !pageIds.has(a.targetPageId))
      errors.push(`action ${a.id}: navigate needs a declared targetPageId`);
    if (a.targetPageId !== undefined && a.type !== "navigate")
      errors.push(`action ${a.id}: targetPageId is only for navigate`);
    if ((a.type === "submit_form" || a.type === "refresh_binding") && !bindingIds.has(a.bindingId))
      errors.push(`action ${a.id}: ${a.type} needs a declared bindingId`);
    if (a.bindingId !== undefined && !bindingIds.has(a.bindingId))
      errors.push(`action ${a.id}: unknown bindingId ${a.bindingId}`);
    if (a.type === "show_message" && !isText(a.messageBn, 1, 240) && !isText(a.messageEn, 1, 240))
      errors.push(`action ${a.id}: show_message needs messageBn or messageEn`);
    if ((a.messageBn !== undefined && !isText(a.messageBn, 1, 240))
      || (a.messageEn !== undefined && !isText(a.messageEn, 1, 240)))
      errors.push(`action ${a.id}: messages must be 1-240 chars`);
  }
  // উপাদানের ক্রিয়া-ইশারা ঘোষিত ক্রিয়ার ভিতরেই থাকবে।
  for (const c of components)
    if (isObj(c) && c.actionId !== undefined && !actionIds.has(c.actionId))
      errors.push(`component ${c.id}: unknown actionId ${c.actionId}`);

  return { ok: errors.length === 0, errors };
}

/**
 * কাঠামোগত আঙুলছাপ: পৃষ্ঠা-ক্রমে উপাদানের ধরন, ক্রিয়ার ধরন ও
 * বাঁধাইয়ের উৎস/ধরন। নাম/লেবেল/আইডি বদলালেও হুবহু কাঠামো-মিল ধরা
 * পড়ে। সৎ সীমা: এটি নকল প্রমাণ করে না, শুধু পর্যালোচনায় পাঠায়;
 * সিদ্ধান্ত মানুষের পর্যালোচনায়।
 */
export function miniAppFingerprint(m) {
  const typeOf = new Map((m.components ?? []).map((c) => [c.id, c.type]));
  const shape = {
    pages: (m.pages ?? []).map((p) =>
      (p.componentIds ?? []).map((cid) => typeOf.get(cid) ?? "?")),
    actions: (m.actions ?? []).map((a) => a.type).sort(),
    bindings: (m.dataBindings ?? []).map((b) => `${b.source}:${b.mode}`).sort(),
  };
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex");
}
