// ধাপ ৫৫৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা, বানানো সংখ্যা নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "থিম গ্যালারি", en: "Theme gallery" },
  empty: { bn: "এখন কোনো অনুমোদিত থিম নেই।", en: "No approved themes are available yet." },
  free: { bn: "বিনামূল্যে", en: "Free" },
  private: { bn: "ব্যক্তিগত থিম", en: "Private theme" },
  awaiting: { bn: "পর্যালোচনার অপেক্ষায়", en: "Awaiting review" },
  published: { bn: "প্রকাশিত", en: "Published" },
  defaultLook: { bn: "মূল রূপ চলছে; কোনো থিম প্রয়োগ হয়নি।", en: "The default look is active; no theme is applied." },
  fallback: { bn: "চলতি থিম প্রত্যাহার হয়েছে; মূল রূপে ফিরুন।", en: "The active theme was withdrawn; return to the default look." },
  rollback: { bn: "আগের থিমে ফিরুন", en: "Return to the previous theme" },
  noScreenshot: { bn: "পূর্বরূপের ছবি নেই", en: "No preview image" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function themeGalleryScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const themes = result?.themes ?? [];
  return {
    state: themes.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: themes.length ? null : pick(LABELS.empty, loc),
    total: result?.total ?? themes.length,
    cards: themes.map((t) => {
      const current = t.versions.find((v) => v.version === t.currentPublished)
        ?? t.versions[t.versions.length - 1] ?? null;
      return {
        slug: t.slug, visibility: t.visibility,
        visibilityLabel: t.visibility === "private" ? pick(LABELS.private, loc) : null,
        name: escapeHtml(loc === "en"
          ? (current?.nameEn ?? current?.nameBn ?? t.slug)
          : (current?.nameBn ?? current?.nameEn ?? t.slug)),
        nameBn: current?.nameBn ?? null, nameEn: current?.nameEn ?? null,
        version: current?.version ?? null,
        statusLabel: current?.status === "published"
          ? pick(LABELS.published, loc)
          : current?.status === "submitted" ? pick(LABELS.awaiting, loc) : null,
        priceLabel: !current || current.priceMinor === 0
          ? pick(LABELS.free, loc) : `${current.priceMinor} ${current.currency}`,
        screenshotAlt: escapeHtml(loc === "en"
          ? (current?.screenshotAltEn ?? current?.screenshotAltBn ?? pick(LABELS.noScreenshot, loc))
          : (current?.screenshotAltBn ?? current?.screenshotAltEn ?? pick(LABELS.noScreenshot, loc))),
        supportedSiteTypes: current?.supportedSiteTypes ?? [],
        canApply: current?.status === "published",
      };
    }),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function siteThemeScreen(installation, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const applied = Boolean(installation?.slug);
  return {
    state: installation?.fallbackRequired ? "fallback_required" : applied ? "applied" : "default",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    slug: installation?.slug ?? null, version: installation?.version ?? null,
    settings: installation?.settings ?? {},
    message: installation?.fallbackRequired ? pick(LABELS.fallback, loc)
      : applied ? null : pick(LABELS.defaultLook, loc),
    rollbackLabel: installation?.previous ? pick(LABELS.rollback, loc) : null,
    canRollback: Boolean(installation?.previous),
    canRevertToDefault: applied,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function themeErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
