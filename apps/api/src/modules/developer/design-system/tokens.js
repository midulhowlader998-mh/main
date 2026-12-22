// ধাপ ৭০১ ডিজাইন চুক্তি: টোকেন ও উপাদান শুধু ঘোষণামূলক।
// অর্থভিত্তিক টোকেন-নাম (পৃষ্ঠ/লেখা/সীমানা/সফল/সতর্ক/বিপদ), তিন রূপ
// হালকা/গাঢ়/কাগজ। কোড, স্ক্রিপ্ট, কাঁচা HTML/CSS, বাইরের URL বা
// অনুমতি/পেমেন্টের নিয়ম এখানে ঢুকতে পারে না — ঘোষণা ছাড়া কিছু
// চালানোই হয় না, এটি কোনো প্রক্রিয়া-বিচ্ছিন্নতার দাবি নয়।
import { fail } from "./errors.js";

export const MODES = Object.freeze(["light", "dark", "paper"]);
export const COLOR_TOKENS = Object.freeze([
  "color.surface", "color.surface-muted", "color.text",
  "color.text-muted", "color.border", "color.brand",
  "color.on-brand", "color.success", "color.on-success",
  "color.warning", "color.on-warning", "color.danger",
  "color.on-danger", "color.focus",
]);
export const SHARED_TOKENS = Object.freeze([
  "space.xs", "space.sm", "space.md", "space.lg",
  "radius.sm", "radius.md", "radius.lg",
  "font.family-body", "font.size-body", "font.size-heading",
  "font.line-height-body", "size.touch-target",
  "size.content-max-width",
]);
// ভাড়াটে শুধু এই উপসেট বদলাতে পারে; কাঠামো/ব্যবধান/লেখার রং নয়।
export const TENANT_OVERRIDABLE = Object.freeze([
  "color.brand", "color.on-brand", "color.focus",
]);
export const COMPONENT_TYPES = Object.freeze([
  "button", "input", "select", "card", "table", "dialog",
  "navigation", "empty_state", "loading_state",
]);
export const COMPONENT_STATES = Object.freeze([
  "default", "hover", "focus", "disabled", "loading", "error",
]);
export const REQUIRED_COMPONENTS = COMPONENT_TYPES;
const INTERACTIVE = new Set(["button", "input", "select", "navigation"]);

const HEX = /^#[0-9a-fA-F]{6}$/;
const LENGTH = /^(?:0|\d+(?:\.\d+)?(?:px|rem|em|%))$/;
const FONT = /^[A-Za-z0-9 ,'-]{1,60}$/;
const ID = /^[a-z][a-z0-9_-]{1,39}$/;
const FORBIDDEN_KEYS = new Set([
  "script", "scripts", "servercode", "server_code", "code", "html",
  "rawhtml", "raw_html", "css", "rawcss", "raw_css", "permissions",
  "payment", "payments", "role", "roles", "tenantid", "tenant_id",
  "actorid", "actor_id", "status", "approved", "published",
  "onload", "onclick", "href", "src", "url", "logo", "logourl",
  "logo_url", "image", "fonturl", "font_url",
]);
const DANGEROUS = /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|url\s*\(|expression\s*\(|@import|https?:\/\/|\.\.\/)/i;

export function scanDeclarative(value, path = "design") {
  if (typeof value === "string") {
    if (DANGEROUS.test(value))
      fail("DECLARATIVE_ONLY", 422, { errors: [`${path}: dangerous content is not allowed`] });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => scanDeclarative(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase()))
        fail("DECLARATIVE_ONLY", 422, { errors: [`${path}.${k}: field is not allowed in a declarative design`] });
      scanDeclarative(v, `${path}.${k}`);
    }
}

export const DEFAULT_MODE_TOKENS = Object.freeze({
  light: Object.freeze({
    "color.surface": "#ffffff", "color.surface-muted": "#eef4f0",
    "color.text": "#14231b", "color.text-muted": "#3f5548",
    "color.border": "#5f7a6a", "color.brand": "#14532d",
    "color.on-brand": "#ffffff", "color.success": "#166534",
    "color.on-success": "#ffffff", "color.warning": "#92400e",
    "color.on-warning": "#ffffff", "color.danger": "#991b1b",
    "color.on-danger": "#ffffff", "color.focus": "#14532d",
  }),
  dark: Object.freeze({
    "color.surface": "#101613", "color.surface-muted": "#1a231e",
    "color.text": "#f2f7f4", "color.text-muted": "#c3d2c9",
    "color.border": "#8aa596", "color.brand": "#7fd6a4",
    "color.on-brand": "#0b2416", "color.success": "#86efac",
    "color.on-success": "#052e16", "color.warning": "#fcd34d",
    "color.on-warning": "#451a03", "color.danger": "#fca5a5",
    "color.on-danger": "#450a0a", "color.focus": "#7fd6a4",
  }),
  paper: Object.freeze({
    "color.surface": "#f7f0dd", "color.surface-muted": "#efe3c8",
    "color.text": "#2b2113", "color.text-muted": "#57452a",
    "color.border": "#7a6544", "color.brand": "#14532d",
    "color.on-brand": "#fff8e7", "color.success": "#166534",
    "color.on-success": "#ffffff", "color.warning": "#92400e",
    "color.on-warning": "#ffffff", "color.danger": "#991b1b",
    "color.on-danger": "#ffffff", "color.focus": "#14532d",
  }),
});
export const DEFAULT_SHARED_TOKENS = Object.freeze({
  "space.xs": "4px", "space.sm": "8px", "space.md": "16px",
  "space.lg": "24px", "radius.sm": "6px", "radius.md": "10px",
  "radius.lg": "16px", "font.family-body": "Hind Siliguri, Noto Sans Bengali, sans-serif",
  "font.size-body": "16px", "font.size-heading": "24px",
  "font.line-height-body": "1.6", "size.touch-target": "44px",
  "size.content-max-width": "72rem",
});

const comp = (type, nameBn, nameEn, states, tokenRefs) => ({
  id: type, type, nameBn, nameEn, states,
  tokenRefs, interactive: INTERACTIVE.has(type),
  labelRequired: INTERACTIVE.has(type),
  minTouchTargetPx: INTERACTIVE.has(type) ? 44 : null,
});
export const DEFAULT_COMPONENTS = Object.freeze([
  comp("button", "বোতাম", "Button",
    ["default", "hover", "focus", "disabled", "loading"],
    ["color.brand", "color.on-brand", "color.focus", "radius.md", "size.touch-target"]),
  comp("input", "লেখার ঘর", "Input",
    ["default", "focus", "disabled", "error"],
    ["color.surface", "color.text", "color.border", "color.focus", "radius.sm", "size.touch-target"]),
  comp("select", "বাছাই ঘর", "Select",
    ["default", "focus", "disabled", "error"],
    ["color.surface", "color.text", "color.border", "color.focus", "radius.sm", "size.touch-target"]),
  comp("card", "কার্ড", "Card", ["default", "hover"],
    ["color.surface", "color.surface-muted", "color.text", "color.border", "radius.lg", "space.md"]),
  comp("table", "টেবিল", "Table", ["default", "loading", "error"],
    ["color.surface", "color.surface-muted", "color.text", "color.text-muted", "color.border", "space.sm"]),
  comp("dialog", "ডায়ালগ", "Dialog", ["default", "focus", "loading", "error"],
    ["color.surface", "color.text", "color.border", "radius.lg", "space.lg"]),
  comp("navigation", "নেভিগেশন", "Navigation",
    ["default", "hover", "focus", "disabled"],
    ["color.surface", "color.text", "color.brand", "color.focus", "size.touch-target"]),
  comp("empty_state", "খালি অবস্থা", "Empty state", ["default"],
    ["color.surface-muted", "color.text-muted", "space.lg"]),
  comp("loading_state", "লোডিং অবস্থা", "Loading state", ["default", "loading"],
    ["color.surface-muted", "color.text-muted", "space.md"]),
]);

export const defaultDesign = () => ({
  modeTokens: structuredClone(DEFAULT_MODE_TOKENS),
  sharedTokens: { ...DEFAULT_SHARED_TOKENS },
  components: structuredClone(DEFAULT_COMPONENTS),
});

const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

export function validateTokenValue(name, value) {
  if (COLOR_TOKENS.includes(name))
    return typeof value === "string" && HEX.test(value);
  if (name === "font.family-body")
    return typeof value === "string" && FONT.test(value) && !DANGEROUS.test(value);
  if (name === "font.line-height-body")
    return typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)
      && Number(value) >= 1 && Number(value) <= 3;
  if (SHARED_TOKENS.includes(name))
    return typeof value === "string" && LENGTH.test(value);
  return false;
}

/** আংশিক টোকেন-বদল যাচাই; অজানা টোকেন বা ভুল মান প্রত্যাখ্যান। */
export function validateModeTokenPatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    fail("INVALID_TOKEN", 422);
  scanDeclarative(patch, "modeTokens");
  for (const [mode, tokens] of Object.entries(patch)) {
    if (!MODES.includes(mode)) fail("INVALID_TOKEN", 422, { errors: [`unknown mode: ${mode}`] });
    if (!tokens || typeof tokens !== "object" || Array.isArray(tokens))
      fail("INVALID_TOKEN", 422);
    for (const [name, value] of Object.entries(tokens))
      if (!COLOR_TOKENS.includes(name) || !validateTokenValue(name, value))
        fail("INVALID_TOKEN", 422, { errors: [`${mode}.${name}: must be a known colour token with a #rrggbb value`] });
  }
}
export function validateSharedTokenPatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    fail("INVALID_TOKEN", 422);
  scanDeclarative(patch, "sharedTokens");
  for (const [name, value] of Object.entries(patch))
    if (!SHARED_TOKENS.includes(name) || !validateTokenValue(name, value))
      fail("INVALID_TOKEN", 422, { errors: [`${name}: unknown shared token or invalid value`] });
}

export function validateComponents(components) {
  const errors = [];
  if (!Array.isArray(components) || components.length < 1 || components.length > 40)
    return ["components must contain 1-40 entries"];
  const ids = new Set(); const types = new Set();
  const knownTokens = new Set([...COLOR_TOKENS, ...SHARED_TOKENS]);
  for (const c of components) {
    if (!c || typeof c !== "object" || Array.isArray(c)) { errors.push("each component must be an object"); continue; }
    const allowed = ["id", "type", "nameBn", "nameEn", "states",
      "tokenRefs", "interactive", "labelRequired", "minTouchTargetPx"];
    for (const k of Object.keys(c))
      if (!allowed.includes(k)) errors.push(`component ${c.id ?? "?"}: unknown field ${k}`);
    if (!ID.test(c.id ?? "")) { errors.push("each component needs a valid id"); continue; }
    if (ids.has(c.id)) errors.push(`duplicate component id: ${c.id}`);
    ids.add(c.id);
    if (!COMPONENT_TYPES.includes(c.type)) errors.push(`component ${c.id}: unknown type ${c.type}`);
    else types.add(c.type);
    if (!isText(c.nameBn, 2, 80) || !isText(c.nameEn, 2, 80))
      errors.push(`component ${c.id}: nameBn and nameEn (2-80 chars) are required`);
    if (!Array.isArray(c.states) || !c.states.includes("default")
      || c.states.some((s) => !COMPONENT_STATES.includes(s))
      || new Set(c.states).size !== c.states.length)
      errors.push(`component ${c.id}: states must be a unique subset including default`);
    if (!Array.isArray(c.tokenRefs) || c.tokenRefs.length === 0
      || c.tokenRefs.some((t) => !knownTokens.has(t)))
      errors.push(`component ${c.id}: tokenRefs must name known tokens`);
    const interactive = INTERACTIVE.has(c.type);
    if (c.interactive !== interactive)
      errors.push(`component ${c.id}: interactive must be ${interactive} for type ${c.type}`);
    if (interactive) {
      if (!c.states?.includes("focus") || !c.states?.includes("disabled"))
        errors.push(`component ${c.id}: interactive components need focus and disabled states`);
      if (c.labelRequired !== true)
        errors.push(`component ${c.id}: interactive components need a label`);
      if (!Number.isInteger(c.minTouchTargetPx) || c.minTouchTargetPx < 44)
        errors.push(`component ${c.id}: touch target must be at least 44px`);
    } else if (c.minTouchTargetPx !== null && c.minTouchTargetPx !== undefined
      && (!Number.isInteger(c.minTouchTargetPx) || c.minTouchTargetPx < 44))
      errors.push(`component ${c.id}: touch target must be at least 44px or null`);
  }
  for (const t of REQUIRED_COMPONENTS)
    if (!types.has(t)) errors.push(`required component type missing: ${t}`);
  return errors;
}

// ---- WCAG বৈপরীত্য: আপেক্ষিক উজ্জ্বলতা থেকে অনুপাত ----
const channel = (v) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export function contrastRatio(fg, bg) {
  if (!HEX.test(fg ?? "") || !HEX.test(bg ?? "")) return null;
  const lum = (hex) => 0.2126 * channel(parseInt(hex.slice(1, 3), 16))
    + 0.7152 * channel(parseInt(hex.slice(3, 5), 16))
    + 0.0722 * channel(parseInt(hex.slice(5, 7), 16));
  const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}
export const CONTRAST_PAIRS = Object.freeze([
  ["color.text", "color.surface", 4.5],
  ["color.text", "color.surface-muted", 4.5],
  ["color.text-muted", "color.surface", 4.5],
  ["color.text-muted", "color.surface-muted", 4.5],
  ["color.on-brand", "color.brand", 4.5],
  ["color.on-success", "color.success", 4.5],
  ["color.on-warning", "color.warning", 4.5],
  ["color.on-danger", "color.danger", 4.5],
  ["color.brand", "color.surface", 3],
  ["color.focus", "color.surface", 3],
  ["color.border", "color.surface", 3],
]);

const lengthPx = (v) => {
  const m = typeof v === "string" && v.match(/^(\d+(?:\.\d+)?)(px|rem|em)$/);
  return m ? Number(m[1]) * (m[2] === "px" ? 1 : 16) : null;
};

/** প্রকাশ-গেটের পূর্ণ যাচাই: সম্পূর্ণতা, বৈপরীত্য, স্পর্শ-লক্ষ্য, উপাদান। */
export function evaluateGate(design) {
  const failures = []; let checks = 0;
  for (const mode of MODES) {
    const tokens = design?.modeTokens?.[mode] ?? {};
    for (const name of COLOR_TOKENS) {
      checks++;
      if (!validateTokenValue(name, tokens[name]))
        failures.push({ code: "MISSING_TOKEN", mode, token: name });
    }
    for (const [fg, bg, required] of CONTRAST_PAIRS) {
      checks++;
      const ratio = contrastRatio(tokens[fg], tokens[bg]);
      if (ratio === null || ratio < required)
        failures.push({ code: "CONTRAST", mode, foreground: fg,
          background: bg, ratio, required });
    }
  }
  const shared = design?.sharedTokens ?? {};
  for (const name of SHARED_TOKENS) {
    checks++;
    if (!validateTokenValue(name, shared[name]))
      failures.push({ code: "MISSING_TOKEN", mode: "shared", token: name });
  }
  checks += 3;
  if ((lengthPx(shared["size.touch-target"]) ?? 0) < 44)
    failures.push({ code: "TOUCH_TARGET", token: "size.touch-target",
      value: shared["size.touch-target"] ?? null, required: "44px" });
  if ((lengthPx(shared["font.size-body"]) ?? 0) < 14)
    failures.push({ code: "FONT_SIZE", token: "font.size-body",
      value: shared["font.size-body"] ?? null, required: "14px" });
  if (!(Number(shared["font.line-height-body"]) >= 1.4))
    failures.push({ code: "LINE_HEIGHT", token: "font.line-height-body",
      value: shared["font.line-height-body"] ?? null, required: "1.4" });
  const componentErrors = validateComponents(design?.components ?? []);
  checks += componentErrors.length ? 1 : REQUIRED_COMPONENTS.length;
  for (const e of componentErrors)
    failures.push({ code: "COMPONENT", detail: e });
  return { ok: failures.length === 0, checks, failures };
}

/** অনুপস্থিত টোকেনে নিরাপদ পূর্বনির্ধারিত মানে ফেরা (কখনো খালি নয়)। */
export function resolveModeTokens(mode, tokens = {}, overrides = {}) {
  const out = {};
  for (const name of COLOR_TOKENS) {
    const candidate = overrides[name] ?? tokens[name];
    out[name] = validateTokenValue(name, candidate)
      ? candidate : DEFAULT_MODE_TOKENS[mode][name];
  }
  return out;
}
export const cssVariables = (modeTokens, sharedTokens) => {
  const out = {};
  for (const [k, v] of Object.entries({ ...sharedTokens, ...modeTokens }))
    out[`--${k.replaceAll(".", "-")}`] = v;
  return out;
};
