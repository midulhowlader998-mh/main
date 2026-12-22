// ধাপ ৭৭৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। planned RTL ভাষা
// "চালু নয়" লেখাসহ; কর্মী preview-তে দিক rtl হলেও লেবেল
// বাংলা/ইংরেজিতেই থাকে, অনুবাদ আছে বলে সাজানো হয় না।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ভাষা ও দিক", en: "Language and direction" },
  live: { bn: "চালু", en: "Live" },
  planned: { bn: "পরিকল্পিত — এখনো চালু নয়", en: "Planned — not live yet" },
  preview: { bn: "কর্মী পরীক্ষা — এখনো চালু নয়", en: "Staff preview — not live yet" },
  suspended: { bn: "স্থগিত", en: "Suspended" },
  ltr: { bn: "বাম থেকে ডান", en: "Left to right" },
  rtl: { bn: "ডান থেকে বাম", en: "Right to left" },
  reviewed: { bn: "মানুষের পর্যালোচিত", en: "Human-reviewed" },
  machine: { bn: "যন্ত্র-অনুবাদ, পর্যালোচনা বাকি", en: "Machine translation, review pending" },
  missing: { bn: "অনুবাদ নেই; মূল ভাষা চলবে", en: "No translation; source language applies" },
  tenantDefault: { bn: "প্রতিষ্ঠানের মূল ভাষা", en: "Tenant default locale" },
  yourLocale: { bn: "আপনার ভাষা", en: "Your locale" },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; প্রত্যাহার ও মূল পছন্দে ফেরা চলবে।", en: "New writes are disabled; withdrawal and preference reset still work." },
  iconRule: { bn: "তীর ও পিছনে/সামনে আইকন RTL-এ উল্টায়; ঘড়ি, লোগো ও চালানো আইকন উল্টায় না।", en: "Arrows and back/forward icons flip in RTL; clock, logo and play icons do not." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function languageRtlScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const role = data?.role ?? "member";
  const preview = data?.preview ?? null;
  return {
    state: "results", locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role,
    // পর্দার নিজের দিক bn/en-এ ltr; কর্মী RTL preview আলাদা খণ্ডে।
    dir: "ltr",
    previewDir: preview?.direction ?? null,
    previewLocale: preview?.locale ?? null,
    previewNotice: preview && !preview.live
      ? pick(LABELS.preview, loc) : null,
    localeCards: (data?.locales ?? []).map((l) => ({
      code: l.code, tag: l.tag,
      name: escapeHtml(loc === "en" ? l.nameEn : l.nameBn),
      nativeName: escapeHtml(l.nativeName),
      direction: l.direction,
      directionLabel: pick(LABELS[l.direction], loc),
      status: l.status, live: l.live,
      statusLabel: pick(LABELS[l.status] ?? LABELS.planned, loc),
      coverage: l.coverage,
      coverageLabel: `${l.coverage.reviewed}/${l.coverage.coreTotal} `
        + pick(LABELS.reviewed, loc),
      machineLabel: l.coverage.machineUnreviewed > 0
        ? `${l.coverage.machineUnreviewed} ${pick(LABELS.machine, loc)}`
        : null,
      missingLabel: l.coverage.missing > 0
        ? `${l.coverage.missing} ${pick(LABELS.missing, loc)}` : null,
      selectable: l.live
        && (data?.tenantPreference?.allowedLocales ?? [])
          .includes(l.code),
      selected: data?.preference?.locale === l.code,
      wrap: true, minTouchTargetPx: 44,
    })),
    preference: data?.preference ?? null,
    yourLocaleLabel: pick(LABELS.yourLocale, loc),
    tenantPreference: data?.tenantPreference ?? null,
    tenantDefaultLabel: pick(LABELS.tenantDefault, loc),
    iconRuleLabel: pick(LABELS.iconRule, loc),
    flipIcons: [...(data?.directionRules?.iconDirection?.flipInRtl ?? [])],
    neverFlipIcons: [...(data?.directionRules?.iconDirection?.neverFlip ?? [])],
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    canSetTenantPreference: role === "tenant_admin" && !data?.writesFrozen,
    canResetTenantPreference: role === "tenant_admin",
    canSetUserPreference: !data?.writesFrozen,
    canPreviewRtl: ["super_admin", "reviewer", "translator"].includes(role),
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
export function languageRtlErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, localeCards: [],
    languageToggle: toggle(loc), dir: "ltr",
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false };
}
