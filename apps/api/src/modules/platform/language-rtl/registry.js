// ধাপ ৭৭১ Architect নকশা: locale registry ও দিক-নিয়ম এক জায়গায়।
// সৎ সীমানা: শুধু bn ও en live। ar/ur/fa/he RTL কাঠামোর জন্য
// নিবন্ধিত (planned) — এদের অনুবাদ চালু বলে দাবি করা হয় না;
// একে একে মানুষের পর্যালোচনা শেষ হলেই live হবে।
export const LOCALE_STATUSES = Object.freeze(
  ["planned", "preview", "live", "suspended"]);
export const DIRECTIONS = Object.freeze(["ltr", "rtl"]);
export const TRANSLATION_STATUSES = Object.freeze([
  "reviewed", "machine_unreviewed", "draft_unreviewed",
  "rejected", "withdrawn", "missing",
]);

export const SEED_LOCALES = Object.freeze([
  { code: "bn", tag: "bn-BD", nameBn: "বাংলা", nameEn: "Bangla",
    nativeName: "বাংলা", direction: "ltr", script: "Beng",
    status: "live", fallbackLocale: "en", numberingSystem: "beng" },
  { code: "en", tag: "en", nameBn: "ইংরেজি", nameEn: "English",
    nativeName: "English", direction: "ltr", script: "Latn",
    status: "live", fallbackLocale: "bn", numberingSystem: "latn" },
  { code: "ar", tag: "ar", nameBn: "আরবি", nameEn: "Arabic",
    nativeName: "العربية", direction: "rtl", script: "Arab",
    status: "planned", fallbackLocale: "bn", numberingSystem: "arab" },
  { code: "ur", tag: "ur", nameBn: "উর্দু", nameEn: "Urdu",
    nativeName: "اردو", direction: "rtl", script: "Arab",
    status: "planned", fallbackLocale: "bn", numberingSystem: "arabext" },
  { code: "fa", tag: "fa", nameBn: "ফারসি", nameEn: "Persian",
    nativeName: "فارسی", direction: "rtl", script: "Arab",
    status: "planned", fallbackLocale: "bn", numberingSystem: "arabext" },
  { code: "he", tag: "he", nameBn: "হিব্রু", nameEn: "Hebrew",
    nativeName: "עברית", direction: "rtl", script: "Hebr",
    status: "planned", fallbackLocale: "bn", numberingSystem: "latn" },
].map((l) => Object.freeze(l)));

// মূল লেখা: bn/en দুটোই একসঙ্গে, উৎস-পর্যালোচিত (core_seed)।
// নতুন ভাষা live হতে এই প্রতিটি চাবির মানুষের পর্যালোচনা লাগবে।
export const CORE_STRINGS = Object.freeze({
  "nav.home": { bn: "প্রধান পাতা", en: "Home" },
  "nav.settings": { bn: "সেটিংস", en: "Settings" },
  "action.save": { bn: "সংরক্ষণ করুন", en: "Save" },
  "action.cancel": { bn: "বাতিল করুন", en: "Cancel" },
  "action.back": { bn: "পিছনে যান", en: "Go back" },
  "action.next": { bn: "পরবর্তী", en: "Next" },
  "language.title": { bn: "ভাষা ও দিক", en: "Language and direction" },
  "language.machine_unreviewed": {
    bn: "এই অনুবাদ যন্ত্রের তৈরি এবং এখনো মানুষের পর্যালোচনা পায়নি।",
    en: "This translation is machine-made and has not been human-reviewed yet." },
  "language.fallback_notice": {
    bn: "এই লেখার অনুবাদ এখনো নেই; মূল ভাষায় দেখানো হচ্ছে।",
    en: "This text is not translated yet; showing the source language." },
  "language.not_live": {
    bn: "এই ভাষা এখনো চালু হয়নি।",
    en: "This locale is not live yet." },
});
export const CORE_KEYS = Object.freeze(Object.keys(CORE_STRINGS));

// দিক-নিয়ম: বাম/ডান নির্দিষ্ট মাপ নয়, যৌক্তিক শুরু/শেষ।
export const LOGICAL_PROPERTIES = Object.freeze({
  "margin-left": "margin-inline-start",
  "margin-right": "margin-inline-end",
  "padding-left": "padding-inline-start",
  "padding-right": "padding-inline-end",
  "border-left": "border-inline-start",
  "border-right": "border-inline-end",
  "left": "inset-inline-start",
  "right": "inset-inline-end",
  "text-align:left": "text-align:start",
  "text-align:right": "text-align:end",
});
export const FORBIDDEN_PHYSICAL = Object.freeze(
  Object.keys(LOGICAL_PROPERTIES));
// কোন আইকন RTL-এ উল্টাবে, কোনটি নয়: দিক-নির্দেশক তীর উল্টায়;
// ঘড়ি, লোগো, চালানো/থামানো, টিক চিহ্ন উল্টায় না।
export const ICON_DIRECTION = Object.freeze({
  flipInRtl: Object.freeze(["arrow_start", "arrow_end", "chevron_start",
    "chevron_end", "back", "forward", "undo", "redo", "reply",
    "trending_up", "list_indent"]),
  neverFlip: Object.freeze(["clock", "logo", "play", "pause", "check",
    "phone", "search", "calendar", "chart_axis", "media_timeline"]),
});
export const DIRECTION_RULES = Object.freeze({
  layout: "logical_start_end_only",
  logicalProperties: LOGICAL_PROPERTIES,
  forbiddenPhysical: FORBIDDEN_PHYSICAL,
  iconDirection: ICON_DIRECTION,
  // মিশ্র লেখায় ব্যবহারকারীর নাম/লেখা বিচ্ছিন্ন (bidi isolation);
  // ব্যবহারকারীর পাঠানো দিক-নিয়ন্ত্রণ চিহ্ন গ্রহণই হয় না।
  bidi: Object.freeze({ isolateUserContent: true,
    stripUserControls: true, userContentKeepsOwnDirection: true }),
  // চার্টের তথ্য-অক্ষ উল্টায় না; লেবেল শুরু-প্রান্তে থাকে।
  chart: Object.freeze({ dataAxis: "preserved",
    labels: "start_aligned", legend: "start_aligned" }),
  longText: Object.freeze({ wrap: true, minTouchTargetPx: 44,
    truncateButtons: false }),
});

export const iconFlips = (icon, direction) =>
  direction === "rtl" && ICON_DIRECTION.flipInRtl.includes(icon);
export const logicalProperty = (physical) =>
  LOGICAL_PROPERTIES[physical] ?? null;
// ঘোষিত শৈলীতে ভৌত (বাম/ডান) বৈশিষ্ট্য থাকলে সমস্যা তালিকা।
export function validateStyleDeclaration(style) {
  if (!style || typeof style !== "object" || Array.isArray(style))
    return ["style:not_object"];
  const problems = [];
  for (const key of Object.keys(style)) {
    if (FORBIDDEN_PHYSICAL.includes(key)
      || FORBIDDEN_PHYSICAL.some((p) => key.startsWith(`${p}:`)))
      problems.push(`${key}:use_${LOGICAL_PROPERTIES[key] ?? "logical"}`);
  }
  return problems;
}

const BIDI_CONTROL_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
export const hasBidiControls = (v) =>
  typeof v === "string" && BIDI_CONTROL_RE.test(v);
export const stripBidiControls = (v) =>
  String(v ?? "").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
// সার্ভার নিজে বিচ্ছিন্নকরণ যোগ করে; ব্যবহারকারীর চিহ্ন আগে ছাঁটা হয়।
export const isolateBidi = (v) =>
  `\u2066${stripBidiControls(v)}\u2069`;
// অনুবাদ সাধারণ লেখা মাত্র: মার্কআপ/স্ক্রিপ্ট/নিয়ন্ত্রণ চিহ্ন নয়।
export const isPlainTranslation = (v, max = 1000) =>
  typeof v === "string" && v.trim().length >= 1 && v.length <= max
  && !/[<>\u0000-\u001f\u007f]/.test(v) && !hasBidiControls(v)
  && !/(javascript:|data:text\/html|on\w+\s*=)/i.test(v);
export const placeholdersOf = (v) =>
  [...String(v ?? "").matchAll(/\{([a-z][a-z0-9_]*)\}/g)]
    .map((m) => m[1]).sort();

// সংখ্যার রূপ locale অনুযায়ী (bn-তে বাংলা অঙ্ক); মান সসীম হলেই।
export function formatNumber(locale, value) {
  const seed = SEED_LOCALES.find((l) => l.code === locale);
  if (!seed || typeof value !== "number" || !Number.isFinite(value))
    return null;
  return new Intl.NumberFormat(
    `${seed.tag}-u-nu-${seed.numberingSystem}`).format(value);
}
