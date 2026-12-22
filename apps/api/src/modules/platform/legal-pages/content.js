// ধাপ ৭৮৬–৭৯০: চারটি আইনি পৃষ্ঠা, দ্বিভাষিক সম্পূর্ণতা-গেট।
// এই মডিউল আইনি পরামর্শ দেয় না এবং আইনজীবীর পর্যালোচনার দাবি করে
// না; পর্যালোচক ভূমিকা থাকা আইনজীবী হওয়ার প্রমাণ নয়।
export const LEGAL_PAGES = Object.freeze([
  Object.freeze({ slug: "terms", nameBn: "শর্তাবলি",
    nameEn: "Terms", acceptanceRequired: true }),
  Object.freeze({ slug: "privacy", nameBn: "গোপনীয়তা নীতি",
    nameEn: "Privacy policy", acceptanceRequired: true }),
  Object.freeze({ slug: "refund", nameBn: "ফেরত নীতি",
    nameEn: "Refund policy", acceptanceRequired: false }),
  Object.freeze({ slug: "child-safety", nameBn: "শিশু নিরাপত্তা",
    nameEn: "Child safety", acceptanceRequired: false }),
]);
export const PAGE_SLUGS = Object.freeze(LEGAL_PAGES.map((p) => p.slug));
export const pageBySlug = (slug) =>
  LEGAL_PAGES.find((p) => p.slug === slug) ?? null;

// প্রতিটি প্রকাশিত পৃষ্ঠার সঙ্গে ব্যবস্থা নিজে এই সতর্কবার্তা জুড়ে
// দেয়; লেখক এটি বাদ দিতে বা বদলাতে পারেন না।
export const DISCLAIMER = Object.freeze({
  bn: "এই পৃষ্ঠা সাধারণ তথ্যের জন্য; এটি আইনি পরামর্শ নয়। নিজের পরিস্থিতির জন্য যোগ্য আইনজীবীর পরামর্শ নিন।",
  en: "This page is general information; it is not legal advice. Consult a qualified lawyer for your own situation.",
});

const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=|\]\s*\(|https?:\/\/|www\./i;
const PLACEHOLDER_RE = /\b(todo|tbd|lorem|placeholder|xxx)\b|\[insert|এখানে লিখুন|নমুনা লেখা/i;
// পরামর্শ/আইনজীবী-পর্যালোচনা/সম্পূর্ণ আইনসম্মতির বানানো দাবি গেটে আটকায়।
const CLAIM_RE = /we provide legal advice|our legal advice|reviewed by (a |our )?lawyer|lawyer[- ]reviewed|fully (legally )?compliant|court[- ]proof|আইনি পরামর্শ (দিই|দেওয়া হয়|পাবেন)|আইনজীবী(র| দ্বারা) পর্যালোচিত|সম্পূর্ণ আইনসম্মত/i;

export const hasMarkup = (v) =>
  typeof v === "string" && MARKUP_RE.test(v);

const textOk = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[<>\u0000-\u001f]/.test(v);

// কাঠামোগত যাচাই: খসড়া অসম্পূর্ণ থাকতে পারে (খালি লেখা, শূন্য
// অংশ), কিন্তু ভুল আকার বা স্ক্রিপ্ট/HTML/লিংক ঢুকতেই পারে না।
export function structuralErrors(content) {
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
      const max = f.startsWith("heading") ? 120 : 5000;
      if (v !== undefined && v !== "" && !textOk(v, 1, max))
        errors.push(`sections[${i}].${f}`);
      if (hasMarkup(v)) errors.push(`markup:sections[${i}].${f}`);
    }
  });
  return errors;
}

const allText = (c) => [c.titleBn, c.titleEn, c.summaryBn, c.summaryEn,
  ...(c.sections ?? []).flatMap((s) =>
    [s.headingBn, s.headingEn, s.bodyBn, s.bodyEn])]
  .filter((v) => typeof v === "string").join("\n");

// প্রকাশ-গেট: জমা, অনুমোদন ও প্রকাশ — তিন জায়গাতেই আবার চলে।
// দুই ভাষাই সম্পূর্ণ না হলে প্রকাশ নয়; কোনো ভাষা অন্যের বিকল্প নয়।
export function evaluateLegalGate(content) {
  const c = content ?? {};
  const failures = [];
  let checks = 0;
  const check = (ok, code) => { checks++; if (!ok) failures.push({ code }); };
  check(textOk(c.titleBn, 2, 120), "TITLE_BN");
  check(textOk(c.titleEn, 2, 120), "TITLE_EN");
  check(textOk(c.summaryBn, 5, 500), "SUMMARY_BN");
  check(textOk(c.summaryEn, 5, 500), "SUMMARY_EN");
  const sections = Array.isArray(c.sections) ? c.sections : [];
  check(sections.length >= 1 && sections.length <= 30, "SECTIONS");
  sections.forEach((s, i) => {
    check(textOk(s?.headingBn, 2, 120), `SECTION_${i}_HEADING_BN`);
    check(textOk(s?.headingEn, 2, 120), `SECTION_${i}_HEADING_EN`);
    check(textOk(s?.bodyBn, 10, 5000), `SECTION_${i}_BODY_BN`);
    check(textOk(s?.bodyEn, 10, 5000), `SECTION_${i}_BODY_EN`);
  });
  const text = allText(c);
  check(!hasMarkup(text), "PLAIN_TEXT");
  check(!PLACEHOLDER_RE.test(text), "NO_PLACEHOLDER");
  check(!CLAIM_RE.test(text), "NO_LEGAL_ADVICE_CLAIM");
  check(typeof c.materialChange === "boolean", "MATERIAL_FLAG");
  return { ok: failures.length === 0, checks, failures };
}

export const emptyContent = () => ({
  titleBn: "", titleEn: "", summaryBn: "", summaryEn: "",
  sections: [], materialChange: false,
});
