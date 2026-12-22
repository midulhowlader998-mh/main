// ধাপ ৬০৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা, বানানো
// সংখ্যা নয়; রানটাইম অযুক্ত থাকলে তা স্পষ্ট লেখা, ভুয়া "চলছে" নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "মিনি-অ্যাপ", en: "Mini-apps" },
  empty: { bn: "এখন কোনো মিনি-অ্যাপ নেই।", en: "No mini-apps yet." },
  private: { bn: "ব্যক্তিগত মিনি-অ্যাপ", en: "Private mini-app" },
  public: { bn: "সাধারণ মিনি-অ্যাপ", en: "Public mini-app" },
  copyHold: { bn: "কাঠামো-মিলের যাচাই চলছে", en: "Copy review in progress" },
  runtimeUnbound: {
    bn: "চালানোর ব্যবস্থা এখনো যুক্ত নয়; কোনো মিনি-অ্যাপ এখন চালু করা যাবে না।",
    en: "The runtime is not connected yet; no mini-app can be launched right now.",
  },
  declarativeNote: {
    bn: "মিনি-অ্যাপ শুধু ঘোষণামূলক কাঠামো; কোড বা স্ক্রিপ্ট চলে না।",
    en: "Mini-apps are declarative structures only; no code or scripts run.",
  },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    submitted: { bn: "পর্যালোচনার অপেক্ষায়", en: "Awaiting review" },
    approved: { bn: "অনুমোদিত", en: "Approved" },
    rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
    published: { bn: "প্রকাশিত", en: "Published" },
    yanked: { bn: "প্রত্যাহার করা হয়েছে", en: "Withdrawn" },
  },
  launch: { bn: "চালু করুন", en: "Launch" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function miniAppScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const apps = result?.apps ?? [];
  const runtimeBound = Boolean(result?.runtimeBound);
  return {
    state: apps.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: apps.length ? null : pick(LABELS.empty, loc),
    declarativeNote: pick(LABELS.declarativeNote, loc),
    declarativeNotes: { bn: LABELS.declarativeNote.bn, en: LABELS.declarativeNote.en },
    runtimeBound,
    runtimeNote: runtimeBound ? null : pick(LABELS.runtimeUnbound, loc),
    runtimeNotes: runtimeBound ? null
      : { bn: LABELS.runtimeUnbound.bn, en: LABELS.runtimeUnbound.en },
    total: result?.total ?? apps.length,
    cards: apps.map((a) => {
      const current = a.versions.find((v) => v.version === a.currentPublished)
        ?? a.versions[a.versions.length - 1] ?? null;
      return {
        slug: a.slug, visibility: a.visibility,
        visibilityLabel: pick(a.visibility === "private" ? LABELS.private : LABELS.public, loc),
        name: escapeHtml(loc === "en"
          ? (current?.nameEn ?? current?.nameBn ?? a.slug)
          : (current?.nameBn ?? current?.nameEn ?? a.slug)),
        nameBn: current?.nameBn ?? null, nameEn: current?.nameEn ?? null,
        version: current?.version ?? null,
        status: current?.status ?? null,
        statusLabel: current ? pick(LABELS.states[current.status], loc) : null,
        copyHoldLabel: current?.copyHold ? pick(LABELS.copyHold, loc) : null,
        pageCount: current?.pageCount ?? 0,
        canLaunch: runtimeBound && current?.status === "published",
        launchLabel: runtimeBound && current?.status === "published"
          ? pick(LABELS.launch, loc) : null,
      };
    }),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function miniAppErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
