// Screen models (step 148): health dashboard, error list, alert rules.
// Renders exactly what the server measured; unknown/stale is shown as
// unknown/stale, never dressed up as healthy. bn+en labels both
// carried, text label (never colour-only), touch target >= 44px.
const L = {
  health: { bn: "সেবার স্বাস্থ্য", en: "Service health" },
  errors: { bn: "ত্রুটির তালিকা", en: "Errors" },
  alerts: { bn: "সতর্কতার নিয়ম", en: "Alert rules" },
  error: { bn: "পর্যবেক্ষণ দেখা যায়নি", en: "Observability could not be loaded" },
  emptyErrors: { bn: "কোনো ত্রুটি রেকর্ড হয়নি", en: "No errors recorded" },
  emptyModules: { bn: "কোনো মডিউলের মাপ পাওয়া যায়নি, অবস্থা অজানা",
    en: "No module measurement available; status unknown" },
  stale: { bn: "মাপ পুরোনো, বর্তমান অবস্থা অজানা",
    en: "Measurement is stale; current status unknown" },
  dropped: { bn: "ত্রুটির বন্যায় কিছু রেকর্ড রাখা যায়নি",
    en: "Some error records could not be kept during a flood" },
  notDelivered: { bn: "সতর্কতা পাঠানোর ব্যবস্থা এখনো চালু হয়নি",
    en: "Alert delivery is not configured yet" },
  status: {
    healthy: { bn: "চলছে", en: "Healthy" },
    degraded: { bn: "আংশিক সমস্যা", en: "Degraded" },
    down: { bn: "বন্ধ", en: "Down" },
    unknown: { bn: "অজানা", en: "Unknown" },
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const labelled = (e, locale) => ({ label: pick(e, locale), labels: { bn: e.bn, en: e.en } });

export function screenForHealth(result, locale = "bn") {
  const modules = result?.modules ?? [];
  const stale = modules.some((m) => m.stale);
  return {
    state: modules.length === 0 ? "empty_unknown"
      : stale ? "stale" : result.overall,
    tone: result?.overall === "healthy" ? "success"
      : result?.overall === "down" ? "danger" : "warning",
    ...labelled(L.health, locale),
    overall: result?.overall ?? "unknown",
    overallLabel: labelled(L.status[result?.overall] ?? L.status.unknown, locale),
    modules: modules.map((m) => ({ module: m.module,
      status: m.effectiveStatus, stale: m.stale,
      statusLabel: labelled(L.status[m.effectiveStatus] ?? L.status.unknown, locale),
      latencyMs: m.latencyMs, checkedAt: m.checkedAt })),
    emptyNotice: modules.length === 0 ? labelled(L.emptyModules, locale) : null,
    staleNotice: stale ? labelled(L.stale, locale) : null,
    droppedNotice: (result?.droppedErrors ?? 0) > 0 ? labelled(L.dropped, locale) : null,
    minTouchTargetPx: 44,
  };
}

export function screenForErrors(result, locale = "bn") {
  const errors = result?.errors ?? [];
  return {
    state: errors.length ? "list" : "empty",
    tone: errors.length ? "warning" : "neutral",
    ...labelled(L.errors, locale),
    total: result?.total ?? 0,
    rows: errors.map((e) => ({ module: e.module, code: e.code,
      severity: e.severity, count: e.count, lastSeenAt: e.lastSeenAt,
      message: e.message })),
    emptyNotice: errors.length === 0 ? labelled(L.emptyErrors, locale) : null,
    droppedNotice: (result?.droppedErrors ?? 0) > 0 ? labelled(L.dropped, locale) : null,
    minTouchTargetPx: 44,
  };
}

export function screenForAlerts(result, locale = "bn") {
  const rules = result?.rules ?? (result?.rule ? [result.rule] : []);
  const undelivered = rules.some((r) => r.deliveryStatus === "not_configured");
  return {
    state: rules.length ? "list" : "empty",
    tone: rules.some((r) => r.state === "firing") ? "danger" : "neutral",
    ...labelled(L.alerts, locale),
    rows: rules.map((r) => ({ id: r.id, metric: r.metric,
      comparator: r.comparator, threshold: r.threshold, state: r.state,
      fireCount: r.fireCount, deliveryStatus: r.deliveryStatus })),
    deliveryNotice: undelivered ? labelled(L.notDelivered, locale) : null,
    minTouchTargetPx: 44,
  };
}

export function screenForError(code, locale = "bn") {
  return { state: "error", tone: "danger", ...labelled(L.error, locale),
    code, minTouchTargetPx: 44 };
}
