// ধাপ ৭৯১ নকশা: শ্রেণি অনুযায়ী দায়িত্ব ও গুরুত্বের নিয়ম, সংবেদনশীল
// তথ্য শনাক্তকরণ এবং নির্দেশিকা প্রকাশ-গেট। গুরুত্ব শুধু সারির
// ক্রম ঠিক করে; কোনো সময়ের প্রতিশ্রুতি এখানে নেই, কোথাও নেই।
export const CATEGORIES = Object.freeze([
  { id: "account", nameBn: "হিসাব ও প্রবেশ", nameEn: "Account and sign-in",
    queue: "account", priorityFloor: "normal" },
  { id: "billing", nameBn: "পেমেন্ট ও বিল", nameEn: "Payments and billing",
    queue: "billing", priorityFloor: "high" },
  { id: "technical", nameBn: "কারিগরি সমস্যা", nameEn: "Technical problem",
    queue: "technical", priorityFloor: "normal" },
  { id: "content", nameBn: "বিষয়বস্তু", nameEn: "Content",
    queue: "content", priorityFloor: "low" },
  { id: "safety", nameBn: "নিরাপত্তা ও অপব্যবহার", nameEn: "Safety and abuse",
    queue: "safety", priorityFloor: "urgent" },
  { id: "other", nameBn: "অন্যান্য", nameEn: "Other",
    queue: "general", priorityFloor: "low" },
]);
export const CATEGORY_IDS = Object.freeze(CATEGORIES.map((c) => c.id));
export const categoryById = (id) =>
  CATEGORIES.find((c) => c.id === id) ?? null;
export const PRIORITIES = Object.freeze(
  ["low", "normal", "high", "urgent"]);
const rank = (p) => PRIORITIES.indexOf(p);
// কার্যকর গুরুত্ব = ব্যবহারকারীর চাওয়া ও শ্রেণির ন্যূনতম স্তরের বড়টি।
export const effectivePriority = (categoryId, requested) => {
  const floor = categoryById(categoryId)?.priorityFloor ?? "normal";
  const want = PRIORITIES.includes(requested) ? requested : "normal";
  return rank(want) >= rank(floor) ? want : floor;
};
export const raisePriority = (p) =>
  PRIORITIES[Math.min(rank(p) + 1, PRIORITIES.length - 1)];

// সংবেদনশীল তথ্য: শুধু শব্দ থাকলেই আটকায় না ("পাসওয়ার্ড কাজ করছে
// না" বৈধ অভিযোগ); মানসহ লিখলে আটকায়। শনাক্ত মান কখনো ফেরত
// দেওয়া বা সংরক্ষণ করা হয় না, শুধু ধরন জানানো হয়।
const SECRET_VALUE =
  /(password|passwd|পাসওয়ার্ড|otp|ওটিপি|pin|পিন|secret|গোপন\s*কোড)\s*[:=ঃ]\s*\S+/i;
const ONE_TIME_CODE =
  /\b(otp|ওটিপি|verification code|যাচাই(য়ের)?\s*কোড)\b[^0-9]{0,12}[0-9]{4,8}\b/i;
const CARD_NUMBER = /\b(?:[0-9][ -]?){12,18}[0-9]\b/;
const MOBILE_WALLET_PIN =
  /(bkash|nagad|rocket|বিকাশ|নগদ|রকেট)[^0-9]{0,20}\b[0-9]{4,6}\b/i;
export function sensitiveKinds(text) {
  const kinds = [];
  const s = String(text ?? "");
  if (SECRET_VALUE.test(s)) kinds.push("secret_value");
  if (ONE_TIME_CODE.test(s)) kinds.push("one_time_code");
  if (CARD_NUMBER.test(s.replace(/[^\d -]/g, " "))) kinds.push("payment_card");
  if (MOBILE_WALLET_PIN.test(s)) kinds.push("wallet_pin");
  return kinds;
}
export const SENSITIVE_WARNING = Object.freeze({
  bn: "সাপোর্টে পাসওয়ার্ড, একবারের কোড বা পেমেন্টের তথ্য কখনো লিখবেন না; কর্মীরা এগুলো চাইবেন না।",
  en: "Never write passwords, one-time codes or payment details in support; staff will never ask for them.",
});

// নির্দেশিকা (নিজে-সমাধান): খসড়া অসম্পূর্ণ থাকতে পারে, প্রকাশে
// দুই ভাষাই সম্পূর্ণ লাগবে; কোনো ভাষা অন্যের বিকল্প নয়।
const PLACEHOLDER = /(todo|placeholder|tbd|lorem|নমুনা লেখা|পরে লিখ)/i;
export const hasMarkup = (v) =>
  typeof v === "string" && /[<>]/.test(v);
export function articleGate(article) {
  const failures = [];
  const need = (field, min) => {
    const v = article?.[field];
    if (typeof v !== "string" || v.trim().length < min)
      failures.push(`${field}:incomplete`);
    else if (PLACEHOLDER.test(v)) failures.push(`${field}:placeholder`);
    else if (hasMarkup(v)) failures.push(`${field}:markup`);
  };
  need("titleBn", 3); need("titleEn", 3);
  need("bodyBn", 40); need("bodyEn", 40);
  return { ok: failures.length === 0, failures };
}
export const ATTACHMENT_MIME = Object.freeze([
  "image/png", "image/jpeg", "image/webp",
  "application/pdf", "text/plain",
]);
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
