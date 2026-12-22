// ধাপ ৮২৬–৮৩০: শ্রেণি, ভিত্তি ও বিজ্ঞপ্তি-গেটের স্থির তালিকা।
// ভিত্তি সবসময় শুধু ঘোষিত; এই মডিউল আইনি ভিত্তি প্রমাণ করে না
// এবং আইনি পরামর্শ দেয় না (legalAdvice: false)।
export const PRIVACY_ROLES = Object.freeze([
  "member", "tenant_admin", "privacy_ops", "module_owner",
  "super_admin",
]);
export const STAFF_ROLES = Object.freeze(
  ["privacy_ops", "module_owner", "super_admin"]);
export const DATA_CATEGORIES = Object.freeze([
  "account", "contact", "content", "learning", "payment_record",
  "device", "usage", "support", "location", "biometric", "health",
  "behavioural", "advertising_profile", "contacts_list",
  "identity_document",
]);
// শিশুদের জন্য কখনো অনুমোদিত নয় — তালিকাতেই বাঁধা।
export const CHILD_FORBIDDEN_CATEGORIES = Object.freeze([
  "location", "biometric", "health", "behavioural",
  "advertising_profile", "contacts_list", "identity_document",
  "payment_record",
]);
export const SENSITIVE_CATEGORIES = Object.freeze([
  "biometric", "health", "identity_document", "location",
]);
export const DECLARED_BASES = Object.freeze([
  "consent", "contract_declared", "legal_obligation_declared",
  "legitimate_interest_declared",
]);
export const RETENTION_CLASSES = Object.freeze([
  "until_withdrawal", "account_life", "legal_hold_declared",
  "review_required",
]);
export const PURPOSE_STATUSES = Object.freeze(
  ["draft", "active", "retired"]);
export const NOTICE_STATUSES = Object.freeze([
  "draft", "published", "superseded", "withdrawn",
]);
export const REQUEST_TYPES = Object.freeze([
  "access", "correction", "export", "restriction", "objection",
  "erasure",
]);
export const REQUEST_STATUSES = Object.freeze([
  "identity_unverified", "identity_verified", "partially_fulfilled",
  "fulfilled", "rejected", "withdrawn",
]);
export const REJECT_REASONS = Object.freeze([
  "identity_failed", "duplicate", "not_applicable_declared",
  "legal_hold_declared",
]);
export const DISCLAIMER = Object.freeze({
  bn: "এই পৃষ্ঠা সাধারণ তথ্যের জন্য; এটি আইনি পরামর্শ নয়। নিজের পরিস্থিতির জন্য যোগ্য আইনজীবীর পরামর্শ নিন। সম্মতি প্রত্যাহার ভবিষ্যৎ ব্যবহার বন্ধ করে, কিন্তু আইনি বাধ্যবাধকতার নথি মুছে না।",
  en: "This page is general information; it is not legal advice. Consult a qualified lawyer for your own situation. Withdrawing consent stops future use but does not erase records kept under a legal obligation.",
});
const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=|\]\s*\(|https?:\/\/|www\./i;
const PLACEHOLDER_RE = /\b(todo|tbd|lorem|placeholder|xxx)\b|\[insert|এখানে লিখুন|নমুনা লেখা/i;
const CLAIM_RE = /we provide legal advice|our legal advice|reviewed by (a |our )?lawyer|lawyer[- ]reviewed|fully (legally )?compliant|court[- ]proof|আইনি পরামর্শ (দিই|দেওয়া হয়|পাবেন)|আইনজীবী(র| দ্বারা) পর্যালোচিত|সম্পূর্ণ আইনসম্মত/i;
export const hasMarkup = (v) =>
  typeof v === "string" && MARKUP_RE.test(v);
const textOk = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[<>\u0000-\u001f]/.test(v);

export function noticeStructuralErrors(content) {
  const errors = [];
  if (!content || typeof content !== "object" || Array.isArray(content))
    return ["content"];
  for (const f of ["titleBn", "titleEn", "summaryBn", "summaryEn"]) {
    const v = content[f];
    if (v !== undefined && v !== ""
      && !textOk(v, 1, f.startsWith("title") ? 120 : 500)) errors.push(f);
    if (hasMarkup(v)) errors.push(`markup:${f}`);
  }
  if (content.materialChange !== undefined
    && typeof content.materialChange !== "boolean")
    errors.push("materialChange");
  if (content.purposeKeys !== undefined
    && (!Array.isArray(content.purposeKeys)
      || content.purposeKeys.length > 200
      || content.purposeKeys.some((k) => typeof k !== "string")))
    errors.push("purposeKeys");
  const sections = content.sections ?? [];
  if (!Array.isArray(sections) || sections.length > 30)
    errors.push("sections");
  else sections.forEach((s, i) => {
    if (!s || typeof s !== "object" || Array.isArray(s)) {
      errors.push(`sections[${i}]`); return;
    }
    for (const k of Object.keys(s))
      if (!["headingBn", "headingEn", "bodyBn", "bodyEn"].includes(k))
        errors.push(`sections[${i}].${k}`);
    for (const f of ["headingBn", "headingEn", "bodyBn", "bodyEn"]) {
      const v = s[f];
      if (v !== undefined && v !== ""
        && !textOk(v, 1, f.startsWith("heading") ? 120 : 5000))
        errors.push(`sections[${i}].${f}`);
      if (hasMarkup(v)) errors.push(`markup:sections[${i}].${f}`);
    }
  });
  return errors;
}
export const emptyNotice = () => ({
  titleBn: "", titleEn: "", summaryBn: "", summaryEn: "",
  sections: [], purposeKeys: [], materialChange: false,
});
// প্রকাশ-গেট: দুই ভাষা সম্পূর্ণ + সক্রিয় উদ্দেশ্যের পূর্ণ আবরণ।
// activeKeys সেবা থেকে আসে; আবরণ ছাড়া প্রকাশ নয়।
export function evaluateNoticeGate(content, activeKeys = []) {
  const c = content ?? {};
  const failures = [];
  let checks = 0;
  const check = (ok, code) => { checks++; if (!ok) failures.push({ code }); };
  check(textOk(c.titleBn, 2, 120), "title_bn");
  check(textOk(c.titleEn, 2, 120), "title_en");
  check(textOk(c.summaryBn, 10, 500), "summary_bn");
  check(textOk(c.summaryEn, 10, 500), "summary_en");
  check(Array.isArray(c.sections) && c.sections.length >= 1, "sections");
  for (const s of c.sections ?? []) {
    check(textOk(s?.headingBn, 2, 120), "section_heading_bn");
    check(textOk(s?.headingEn, 2, 120), "section_heading_en");
    check(textOk(s?.bodyBn, 10, 5000), "section_body_bn");
    check(textOk(s?.bodyEn, 10, 5000), "section_body_en");
  }
  check(typeof c.materialChange === "boolean", "material_change");
  const keys = Array.isArray(c.purposeKeys) ? c.purposeKeys : [];
  check(new Set(keys).size === keys.length, "purpose_keys_unique");
  check(activeKeys.every((k) => keys.includes(k)),
    "active_purpose_coverage");
  check(keys.every((k) => activeKeys.includes(k)),
    "no_unknown_or_retired_purpose");
  const all = [c.titleBn, c.titleEn, c.summaryBn, c.summaryEn,
    ...(c.sections ?? []).flatMap((s) =>
      [s?.headingBn, s?.headingEn, s?.bodyBn, s?.bodyEn])]
    .filter((v) => typeof v === "string").join("\n");
  check(!PLACEHOLDER_RE.test(all), "no_placeholder");
  check(!CLAIM_RE.test(all), "no_legal_claim");
  check(!hasMarkup(all), "plain_text");
  return { ok: failures.length === 0, checks, failures,
    coverage: { activePurposes: activeKeys.length,
      listedPurposes: keys.length } };
}
