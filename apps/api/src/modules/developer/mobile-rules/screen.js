// ধাপ ৭১৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা, বানানো সংখ্যা
// নয়। যাচাইয়ের ফলে "ডিভাইসে দেখা হয়নি" স্পষ্ট থাকে।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "মোবাইল নিয়ম", en: "Mobile rules" },
  empty: { bn: "এখন কোনো প্রকাশিত মোবাইল-নিয়ম প্রোফাইল নেই; প্ল্যাটফর্মের পূর্বনির্ধারিত নিয়ম চলছে।", en: "No published mobile-rules profile yet; the platform default rules apply." },
  published: { bn: "প্রকাশিত", en: "Published" },
  awaiting: { bn: "পর্যালোচনার অপেক্ষায়", en: "Awaiting review" },
  draft: { bn: "খসড়া", en: "Draft" },
  compliant: { bn: "ঘোষণা নিয়ম মেনেছে", en: "The declaration follows the rules" },
  notCompliant: { bn: "ঘোষণায় নিয়মভঙ্গ আছে", en: "The declaration breaks some rules" },
  deviceNote: { bn: "আসল ডিভাইসে চালিয়ে দেখা হয়নি; এটি শুধু ঘোষণা ও মাপের যাচাই।", en: "Not run on a real device; this only checks the declaration and measurements." },
  touch: { bn: "ন্যূনতম স্পর্শ-লক্ষ্য", en: "Minimum touch target" },
  breakpoints: { bn: "পর্দার ধাপ", en: "Breakpoints" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const base = (loc) => ({
  locale: loc, languageToggle: toggle(loc),
  layout: "mobile_first_cards", minTouchTargetPx: 44, minTouchGapPx: 8,
  allowHorizontalScroll: false,
});

export function mobileRulesScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const profiles = result?.profiles ?? [];
  return {
    ...base(loc),
    state: profiles.length ? "results" : "empty",
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: profiles.length ? null : pick(LABELS.empty, loc),
    total: result?.total ?? profiles.length,
    deviceNote: pick(LABELS.deviceNote, loc),
    cards: profiles.map((p) => ({
      slug: p.slug,
      name: escapeHtml(loc === "en" ? (p.nameEn ?? p.nameBn ?? p.slug) : (p.nameBn ?? p.nameEn ?? p.slug)),
      nameBn: p.nameBn ?? null, nameEn: p.nameEn ?? null,
      stateLabel: p.state === "published" ? pick(LABELS.published, loc)
        : p.state === "submitted" ? pick(LABELS.awaiting, loc)
        : p.state === "draft" ? pick(LABELS.draft, loc) : null,
      touchLabel: `${pick(LABELS.touch, loc)}: ${p.rules?.touch?.minTargetPx ?? 44}px`,
      breakpointLabel: `${pick(LABELS.breakpoints, loc)}: ${(p.rules?.breakpoints ?? []).map((b) => `${b.name} ${b.minWidthPx}px`).join(", ")}`,
      canCheck: p.state === "published",
    })),
  };
}

export function complianceScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    ...base(loc),
    state: result?.compliant ? "compliant" : "violations",
    headline: pick(result?.compliant ? LABELS.compliant : LABELS.notCompliant, loc),
    headlines: { bn: LABELS.compliant.bn, en: LABELS.compliant.en },
    screenSlug: result?.screenSlug ?? null,
    breakpoint: result?.breakpoint ?? null,
    compliant: Boolean(result?.compliant),
    violationCount: result?.violationCount ?? 0,
    checksRun: result?.checksRun ?? 0,
    violations: (result?.violations ?? []).map((v) => ({
      code: v.code, elementId: v.elementId,
      label: loc === "en" ? v.messages.en : v.messages.bn,
      labelBn: v.messages.bn, labelEn: v.messages.en,
    })),
    deviceVerified: false,
    verificationLevel: "declarative_static_only",
    deviceNote: pick(LABELS.deviceNote, loc),
  };
}

export function mobileRulesErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    ...base(loc), state: "error", code, total: 0, cards: [],
    deviceVerified: false, deviceNote: pick(LABELS.deviceNote, loc),
  };
}
