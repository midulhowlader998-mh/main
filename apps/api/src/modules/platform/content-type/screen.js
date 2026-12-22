// ধাপ ৮৫৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; পোর্ট অসংযুক্ত থাকলে সেই সৎ অবস্থা
// ও শিশু সুরক্ষা শ্রেণি পর্দায় স্পষ্ট থাকে।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "কনটেন্ট টাইপ", en: "Content types" },
  draft: { bn: "খসড়া", en: "Draft" },
  active: { bn: "চলতি", en: "Active" },
  retired: { bn: "বন্ধ — নতুন বিষয়বস্তু নয়, পুরোনো অক্ষত", en: "Retired — no new entries, existing content kept" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  empty: { bn: "এখনো কোনো কনটেন্ট টাইপ নেই।", en: "No content types yet." },
  general: { bn: "সাধারণ দর্শক", en: "General audience" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু-নির্দেশিত সুরক্ষা শ্রেণি", en: "Child-directed safety class" },
  adult_only: { bn: "শুধু প্রাপ্তবয়স্ক", en: "Adults only" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; entries stay publish-pending and must not be called published." },
  entitlementPortUnbound: { bn: "অধিকার-যাচাই সংযুক্ত নয়; সীমাবদ্ধ বিষয়বস্তু আটকে (pending) থাকবে।", en: "Entitlement checking is not connected; restricted content stays withheld (pending)." },
  frozen: { bn: "নতুন ধরন, বিষয়বস্তু ও প্রকাশ বন্ধ; প্রত্যাহার ও কড়া করা চলবে।", en: "New types, entries and publishing are disabled; withdrawing and tightening still work." },
  withheld: { bn: "মান আটকানো — অধিকার যাচাই বাকি", en: "Values withheld — entitlement check pending" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function contentTypeScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const type = data?.type ?? null;
  return {
    state: type ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: type ? null : pick(LABELS.empty, loc),
    typeCards: (data?.types ?? []).map((t) => ({
      typeKey: t.typeKey,
      title: escapeHtml(loc === "en" ? t.titleEn : t.titleBn),
      titleBn: t.titleBn, titleEn: t.titleEn,
      status: t.status,
      statusLabel: pick(LABELS[t.status] ?? LABELS.draft, loc),
      purpose: t.purpose, audienceClass: t.audienceClass,
      audienceLabel: pick(LABELS[t.audienceClass] ?? LABELS.general, loc),
      accessClass: t.accessClass, schemaVersion: t.schemaVersion,
      entryCount: t.entryCount, publishPending: t.publishPending,
      publishedCount: t.publishedCount,
      selected: type?.typeKey === t.typeKey,
    })),
    title: type ? escapeHtml(loc === "en"
      ? type.titleEn : type.titleBn) : null,
    status: type?.status ?? null,
    statusLabel: type
      ? pick(LABELS[type.status] ?? LABELS.draft, loc) : null,
    audienceClass: type?.audienceClass ?? null,
    audienceLabel: type
      ? pick(LABELS[type.audienceClass] ?? LABELS.general, loc) : null,
    accessClass: type?.accessClass ?? null,
    schemaVersion: type?.schemaVersion ?? null,
    fieldCards: (type?.fields ?? []).map((f) => ({
      key: f.key, type: f.type, required: f.required,
      label: escapeHtml(loc === "en" ? f.labelEn : f.labelBn),
    })),
    entryCards: (data?.entries ?? []).map((e) => ({
      entryId: e.entryId, status: e.status,
      statusLabel: pick(LABELS[e.status] ?? LABELS.draft, loc),
      schemaVersion: e.schemaVersion,
      publicationStatus: e.publicationStatus,
      valuesWithheld: e.valuesWithheld,
      withheldLabel: e.valuesWithheld
        ? pick(LABELS.withheld, loc) : null,
    })),
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    entitlementPortBound: data?.entitlementPortBound ?? false,
    entitlementPortLabel: data?.entitlementPortBound
      ? null : pick(LABELS.entitlementPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function contentTypeErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, typeCards: [],
    fieldCards: [], entryCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
