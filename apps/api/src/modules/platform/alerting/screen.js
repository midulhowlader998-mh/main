// ধাপ ৭৬৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। সতর্কতা, নিয়ম ও
// স্বাস্থ্য; সংকেত অসংযুক্ত হলে `unknown` ও জানানো না হলে
// `not_sent` সৎভাবে থাকে, ভুয়া সুস্থ/পাঠানো নয়। একটিমাত্র
// ভাষা-বদল, মোবাইল-প্রথম।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "সতর্কতা", en: "Alerting" },
  empty: { bn: "এখনো কোনো সতর্কতা নেই।", en: "No alerts yet." },
  noRules: { bn: "এখনো কোনো সতর্কতার নিয়ম বসানো হয়নি।",
    en: "No alert rules are configured yet." },
  signalUnbound: { bn: "সংকেতের উৎস এখনো যুক্ত নয়; অবস্থা অজানা, সুস্থ ধরা হচ্ছে না।",
    en: "The signal source is not connected yet; state is unknown, not assumed healthy." },
  notifyUnbound: { bn: "জানানোর মাধ্যম এখনো যুক্ত নয়; কোনো বার্তা পাঠানো হয়নি।",
    en: "Notification delivery is not connected yet; nothing has been sent." },
  unknown: { bn: "অজানা", en: "Unknown" },
  notSent: { bn: "পাঠানো হয়নি", en: "Not sent" },
  occurrences: { bn: "ঘটনা", en: "Occurrences" },
  severity: { warning: { bn: "সতর্ক", en: "Warning" },
    critical: { bn: "সংকট", en: "Critical" } },
  state: { firing: { bn: "জ্বলছে", en: "Firing" },
    acknowledged: { bn: "স্বীকৃত", en: "Acknowledged" },
    escalated: { bn: "ঊর্ধ্বে তোলা", en: "Escalated" },
    resolved: { bn: "বন্ধ", en: "Resolved" },
    ok: { bn: "ঠিক আছে", en: "OK" },
    unknown: { bn: "অজানা", en: "Unknown" },
    disabled: { bn: "বন্ধ রাখা", en: "Disabled" },
    warning: { bn: "সতর্ক", en: "Warning" },
    critical: { bn: "সংকট", en: "Critical" } },
  signal: { health_failure: { bn: "স্বাস্থ্য-ব্যর্থতা", en: "Health failures" },
    error_rate_bps: { bn: "ত্রুটির হার (bps)", en: "Error rate (bps)" },
    latency_ms: { bn: "ধীরগতি (ms)", en: "Latency (ms)" },
    queue_backlog: { bn: "সারির জট", en: "Queue backlog" },
    storage_used_bps: { bn: "সংরক্ষণ-ব্যবহার (bps)", en: "Storage used (bps)" },
    payment_failure_count: { bn: "পেমেন্ট ব্যর্থতা", en: "Payment failures" } },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function alertingScreen({ alerts = [], rules = [], health = [],
  signalBound = false, notificationBound = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: alerts.length ? null : pick(L.empty, loc),
    noRulesLabel: rules.length ? null : pick(L.noRules, loc),
    signalBound, notificationBound,
    signalLabel: signalBound ? null : pick(L.signalUnbound, loc),
    notificationLabel: notificationBound ? null : pick(L.notifyUnbound, loc),
    rows: alerts.map((x) => ({
      alertRef: x.alertRef, ruleKey: x.ruleKey,
      signalLabel: pick(L.signal[x.signalType], loc),
      sourceLabel: escapeHtml(x.sourceRef),
      severity: x.severity,
      severityLabel: pick(L.severity[x.severity], loc),
      state: x.state, stateLabel: pick(L.state[x.state], loc),
      occurrenceCount: x.occurrenceCount,
      occurrenceLabel: `${pick(L.occurrences, loc)} ${x.occurrenceCount}`,
      lastValue: x.lastValue, peakValue: x.peakValue,
      thresholdValue: x.thresholdValue,
      escalationLevel: x.escalationLevel,
      lastNotificationState: x.lastNotificationState,
      notificationLabel: x.lastNotificationState === "not_sent"
        ? pick(L.notSent, loc) : x.lastNotificationState,
    })),
    ruleRows: rules.map((r) => ({
      ruleKey: r.ruleKey, nameLabel: escapeHtml(r.name),
      signalLabel: pick(L.signal[r.signalType], loc),
      sourceLabel: escapeHtml(r.sourceRef),
      warningThreshold: r.warningThreshold,
      criticalThreshold: r.criticalThreshold,
      enabled: r.enabled, version: r.version,
      lastOutcome: r.lastOutcome,
      lastOutcomeLabel: pick(L.state[r.lastOutcome] ?? L.unknown, loc),
      lastValue: r.lastValue,
    })),
    healthRows: health.map((h) => ({
      ruleKey: h.ruleKey, state: h.state,
      stateLabel: pick(L.state[h.state] ?? L.unknown, loc),
      value: h.value,
      valueLabel: h.value == null ? pick(L.unknown, loc) : String(h.value),
    })),
    alerts, rules, health,
  };
}
export function alertingErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
