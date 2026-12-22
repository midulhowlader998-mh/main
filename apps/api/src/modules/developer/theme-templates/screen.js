// ধাপ ৬৭৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। একটিমাত্র বাংলা|EN
// নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা; অধিকার অপেক্ষমাণ
// হলে অপেক্ষমাণই, বরাদ্দ মানেই লাইভ নয় — তা পর্দায় স্পষ্ট।
import { CATEGORIES } from "./manifest.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "থিম ছাঁচ", en: "Theme templates" },
  empty: { bn: "এখন কোনো অনুমোদিত ছাঁচ নেই।", en: "No approved templates are available yet." },
  free: { bn: "বিনামূল্যে", en: "Free" },
  paid: { bn: "মূল্যসহ", en: "Paid" },
  pending: { bn: "অধিকার যাচাই অপেক্ষমাণ", en: "Entitlement check pending" },
  private: { bn: "ব্যক্তিগত ছাঁচ", en: "Private template" },
  awaiting: { bn: "পর্যালোচনার অপেক্ষায়", en: "Awaiting review" },
  published: { bn: "প্রকাশিত", en: "Published" },
  pages: { bn: "পৃষ্ঠা", en: "pages" },
  defaultLook: { bn: "মূল রূপ চলছে; কোনো ছাঁচ প্রয়োগ হয়নি।", en: "The default look is active; no template is applied." },
  fallback: { bn: "চলতি ছাঁচ প্রত্যাহার হয়েছে; মূল রূপে ফিরুন।", en: "The active template was withdrawn; return to the default look." },
  pendingMaterialize: { bn: "ছাঁচ বরাদ্দ হয়েছে; সাইটে বসানো এখনো অপেক্ষমাণ, লাইভ নয়।", en: "Template assigned; putting it on the site is still pending, not live." },
  rollback: { bn: "আগের ছাঁচে ফিরুন", en: "Return to the previous template" },
  noScreenshot: { bn: "পূর্বরূপের ছবি নেই", en: "No preview image" },
  preview: { bn: "পূর্বরূপ", en: "Preview" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const categoryLabel = (code, loc) => {
  const c = CATEGORIES.find((x) => x.code === code);
  return c ? (loc === "en" ? c.labelEn : c.labelBn) : code;
};

export function templateGalleryScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const templates = result?.templates ?? [];
  return {
    state: templates.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: templates.length ? null : pick(L.empty, loc),
    total: result?.total ?? templates.length,
    categories: CATEGORIES.map((c) => ({
      code: c.code, label: loc === "en" ? c.labelEn : c.labelBn,
    })),
    cards: templates.map((t) => {
      const current = t.versions.find((v) => v.version === t.currentPublished)
        ?? t.versions[t.versions.length - 1] ?? null;
      const paid = current && current.priceMinor > 0;
      return {
        slug: t.slug, category: t.category,
        categoryLabel: categoryLabel(t.category, loc),
        visibility: t.visibility,
        visibilityLabel: t.visibility === "private" ? pick(L.private, loc) : null,
        name: escapeHtml(loc === "en"
          ? (current?.nameEn ?? current?.nameBn ?? t.slug)
          : (current?.nameBn ?? current?.nameEn ?? t.slug)),
        nameBn: current?.nameBn ?? null, nameEn: current?.nameEn ?? null,
        version: current?.version ?? null,
        statusLabel: current?.status === "published" ? pick(L.published, loc)
          : current?.status === "submitted" ? pick(L.awaiting, loc) : null,
        priceLabel: !paid ? pick(L.free, loc)
          : `${pick(L.paid, loc)} · ${current.priceMinor} ${current.currency}`,
        entitlementState: current?.entitlementState ?? "free",
        entitlementLabel: current?.entitlementState === "pending"
          ? pick(L.pending, loc) : null,
        pageCount: current?.pages?.length ?? 0,
        pageCountLabel: `${current?.pages?.length ?? 0} ${pick(L.pages, loc)}`,
        screenshotAlt: escapeHtml(loc === "en"
          ? (current?.screenshotAltEn ?? current?.screenshotAltBn ?? pick(L.noScreenshot, loc))
          : (current?.screenshotAltBn ?? current?.screenshotAltEn ?? pick(L.noScreenshot, loc))),
        siteTypes: current?.siteTypes ?? [],
        canPreview: current?.status === "published",
        canApply: current?.status === "published"
          && current?.entitlementState !== "pending",
      };
    }),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function siteTemplateScreen(assignment, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const applied = Boolean(assignment?.slug);
  return {
    state: assignment?.fallbackRequired ? "fallback_required" : applied ? "assigned" : "default",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(L.headline, loc),
    slug: assignment?.slug ?? null, version: assignment?.version ?? null,
    category: assignment?.category ?? null,
    categoryLabel: assignment?.category ? categoryLabel(assignment.category, loc) : null,
    settings: assignment?.settings ?? {},
    live: false,
    message: assignment?.fallbackRequired ? pick(L.fallback, loc)
      : applied ? pick(L.pendingMaterialize, loc) : pick(L.defaultLook, loc),
    rollbackLabel: assignment?.previous ? pick(L.rollback, loc) : null,
    canRollback: Boolean(assignment?.previous),
    canRevertToDefault: applied,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function templatePreviewScreen(preview, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const pages = preview?.snapshot?.pages ?? [];
  return {
    state: "preview", locale: loc, languageToggle: toggle(loc),
    headline: pick(L.preview, loc),
    slug: preview?.slug ?? null, version: preview?.version ?? null,
    categoryLabel: preview?.category ? categoryLabel(preview.category, loc) : null,
    live: false,
    entitlementState: preview?.entitlementState ?? "free",
    entitlementLabel: preview?.entitlementState === "pending" ? pick(L.pending, loc) : null,
    pages: pages.map((p) => ({
      id: p.id, path: p.path,
      title: escapeHtml(loc === "en" ? (p.titleEn ?? p.titleBn ?? p.id) : (p.titleBn ?? p.titleEn ?? p.id)),
      sections: (p.sections ?? []).map((s) => ({
        id: s.id, type: s.type,
        heading: escapeHtml(loc === "en" ? (s.headingEn ?? s.headingBn ?? "") : (s.headingBn ?? s.headingEn ?? "")),
      })),
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function templateErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
