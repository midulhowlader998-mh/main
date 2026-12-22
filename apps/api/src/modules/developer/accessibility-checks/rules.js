// ধাপ ৭১৬–৭১৭ WCAG স্থির যাচাইয়ের নিয়ম। ঘোষণা থেকে হিসাব করা যায়
// এমন জিনিসই মাপা হয়: বৈপরীত্যের অনুপাত, লেবেল, ফোকাস, স্পর্শ-মাপ,
// বিকল্প লেখা, শিরোনাম-ক্রম, ত্রুটি-ঘোষণা, ডায়ালগ, গতি। আসল যন্ত্রে
// স্ক্রিন রিডার বা কীবোর্ড চালানো হয়নি — সেই দাবি কোথাও নেই।
import { fail } from "./errors.js";

export const SEVERITIES = Object.freeze(["critical", "major", "minor"]);
export const SUBJECT_TYPES = Object.freeze([
  "theme", "plugin", "app", "design", "page",
]);
export const ELEMENT_TYPES = Object.freeze([
  "button", "link", "input", "select", "checkbox", "radio", "switch",
  "tab", "menu_item", "heading", "text", "image", "table", "dialog",
  "navigation",
]);
export const INTERACTIVE_TYPES = Object.freeze([
  "button", "link", "input", "select", "checkbox", "radio", "switch",
  "tab", "menu_item",
]);
const INTERACTIVE = new Set(INTERACTIVE_TYPES);
const TEXT_BEARING = new Set([...INTERACTIVE_TYPES, "heading", "text",
  "navigation", "dialog", "table"]);
const FIELD_TYPES = new Set(["input", "select", "checkbox", "radio", "switch"]);

export const RULES = Object.freeze([
  { id: "label_present", wcag: "4.1.2", severity: "critical",
    bn: "ইন্টারঅ্যাক্টিভ উপাদানে বাংলা ও ইংরেজি লেবেল থাকতে হবে",
    en: "Interactive elements need a label in Bangla and English" },
  { id: "label_descriptive", wcag: "2.4.4", severity: "major",
    bn: "লেবেল অর্থবহ হতে হবে; 'এখানে ক্লিক করুন' জাতীয় নয়",
    en: "Labels must be descriptive, not 'click here'" },
  { id: "contrast_text", wcag: "1.4.3", severity: "critical",
    bn: "লেখার বৈপরীত্য সাধারণে ৪.৫:১, বড় লেখায় ৩:১",
    en: "Text contrast 4.5:1, large text 3:1" },
  { id: "contrast_focus", wcag: "1.4.11", severity: "major",
    bn: "ফোকাস-রঙের বৈপরীত্য কমপক্ষে ৩:১",
    en: "Focus indicator contrast at least 3:1" },
  { id: "keyboard_focus_visible", wcag: "2.1.1/2.4.7", severity: "critical",
    bn: "কীবোর্ডে পৌঁছানো যাবে ও ফোকাস দেখা যাবে",
    en: "Reachable by keyboard with a visible focus" },
  { id: "focus_order", wcag: "2.4.3", severity: "major",
    bn: "ফোকাস-ক্রম অনন্য ও ধারাবাহিক হবে",
    en: "Focus order is unique and sequential" },
  { id: "touch_target", wcag: "2.5.8/2.5.5", severity: "critical",
    bn: "স্পর্শ-লক্ষ্য কমপক্ষে ২৪px, প্ল্যাটফর্ম মান ৪৪px",
    en: "Touch target at least 24px, platform standard 44px" },
  { id: "alt_text", wcag: "1.1.1", severity: "critical",
    bn: "ছবিতে দুই ভাষায় বিকল্প লেখা, বা সাজসজ্জা ঘোষণা",
    en: "Images need alt text in both languages, or decorative" },
  { id: "heading_order", wcag: "1.3.1/2.4.6", severity: "major",
    bn: "শিরোনাম প্রথম স্তর থেকে ধাপে ধাপে নামবে",
    en: "Headings start at level 1 and do not skip levels" },
  { id: "error_identification", wcag: "3.3.1/1.4.1", severity: "critical",
    bn: "ত্রুটি শুধু রঙে নয়, লেখায়ও ঘোষিত হবে",
    en: "Errors are identified in text, not by colour alone" },
  { id: "dialog_focus", wcag: "2.4.3/2.1.2", severity: "critical",
    bn: "ডায়ালগে ফোকাস আটকাবে ও বন্ধে আগের জায়গায় ফিরবে",
    en: "Dialogs trap focus and return it on close" },
  { id: "motion", wcag: "2.3.1/2.3.3", severity: "major",
    bn: "গতি-কমানো পছন্দ মানা হবে; ঝলকানি সেকেন্ডে ৩-এর বেশি নয়",
    en: "Reduced motion is respected; no more than 3 flashes/s" },
  { id: "table_headers", wcag: "1.3.1", severity: "major",
    bn: "টেবিলে শিরোনাম-সারি থাকবে",
    en: "Tables have a header row" },
]);
export const RULE_BY_ID = Object.freeze(
  Object.fromEntries(RULES.map((r) => [r.id, r])));

const HEX = /^#[0-9a-fA-F]{6}$/;
const ID = /^[a-z][a-z0-9_-]{1,63}$/;
const FORBIDDEN_KEYS = new Set([
  "script", "scripts", "servercode", "server_code", "code", "html",
  "rawhtml", "raw_html", "css", "rawcss", "raw_css", "permissions",
  "payment", "payments", "role", "roles", "tenantid", "tenant_id",
  "actorid", "actor_id", "status", "approved", "published",
  "onload", "onclick", "href", "src", "url", "imageurl", "image_url",
]);
const DANGEROUS = /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|url\s*\(|expression\s*\(|@import|https?:\/\/|\.\.\/)/i;
// লেবেল স্ক্রিন রিডারে পড়া হয়: গোপন তথ্য সেখানে রাখা যাবে না।
const SECRET_LABEL = /(password|passwd|otp|one[- ]time code|api[- ]?key|secret|token|পাসওয়ার্ড|গোপন কোড|ওটিপি)/i;
const GENERIC_LABEL = /^(click here|here|link|button|more|read more|এখানে ক্লিক করুন|এখানে|ক্লিক করুন|আরও|বোতাম|লিংক)$/i;

export function scanDeclarative(value, path = "elements") {
  if (typeof value === "string") {
    if (DANGEROUS.test(value))
      fail("DECLARATIVE_ONLY", 422,
        { errors: [`${path}: dangerous content is not allowed`] });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => scanDeclarative(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase()))
        fail("DECLARATIVE_ONLY", 422,
          { errors: [`${path}.${k}: field is not allowed in a declarative element`] });
      scanDeclarative(v, `${path}.${k}`);
    }
}

const ELEMENT_FIELDS = ["id", "type", "labelBn", "labelEn",
  "foregroundColor", "backgroundColor", "focusColor", "surfaceColor",
  "textSize",
  "focusable", "focusVisible", "focusOrder",
  "touchWidthPx", "touchHeightPx", "altBn", "altEn", "decorative",
  "headingLevel", "errorTextBn", "errorTextEn", "errorNotColorOnly",
  "focusTrap", "focusReturn", "animationMs", "reducedMotionRespected",
  "flashesPerSecond", "headerRow"];
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[<>\u0000-\u001f]/.test(v);
const isBool = (v) => v === undefined || typeof v === "boolean";
const isNum = (v, min, max) => v === undefined
  || (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max);

/** ঘোষণার আকার যাচাই; আকার ভুল হলে অডিটই হয় না, ফলাফল বানানো হয় না। */
export function validateElements(elements) {
  const errors = [];
  if (!Array.isArray(elements) || elements.length < 1
    || elements.length > 200)
    return ["elements must contain 1-200 entries"];
  const ids = new Set();
  for (const el of elements) {
    if (!el || typeof el !== "object" || Array.isArray(el)) {
      errors.push("each element must be an object"); continue;
    }
    for (const k of Object.keys(el))
      if (!ELEMENT_FIELDS.includes(k))
        errors.push(`element ${el.id ?? "?"}: unknown field ${k}`);
    if (!ID.test(el.id ?? "")) {
      errors.push("each element needs a valid id"); continue;
    }
    if (ids.has(el.id)) errors.push(`duplicate element id: ${el.id}`);
    ids.add(el.id);
    if (!ELEMENT_TYPES.includes(el.type))
      errors.push(`element ${el.id}: unknown type ${el.type}`);
    for (const f of ["labelBn", "labelEn", "altBn", "altEn",
      "errorTextBn", "errorTextEn"])
      if (el[f] !== undefined && el[f] !== null && !isText(el[f], 1, 200))
        errors.push(`element ${el.id}: ${f} must be text of 1-200 chars`);
    for (const f of ["foregroundColor", "backgroundColor", "focusColor",
      "surfaceColor"])
      if (el[f] !== undefined && el[f] !== null && !HEX.test(el[f] ?? ""))
        errors.push(`element ${el.id}: ${f} must be a #rrggbb colour`);
    if (el.textSize !== undefined
      && !["normal", "large"].includes(el.textSize))
      errors.push(`element ${el.id}: textSize must be normal or large`);
    for (const f of ["focusable", "focusVisible", "decorative",
      "errorNotColorOnly", "focusTrap", "focusReturn",
      "reducedMotionRespected", "headerRow"])
      if (!isBool(el[f]))
        errors.push(`element ${el.id}: ${f} must be a boolean`);
    if (!isNum(el.focusOrder, 0, 10000)
      || (el.focusOrder !== undefined
        && !Number.isInteger(el.focusOrder)))
      errors.push(`element ${el.id}: focusOrder must be an integer`);
    if (!isNum(el.touchWidthPx, 0, 2000)
      || !isNum(el.touchHeightPx, 0, 2000))
      errors.push(`element ${el.id}: touch size must be 0-2000px`);
    if (!isNum(el.animationMs, 0, 60000)
      || !isNum(el.flashesPerSecond, 0, 100))
      errors.push(`element ${el.id}: motion values out of range`);
    if (el.type === "heading"
      && !(Number.isInteger(el.headingLevel)
        && el.headingLevel >= 1 && el.headingLevel <= 6))
      errors.push(`element ${el.id}: heading needs headingLevel 1-6`);
    for (const f of ["labelBn", "labelEn", "altBn", "altEn"])
      if (typeof el[f] === "string" && SECRET_LABEL.test(el[f]))
        fail("LABEL_SECRET", 422, { elementId: el.id, field: f });
  }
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

const finding = (ruleId, elementId, severity, detail) => ({
  ruleId, wcag: RULE_BY_ID[ruleId].wcag, elementId, severity,
  messages: { bn: RULE_BY_ID[ruleId].bn, en: RULE_BY_ID[ruleId].en },
  detail,
});

/**
 * স্থির অডিট: প্রযোজ্য প্রতিটি নিয়ম-উপাদান জোড়া গোনা হয়, ব্যর্থতা
 * ফলাফল হিসেবে আসে। রং অঘোষিত থাকলে অনুমান নয় — major ফলাফল।
 */
export function runAudit(elements) {
  const findings = [];
  let checks = 0;
  const check = (ruleId, el, ok, severity, detail) => {
    checks++;
    if (!ok) findings.push(finding(ruleId, el.id,
      severity ?? RULE_BY_ID[ruleId].severity, detail));
  };
  let prevHeading = 0;
  const focusOrders = [];
  for (const el of elements) {
    const interactive = INTERACTIVE.has(el.type);
    if (interactive) {
      const hasBn = isText(el.labelBn, 1, 200);
      const hasEn = isText(el.labelEn, 1, 200);
      check("label_present", el, hasBn && hasEn, "critical",
        { labelBn: hasBn, labelEn: hasEn });
      if (hasBn || hasEn)
        check("label_descriptive", el,
          !GENERIC_LABEL.test((el.labelEn ?? "").trim())
            && !GENERIC_LABEL.test((el.labelBn ?? "").trim()),
          "major", { labelBn: el.labelBn ?? null,
            labelEn: el.labelEn ?? null });
      check("keyboard_focus_visible", el,
        el.focusable === true && el.focusVisible === true, "critical",
        { focusable: el.focusable ?? null,
          focusVisible: el.focusVisible ?? null });
      if (el.focusable === true) focusOrders.push(el);
      const w = el.touchWidthPx ?? null, h = el.touchHeightPx ?? null;
      const min = w === null || h === null ? null : Math.min(w, h);
      check("touch_target", el, min !== null && min >= 44,
        min !== null && min < 24 ? "critical" : "major",
        { touchWidthPx: w, touchHeightPx: h, requiredPx: 44,
          wcagMinimumPx: 24 });
      // ফোকাস-বলয় উপাদানের বাইরে পৃষ্ঠের ওপরে থাকে; পৃষ্ঠ অঘোষিত
      // থাকলে পেছনের রঙই ধরা হয়।
      const focusRatio = contrastRatio(el.focusColor,
        el.surfaceColor ?? el.backgroundColor);
      check("contrast_focus", el,
        focusRatio !== null && focusRatio >= 3, "major",
        { ratio: focusRatio, required: 3,
          declared: focusRatio !== null });
    }
    if (TEXT_BEARING.has(el.type)) {
      const required = el.textSize === "large" ? 3 : 4.5;
      const ratio = contrastRatio(el.foregroundColor, el.backgroundColor);
      check("contrast_text", el, ratio !== null && ratio >= required,
        ratio === null ? "major" : "critical",
        { ratio, required, declared: ratio !== null,
          textSize: el.textSize ?? "normal" });
    }
    if (el.type === "image" && el.decorative !== true)
      check("alt_text", el,
        isText(el.altBn, 1, 200) && isText(el.altEn, 1, 200), "critical",
        { altBn: isText(el.altBn, 1, 200),
          altEn: isText(el.altEn, 1, 200) });
    if (el.type === "heading") {
      check("heading_order", el,
        prevHeading === 0 ? el.headingLevel === 1
          : el.headingLevel <= prevHeading + 1, "major",
        { headingLevel: el.headingLevel, previousLevel: prevHeading });
      prevHeading = el.headingLevel;
    }
    if (FIELD_TYPES.has(el.type)) {
      const hasText = isText(el.errorTextBn, 1, 200)
        && isText(el.errorTextEn, 1, 200);
      check("error_identification", el,
        hasText && el.errorNotColorOnly === true,
        el.errorNotColorOnly === false ? "critical" : "major",
        { errorTextBn: isText(el.errorTextBn, 1, 200),
          errorTextEn: isText(el.errorTextEn, 1, 200),
          errorNotColorOnly: el.errorNotColorOnly ?? null });
    }
    if (el.type === "dialog")
      check("dialog_focus", el,
        el.focusTrap === true && el.focusReturn === true, "critical",
        { focusTrap: el.focusTrap ?? null,
          focusReturn: el.focusReturn ?? null });
    if (el.type === "table")
      check("table_headers", el, el.headerRow === true, "major",
        { headerRow: el.headerRow ?? null });
    if ((el.animationMs ?? 0) > 0 || (el.flashesPerSecond ?? 0) > 0)
      check("motion", el,
        (el.flashesPerSecond ?? 0) <= 3
          && ((el.animationMs ?? 0) === 0
            || el.reducedMotionRespected === true),
        (el.flashesPerSecond ?? 0) > 3 ? "critical" : "major",
        { animationMs: el.animationMs ?? null,
          flashesPerSecond: el.flashesPerSecond ?? null,
          reducedMotionRespected: el.reducedMotionRespected ?? null });
  }
  // ফোকাস-ক্রম: ঘোষিত ক্রম অনন্য ও ১ থেকে ধারাবাহিক হতে হবে।
  if (focusOrders.length) {
    const orders = focusOrders.map((el) => el.focusOrder ?? null);
    const sorted = [...orders].sort((a, b) => (a ?? 0) - (b ?? 0));
    const sequential = sorted.every((v, i) => v === i + 1);
    checks++;
    if (!sequential)
      findings.push(finding("focus_order", focusOrders[0].id, "major",
        { declaredOrders: orders,
          elementIds: focusOrders.map((el) => el.id) }));
  }
  const bySeverity = { critical: 0, major: 0, minor: 0 };
  for (const f of findings) bySeverity[f.severity]++;
  return {
    checks, passed: checks - findings.length, failed: findings.length,
    bySeverity, findings,
    publishable: bySeverity.critical === 0,
    staticOnly: true, deviceVerified: false,
    screenReaderVerified: false, keyboardVerified: false, live: false,
  };
}
