// ধাপ ৭২১ খসড়া ছবির চুক্তি: খসড়া পুরোপুরি ঘোষণামূলক — পর্দা,
// উপাদান, মোবাইল ও ডেস্কটপ রূপ, বাংলা ও ইংরেজি লেবেল এবং
// প্রস্তুত/খালি/লোডিং/ত্রুটি অবস্থা মাত্র। ছবি, স্ক্রিনশট, স্ক্রিপ্ট,
// কাঁচা HTML/CSS বা বাইরের ঠিকানা খসড়া কখনো পায় না; নমুনা লেখা
// আসল তথ্যের আকারের হবে, বানানো সংখ্যা বা ভুয়া সাফল্যের দাবি নয়।
// ছবি তোলা/আপলোডের পোর্ট অসংযুক্ত — সেটি সেবা স্তরে সৎ ৫০৩।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const CHANGE_KINDS = Object.freeze([
  { code: "new_screen", labelBn: "নতুন পর্দা", labelEn: "New screen", mockupRequired: true },
  { code: "layout_change", labelBn: "বিন্যাস বদল", labelEn: "Layout change", mockupRequired: true },
  { code: "new_flow", labelBn: "নতুন প্রবাহ", labelEn: "New flow", mockupRequired: true },
  { code: "major_change", labelBn: "বড় পরিবর্তন", labelEn: "Major change", mockupRequired: true },
  { code: "minor_copy", labelBn: "ছোট লেখা বদল", labelEn: "Minor copy change", mockupRequired: false },
]);
export const CHANGE_KIND_CODES = Object.freeze(CHANGE_KINDS.map((c) => c.code));
export const COMPONENT_TYPES = Object.freeze([
  "header", "nav", "hero", "text", "card", "list", "table_cards",
  "form", "input", "button", "dialog", "banner", "image_placeholder",
  "chart_placeholder", "footer", "tabs", "search", "pagination",
  "empty_state", "loading_state", "error_state",
]);
export const INTERACTIVE_TYPES = Object.freeze([
  "nav", "input", "button", "tabs", "search", "pagination",
]);
export const SCREEN_STATES = Object.freeze(["ready", "empty", "loading", "error"]);
export const VIEWPORT_KINDS = Object.freeze(["mobile", "desktop"]);
export const VERSION_STATUSES = Object.freeze([
  "draft", "in_review", "approved", "rejected", "superseded", "archived",
]);
export const RESERVED_SLUGS = Object.freeze(["screen", "criteria", "gate-check", "admin"]);

const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
const ID = /^[a-z][a-z0-9_-]{1,39}$/;
const TARGET_KEY = /^[a-z][a-z0-9_-]{1,39}(?:\/[a-z][a-z0-9_-]{1,39}){0,2}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ALLOWED_KEYS = new Set([
  "slug", "version", "titleBn", "titleEn", "purposeBn", "purposeEn",
  "changeKind", "targetKey", "screens",
]);
const FORBIDDEN_KEYS = new Set([
  "script", "scripts", "servercode", "server_code", "code", "html",
  "rawhtml", "raw_html", "css", "rawcss", "raw_css", "image", "images",
  "imageurl", "image_url", "screenshot", "screenshoturl", "screenshot_url",
  "externalurl", "external_url", "src", "href", "action", "formaction",
  "tenantid", "tenant_id", "actorid", "actor_id", "ownerid", "owner_id",
  "role", "roles", "status", "approved", "approverid", "approver_id",
  "review", "permission", "permissions", "payment", "payments",
  "onload", "onclick", "verified", "live",
]);
const DANGEROUS = /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|url\s*\(|expression\s*\(|@import|https?:\/\/|\.\.\/)/i;
// ভুয়া সাফল্য/সংখ্যার দাবি নমুনা লেখায় চলবে না: খসড়া আকার দেখায়,
// ফলাফলের প্রতিশ্রুতি নয়।
const FAKE_CLAIM = /(১০০%|100%|\bguaranteed\b|নিশ্চিত সাফল্য|payment successful|পেমেন্ট সফল|verified success)/i;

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
      errors.push(`${path}: dangerous or external content is not allowed in a declarative mockup`);
    else if (FAKE_CLAIM.test(value))
      errors.push(`${path}: fake success or guaranteed-result claims are not allowed in sample copy`);
    return;
  }
  if (Array.isArray(value)) { value.forEach((v, i) => scanForbidden(v, `${path}[${i}]`, errors)); return; }
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase()))
        errors.push(`${path}.${k}: field is not allowed in a mockup specification`);
      scanForbidden(v, `${path}.${k}`, errors);
    }
}

/** ঘোষণা যাচাই। {ok, errors} ফেরে; খারাপ ইনপুটে ছোড়ে না। */
export function validateMockupSpec(m) {
  const errors = [];
  if (!m || typeof m !== "object" || Array.isArray(m))
    return { ok: false, errors: ["specification must be an object"] };
  scanForbidden(m, "spec", errors);
  for (const k of Object.keys(m))
    if (!ALLOWED_KEYS.has(k)) errors.push(`spec.${k}: unknown field`);
  if (typeof m.slug !== "string" || !SLUG.test(m.slug) || m.slug.includes("--") || m.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  if (RESERVED_SLUGS.includes(m.slug)) errors.push("slug is reserved for the mockup routes");
  if (!parseVersion(m.version)) errors.push("version must be x.y.z");
  for (const f of ["titleBn", "titleEn"])
    if (!isText(m[f], 2, 120)) errors.push(`${f} (2-120 chars) is required: both Bangla and English titles`);
  for (const f of ["purposeBn", "purposeEn"])
    if (m[f] !== undefined && !isText(m[f], 2, 300)) errors.push(`${f} must be 2-300 chars`);
  if (!CHANGE_KIND_CODES.includes(m.changeKind))
    errors.push(`changeKind must be one of: ${CHANGE_KIND_CODES.join(", ")}`);
  if (typeof m.targetKey !== "string" || !TARGET_KEY.test(m.targetKey))
    errors.push("targetKey must be a plain module/screen key such as shop/checkout");

  const screens = Array.isArray(m.screens) ? m.screens : [];
  if (screens.length < 1 || screens.length > 12) errors.push("screens must contain 1-12 entries");
  const screenIds = new Set();
  for (const s of screens) {
    if (!s || typeof s !== "object" || !ID.test(s.id ?? "")) { errors.push("each screen needs a valid id"); continue; }
    if (screenIds.has(s.id)) errors.push(`duplicate screen id: ${s.id}`);
    screenIds.add(s.id);
    for (const f of ["titleBn", "titleEn"])
      if (!isText(s[f], 1, 160)) errors.push(`screen ${s.id}: ${f} is required (Bangla and English)`);
    for (const k of Object.keys(s))
      if (!["id", "titleBn", "titleEn", "viewports", "states", "components"].includes(k))
        errors.push(`screen ${s.id}.${k}: unknown field`);

    // মোবাইল ও ডেস্কটপ দুই রূপই বাধ্যতামূলক; মোবাইলে স্তূপ হতে হবে।
    const viewports = Array.isArray(s.viewports) ? s.viewports : [];
    const kinds = viewports.map((v) => v?.kind);
    if (viewports.length !== 2 || !VIEWPORT_KINDS.every((k) => kinds.includes(k)))
      errors.push(`screen ${s.id}: viewports must contain exactly mobile and desktop`);
    for (const v of viewports) {
      if (!v || typeof v !== "object") { errors.push(`screen ${s.id}: viewport must be an object`); continue; }
      for (const k of Object.keys(v))
        if (!["kind", "widthPx", "mobileStack"].includes(k))
          errors.push(`screen ${s.id} viewport.${k}: unknown field`);
      if (v.kind === "mobile") {
        if (!Number.isInteger(v.widthPx) || v.widthPx < 320 || v.widthPx > 480)
          errors.push(`screen ${s.id}: mobile widthPx must be 320-480`);
        if (v.mobileStack !== true)
          errors.push(`screen ${s.id}: mobile viewport must declare mobileStack true`);
      }
      if (v.kind === "desktop"
        && (!Number.isInteger(v.widthPx) || v.widthPx < 1024 || v.widthPx > 3840))
        errors.push(`screen ${s.id}: desktop widthPx must be 1024-3840`);
    }
    // প্রস্তুত, খালি, লোডিং ও ত্রুটি — চার অবস্থাই খসড়ায় থাকবে।
    const states = Array.isArray(s.states) ? s.states : [];
    if (!SCREEN_STATES.every((st) => states.includes(st))
      || states.some((st) => !SCREEN_STATES.includes(st))
      || new Set(states).size !== states.length)
      errors.push(`screen ${s.id}: states must contain exactly ready, empty, loading and error`);

    const components = Array.isArray(s.components) ? s.components : [];
    if (components.length < 1 || components.length > 40)
      errors.push(`screen ${s.id}: components must contain 1-40 entries`);
    const compIds = new Set();
    for (const c of components) {
      if (!c || typeof c !== "object" || !ID.test(c.id ?? "")) {
        errors.push(`screen ${s.id}: each component needs a valid id`); continue;
      }
      if (compIds.has(c.id)) errors.push(`screen ${s.id}: duplicate component id: ${c.id}`);
      compIds.add(c.id);
      if (!COMPONENT_TYPES.includes(c.type))
        errors.push(`screen ${s.id} component ${c.id}: unknown type ${c.type}`);
      for (const f of ["labelBn", "labelEn"])
        if (!isText(c[f], 1, 200))
          errors.push(`screen ${s.id} component ${c.id}: ${f} is required (Bangla and English, long text included)`);
      for (const k of Object.keys(c))
        if (!["id", "type", "labelBn", "labelEn", "sampleBn", "sampleEn", "touchTargetPx"].includes(k))
          errors.push(`screen ${s.id} component ${c.id}.${k}: unknown field`);
      for (const f of ["sampleBn", "sampleEn"])
        if (c[f] !== undefined && !isText(c[f], 1, 300))
          errors.push(`screen ${s.id} component ${c.id}: ${f} must be 1-300 chars`);
      if (INTERACTIVE_TYPES.includes(c.type)
        && (!Number.isInteger(c.touchTargetPx) || c.touchTargetPx < 44))
        errors.push(`screen ${s.id} component ${c.id}: interactive touchTargetPx must be at least 44`);
      if (c.touchTargetPx !== undefined
        && (!Number.isInteger(c.touchTargetPx) || c.touchTargetPx < 1 || c.touchTargetPx > 200))
        errors.push(`screen ${s.id} component ${c.id}: touchTargetPx must be 1-200`);
    }
  }
  return { ok: errors.length === 0, errors };
}

const canonical = (v) => {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
};
/** ঘোষণার আঙুলছাপ: হুবহু একই ঘোষণা চেনা ও সংস্করণ তুলনার ভিত্তি। */
export function specFingerprint(m) {
  return createHash("sha256").update(JSON.stringify(canonical(m))).digest("hex");
}

/** দুই সংস্করণের পাশাপাশি তুলনা: শুধু ঘোষণার পার্থক্য, ছবি নয়। */
export function diffSpecs(from, to) {
  const fromScreens = new Map((from.screens ?? []).map((s) => [s.id, s]));
  const toScreens = new Map((to.screens ?? []).map((s) => [s.id, s]));
  const screensAdded = [...toScreens.keys()].filter((id) => !fromScreens.has(id));
  const screensRemoved = [...fromScreens.keys()].filter((id) => !toScreens.has(id));
  const screensChanged = [];
  for (const [id, a] of fromScreens) {
    const b = toScreens.get(id);
    if (!b) continue;
    const aComp = new Map((a.components ?? []).map((c) => [c.id, c]));
    const bComp = new Map((b.components ?? []).map((c) => [c.id, c]));
    const entry = {
      screenId: id,
      titleChanged: a.titleBn !== b.titleBn || a.titleEn !== b.titleEn,
      componentsAdded: [...bComp.keys()].filter((cid) => !aComp.has(cid)),
      componentsRemoved: [...aComp.keys()].filter((cid) => !bComp.has(cid)),
      componentsChanged: [...aComp.keys()].filter((cid) => bComp.has(cid)
        && JSON.stringify(canonical(aComp.get(cid))) !== JSON.stringify(canonical(bComp.get(cid)))),
    };
    if (entry.titleChanged || entry.componentsAdded.length
      || entry.componentsRemoved.length || entry.componentsChanged.length)
      screensChanged.push(entry);
  }
  return {
    fromVersion: from.version, toVersion: to.version,
    titleChanged: from.titleBn !== to.titleBn || from.titleEn !== to.titleEn,
    changeKindChanged: from.changeKind !== to.changeKind,
    targetKeyChanged: from.targetKey !== to.targetKey,
    screensAdded, screensRemoved, screensChanged,
    isScreenshot: false,
    noteBn: "এটি ঘোষণার তুলনা; কোনো ছবি বা স্ক্রিনশট নয়।",
    noteEn: "This is a specification comparison; it is not an image or screenshot.",
  };
}
