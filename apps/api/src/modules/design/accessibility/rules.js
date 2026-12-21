// Accessibility foundation rules (steps 166-170), spec module
// design/accessibility. Every screen must be usable by keyboard,
// screen reader and low vision; these rules are the floor no screen
// may break. Rule text is bilingual (bn+en) like every user-facing
// string in this platform. Pure data + contrast math, no I/O.

export const A11Y_RULES = Object.freeze([
  { code: "keyboard-reachable", severity: "critical",
    title: { bn: "কীবোর্ডে পৌঁছানো ও চালানো যায়", en: "Keyboard reachable and operable" },
    guidance: { bn: "প্রতিটি কাজ কীবোর্ড দিয়েই শেষ করা যাবে; click-only বোতাম নয়।",
      en: "Every action must be completable by keyboard; no click-only controls." } },
  { code: "focus-visible", severity: "critical",
    title: { bn: "ফোকাসের দৃশ্যমান চিহ্ন", en: "Visible focus indicator" },
    guidance: { bn: "ফোকাসে অন্তত ২px রেখা, পেছনের রঙের সঙ্গে বৈপরীত্য অন্তত ৩:১।",
      en: "Focus outline at least 2px with at least 3:1 contrast against the background." } },
  { code: "accessible-name", severity: "critical",
    title: { bn: "নাম ও ভূমিকার সঠিক ঘোষণা", en: "Correct name and role" },
    guidance: { bn: "প্রতিটি উপাদানের বাংলা ও ইংরেজি নাম এবং সঠিক ভূমিকা থাকবে।",
      en: "Every component has a Bangla and English name and a correct role." } },
  { code: "label-in-name", severity: "critical",
    title: { bn: "দৃশ্যমান লেবেল নামের ভেতরে", en: "Visible label inside accessible name" },
    guidance: { bn: "লুকানো লেবেলে অন্য নির্দেশ বসানো যাবে না; যা দেখা যায় তাই শোনা যাবে।",
      en: "No hidden label with a different instruction; what is seen is what is announced." } },
  { code: "contrast-aa", severity: "critical",
    title: { bn: "রঙের বৈপরীত্য (WCAG AA)", en: "Colour contrast (WCAG AA)" },
    guidance: { bn: "সাধারণ লেখা অন্তত ৪.৫:১, বড় লেখা ও ফোকাস অন্তত ৩:১; সতর্কবার্তাও।",
      en: "Normal text at least 4.5:1, large text and focus at least 3:1, warnings included." } },
  { code: "touch-target", severity: "major",
    title: { bn: "ছোঁয়ার লক্ষ্যের আকার ও ফাঁক", en: "Touch target size and spacing" },
    guidance: { bn: "লক্ষ্য অন্তত ৪৪×৪৪px, পাশের লক্ষ্য থেকে ফাঁক অন্তত ৮px।",
      en: "Targets at least 44x44px with at least 8px spacing from neighbours." } },
  { code: "reduced-motion", severity: "major",
    title: { bn: "গতি কমানোর পছন্দ", en: "Reduced-motion preference" },
    guidance: { bn: "গতি কমানোর পছন্দ চালু থাকলে অ্যানিমেশন বন্ধ বা কম হবে।",
      en: "When reduced motion is preferred, animation stops or is reduced." } },
  { code: "not-color-only", severity: "major",
    title: { bn: "শুধু রঙ দিয়ে অবস্থা নয়", en: "Status not by colour alone" },
    guidance: { bn: "অবস্থা রঙের পাশাপাশি লেখা বা চিহ্ন দিয়েও বোঝানো হবে।",
      en: "Status is conveyed by text or icon as well as colour." } },
  { code: "alt-text", severity: "major",
    title: { bn: "ছবির বিকল্প-লেখা", en: "Image alternative text" },
    guidance: { bn: "ছবির বাংলা ও ইংরেজি বিকল্প-লেখা, অথবা সাজসজ্জা হিসেবে স্পষ্ট চিহ্ন।",
      en: "Images carry Bangla and English alt text, or are explicitly decorative." } },
  { code: "focus-management", severity: "critical",
    title: { bn: "সংলাপে ফোকাস ব্যবস্থাপনা", en: "Dialog focus management" },
    guidance: { bn: "সংলাপে ফোকাস ভেতরে থাকে, Escape-এ বের হওয়া যায়, বন্ধ হলে আগের জায়গায় ফেরে।",
      en: "Focus stays in the dialog, Escape exits, and focus returns on close." } },
  { code: "error-announced", severity: "major",
    title: { bn: "ত্রুটি পর্দা-পাঠকে পৌঁছায়", en: "Errors announced to screen readers" },
    guidance: { bn: "ত্রুটি বার্তা live-region বা describedBy দিয়ে ঘোষিত হবে।",
      en: "Error messages are announced via a live region or describedBy." } },
  { code: "no-invisible-interactive", severity: "critical",
    title: { bn: "অদৃশ্য বোতাম নয়", en: "No invisible interactive elements" },
    guidance: { bn: "অদৃশ্য বা aria-hidden উপাদান focusable বা ক্লিকযোগ্য হবে না।",
      en: "Invisible or aria-hidden elements are never focusable or clickable." } },
  { code: "label-wrap", severity: "minor",
    title: { bn: "লম্বা বাংলা লেবেল মোড়ানো", en: "Long Bangla labels wrap" },
    guidance: { bn: "লম্বা লেবেল মোড়ানো হবে, বোতাম ভাঙবে না বা লেখা কাটা যাবে না।",
      en: "Long labels wrap; buttons do not break and text is not cut off." } },
  { code: "screen-structure", severity: "major",
    title: { bn: "পর্দার কাঠামো", en: "Screen structure" },
    guidance: { bn: "skip-link, main landmark, শিরোনামের ক্রম ও ভাষা ঘোষণা থাকবে।",
      en: "Skip link, main landmark, heading order and language declaration present." } },
].map((r) => Object.freeze({ ...r, title: Object.freeze(r.title),
  guidance: Object.freeze(r.guidance) })));

export const RULE_BY_CODE = new Map(A11Y_RULES.map((r) => [r.code, r]));
export const SEVERITIES = Object.freeze(["critical", "major", "minor"]);
export const INTERACTIVE_KINDS = Object.freeze(
  ["button", "link", "input", "select", "textarea", "checkbox",
   "radio", "switch", "tab", "menuitem", "slider"]);
export const VALID_ROLES = Object.freeze(
  ["button", "link", "textbox", "combobox", "checkbox", "radio",
   "switch", "tab", "tablist", "menu", "menuitem", "slider",
   "dialog", "alertdialog", "img", "status", "alert", "navigation",
   "main", "banner", "contentinfo", "list", "listitem", "heading",
   "form", "search", "region", "presentation", "none"]);
export const LIMITS = Object.freeze({
  touchTargetMinPx: 44, targetSpacingMinPx: 8, focusOutlineMinPx: 2,
  contrastNormal: 4.5, contrastLarge: 3, nameMaxChars: 120,
  longLabelChars: 40,
});

// --- WCAG contrast math (mirrors packages/design color.js shape) ---
export function hexToRgb(hex) {
  const m = typeof hex === "string" && hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
const channel = (c) => { const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export function contrastRatio(a, b) {
  const ca = hexToRgb(a), cb = hexToRgb(b);
  if (!ca || !cb) return null;
  const lum = ({ r, g, b }) =>
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const [hi, lo] = [lum(ca), lum(cb)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Bidi overrides / zero-width / control chars in a name can make a
// screen reader announce something different from what is shown.
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
export function hasUnsafeNameChars(text) {
  return typeof text === "string" && UNSAFE_NAME_CHARS.test(text);
}
export function cleanName(text) {
  if (typeof text !== "string") return "";
  return text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ").trim().slice(0, LIMITS.nameMaxChars);
}
const norm = (s) => cleanName(String(s ?? "")).toLocaleLowerCase("en");
export function labelInName(visible, accessible) {
  const v = norm(visible), a = norm(accessible);
  return v.length > 0 && a.includes(v);
}
