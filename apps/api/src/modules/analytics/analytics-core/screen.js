// Screen model (step 523): every card carries its source and
// definition version; suppressed and empty states say so plainly in
// bn+en instead of showing an invented number. Mobile-first, one
// language toggle (host-rendered), text labels never colour-only,
// touch target >= 44px. No card exists without recorded data or an
// honest empty/suppressed state behind it.
const LABELS = {
  title: { bn: "বিশ্লেষণ", en: "Analytics" },
  empty: { bn: "এখনো কোনো ঘটনা রেকর্ড হয়নি, তাই সব সংখ্যা শূন্য",
    en: "No events recorded yet, so every number is zero" },
  suppressed: { bn: "ছোট গোষ্ঠী বলে সংখ্যা লুকানো হয়েছে",
    en: "Hidden because the group is too small to show safely" },
  source: { bn: "উৎস: রেকর্ডকৃত ঘটনা", en: "Source: recorded events" },
  definition: { bn: "সংজ্ঞার সংস্করণ", en: "Definition version" },
  exportAction: { bn: "রপ্তানি করুন", en: "Export" },
  languageToggle: { bn: "বাংলা | EN", en: "বাংলা | EN" },
};
const both = (e, locale) => ({ label: locale === "en" ? e.en : e.bn,
  labels: { bn: e.bn, en: e.en } });

export function screenForOverview(overview, locale = "bn") {
  return {
    state: overview.empty ? "empty" : "ready",
    layout: "mobile_first_single_column",
    ...both(LABELS.title, locale),
    emptyLabel: overview.empty ? both(LABELS.empty, locale) : null,
    languageToggle: both(LABELS.languageToggle, locale), // exactly one
    sourceLabel: both(LABELS.source, locale),
    definitionLabel: both(LABELS.definition, locale),
    exportAction: both(LABELS.exportAction, locale),
    minTouchTargetPx: 44,
    cards: overview.metrics.map((m) => ({
      key: m.key,
      label: locale === "en" ? m.labelEn : m.labelBn,
      labels: { bn: m.labelBn, en: m.labelEn },
      value: m.suppressed ? null : m.value,
      suppressed: m.suppressed,
      suppressedLabel: m.suppressed ? both(LABELS.suppressed, locale) : null,
      definitionVersion: m.definitionVersion,
      source: m.source,
    })),
  };
}
