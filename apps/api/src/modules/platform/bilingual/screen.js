// Bilingual screen model (steps 368-369): exactly ONE বাংলা|EN
// control per screen/role -- the header toggle and the settings
// language row are the same single control in two placements, never
// two controls on one screen. assertSingleToggle lets host QA prove
// that for any assembled screen. Fallback/machine states are shown
// with a text notice, not colour alone. Long text wraps and is
// display-capped on mobile with the full text still available.
export const TOGGLE_ID = "language-toggle";
export const TOGGLE_OPTIONS = Object.freeze([
  Object.freeze({ locale: "bn", label: "বাংলা" }),
  Object.freeze({ locale: "en", label: "EN" }),
]);
export const MAX_DISPLAY_CHARS = 160;

export function displayText(text, max = MAX_DISPLAY_CHARS) {
  const value = String(text ?? "");
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max - 1).trimEnd()}…`, truncated: true };
}

// The one and only language control. Selected state is text +
// aria-pressed, never colour alone; touch target >= 44px.
export function languageToggle(locale = "bn", placement = "header") {
  const active = locale === "en" ? "en" : "bn";
  return {
    id: TOGGLE_ID,
    kind: "language-toggle",
    placement: placement === "settings" ? "settings" : "header",
    role: "group",
    ariaLabel: { bn: "ভাষা বেছে নিন", en: "Choose language" },
    options: TOGGLE_OPTIONS.map((o) => ({
      locale: o.locale, label: o.label,
      selected: o.locale === active,
      ariaPressed: o.locale === active,
      minTouchTargetPx: 44,
    })),
    activeLocale: active,
  };
}

// Host-screen guard: a screen descriptor list must contain exactly
// one language control. Zero or two is a defect, reported by code.
export function assertSingleToggle(controls) {
  const list = Array.isArray(controls) ? controls : [];
  const toggles = list.filter((c) => c?.kind === "language-toggle" ||
    c?.id === TOGGLE_ID);
  if (toggles.length === 0) return { ok: false, code: "MISSING_TOGGLE", count: 0 };
  if (toggles.length > 1)
    return { ok: false, code: "DUPLICATE_TOGGLE", count: toggles.length };
  return { ok: true, count: 1 };
}

// Settings language screen: the same single toggle, plus the saved
// state stated honestly (saved preference vs default).
export function screenForLanguageSettings({ locale = "bn", preference } = {}) {
  const active = locale === "en" ? "en" : "bn";
  const toggle = languageToggle(active, "settings");
  return {
    screen: "settings_language",
    locale: active,
    heading: { bn: "ভাষা", en: "Language" },
    help: {
      bn: "আপনার পছন্দের ভাষা বেছে নিন; পছন্দটি সংরক্ষিত থাকবে।",
      en: "Choose your preferred language; your choice will be saved.",
    },
    controls: [toggle],          // exactly one control on this screen
    toggleCount: 1,
    preference: preference ?? { locale: null, source: "none" },
    layout: { wraps: true, maxWidthCh: 42, mobileSafe: true },
  };
}

// Render one resolved message: fallback and machine states carry a
// visible text notice in the reader's locale; the text itself is
// never presented as something it is not.
export function screenForMessage(resolved, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const shown = displayText(resolved?.text ?? "");
  const notices = [];
  if (resolved?.localeFallback && resolved.notice)
    notices.push({ kind: "locale_fallback", text: resolved.notice[lang] });
  if (resolved?.machineTranslated && resolved.reviewStatus !== "reviewed" &&
      resolved.machineNotice)
    notices.push({ kind: "machine_unreviewed", text: resolved.machineNotice[lang] });
  return {
    text: shown.text,
    truncated: shown.truncated,
    fullTextAvailable: shown.truncated,
    textLocale: resolved?.textLocale ?? lang,
    localeFallback: resolved?.localeFallback === true,
    machineTranslated: resolved?.machineTranslated === true,
    reviewStatus: resolved?.reviewStatus ?? "missing",
    notices,
    colourOnly: false,
    layout: { wraps: true, wordBreak: "break-word", mobileSafe: true },
  };
}
