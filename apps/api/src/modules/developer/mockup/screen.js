// ধাপ ৭২৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। একটিমাত্র বাংলা|EN
// নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা; অনুমোদন না থাকলে
// গেট বন্ধই দেখায়, ছবি না থাকলে "ছবি নেই" — ভুয়া স্ক্রিনশট নয়।
import { CHANGE_KINDS } from "./spec.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "খসড়া ছবি", en: "Mockups" },
  empty: { bn: "এখন কোনো খসড়া ছবি নেই।", en: "No mockups yet." },
  draft: { bn: "খসড়া", en: "Draft" },
  inReview: { bn: "পর্যালোচনার অপেক্ষায়", en: "Awaiting review" },
  approved: { bn: "অনুমোদিত", en: "Approved" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  superseded: { bn: "প্রতিস্থাপিত", en: "Superseded" },
  archived: { bn: "সংরক্ষণাগারে", en: "Archived" },
  gateOpen: { bn: "অনুমোদিত খসড়া আছে; বাস্তবায়ন শুরু করা যাবে।", en: "An approved mockup exists; implementation may start." },
  gateClosed: { bn: "অনুমোদিত খসড়া ছাড়া বাস্তবায়ন শুরু করা যাবে না।", en: "Implementation cannot start without an approved mockup." },
  noScreenshot: { bn: "কোনো ছবি বা স্ক্রিনশট নেই; এটি ঘোষণামূলক খসড়া মাত্র।", en: "No image or screenshot; this is a declarative mockup only." },
  unresolved: { bn: "অসমাধান মন্তব্য", en: "unresolved comments" },
  screens: { bn: "পর্দা", en: "screens" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const statusLabel = (status, loc) => pick({
  draft: L.draft, in_review: L.inReview, approved: L.approved,
  rejected: L.rejected, superseded: L.superseded, archived: L.archived,
}[status] ?? L.draft, loc);
const kindLabel = (code, loc) => {
  const k = CHANGE_KINDS.find((c) => c.code === code);
  return k ? (loc === "en" ? k.labelEn : k.labelBn) : code;
};
const currentVersion = (m) => m.versions.find((v) => v.version === m.latestVersion)
  ?? m.versions.at(-1) ?? null;

export function mockupListScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const mockups = result?.mockups ?? [];
  return {
    state: mockups.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: mockups.length ? null : pick(L.empty, loc),
    total: result?.total ?? mockups.length,
    cards: mockups.map((m) => {
      const current = currentVersion(m);
      return {
        slug: m.slug, targetKey: m.targetKey,
        changeKind: m.changeKind, changeKindLabel: kindLabel(m.changeKind, loc),
        title: escapeHtml(loc === "en"
          ? (current?.titleEn ?? current?.titleBn ?? m.slug)
          : (current?.titleBn ?? current?.titleEn ?? m.slug)),
        titleBn: current?.titleBn ?? null, titleEn: current?.titleEn ?? null,
        latestVersion: m.latestVersion, approvedVersion: m.approvedVersion,
        status: current?.status ?? null,
        statusLabel: current ? statusLabel(current.status, loc) : null,
        gateAllowed: m.gateAllowed === true,
        gateLabel: pick(m.gateAllowed ? L.gateOpen : L.gateClosed, loc),
        screenCount: current?.screens?.length ?? 0,
        screenCountLabel: `${current?.screens?.length ?? 0} ${pick(L.screens, loc)}`,
        unresolvedComments: current?.unresolvedComments ?? 0,
        unresolvedLabel: `${current?.unresolvedComments ?? 0} ${pick(L.unresolved, loc)}`,
        screenshot: null, isScreenshot: false,
        screenshotLabel: pick(L.noScreenshot, loc),
        canReview: current?.status === "in_review",
      };
    }),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function mockupDetailScreen(mockup, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const current = mockup ? currentVersion(mockup) : null;
  return {
    state: mockup ? "detail" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(L.headline, loc),
    slug: mockup?.slug ?? null, targetKey: mockup?.targetKey ?? null,
    changeKindLabel: mockup ? kindLabel(mockup.changeKind, loc) : null,
    latestVersion: mockup?.latestVersion ?? null,
    approvedVersion: mockup?.approvedVersion ?? null,
    status: current?.status ?? null,
    statusLabel: current ? statusLabel(current.status, loc) : null,
    gateAllowed: mockup?.gateAllowed === true,
    gateLabel: pick(mockup?.gateAllowed ? L.gateOpen : L.gateClosed, loc),
    screenshot: null, isScreenshot: false,
    screenshotLabel: pick(L.noScreenshot, loc),
    versions: (mockup?.versions ?? []).map((v) => ({
      version: v.version, status: v.status,
      statusLabel: statusLabel(v.status, loc),
      unresolvedComments: v.unresolvedComments,
    })),
    screens: (current?.screens ?? []).map((s) => ({
      id: s.id,
      title: escapeHtml(loc === "en" ? s.titleEn : s.titleBn),
      titleBn: s.titleBn, titleEn: s.titleEn,
      viewports: (s.viewports ?? []).map((v) => v.kind),
      states: [...(s.states ?? [])],
      components: (s.components ?? []).map((c) => ({
        id: c.id, type: c.type,
        label: escapeHtml(loc === "en" ? c.labelEn : c.labelBn),
        labelBn: c.labelBn, labelEn: c.labelEn,
      })),
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function mockupErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
