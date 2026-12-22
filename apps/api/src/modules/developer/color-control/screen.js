// ধাপ ৭০৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। একটিমাত্র বাংলা|EN
// নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা। রং কখনো একা নয়:
// প্রতিটি নমুনায় টোকেনের নাম ও হেক্স লেখা, অবস্থায় আইকন ও লেখা,
// চার্টে প্যাটার্ন ও লেবেল, বৈপরীত্যের অনুপাত সংখ্যায়। বরাদ্দ
// মানেই লাইভ নয় — তা পর্দায় স্পষ্ট।
import { MODES, TOKENS, BRAND_TOKENS } from "./palette.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "রং নিয়ন্ত্রণ", en: "Colour control" },
  empty: { bn: "এখন কোনো প্রকাশিত প্যালেট নেই।", en: "No published palettes are available yet." },
  published: { bn: "প্রকাশিত", en: "Published" },
  draft: { bn: "খসড়া", en: "Draft" },
  submitted: { bn: "পর্যালোচনার অপেক্ষায়", en: "Awaiting review" },
  approved: { bn: "অনুমোদিত", en: "Approved" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  yanked: { bn: "প্রত্যাহৃত", en: "Withdrawn" },
  private: { bn: "ব্যক্তিগত প্যালেট", en: "Private palette" },
  contrast: { bn: "বৈপরীত্য যাচাই", en: "Contrast checks" },
  warnings: { bn: "রং-অন্ধ সতর্কতা", en: "Colour-vision warnings" },
  noWarnings: { bn: "রং-অন্ধ সতর্কতা নেই।", en: "No colour-vision warnings." },
  preview: { bn: "পূর্বরূপ", en: "Preview" },
  brand: { bn: "প্রতিষ্ঠানের ব্র্যান্ড রং", en: "Tenant brand colours" },
  defaultBrand: { bn: "মূল রং চলছে; কোনো ব্র্যান্ড-রং প্রয়োগ হয়নি।", en: "Default colours are active; no brand colours are applied." },
  fallback: { bn: "চলতি প্যালেট প্রত্যাহার হয়েছে; মূল রঙে ফিরুন।", en: "The active palette was withdrawn; return to the default colours." },
  pendingMaterialize: { bn: "ব্র্যান্ড-রং বরাদ্দ হয়েছে; পর্দায় বসানো এখনো অপেক্ষমাণ, লাইভ নয়।", en: "Brand colours assigned; putting them on screens is still pending, not live." },
  rollback: { bn: "আগের ব্র্যান্ড-রঙে ফিরুন", en: "Return to the previous brand colours" },
  brandOnly: { bn: "শুধু ব্র্যান্ডের নির্দিষ্ট রং বদলানো যায়।", en: "Only the named brand colours can be changed." },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const tokenLabel = (code, loc) => {
  const t = TOKENS.find((x) => x.code === code);
  return t ? (loc === "en" ? t.labelEn : t.labelBn) : code;
};
const statusLabel = (status, loc) => (L[status] ? pick(L[status], loc) : status);

function swatches(modes, loc) {
  if (!modes) return [];
  return MODES.map((mode) => ({
    mode: mode.code, modeLabel: loc === "en" ? mode.labelEn : mode.labelBn,
    tokens: TOKENS.map((t) => ({
      token: t.code, label: loc === "en" ? t.labelEn : t.labelBn,
      labelBn: t.labelBn, labelEn: t.labelEn, group: t.group,
      color: modes[mode.code]?.[t.code] ?? null,
      brandEditable: BRAND_TOKENS.includes(t.code),
    })),
  }));
}
function warningList(warnings, loc) {
  return (warnings ?? []).map((w) => ({
    code: w.code, mode: w.mode, tokens: [...w.tokens], vision: w.vision,
    distance: w.distance,
    label: escapeHtml(loc === "en" ? w.labelEn : w.labelBn),
    labelBn: w.labelBn, labelEn: w.labelEn,
  }));
}

export function paletteGalleryScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const palettes = result?.palettes ?? [];
  return {
    state: palettes.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: palettes.length ? null : pick(L.empty, loc),
    total: result?.total ?? palettes.length,
    modes: MODES.map((m) => ({
      code: m.code, label: loc === "en" ? m.labelEn : m.labelBn,
    })),
    cards: palettes.map((p) => ({
      slug: p.slug, status: p.status, statusLabel: statusLabel(p.status, loc),
      visibility: p.visibility,
      visibilityLabel: p.visibility === "private" ? pick(L.private, loc) : null,
      name: escapeHtml(loc === "en"
        ? (p.nameEn ?? p.nameBn ?? p.slug) : (p.nameBn ?? p.nameEn ?? p.slug)),
      nameBn: p.nameBn ?? null, nameEn: p.nameEn ?? null,
      contrastLabel: `${pick(L.contrast, loc)}: ${p.contrast.passed}/${p.contrast.total}`,
      contrastPassed: p.contrast.passed, contrastTotal: p.contrast.total,
      warningCount: p.warnings.length,
      warningLabel: p.warnings.length
        ? `${pick(L.warnings, loc)}: ${p.warnings.length}` : pick(L.noWarnings, loc),
      swatches: swatches(p.modes, loc),
      canPreview: true,
      canApplyBrand: p.status === "published",
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function palettePreviewScreen(preview, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const indicators = preview?.statusIndicators ?? {};
  return {
    state: preview?.ok ? "preview" : "preview_with_failures",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(L.preview, loc),
    slug: preview?.slug ?? null, status: preview?.status ?? null,
    statusLabel: preview?.status ? statusLabel(preview.status, loc) : null,
    live: false, ok: preview?.ok === true,
    swatches: swatches(preview?.modes, loc),
    statusSamples: Object.entries(indicators).map(([status, def]) => ({
      status, icon: def.icon,
      label: escapeHtml(loc === "en" ? def.labelEn : def.labelBn),
      labelBn: def.labelBn, labelEn: def.labelEn,
      color: preview?.modes?.light?.[status] ?? null,
      onColor: preview?.modes?.light?.[`on-${status}`] ?? null,
    })),
    chartSeries: (preview?.chartSeries ?? []).map((s) => ({
      token: s.token, pattern: s.pattern,
      label: loc === "en" ? s.labelEn : s.labelBn,
      color: preview?.modes?.light?.[s.token] ?? null,
    })),
    contrast: {
      total: preview?.contrast?.total ?? 0,
      passed: preview?.contrast?.passed ?? 0,
      label: `${pick(L.contrast, loc)}: ${preview?.contrast?.passed ?? 0}/${preview?.contrast?.total ?? 0}`,
      failures: (preview?.contrast?.failures ?? []).map((f) => ({
        mode: f.mode,
        foregroundLabel: tokenLabel(f.foreground, loc),
        backgroundLabel: tokenLabel(f.background, loc),
        ratio: f.ratio, required: f.required,
        label: `${f.ratio}:1 < ${f.required}:1`,
      })),
    },
    warnings: warningList(preview?.warnings, loc),
    warningLabel: preview?.warnings?.length
      ? `${pick(L.warnings, loc)}: ${preview.warnings.length}` : pick(L.noWarnings, loc),
    filledTokens: preview?.filledTokens ?? [],
    errors: preview?.errors ?? [],
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function brandScreen(brand, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const applied = Boolean(brand?.slug);
  return {
    state: brand?.fallbackRequired ? "fallback_required" : applied ? "assigned" : "default",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(L.brand, loc),
    slug: brand?.slug ?? null,
    overrides: brand?.overrides ?? {},
    brandTokens: [...BRAND_TOKENS],
    brandOnlyLabel: pick(L.brandOnly, loc),
    swatches: swatches(brand?.modes, loc),
    warnings: warningList(brand?.warnings, loc),
    live: false,
    message: brand?.fallbackRequired ? pick(L.fallback, loc)
      : applied ? pick(L.pendingMaterialize, loc) : pick(L.defaultBrand, loc),
    rollbackLabel: brand?.previous ? pick(L.rollback, loc) : null,
    canRollback: Boolean(brand?.previous),
    canRevertToDefault: applied,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function colorErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
