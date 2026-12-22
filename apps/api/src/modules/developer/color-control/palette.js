// ধাপ ৭০৬ রং নিয়ন্ত্রণের চুক্তি। রং শুধু অর্থভিত্তিক টোকেনে থাকে:
// পৃষ্ঠ, লেখা, ব্র্যান্ড, অবস্থা ও চার্ট। কাঁচা CSS, স্ক্রিপ্ট, বাইরের
// ঠিকানা বা এলোমেলো টোকেন নাম প্যালেটে ঢোকে না — মান শুধু #rgb বা
// #rrggbb। বৈপরীত্য WCAG আপেক্ষিক উজ্জ্বলতার আসল সূত্রে গোনা হয়;
// গেট অগোল করা অনুপাতে, তাই ৪.৪৯৯ দেখতে ৪.৫০ হলেও পাস নয়।
// রং-অন্ধ সতর্কতা তিন ধরনের দৃষ্টি-অনুকরণে (আনুমানিক ম্যাট্রিক্স)
// জোড়া রঙের Lab দূরত্ব মেপে আসে — এটি সতর্কতা, চিকিৎসা-দাবি নয়;
// অবস্থা বোঝাতে রঙের পাশাপাশি আইকন ও লেখা বাধ্যতামূলক।
import { fail } from "./errors.js";

export const MODES = Object.freeze([
  { code: "light", labelBn: "হালকা", labelEn: "Light" },
  { code: "dark", labelBn: "গাঢ়", labelEn: "Dark" },
  { code: "paper", labelBn: "কাগজ", labelEn: "Paper" },
]);
export const MODE_CODES = Object.freeze(MODES.map((m) => m.code));

const T = (code, labelBn, labelEn, group) => ({ code, labelBn, labelEn, group });
export const TOKENS = Object.freeze([
  T("surface", "পৃষ্ঠ", "Surface", "surface"),
  T("surface-muted", "ম্লান পৃষ্ঠ", "Muted surface", "surface"),
  T("ink", "লেখা", "Text", "text"),
  T("ink-muted", "ম্লান লেখা", "Muted text", "text"),
  T("border", "সীমানা", "Border", "surface"),
  T("primary", "মূল ব্র্যান্ড", "Primary brand", "brand"),
  T("on-primary", "মূল ব্র্যান্ডের ওপরের লেখা", "Text on primary", "brand"),
  T("secondary", "সহায়ক ব্র্যান্ড", "Secondary brand", "brand"),
  T("on-secondary", "সহায়ক ব্র্যান্ডের ওপরের লেখা", "Text on secondary", "brand"),
  T("success", "সফল", "Success", "status"),
  T("on-success", "সফলের ওপরের লেখা", "Text on success", "status"),
  T("warning", "সতর্ক", "Warning", "status"),
  T("on-warning", "সতর্কের ওপরের লেখা", "Text on warning", "status"),
  T("danger", "বিপদ", "Danger", "status"),
  T("on-danger", "বিপদের ওপরের লেখা", "Text on danger", "status"),
  T("info", "তথ্য", "Info", "status"),
  T("on-info", "তথ্যের ওপরের লেখা", "Text on info", "status"),
  T("link", "লিংক", "Link", "brand"),
  T("focus", "ফোকাস", "Focus", "brand"),
  T("chart-1", "চার্ট ১", "Chart 1", "chart"),
  T("chart-2", "চার্ট ২", "Chart 2", "chart"),
  T("chart-3", "চার্ট ৩", "Chart 3", "chart"),
  T("chart-4", "চার্ট ৪", "Chart 4", "chart"),
  T("chart-5", "চার্ট ৫", "Chart 5", "chart"),
  T("chart-6", "চার্ট ৬", "Chart 6", "chart"),
]);
export const TOKEN_CODES = Object.freeze(TOKENS.map((t) => t.code));
/** প্রতিষ্ঠান শুধু এই উপসেট বদলাতে পারে; বাকি টোকেন প্যালেটের। */
export const BRAND_TOKENS = Object.freeze([
  "primary", "on-primary", "secondary", "on-secondary", "link", "focus",
]);
export const STATUS_TOKENS = Object.freeze(["success", "warning", "danger", "info"]);
export const CHART_TOKENS = Object.freeze(
  ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-6"]);
/** চার্টে রঙের পাশাপাশি প্যাটার্ন ও সরাসরি লেবেল বাধ্যতামূলক। */
export const CHART_PATTERNS = Object.freeze([
  "solid", "diagonal", "dots", "cross", "horizontal", "vertical",
]);

const P = (foreground, background, required) => ({ foreground, background, required });
export const CONTRAST_PAIRS = Object.freeze([
  P("ink", "surface", 4.5), P("ink", "surface-muted", 4.5),
  P("ink-muted", "surface", 4.5), P("ink-muted", "surface-muted", 4.5),
  P("on-primary", "primary", 4.5), P("on-secondary", "secondary", 4.5),
  P("on-success", "success", 4.5), P("on-warning", "warning", 4.5),
  P("on-danger", "danger", 4.5), P("on-info", "info", 4.5),
  P("link", "surface", 4.5),
  P("primary", "surface", 3), P("secondary", "surface", 3),
  P("focus", "surface", 3), P("border", "surface", 3),
  ...CHART_TOKENS.map((c) => P(c, "surface", 3)),
]);

export const DEFAULT_STATUS_INDICATORS = Object.freeze({
  success: { icon: "check-circle", labelBn: "সফল", labelEn: "Success" },
  warning: { icon: "alert-triangle", labelBn: "সতর্কতা", labelEn: "Warning" },
  danger: { icon: "x-circle", labelBn: "বিপদ", labelEn: "Danger" },
  info: { icon: "info-circle", labelBn: "তথ্য", labelEn: "Info" },
});

const light = {
  surface: "#ffffff", "surface-muted": "#eef3f0", ink: "#14201a",
  "ink-muted": "#44554c", border: "#6b7a70", primary: "#0b5d3b",
  "on-primary": "#ffffff", secondary: "#7a3b00", "on-secondary": "#ffffff",
  success: "#146c2e", "on-success": "#ffffff", warning: "#f2c94c",
  "on-warning": "#3d2e00", danger: "#b3261e", "on-danger": "#ffffff",
  info: "#175cd3", "on-info": "#ffffff", link: "#0b5d3b", focus: "#175cd3",
  "chart-1": "#0072b2", "chart-2": "#d55e00", "chart-3": "#009e73",
  "chart-4": "#cc79a7", "chart-5": "#8a6d00", "chart-6": "#9b5de5",
};
const dark = {
  surface: "#101613", "surface-muted": "#1b2420", ink: "#f5f5f0",
  "ink-muted": "#c9d4cc", border: "#8fa398", primary: "#7fd1a8",
  "on-primary": "#0b2e1f", secondary: "#f0a35e", "on-secondary": "#2e1a00",
  success: "#4ade80", "on-success": "#052e16", warning: "#fde047",
  "on-warning": "#3d2e00", danger: "#fca5a5", "on-danger": "#4a0d08",
  info: "#93c5fd", "on-info": "#0a2a5e", link: "#7fd1a8", focus: "#ffd166",
  "chart-1": "#4cc9f0", "chart-2": "#f0a35e", "chart-3": "#7fd1a8",
  "chart-4": "#ffb4ab", "chart-5": "#ffd166", "chart-6": "#c792ea",
};
const paper = {
  surface: "#f7f0dd", "surface-muted": "#efe4c8", ink: "#241f16",
  "ink-muted": "#5c5142", border: "#7d6f57", primary: "#0b5d3b",
  "on-primary": "#ffffff", secondary: "#7a3b00", "on-secondary": "#ffffff",
  success: "#146c2e", "on-success": "#ffffff", warning: "#f2c94c",
  "on-warning": "#3d2e00", danger: "#b3261e", "on-danger": "#ffffff",
  info: "#175cd3", "on-info": "#ffffff", link: "#0b5d3b", focus: "#175cd3",
  "chart-1": "#0072b2", "chart-2": "#d55e00", "chart-3": "#146c2e",
  "chart-4": "#9b5de5", "chart-5": "#8a6d00", "chart-6": "#bc6c25",
};
export const DEFAULT_MODES = Object.freeze({ light, dark, paper });

/** নিজেদের তিনটি মৌলিক স্টার্টার; এগুলোও একই গেট পেরোবে। */
export const STARTER_PALETTES = Object.freeze([
  {
    slug: "starter-bottle-green", nameBn: "বোতল-সবুজ শুরু", nameEn: "Bottle Green Starter",
    descriptionBn: "সবুজ ব্র্যান্ড, হালকা গাঢ় ও কাগজ রূপসহ।",
    descriptionEn: "Green brand with light, dark and paper modes.",
    visibility: "public", modes: DEFAULT_MODES,
  },
  {
    slug: "starter-deep-blue", nameBn: "গভীর নীল শুরু", nameEn: "Deep Blue Starter",
    descriptionBn: "নীল ব্র্যান্ড, হালকা গাঢ় ও কাগজ রূপসহ।",
    descriptionEn: "Blue brand with light, dark and paper modes.",
    visibility: "public",
    modes: {
      light: { ...light, primary: "#0b4f8a", link: "#0b4f8a", secondary: "#5b21b6" },
      dark: { ...dark, primary: "#7dd3fc", "on-primary": "#082f49", link: "#7dd3fc" },
      paper: { ...paper, primary: "#0b4f8a", link: "#0b4f8a", secondary: "#5b21b6" },
    },
  },
  {
    slug: "starter-warm-earth", nameBn: "উষ্ণ মাটি শুরু", nameEn: "Warm Earth Starter",
    descriptionBn: "মাটির রঙের ব্র্যান্ড, হালকা গাঢ় ও কাগজ রূপসহ।",
    descriptionEn: "Earth-toned brand with light, dark and paper modes.",
    visibility: "public",
    modes: {
      light: { ...light, primary: "#7a3b00", link: "#7a3b00", secondary: "#606c38" },
      dark: { ...dark, primary: "#f0a35e", "on-primary": "#2e1a00", link: "#f0a35e" },
      paper: { ...paper, primary: "#7a3b00", link: "#7a3b00", secondary: "#606c38" },
    },
  },
]);
export const starterPalettes = () => structuredClone(STARTER_PALETTES);

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const isHexColor = (v) => typeof v === "string" && HEX.test(v);
export function normalizeHex(v) {
  if (!isHexColor(v)) fail("INVALID_COLOR", `not a plain hex colour: ${String(v).slice(0, 40)}`, 422);
  let h = v.slice(1).toLowerCase();
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return `#${h}`;
}
const rgbOf = (hex) => {
  const h = normalizeHex(hex).slice(1);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
};
/** WCAG ২.x আপেক্ষিক উজ্জ্বলতা। */
export function relativeLuminance(hex) {
  const [r, g, b] = rgbOf(hex).map((s) =>
    s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** আসল বৈপরীত্য অনুপাত, অগোল করা। কালো/সাদা = ২১, একই রং = ১। */
export function contrastRatio(foreground, background) {
  const [a, b] = [relativeLuminance(foreground), relativeLuminance(background)]
    .sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}
export const roundRatio = (r) => Math.round(r * 100) / 100;

export function checkContrastPair(foreground, background, { largeText = false } = {}) {
  const fg = normalizeHex(foreground), bg = normalizeHex(background);
  const ratio = contrastRatio(fg, bg);
  const required = largeText ? 3 : 4.5;
  return {
    foreground: fg, background: bg, largeText: largeText === true,
    ratio: roundRatio(ratio), required,
    aa: ratio >= required, aaa: ratio >= (largeText ? 4.5 : 7),
    pass: ratio >= required,
  };
}

// দৃষ্টি-অনুকরণের আনুমানিক ম্যাট্রিক্স (sRGB জায়গায়)। সতর্কতার জন্য,
// কোনো নির্দিষ্ট মানুষের দৃষ্টির দাবি নয়।
const SIMULATIONS = Object.freeze({
  protanopia: [[0.567, 0.433, 0], [0.558, 0.442, 0], [0, 0.242, 0.758]],
  deuteranopia: [[0.625, 0.375, 0], [0.7, 0.3, 0], [0, 0.3, 0.7]],
  tritanopia: [[0.95, 0.05, 0], [0, 0.433, 0.567], [0, 0.475, 0.525]],
});
export const VISION_TYPES = Object.freeze(Object.keys(SIMULATIONS));
const VISION_LABELS = {
  protanopia: { bn: "লাল-অন্ধত্ব (প্রোটান)", en: "Protanopia (red-blind)" },
  deuteranopia: { bn: "সবুজ-অন্ধত্ব (ডিউটান)", en: "Deuteranopia (green-blind)" },
  tritanopia: { bn: "নীল-অন্ধত্ব (ট্রাইটান)", en: "Tritanopia (blue-blind)" },
};
function labOf([r, g, b]) {
  const lin = [r, g, b].map((s) =>
    s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
  const x = (0.4124 * lin[0] + 0.3576 * lin[1] + 0.1805 * lin[2]) / 0.95047;
  const y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  const z = (0.0193 * lin[0] + 0.1192 * lin[1] + 0.9505 * lin[2]) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const deltaE = (a, b) => {
  const [x, y] = [labOf(a), labOf(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
const simulate = (hex, vision) => {
  const c = rgbOf(hex), m = SIMULATIONS[vision];
  return m.map((row) => row.reduce((sum, v, i) => sum + v * c[i], 0));
};
/** দুই রঙের অনুকরণ-দূরত্ব (Lab ΔE)। ছোট মানে গুলিয়ে যাওয়ার ঝুঁকি। */
export function simulatedDistance(a, b, vision) {
  if (!SIMULATIONS[vision]) fail("VALIDATION", `unknown vision type: ${vision}`);
  return deltaE(simulate(a, vision), simulate(b, vision));
}
export const COLORBLIND_WARN_BELOW = 15;
export const NEAR_IDENTICAL_BELOW = 12;

/**
 * রং-অন্ধ ও অর্থ-সংঘর্ষ সতর্কতা। অবস্থা ও চার্ট জোড়া অনুকরণে
 * গুলিয়ে গেলে, আর মূল/সহায়ক রং অবস্থা-রঙের প্রায় হুবহু হলে।
 */
export function colorblindWarnings(modes) {
  const warnings = [];
  const tokenLabel = (code) => TOKENS.find((t) => t.code === code);
  const checkPair = (mode, a, b, group) => {
    const [ca, cb] = [modes[mode][a], modes[mode][b]];
    const original = deltaE(rgbOf(ca), rgbOf(cb));
    if (original < NEAR_IDENTICAL_BELOW) {
      warnings.push({
        code: "NEAR_IDENTICAL", mode, tokens: [a, b], group,
        vision: null, distance: roundRatio(original),
        labelBn: `${tokenLabel(a).labelBn} ও ${tokenLabel(b).labelBn} প্রায় একই রং; অর্থ গুলিয়ে যেতে পারে।`,
        labelEn: `${tokenLabel(a).labelEn} and ${tokenLabel(b).labelEn} are nearly the same colour; meanings may be confused.`,
      });
      return;
    }
    for (const vision of VISION_TYPES) {
      const d = simulatedDistance(ca, cb, vision);
      if (d < COLORBLIND_WARN_BELOW)
        warnings.push({
          code: "COLORBLIND_CONFUSION", mode, tokens: [a, b], group,
          vision, distance: roundRatio(d),
          labelBn: `${VISION_LABELS[vision].bn} দৃষ্টিতে ${tokenLabel(a).labelBn} ও ${tokenLabel(b).labelBn} গুলিয়ে যেতে পারে; আইকন, লেখা বা প্যাটার্ন দিয়ে আলাদা করুন।`,
          labelEn: `Under ${VISION_LABELS[vision].en}, ${tokenLabel(a).labelEn} and ${tokenLabel(b).labelEn} may be confused; separate them with icons, labels or patterns.`,
        });
    }
  };
  for (const mode of MODE_CODES) {
    if (!modes[mode]) continue;
    for (let i = 0; i < STATUS_TOKENS.length; i++)
      for (let j = i + 1; j < STATUS_TOKENS.length; j++)
        checkPair(mode, STATUS_TOKENS[i], STATUS_TOKENS[j], "status");
    for (let i = 0; i < CHART_TOKENS.length; i++)
      for (let j = i + 1; j < CHART_TOKENS.length; j++)
        checkPair(mode, CHART_TOKENS[i], CHART_TOKENS[j], "chart");
    for (const brand of ["primary", "secondary"])
      for (const status of STATUS_TOKENS) {
        const d = deltaE(rgbOf(modes[mode][brand]), rgbOf(modes[mode][status]));
        if (d < NEAR_IDENTICAL_BELOW)
          warnings.push({
            code: "SEMANTIC_COLLISION", mode, tokens: [brand, status], group: "brand",
            vision: null, distance: roundRatio(d),
            labelBn: `${tokenLabel(brand).labelBn} রং ${tokenLabel(status).labelBn} রঙের প্রায় হুবহু; বোতাম ও অবস্থা-বার্তা গুলিয়ে যেতে পারে।`,
            labelEn: `${tokenLabel(brand).labelEn} is nearly identical to ${tokenLabel(status).labelEn}; buttons and status messages may be confused.`,
          });
      }
  }
  return warnings;
}

/** সব রূপের সব জোড়ার আসল অনুপাত ও পাস/ব্যর্থ তালিকা। */
export function contrastReport(modes) {
  const pairs = [];
  for (const mode of MODE_CODES)
    for (const pair of CONTRAST_PAIRS) {
      const fg = modes[mode][pair.foreground], bg = modes[mode][pair.background];
      const ratio = contrastRatio(fg, bg);
      pairs.push({
        mode, foreground: pair.foreground, background: pair.background,
        foregroundColor: fg, backgroundColor: bg,
        ratio: roundRatio(ratio), required: pair.required,
        pass: ratio >= pair.required,
      });
    }
  const failures = pairs.filter((p) => !p.pass);
  return { pairs, failures, total: pairs.length, passed: pairs.length - failures.length };
}

const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
export const RESERVED_SLUGS = Object.freeze(
  ["screen", "tokens", "contrast-check", "brand", "admin", "preview"]);
const ALLOWED_KEYS = new Set([
  "slug", "nameBn", "nameEn", "descriptionBn", "descriptionEn",
  "visibility", "modes", "statusIndicators",
]);
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max;

/**
 * প্যালেট যাচাই। অনুপস্থিত রূপ/টোকেন মূল মানে ভরে filledTokens-এ
 * জানানো হয় (আমদানিতে ফাঁক লুকানো নয়); অজানা টোকেন, অবৈধ রং ও
 * বৈপরীত্য-ব্যর্থতা errors-এ। {ok, errors, warnings, contrast,
 * normalized, filledTokens} ফেরে; খারাপ ইনপুটে ছোড়ে না।
 */
export function validatePalette(input) {
  const errors = [], filledTokens = [];
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { ok: false, errors: ["palette must be an object"], warnings: [],
      contrast: null, normalized: null, filledTokens };
  for (const k of Object.keys(input))
    if (!ALLOWED_KEYS.has(k)) errors.push(`palette.${k}: unknown field`);
  if (typeof input.slug !== "string" || !SLUG.test(input.slug)
    || input.slug.includes("--") || input.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  if (RESERVED_SLUGS.includes(input.slug))
    errors.push("slug is reserved for the colour routes");
  if (!isText(input.nameBn, 2, 80) && !isText(input.nameEn, 2, 80))
    errors.push("nameBn or nameEn (2-80 chars) is required");
  for (const f of ["nameBn", "nameEn"])
    if (input[f] !== undefined && input[f] !== null && !isText(input[f], 2, 80)) errors.push(`${f} must be 2-80 chars`);
  for (const f of ["descriptionBn", "descriptionEn"])
    if (input[f] !== undefined && input[f] !== null && !isText(input[f], 2, 300)) errors.push(`${f} must be 2-300 chars`);
  if (!["public", "private"].includes(input.visibility ?? "public"))
    errors.push("visibility must be public or private");

  const modesIn = input.modes ?? {};
  if (!modesIn || typeof modesIn !== "object" || Array.isArray(modesIn))
    errors.push("modes must be an object");
  const modes = {};
  for (const mode of MODE_CODES) {
    const given = (modesIn && typeof modesIn === "object" && !Array.isArray(modesIn))
      ? modesIn[mode] : undefined;
    if (given !== undefined && (!given || typeof given !== "object" || Array.isArray(given)))
      errors.push(`modes.${mode} must be an object`);
    if (given && typeof given === "object" && !Array.isArray(given))
      for (const k of Object.keys(given))
        if (!TOKEN_CODES.includes(k)) errors.push(`modes.${mode}.${k}: unknown token`);
    modes[mode] = {};
    for (const token of TOKEN_CODES) {
      const value = given && typeof given === "object" ? given[token] : undefined;
      if (value === undefined) {
        modes[mode][token] = DEFAULT_MODES[mode][token];
        filledTokens.push(`${mode}.${token}`);
      } else if (!isHexColor(value)) {
        errors.push(`modes.${mode}.${token}: colour must be #rgb or #rrggbb only`);
        modes[mode][token] = DEFAULT_MODES[mode][token];
      } else modes[mode][token] = normalizeHex(value);
    }
  }
  if (modesIn && typeof modesIn === "object" && !Array.isArray(modesIn))
    for (const k of Object.keys(modesIn))
      if (!MODE_CODES.includes(k)) errors.push(`modes.${k}: unknown mode`);

  let statusIndicators = structuredClone(DEFAULT_STATUS_INDICATORS);
  if (input.statusIndicators !== undefined) {
    const given = input.statusIndicators;
    if (!given || typeof given !== "object" || Array.isArray(given))
      errors.push("statusIndicators must be an object");
    else {
      for (const k of Object.keys(given))
        if (!STATUS_TOKENS.includes(k)) errors.push(`statusIndicators.${k}: unknown status`);
      for (const status of STATUS_TOKENS) {
        const def = given[status];
        if (def === undefined) continue;
        const expected = DEFAULT_STATUS_INDICATORS[status];
        if (!def || typeof def !== "object" || def.icon !== expected.icon)
          errors.push(`statusIndicators.${status}: icon must be ${expected.icon} so status is never colour alone`);
        else if (!isText(def.labelBn, 1, 40) || !isText(def.labelEn, 1, 40))
          errors.push(`statusIndicators.${status}: labelBn and labelEn are both required`);
        else statusIndicators[status] = {
          icon: def.icon, labelBn: def.labelBn, labelEn: def.labelEn,
        };
      }
    }
  }

  const contrast = contrastReport(modes);
  for (const f of contrast.failures)
    errors.push(`contrast ${f.mode} ${f.foreground} on ${f.background} is ${f.ratio}:1, below ${f.required}:1`);
  const warnings = colorblindWarnings(modes);
  return {
    ok: errors.length === 0, errors, warnings, contrast, filledTokens,
    normalized: {
      slug: input.slug, nameBn: input.nameBn ?? null, nameEn: input.nameEn ?? null,
      descriptionBn: input.descriptionBn ?? null,
      descriptionEn: input.descriptionEn ?? null,
      visibility: input.visibility ?? "public", modes, statusIndicators,
    },
  };
}

/**
 * ব্র্যান্ড উপসেট মেলানো: শুধু BRAND_TOKENS, প্রতি রূপে। ফেরত
 * {overrides (স্বাভাবিক করা), resolvedModes}; উপসেটের বাইরে কিছু
 * এলে BRAND_SUBSET_ONLY, অবৈধ রঙে INVALID_COLOR।
 */
export function resolveBrandOverrides(baseModes, overrides = {}) {
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
    fail("VALIDATION", "overrides must be an object by mode");
  for (const k of Object.keys(overrides))
    if (!MODE_CODES.includes(k)) fail("VALIDATION", `unknown mode: ${k}`);
  const clean = {}, resolvedModes = structuredClone(baseModes);
  for (const mode of MODE_CODES) {
    const given = overrides[mode];
    if (given === undefined) continue;
    if (!given || typeof given !== "object" || Array.isArray(given))
      fail("VALIDATION", `overrides.${mode} must be an object`);
    clean[mode] = {};
    for (const [token, value] of Object.entries(given)) {
      if (!BRAND_TOKENS.includes(token))
        fail("BRAND_SUBSET_ONLY",
          `${token} is not a brand token; tenants may change only: ${BRAND_TOKENS.join(", ")}`,
          422, { token, brandTokens: [...BRAND_TOKENS] });
      const hex = normalizeHex(value);
      clean[mode][token] = hex;
      resolvedModes[mode][token] = hex;
    }
    if (Object.keys(clean[mode]).length === 0) delete clean[mode];
  }
  return { overrides: clean, resolvedModes };
}
