// ধাপ ৮৫৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। পোর্ট অসংযুক্ত থাকলে
// সেই সৎ অবস্থা পর্দায় স্পষ্ট; সংবেদনশীল সংগ্রহের সীমাও লেখা।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ফিল্ড নির্মাতা", en: "Field builder" },
  draft: { bn: "খসড়া — প্রকাশ হয়নি", en: "Draft — not published" },
  published: { bn: "প্রকাশিত", en: "Published" },
  archived: { bn: "প্রত্যাহার করা", en: "Archived" },
  text: { bn: "লেখা", en: "Text" },
  long_text: { bn: "বড় লেখা", en: "Long text" },
  number: { bn: "সংখ্যা", en: "Number" },
  date: { bn: "তারিখ", en: "Date" },
  boolean: { bn: "হ্যাঁ/না", en: "Yes/no" },
  choice: { bn: "পছন্দ", en: "Choice" },
  multi_choice: { bn: "একাধিক পছন্দ", en: "Multiple choice" },
  file: { bn: "ফাইল", en: "File" },
  standard: { bn: "সাধারণ তথ্য", en: "Standard data" },
  personal: { bn: "ব্যক্তিগত তথ্য — উদ্দেশ্যসহ", en: "Personal data — with stated purpose" },
  required: { bn: "বাধ্যতামূলক", en: "Required" },
  optional: { bn: "ঐচ্ছিক", en: "Optional" },
  empty: { bn: "এখনো কোনো ক্ষেত্র নেই।", en: "No fields yet." },
  sensitiveLimit: { bn: "পাসওয়ার্ড, টোকেন বা শিশুর ব্যক্তিগত তথ্য সংগ্রহের ক্ষেত্র বানানো যাবে না।", en: "Fields collecting passwords, tokens or a child's personal information cannot be created." },
  ownerPortUnbound: { bn: "মালিক যাচাই সংযুক্ত নয়; ক্ষেত্র খসড়াই থাকবে, প্রকাশ হবে না।", en: "Owner verification is not connected; fields stay drafts and cannot be published." },
  filePortUnbound: { bn: "ফাইল যাচাই সংযুক্ত নয়; ফাইলের মান গ্রহণ হবে না।", en: "File validation is not connected; file values will not be accepted." },
  frozen: { bn: "নতুন ক্ষেত্র, বদল ও প্রকাশ বন্ধ; প্রত্যাহার চলবে।", en: "New fields, changes and publishing are disabled; revoking still works." },
  condition: { bn: "শর্তে দেখানো হয়", en: "Shown conditionally" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function fieldBuilderScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const field = data?.field ?? null;
  const card = (f) => ({
    ownerKey: f.ownerKey, fieldKey: f.fieldKey,
    title: escapeHtml(loc === "en" ? f.labelEn : f.labelBn),
    labelBn: f.labelBn, labelEn: f.labelEn,
    type: f.type,
    typeLabel: pick(LABELS[f.type] ?? LABELS.text, loc),
    status: f.status,
    statusLabel: pick(LABELS[f.status] ?? LABELS.draft, loc),
    required: f.required,
    requiredLabel: pick(f.required
      ? LABELS.required : LABELS.optional, loc),
    position: f.position,
    classification: f.classification,
    classificationLabel: pick(
      LABELS[f.classification] ?? LABELS.standard, loc),
    conditional: Boolean(f.visibility),
    conditionLabel: f.visibility
      ? pick(LABELS.condition, loc) : null,
    selected: field?.ownerKey === f.ownerKey
      && field?.fieldKey === f.fieldKey,
  });
  return {
    state: field ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: field ? null : pick(LABELS.empty, loc),
    sensitiveLimitLabel: pick(LABELS.sensitiveLimit, loc),
    fieldCards: (data?.fields ?? []).map(card),
    title: field ? escapeHtml(loc === "en"
      ? field.labelEn : field.labelBn) : null,
    help: field ? escapeHtml((loc === "en"
      ? field.helpEn : field.helpBn) ?? "") || null : null,
    type: field?.type ?? null,
    typeLabel: field
      ? pick(LABELS[field.type] ?? LABELS.text, loc) : null,
    status: field?.status ?? null,
    statusLabel: field
      ? pick(LABELS[field.status] ?? LABELS.draft, loc) : null,
    classification: field?.classification ?? null,
    purpose: field ? escapeHtml((loc === "en"
      ? field.purposeEn : field.purposeBn) ?? "") || null : null,
    optionCards: (field?.options ?? []).map((o) => ({
      value: o.value,
      title: escapeHtml(loc === "en" ? o.labelEn : o.labelBn),
    })),
    visibility: field?.visibility ?? null,
    canEdit: field?.canEdit ?? false,
    canPublish: field?.canPublish ?? false,
    canArchive: field?.canArchive ?? false,
    ownerPortBound: data?.ownerPortBound ?? false,
    ownerPortLabel: data?.ownerPortBound
      ? null : pick(LABELS.ownerPortUnbound, loc),
    filePortBound: data?.filePortBound ?? false,
    filePortLabel: data?.filePortBound
      ? null : pick(LABELS.filePortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function fieldBuilderErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, fieldCards: [],
    optionCards: [], languageToggle: toggle(loc),
    auditChain: false, layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false,
  };
}
