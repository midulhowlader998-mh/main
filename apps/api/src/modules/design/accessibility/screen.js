// Screen models (step 168): what every screen/form/button/dialog/
// list/navigation must render so the foundation rules hold in the UI.
// Models only -- binding to real pages is the Coordinator's wiring.
// Labels are cleaned (bidi/control stripped) and HTML-escaped here so
// a planted label cannot break out of the markup or the announcement.
import { cleanName, LIMITS } from "./rules.js";

export const escapeHtml = (s) => String(s ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");
const label = (v, locale) =>
  escapeHtml(cleanName(isObj(v) ? (v[locale] ?? v.bn ?? v.en) : v));
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const pickLocale = (l) => (l === "en" ? "en" : "bn");

export const A11Y_CSS = [
  ":focus-visible{outline:3px solid var(--main-color-focus,#0a5c36);outline-offset:2px}",
  ".skip-link{position:absolute;left:-9999px;top:0;padding:12px 16px;z-index:20}",
  ".skip-link:focus{left:0}",
  ".a11y-target{min-width:44px;min-height:44px}",
  ".a11y-label{overflow-wrap:anywhere;white-space:normal}",
  "@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}",
].join("\n");

export function screenShellModel({ title, locale = "bn" } = {}) {
  const loc = pickLocale(locale);
  return { lang: loc, dir: "ltr",
    skipLink: { href: "#main",
      text: loc === "bn" ? "মূল বিষয়ে যান" : "Skip to main content" },
    landmarks: ["banner", "navigation", "main", "contentinfo"],
    mainId: "main", headingLevel: 1, title: label(title, loc),
    css: A11Y_CSS };
}

export function buttonModel({ name, locale = "bn", disabled = false } = {}) {
  const loc = pickLocale(locale);
  const text = label(name, loc);
  return { tag: "button", type: "button", role: "button",
    // Visible text IS the accessible name (label-in-name by construction).
    text, ariaLabel: text, disabled: disabled === true,
    ariaDisabled: disabled === true, minWidthPx: LIMITS.touchTargetMinPx,
    minHeightPx: LIMITS.touchTargetMinPx, labelWrap: true,
    focusVisible: true, keyboardOperable: true };
}

export function statusModel({ state, text, locale = "bn" } = {}) {
  const loc = pickLocale(locale);
  const icons = { success: "✓", warning: "⚠", error: "✕", info: "ℹ" };
  const st = icons[state] ? state : "info";
  // Colour + icon + text together, never colour alone.
  return { role: st === "error" ? "alert" : "status",
    ariaLive: st === "error" ? "assertive" : "polite",
    state: st, icon: icons[st], text: label(text, loc),
    colorToken: `color.${st === "error" ? "danger" : st}` };
}

export function imageModel({ alt, decorative = false, locale = "bn" } = {}) {
  const loc = pickLocale(locale);
  if (decorative === true)
    return { tag: "img", alt: "", role: "presentation", ariaHidden: true };
  return { tag: "img", alt: label(alt, loc), role: "img",
    ariaHidden: false };
}

export function fieldModel({ id, name, error, locale = "bn" } = {}) {
  const loc = pickLocale(locale);
  const safeId = String(id ?? "field").replace(/[^a-zA-Z0-9_-]/g, "-");
  const hasError = isObj(error) || (typeof error === "string" && error);
  return { id: safeId, labelFor: safeId, label: label(name, loc),
    labelWrap: true, minHeightPx: LIMITS.touchTargetMinPx,
    ariaInvalid: hasError === true,
    ariaDescribedBy: hasError ? `${safeId}-error` : null,
    error: hasError ? { id: `${safeId}-error`, role: "alert",
      ariaLive: "assertive", text: label(error, loc),
      icon: "✕" } : null };
}

export function dialogModel({ title, locale = "bn", openerId } = {}) {
  const loc = pickLocale(locale);
  return { role: "dialog", ariaModal: true,
    ariaLabel: label(title, loc), focusTrap: true,
    escapeCloses: true, focusReturnTo: openerId ?? null,
    initialFocus: "first-focusable",
    closeButton: buttonModel({ locale: loc,
      name: { bn: "বন্ধ করুন", en: "Close" } }) };
}

export function navModel({ items = [], locale = "bn" } = {}) {
  const loc = pickLocale(locale);
  return { role: "navigation",
    ariaLabel: loc === "bn" ? "প্রধান নেভিগেশন" : "Main navigation",
    items: (Array.isArray(items) ? items : []).slice(0, 50).map((it) => ({
      tag: "a", text: label(it?.name, loc),
      href: typeof it?.href === "string" && it.href.startsWith("/")
        ? it.href : "#",
      ariaCurrent: it?.current === true ? "page" : null,
      minHeightPx: LIMITS.touchTargetMinPx, labelWrap: true })) };
}

/** Admin report screen: honest empty state, counts, violations. */
export function reportScreenModel(report, locale = "bn") {
  const loc = pickLocale(locale);
  const t = (bn, en) => (loc === "bn" ? bn : en);
  if (!report || report.status === "no_data")
    return { state: "empty", role: "status",
      heading: t("অ্যাক্সেসিবিলিটি রিপোর্ট", "Accessibility report"),
      message: t("এখনো কোনো পর্দা পরীক্ষা হয়নি।",
        "No screen has been checked yet."),
      summary: null, violations: [] };
  return { state: report.violations.length ? "violations" : "passing",
    role: "region",
    heading: t("অ্যাক্সেসিবিলিটি রিপোর্ট", "Accessibility report"),
    message: report.violations.length
      ? t(`${report.violations.length}টি ঘাটতি পাওয়া গেছে।`,
          `${report.violations.length} violations found.`)
      : t("সব পরীক্ষা পাস করেছে।", "All checks passed."),
    summary: report.summary,
    violations: report.violations.slice(0, 100).map((v) => ({
      rule: v.rule, severity: v.severity,
      componentId: escapeHtml(String(v.componentId ?? "").slice(0, 120)) || null,
      title: label(v.title, loc), guidance: label(v.guidance, loc),
      detail: escapeHtml(String(v.detail ?? "").slice(0, 300)),
      status: statusModel({ locale: loc,
        state: v.severity === "critical" ? "error" : "warning",
        text: v.title }) })) };
}
