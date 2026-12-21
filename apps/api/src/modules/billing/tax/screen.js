// Tax screen models (step 133): rule list, preview breakdown, invoice tax
// line. Screens render exactly what the API says and never compute tax
// themselves; loading, empty and error are distinct honest states. A
// blocked calculation (no rule / ambiguous) is shown as blocked, never 0.
const TEXT = {
  rulesTitle: { bn: "কর নিয়ম", en: "Tax rules" },
  rulesEmpty: { bn: "এখনো কোনো কর নিয়ম নেই — নিয়ম ছাড়া চালান আটকাবে",
                en: "No tax rules yet — invoices will block without one" },
  loading:    { bn: "আসছে…", en: "Loading…" },
  error:      { bn: "আনা যায়নি; আবার চেষ্টা করুন", en: "Could not load; retry" },
  previewTitle:{ bn: "কর পূর্বদর্শন", en: "Tax preview" },
  previewNote:{ bn: "পূর্বদর্শন মাত্র — চালানের হিসাব সার্ভার আবার করবে",
                en: "Preview only — the server recomputes on the invoice" },
  blocked:    { bn: "কর হিসাব আটকানো — নিয়ম মেলেনি", en: "Tax blocked — no matching rule" },
  tax:        { bn: "কর", en: "Tax" },
  net:        { bn: "কর ছাড়া", en: "Before tax" },
  total:      { bn: "মোট", en: "Total" },
  ruleVersion:{ bn: "নিয়ম সংস্করণ", en: "Rule version" },
  source:     { bn: "উৎস", en: "Source" },
  retired:    { bn: "প্রত্যাহার করা", en: "Retired" },
  active:     { bn: "কার্যকর", en: "Active" },
  scheduled:  { bn: "নির্ধারিত", en: "Scheduled" },
};
const t = (k, locale) => TEXT[k][locale === "en" ? "en" : "bn"];
export const fmtMinor = (minor, currency) => {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${currency} ${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
};
export const fmtRate = (bps) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;

export function taxRuleListScreen(state, locale = "bn") {
  if (state?.kind === "loading")
    return { kind: "loading", title: t("rulesTitle", locale),
             message: t("loading", locale), rows: [] };
  if (state?.kind === "error")
    return { kind: "error", title: t("rulesTitle", locale),
             message: t("error", locale), canRetry: true, rows: [] };
  const items = state?.items ?? [];
  if (items.length === 0)
    return { kind: "empty", title: t("rulesTitle", locale),
             message: t("rulesEmpty", locale), rows: [] };
  return { kind: "ready", title: t("rulesTitle", locale),
    rows: items.map((r) => ({ id: r.id, serviceType: r.serviceType,
      country: r.country, region: r.region, rateLabel: fmtRate(r.rateBps),
      versionLabel: `${t("ruleVersion", locale)} ${r.version}`,
      sourceLabel: `${t("source", locale)}: ${r.sourceRef}`,
      stateLabel: r.retired ? t("retired", locale)
        : r.activeNow ? t("active", locale) : t("scheduled", locale),
      effectiveFrom: r.effectiveFrom, minTouchTargetPx: 44 })) };
}

function breakdownRows(result, locale) {
  return result.lines.map((l) => ({ lineRef: l.lineRef,
    serviceType: l.serviceType, rateLabel: fmtRate(l.rateBps),
    netLabel: fmtMinor(l.netMinor, result.currency),
    taxLabel: fmtMinor(l.taxMinor, result.currency),
    totalLabel: fmtMinor(l.totalMinor, result.currency),
    ruleLabel: `${t("ruleVersion", locale)} ${l.ruleVersion} · ${l.sourceRef}` }));
}
export function taxPreviewScreen(state, locale = "bn") {
  if (state?.kind === "loading")
    return { kind: "loading", title: t("previewTitle", locale),
             message: t("loading", locale), rows: [] };
  if (state?.kind === "error" || state?.kind === "blocked")
    return { kind: "blocked", title: t("previewTitle", locale),
             message: state?.message ?? t("blocked", locale),
             canRetry: true, rows: [] };
  const r = state?.result;
  if (!r) return { kind: "blocked", title: t("previewTitle", locale),
                   message: t("blocked", locale), canRetry: true, rows: [] };
  return { kind: "ready", title: t("previewTitle", locale),
    note: t("previewNote", locale), previewOnly: true,
    rows: breakdownRows(r, locale),
    totals: [
      { label: t("net", locale), value: fmtMinor(r.netMinor, r.currency) },
      { label: t("tax", locale), value: fmtMinor(r.taxMinor, r.currency) },
      { label: t("total", locale), value: fmtMinor(r.totalMinor, r.currency) },
    ] };
}
// The tax line(s) as they appear on an invoice: stored breakdown, verbatim.
export function invoiceTaxLinesScreen(calculation, locale = "bn") {
  if (!calculation)
    return { kind: "blocked", message: t("blocked", locale), rows: [] };
  return { kind: "ready", rows: breakdownRows(calculation, locale),
    totalTaxLabel: fmtMinor(calculation.taxMinor, calculation.currency),
    totalTaxText: `${t("tax", locale)}: ${fmtMinor(calculation.taxMinor, calculation.currency)}` };
}
