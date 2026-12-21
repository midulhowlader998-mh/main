// Bilingual catalog (steps 366-370): Bangla is a first-class locale,
// not a later translation. Every core entry ships bn+en together,
// human-reviewed. A value always carries its provenance (origin +
// reviewed); machine output can never be registered or served as
// human-reviewed. Plain text only -- markup in a translation value is
// rejected at registration, never rendered.
export const LOCALES = Object.freeze(["bn", "en"]);
export const DEFAULT_LOCALE = "bn";
export const MAX_TEXT_CHARS = 500;
export const KEY_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

const BENGALI_RE = /[\u0980-\u09FF]/;
const LATIN_WORD_RE = /[A-Za-z]{2,}/g;
// Bidi overrides/isolates can spoof mixed-direction text; ZWJ/ZWNJ
// (U+200C/U+200D) stay allowed -- Bengali conjuncts need them.
const BIDI_CONTROL_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const CONTROL_RE = /[\u0000-\u001F\u007F]/;
const PLACEHOLDER_RE = /\{([a-z][a-z0-9_]*)\}/g;

export const FALLBACK_NOTICE = Object.freeze({
  bn: "এই লেখাটির বাংলা অনুবাদ এখনো হয়নি; ইংরেজি লেখাটি দেখানো হচ্ছে।",
  en: "The English translation is not available yet; showing the Bangla text.",
});
export const MACHINE_NOTICE = Object.freeze({
  bn: "এই অনুবাদটি যন্ত্রে তৈরি এবং মানুষের যাচাই হয়নি।",
  en: "This translation is machine-generated and not human-reviewed.",
});
export const UNAVAILABLE_TEXT = Object.freeze({
  bn: "এই লেখাটি এখন পাওয়া যাচ্ছে না।",
  en: "This text is not available yet.",
});

const reviewed = (text) =>
  Object.freeze({ text, origin: "human", reviewed: true });

// Core UI strings: bn+en together, both human-reviewed. No entry may
// exist in one locale only; legacy partial rows enter separately in
// the service and are served with an honest fallback mark.
export const CORE_ENTRIES = Object.freeze([
  { key: "nav.home", values: { bn: reviewed("প্রধান পাতা"), en: reviewed("Home") } },
  { key: "nav.settings", values: { bn: reviewed("সেটিংস"), en: reviewed("Settings") } },
  { key: "common.save", values: { bn: reviewed("সংরক্ষণ করুন"), en: reviewed("Save") } },
  { key: "common.cancel", values: { bn: reviewed("বাতিল করুন"), en: reviewed("Cancel") } },
  { key: "common.search", values: { bn: reviewed("খুঁজুন"), en: reviewed("Search") } },
  { key: "common.loading", values: { bn: reviewed("আনা হচ্ছে"), en: reviewed("Loading") } },
  { key: "common.error", values: { bn: reviewed("কিছু একটা ভুল হয়েছে"), en: reviewed("Something went wrong") } },
  { key: "common.retry", values: { bn: reviewed("আবার চেষ্টা করুন"), en: reviewed("Try again") } },
  { key: "auth.sign_in", values: { bn: reviewed("প্রবেশ করুন"), en: reviewed("Sign in") } },
  { key: "auth.sign_out", values: { bn: reviewed("বের হয়ে যান"), en: reviewed("Sign out") } },
  { key: "settings.language", values: { bn: reviewed("ভাষা"), en: reviewed("Language") } },
  { key: "settings.language_help", values: {
    bn: reviewed("আপনার পছন্দের ভাষা বেছে নিন; পছন্দটি সংরক্ষিত থাকবে।"),
    en: reviewed("Choose your preferred language; your choice will be saved."),
  } },
  { key: "settings.language_saved", values: {
    bn: reviewed("ভাষার পছন্দ সংরক্ষিত হয়েছে"),
    en: reviewed("Language preference saved"),
  } },
  { key: "common.welcome", values: {
    bn: reviewed("স্বাগতম, {name}"),
    en: reviewed("Welcome, {name}"),
  } },
].map((e) => Object.freeze({ ...e, values: Object.freeze(e.values) })));

export function placeholdersOf(text) {
  return [...String(text).matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();
}

// Script integrity for one value. bn must actually be Bangla script
// (a Latin sentence labelled bn is a defect, not a translation);
// en must not smuggle Bangla script. One short Latin token inside bn
// (a brand or "EN") is tolerated; a mixed-language sentence is not.
export function validateValue(locale, value) {
  const problems = [];
  if (!value || typeof value !== "object") return [`${locale}:missing`];
  const { text, origin, reviewed: isReviewed, reviewedBy } = value;
  if (typeof text !== "string" || !text.trim()) problems.push(`${locale}:empty`);
  else {
    if (text.length > MAX_TEXT_CHARS) problems.push(`${locale}:too_long`);
    if (text !== text.normalize("NFC")) problems.push(`${locale}:not_nfc`);
    if (CONTROL_RE.test(text)) problems.push(`${locale}:control_chars`);
    if (BIDI_CONTROL_RE.test(text)) problems.push(`${locale}:bidi_controls`);
    if (/[<>]/.test(text)) problems.push(`${locale}:markup_not_allowed`);
    const bare = text.replace(PLACEHOLDER_RE, " ");
    if (locale === "bn") {
      if (!BENGALI_RE.test(bare)) problems.push("bn:no_bangla_script");
      const latinWords = bare.match(LATIN_WORD_RE) ?? [];
      if (latinWords.length > 1) problems.push("bn:mixed_language");
    }
    if (locale === "en") {
      if (!/[A-Za-z]/.test(bare)) problems.push("en:no_latin_script");
      if (BENGALI_RE.test(bare)) problems.push("en:mixed_language");
    }
  }
  if (!["human", "machine"].includes(origin)) problems.push(`${locale}:bad_origin`);
  if (typeof isReviewed !== "boolean") problems.push(`${locale}:reviewed_not_boolean`);
  // Machine output presented as reviewed is forbidden. A machine
  // draft a named human actually reviewed is legitimate -- and the
  // reviewer must be recorded, in code and in the migration CHECK.
  if (origin === "machine" && isReviewed === true &&
      !(typeof reviewedBy === "string" && reviewedBy.trim()))
    problems.push(`${locale}:machine_claimed_reviewed`);
  return problems;
}

// Full registration validation: both locales together, placeholder
// parity between them. Returns problem codes; empty means valid.
export function validateEntry(entry) {
  const problems = [];
  if (!entry || typeof entry !== "object") return ["entry:missing"];
  if (typeof entry.key !== "string" || !KEY_RE.test(entry.key))
    problems.push("key:invalid");
  if (entry.tenantId !== undefined && entry.tenantId !== null &&
      (typeof entry.tenantId !== "string" ||
       entry.tenantId.length < 1 || entry.tenantId.length > 128))
    problems.push("tenant:invalid");
  for (const locale of LOCALES)
    problems.push(...validateValue(locale, entry.values?.[locale]));
  const bnPh = placeholdersOf(entry.values?.bn?.text ?? "");
  const enPh = placeholdersOf(entry.values?.en?.text ?? "");
  if (JSON.stringify(bnPh) !== JSON.stringify(enPh))
    problems.push("placeholders:mismatch");
  return problems;
}
