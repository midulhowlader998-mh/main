// ধাপ ৭১১ মোবাইল নিয়মের চুক্তি: সবই ঘোষণামূলক (declarative)।
// এখানে কোনো ডিভাইসে পর্দা চালানো হয় না, ছবি তোলা হয় না, আসল
// রেন্ডার মাপা হয় না। কমপ্লায়েন্স যাচাই শুধু জমা দেওয়া ঘোষণার
// (মাপ, উপাদান, সম্পদের আকার) সঙ্গে নিয়ম মেলায় — তাই ফলে সবসময়
// deviceVerified:false ও verificationLevel:"declarative_static_only"
// থাকে। আসল ডিভাইসে যাচাই ছাড়া "মোবাইলে ঠিক চলবে" দাবি করা হয় না।
import { fail } from "./errors.js";

export const NAVIGATIONS = Object.freeze(["bottom", "top", "side"]);
export const TABLE_MODES = Object.freeze(["cards", "table"]);
export const SYNC_STRATEGIES = Object.freeze(["manual", "auto_on_reconnect"]);
export const CONFLICT_STRATEGIES = Object.freeze(["prompt_user", "keep_both", "server_wins"]);
export const ELEMENT_KINDS = Object.freeze([
  "button", "link", "input", "card", "table", "image", "text", "dialog",
]);
export const TOUCH_KINDS = Object.freeze(["button", "link", "input"]);
export const DENSITIES = Object.freeze(["comfortable", "compact"]);
// অফলাইন খসড়ায় কখনোই নয়: ক্ষেত্রের নামেই ধরা পড়ে, মান নেওয়াই হয় না।
export const SENSITIVE_FIELD_NAMES = Object.freeze([
  "password", "passcode", "pin", "otp", "token", "secret", "api_key",
  "card_number", "cvv", "bank_account", "nid", "passport", "private_key",
]);
export const LIMITS = Object.freeze({
  maxProfilesPerTenant: 50, maxBreakpoints: 6, maxElementsPerCheck: 200,
  maxDraftsPerActor: 100, maxFieldNames: 60,
});

const isText = (v, min, max) => typeof v === "string" && v.trim().length >= min && v.length <= max;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isNum = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
const NAME = /^[a-z][a-z0-9_-]{1,39}$/;
const DANGEROUS = /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|url\s*\(|@import|\.\.\/)/i;

/** প্ল্যাটফর্মের পূর্বনির্ধারিত মোবাইল-প্রথম নিয়ম; শুধু-পড়া, বদলানো যায় না। */
export const DEFAULT_RULES = Object.freeze({
  breakpoints: Object.freeze([
    Object.freeze({ name: "small", minWidthPx: 0, columns: 1, navigation: "bottom", tableMode: "cards" }),
    Object.freeze({ name: "medium", minWidthPx: 600, columns: 2, navigation: "bottom", tableMode: "cards" }),
    Object.freeze({ name: "large", minWidthPx: 1024, columns: 3, navigation: "side", tableMode: "table" }),
  ]),
  layout: Object.freeze({
    allowHorizontalScroll: false, maxPrimaryActionsPerScreen: 1,
    tableToCardBelowPx: 600, longFormStepsAboveFields: 8,
    keyboardSafeSubmit: true, reserveMediaSpace: true,
    longTextWrap: true, paginationAboveItems: 50, minFontPx: 14,
  }),
  touch: Object.freeze({ minTargetPx: 44, primaryTargetPx: 48, minGapPx: 8 }),
  offlineDraft: Object.freeze({
    enabled: true, maxDraftBytes: 262144, ttlSeconds: 604800,
    sensitiveFieldsAllowed: false, encryptAtRestRequired: true,
    clearOnSignOut: true, syncStrategy: "manual", conflictStrategy: "prompt_user",
  }),
  performance: Object.freeze({
    maxInitialJsKb: 250, maxInitialCssKb: 60, maxImageKb: 300,
    maxTotalTransferKb: 900, maxRequests: 40,
    lcpBudgetMs: 2500, clsBudgetMilli: 100,
  }),
});

function scanDangerous(value, path, errors) {
  if (typeof value === "string") {
    if (DANGEROUS.test(value)) errors.push(`${path}: dangerous content is not allowed in a declarative declaration`);
    return;
  }
  if (Array.isArray(value)) { value.forEach((v, i) => scanDangerous(v, `${path}[${i}]`, errors)); return; }
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) scanDangerous(v, `${path}.${k}`, errors);
}

/** নিয়ম-ঘোষণা যাচাই। {ok, errors} ফেরে; খারাপ ইনপুটে ছোড়ে না। */
export function validateRules(r) {
  const errors = [];
  if (!r || typeof r !== "object" || Array.isArray(r))
    return { ok: false, errors: ["rules must be an object"] };
  scanDangerous(r, "rules", errors);
  const allowed = ["breakpoints", "layout", "touch", "offlineDraft", "performance"];
  for (const k of Object.keys(r)) if (!allowed.includes(k)) errors.push(`unknown rules field: ${k}`);

  const bps = Array.isArray(r.breakpoints) ? r.breakpoints : [];
  if (bps.length < 1 || bps.length > LIMITS.maxBreakpoints)
    errors.push(`breakpoints must contain 1-${LIMITS.maxBreakpoints} entries`);
  const names = new Set();
  let prev = -1;
  bps.forEach((b, i) => {
    if (!b || typeof b !== "object") { errors.push(`breakpoints[${i}] must be an object`); return; }
    if (!NAME.test(b.name ?? "")) errors.push(`breakpoints[${i}].name is invalid`);
    if (names.has(b.name)) errors.push(`duplicate breakpoint name: ${b.name}`);
    names.add(b.name);
    if (!isInt(b.minWidthPx, 0, 10000)) errors.push(`breakpoints[${i}].minWidthPx must be 0-10000`);
    else {
      if (i === 0 && b.minWidthPx !== 0)
        errors.push("mobile-first: the first breakpoint must start at 0px so small screens are the base");
      if (b.minWidthPx <= prev) errors.push("breakpoints must be in strictly ascending minWidthPx order");
      prev = b.minWidthPx;
    }
    if (!isInt(b.columns, 1, 12)) errors.push(`breakpoints[${i}].columns must be 1-12`);
    if (!NAVIGATIONS.includes(b.navigation)) errors.push(`breakpoints[${i}].navigation must be one of: ${NAVIGATIONS.join(", ")}`);
    if (!TABLE_MODES.includes(b.tableMode)) errors.push(`breakpoints[${i}].tableMode must be cards or table`);
    // ছোট পর্দায় টেবিল নয়, কার্ড — মোবাইল-প্রথমের মূল শর্ত।
    if (isInt(b.minWidthPx, 0, 10000) && b.minWidthPx < 600 && b.tableMode !== "cards")
      errors.push(`breakpoints[${i}]: below 600px tables must become cards`);
  });

  const l = r.layout ?? {};
  if (l.allowHorizontalScroll !== false)
    errors.push("layout.allowHorizontalScroll must be false: horizontal scrolling is not allowed");
  if (!isInt(l.maxPrimaryActionsPerScreen, 1, 3))
    errors.push("layout.maxPrimaryActionsPerScreen must be 1-3 (one primary action per screen by default)");
  if (!isInt(l.tableToCardBelowPx, 320, 2000)) errors.push("layout.tableToCardBelowPx must be 320-2000");
  if (!isInt(l.longFormStepsAboveFields, 3, 50)) errors.push("layout.longFormStepsAboveFields must be 3-50");
  for (const k of ["keyboardSafeSubmit", "reserveMediaSpace", "longTextWrap"])
    if (l[k] !== true) errors.push(`layout.${k} must be true`);
  if (!isInt(l.paginationAboveItems, 10, 1000)) errors.push("layout.paginationAboveItems must be 10-1000");
  if (!isInt(l.minFontPx, 12, 24)) errors.push("layout.minFontPx must be 12-24");

  const t = r.touch ?? {};
  if (!isInt(t.minTargetPx, 44, 64)) errors.push("touch.minTargetPx must be 44-64 (never below 44)");
  if (!isInt(t.primaryTargetPx, 44, 80)) errors.push("touch.primaryTargetPx must be 44-80");
  if (isInt(t.minTargetPx, 44, 64) && isInt(t.primaryTargetPx, 44, 80) && t.primaryTargetPx < t.minTargetPx)
    errors.push("touch.primaryTargetPx must not be below touch.minTargetPx");
  if (!isInt(t.minGapPx, 8, 32)) errors.push("touch.minGapPx must be 8-32 (never below 8)");

  const o = r.offlineDraft ?? {};
  if (typeof o.enabled !== "boolean") errors.push("offlineDraft.enabled must be a boolean");
  if (!isInt(o.maxDraftBytes, 1024, 1048576)) errors.push("offlineDraft.maxDraftBytes must be 1024-1048576");
  if (!isInt(o.ttlSeconds, 3600, 2592000)) errors.push("offlineDraft.ttlSeconds must be 3600-2592000");
  if (o.sensitiveFieldsAllowed !== false)
    errors.push("offlineDraft.sensitiveFieldsAllowed must be false: sensitive data never goes into an offline draft");
  if (o.encryptAtRestRequired !== true) errors.push("offlineDraft.encryptAtRestRequired must be true");
  if (o.clearOnSignOut !== true) errors.push("offlineDraft.clearOnSignOut must be true");
  if (!SYNC_STRATEGIES.includes(o.syncStrategy)) errors.push(`offlineDraft.syncStrategy must be one of: ${SYNC_STRATEGIES.join(", ")}`);
  if (!CONFLICT_STRATEGIES.includes(o.conflictStrategy)) errors.push(`offlineDraft.conflictStrategy must be one of: ${CONFLICT_STRATEGIES.join(", ")}`);

  const p = r.performance ?? {};
  for (const [k, min, max] of [["maxInitialJsKb", 10, 5000], ["maxInitialCssKb", 5, 1000],
    ["maxImageKb", 10, 5000], ["maxTotalTransferKb", 50, 20000], ["maxRequests", 1, 500],
    ["lcpBudgetMs", 500, 30000], ["clsBudgetMilli", 0, 1000]])
    if (!isInt(p[k], min, max)) errors.push(`performance.${k} must be ${min}-${max}`);
  if (isInt(p.maxInitialJsKb, 10, 5000) && isInt(p.maxInitialCssKb, 5, 1000)
    && isInt(p.maxTotalTransferKb, 50, 20000)
    && p.maxTotalTransferKb < p.maxInitialJsKb + p.maxInitialCssKb)
    errors.push("performance.maxTotalTransferKb must cover at least the JS and CSS budgets");
  return { ok: errors.length === 0, errors };
}

export function validateProfileInput(body) {
  const errors = [];
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { ok: false, errors: ["profile must be an object"] };
  if (typeof body.slug !== "string" || !SLUG.test(body.slug) || body.slug.includes("--") || body.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  if (!isText(body.nameBn, 2, 80) && !isText(body.nameEn, 2, 80))
    errors.push("nameBn or nameEn (2-80 chars) is required");
  if ((body.nameBn !== undefined && !isText(body.nameBn, 2, 80))
    || (body.nameEn !== undefined && !isText(body.nameEn, 2, 80)))
    errors.push("names must be 2-80 chars");
  const v = validateRules(body.rules);
  errors.push(...v.errors);
  return { ok: errors.length === 0, errors };
}

const VIOLATION_TEXT = Object.freeze({
  HORIZONTAL_SCROLL: { bn: "অনুভূমিক স্ক্রল আছে; ছোট পর্দায় তা চলবে না।", en: "Horizontal scrolling is present; it is not allowed on small screens." },
  TOUCH_TARGET_TOO_SMALL: { bn: "স্পর্শ-লক্ষ্য ন্যূনতম মাপের চেয়ে ছোট।", en: "A touch target is smaller than the minimum size." },
  PRIMARY_TARGET_TOO_SMALL: { bn: "প্রধান বোতাম ন্যূনতম মাপের চেয়ে ছোট।", en: "The primary action is smaller than its minimum size." },
  TOUCH_GAP_TOO_SMALL: { bn: "স্পর্শ-লক্ষ্যের মাঝের ফাঁক খুব কম।", en: "The gap between touch targets is too small." },
  TOO_MANY_PRIMARY_ACTIONS: { bn: "এক পর্দায় প্রধান কাজ বেশি; বাকিগুলো মেনুতে রাখুন।", en: "Too many primary actions on one screen; move the rest into a menu." },
  TABLE_NOT_CARDS: { bn: "ছোট পর্দায় টেবিল কার্ডে বদলায়নি।", en: "The table does not become cards on a small screen." },
  FORM_NOT_STEPPED: { bn: "লম্বা ফর্ম ধাপে ভাগ করা হয়নি।", en: "A long form is not split into steps." },
  KEYBOARD_UNSAFE_SUBMIT: { bn: "কীবোর্ড খুললে জমা বোতাম বা ত্রুটি দেখা যায় না।", en: "The submit action or errors are hidden when the keyboard opens." },
  MEDIA_SPACE_NOT_RESERVED: { bn: "ছবির জায়গা আগে থেকে রাখা হয়নি; বিন্যাস লাফ দেবে।", en: "Media space is not reserved; the layout will jump." },
  LONG_TEXT_NOT_WRAPPED: { bn: "লম্বা বাংলা বা ইংরেজি লেখা ভাঙার ব্যবস্থা নেই।", en: "Long Bangla or English text does not wrap." },
  PAGINATION_MISSING: { bn: "লম্বা তালিকায় পৃষ্ঠা-বিভাজন নেই।", en: "A long list has no pagination." },
  FONT_TOO_SMALL: { bn: "হরফ ন্যূনতম মাপের চেয়ে ছোট।", en: "Text is smaller than the minimum font size." },
  MISSING_BN_LABEL: { bn: "বাংলা লেবেল নেই।", en: "A Bangla label is missing." },
  MISSING_EN_LABEL: { bn: "ইংরেজি লেবেল নেই।", en: "An English label is missing." },
  OVER_JS_BUDGET: { bn: "শুরুর জাভাস্ক্রিপ্ট বাজেটের বেশি।", en: "Initial JavaScript exceeds the budget." },
  OVER_CSS_BUDGET: { bn: "শুরুর সিএসএস বাজেটের বেশি।", en: "Initial CSS exceeds the budget." },
  OVER_IMAGE_BUDGET: { bn: "ছবির আকার বাজেটের বেশি।", en: "Image size exceeds the budget." },
  OVER_TRANSFER_BUDGET: { bn: "মোট ডেটা বাজেটের বেশি।", en: "Total transfer exceeds the budget." },
  OVER_REQUEST_BUDGET: { bn: "অনুরোধের সংখ্যা বাজেটের বেশি।", en: "Request count exceeds the budget." },
  OVER_LCP_BUDGET: { bn: "ঘোষিত প্রধান-বিষয়বস্তু সময় বাজেটের বেশি।", en: "Declared largest-content time exceeds the budget." },
  OVER_CLS_BUDGET: { bn: "ঘোষিত বিন্যাস-লাফ বাজেটের বেশি।", en: "Declared layout shift exceeds the budget." },
  OFFLINE_DISABLED: { bn: "এই প্রোফাইলে অফলাইন খসড়া বন্ধ, তবু খসড়া ঘোষণা করা হয়েছে।", en: "Offline drafts are disabled in this profile, yet a draft is declared." },
  OFFLINE_SENSITIVE_FIELD: { bn: "অফলাইন খসড়ায় সংবেদনশীল ক্ষেত্র আছে।", en: "The offline draft contains a sensitive field." },
  OFFLINE_DRAFT_TOO_LARGE: { bn: "অফলাইন খসড়া অনুমোদিত মাপের চেয়ে বড়।", en: "The offline draft is larger than allowed." },
  OFFLINE_NOT_ENCRYPTED: { bn: "অফলাইন খসড়া সংরক্ষণে এনক্রিপশন ঘোষণা নেই।", en: "The offline draft does not declare encryption at rest." },
  MEASUREMENT_MISSING: { bn: "মাপ দেওয়া হয়নি; মাপ ছাড়া পাস বলা যায় না।", en: "A measurement is missing; without it nothing can pass." },
});

/**
 * পর্দার ঘোষণা যাচাই করে নিয়মের সঙ্গে মেলানো। ঘোষণা অসম্পূর্ণ হলে
 * ছোড়ে (INVALID_DESCRIPTOR) — অনুমান করে পাস দেওয়া হয় না।
 * ফল সবসময় ঘোষণামূলক: ডিভাইসে যাচাই হয়নি বলে স্পষ্ট লেখা থাকে।
 */
export function checkCompliance(rules, d) {
  const v = validateRules(rules);
  if (!v.ok) fail("INVALID_RULES", v.errors.join("; "), 422, { errors: v.errors });
  if (!d || typeof d !== "object" || Array.isArray(d))
    fail("INVALID_DESCRIPTOR", "screen descriptor must be an object", 422);
  const errors = [];
  scanDangerous(d, "descriptor", errors);
  if (!isText(d.screenSlug, 1, 80)) errors.push("screenSlug is required");
  if (!isInt(d.viewportWidthPx, 240, 10000)) errors.push("viewportWidthPx must be 240-10000");
  if (!isInt(d.formFieldCount, 0, 1000)) errors.push("formFieldCount must be declared (0-1000)");
  if (!isInt(d.itemCount, 0, 1000000)) errors.push("itemCount must be declared (0-1000000)");
  if (!Array.isArray(d.elements) || d.elements.length < 1 || d.elements.length > LIMITS.maxElementsPerCheck)
    errors.push(`elements must contain 1-${LIMITS.maxElementsPerCheck} entries`);
  const ids = new Set();
  for (const [i, e] of (Array.isArray(d.elements) ? d.elements : []).entries()) {
    if (!e || typeof e !== "object") { errors.push(`elements[${i}] must be an object`); continue; }
    if (!NAME.test(e.id ?? "")) errors.push(`elements[${i}].id is invalid`);
    if (ids.has(e.id)) errors.push(`duplicate element id: ${e.id}`);
    ids.add(e.id);
    if (!ELEMENT_KINDS.includes(e.kind)) errors.push(`elements[${i}].kind is unknown`);
  }
  if (errors.length) fail("INVALID_DESCRIPTOR", errors.join("; "), 422, { errors });

  const violations = [];
  const add = (code, elementId = null) =>
    violations.push({ code, elementId, messages: VIOLATION_TEXT[code] });
  let checksRun = 0;
  const bp = [...rules.breakpoints].reverse()
    .find((b) => d.viewportWidthPx >= b.minWidthPx) ?? rules.breakpoints[0];

  checksRun++;
  if (d.horizontalScroll !== false) add(d.horizontalScroll === undefined ? "MEASUREMENT_MISSING" : "HORIZONTAL_SCROLL");

  let primaryCount = 0;
  for (const e of d.elements) {
    if (e.primary === true) primaryCount++;
    if (TOUCH_KINDS.includes(e.kind)) {
      checksRun++;
      if (!isNum(e.widthPx, 1, 10000) || !isNum(e.heightPx, 1, 10000)) add("MEASUREMENT_MISSING", e.id);
      else if (e.widthPx < rules.touch.minTargetPx || e.heightPx < rules.touch.minTargetPx)
        add("TOUCH_TARGET_TOO_SMALL", e.id);
      if (e.primary === true) {
        checksRun++;
        if (isNum(e.heightPx, 1, 10000) && e.heightPx < rules.touch.primaryTargetPx)
          add("PRIMARY_TARGET_TOO_SMALL", e.id);
      }
      checksRun++;
      if (e.gapPx === undefined) add("MEASUREMENT_MISSING", e.id);
      else if (!isNum(e.gapPx, 0, 1000) || e.gapPx < rules.touch.minGapPx) add("TOUCH_GAP_TOO_SMALL", e.id);
    }
    if (e.kind === "table") {
      checksRun++;
      if (d.viewportWidthPx < rules.layout.tableToCardBelowPx && e.renderedAs !== "cards")
        add("TABLE_NOT_CARDS", e.id);
      if (bp.tableMode === "cards" && e.renderedAs === "table" && d.viewportWidthPx < 600)
        { /* উপরের নিয়মেই ধরা পড়েছে; দ্বিগুণ লেখা নয় */ }
    }
    if (e.kind === "image") {
      checksRun++;
      if (e.spaceReserved !== true) add("MEDIA_SPACE_NOT_RESERVED", e.id);
    }
    if (e.kind === "text" || e.kind === "card") {
      checksRun++;
      if (e.fontPx === undefined) add("MEASUREMENT_MISSING", e.id);
      else if (!isNum(e.fontPx, 1, 200) || e.fontPx < rules.layout.minFontPx) add("FONT_TOO_SMALL", e.id);
    }
    checksRun += 2;
    if (!isText(e.labelBn, 1, 200)) add("MISSING_BN_LABEL", e.id);
    if (!isText(e.labelEn, 1, 200)) add("MISSING_EN_LABEL", e.id);
  }

  checksRun++;
  const declaredPrimary = Number.isInteger(d.primaryActionCount) ? d.primaryActionCount : primaryCount;
  if (declaredPrimary > rules.layout.maxPrimaryActionsPerScreen) add("TOO_MANY_PRIMARY_ACTIONS");
  checksRun++;
  if (Number.isInteger(d.formFieldCount) && d.formFieldCount > rules.layout.longFormStepsAboveFields
    && d.formStepped !== true) add("FORM_NOT_STEPPED");
  checksRun++;
  if (d.keyboardSafeSubmit !== true) add("KEYBOARD_UNSAFE_SUBMIT");
  checksRun++;
  if (d.longTextWrap !== true) add("LONG_TEXT_NOT_WRAPPED");
  checksRun++;
  if (Number.isInteger(d.itemCount) && d.itemCount > rules.layout.paginationAboveItems
    && d.hasPagination !== true) add("PAGINATION_MISSING");

  const a = d.assets ?? {};
  const budgetChecks = [
    ["jsKb", rules.performance.maxInitialJsKb, "OVER_JS_BUDGET"],
    ["cssKb", rules.performance.maxInitialCssKb, "OVER_CSS_BUDGET"],
    ["imageKb", rules.performance.maxImageKb, "OVER_IMAGE_BUDGET"],
    ["totalKb", rules.performance.maxTotalTransferKb, "OVER_TRANSFER_BUDGET"],
    ["requests", rules.performance.maxRequests, "OVER_REQUEST_BUDGET"],
    ["lcpMs", rules.performance.lcpBudgetMs, "OVER_LCP_BUDGET"],
    ["clsMilli", rules.performance.clsBudgetMilli, "OVER_CLS_BUDGET"],
  ];
  for (const [key, budget, code] of budgetChecks) {
    checksRun++;
    if (!isNum(a[key], 0, 1000000)) add("MEASUREMENT_MISSING");
    else if (a[key] > budget) add(code);
  }

  if (d.offlineDraft !== undefined && d.offlineDraft !== null) {
    const od = d.offlineDraft;
    checksRun += 3;
    const fields = Array.isArray(od.fieldNames) ? od.fieldNames : [];
    if (!rules.offlineDraft.enabled) add("OFFLINE_DISABLED");
    else if (fields.some((f) => SENSITIVE_FIELD_NAMES.includes(String(f).toLowerCase()))
      || od.containsSensitive === true) add("OFFLINE_SENSITIVE_FIELD");
    if (!isInt(od.sizeBytes, 0, 100000000)) add("MEASUREMENT_MISSING");
    else if (od.sizeBytes > rules.offlineDraft.maxDraftBytes) add("OFFLINE_DRAFT_TOO_LARGE");
    if (od.encryptedAtRest !== true) add("OFFLINE_NOT_ENCRYPTED");
  }

  return {
    screenSlug: d.screenSlug,
    viewportWidthPx: d.viewportWidthPx,
    breakpoint: bp.name,
    compliant: violations.length === 0,
    violations, violationCount: violations.length, checksRun,
    // সৎ সীমা: এটি ঘোষণা মেলানো মাত্র, ডিভাইসে চালিয়ে দেখা নয়।
    deviceVerified: false,
    verificationLevel: "declarative_static_only",
    disclaimer: {
      bn: "এই যাচাই শুধু জমা দেওয়া ঘোষণা ও মাপ নিয়মের সঙ্গে মেলায়; আসল ডিভাইসে পর্দা চালিয়ে দেখা হয়নি।",
      en: "This check only compares the submitted declaration and measurements with the rules; the screen was not run on a real device.",
    },
  };
}
