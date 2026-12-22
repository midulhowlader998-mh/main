// ধাপ ৭৬৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। বাজেট, জানা/অজানা
// খরচ ও সতর্কতা; usage অসংযুক্ত হলে খরচ `unknown` সৎ লেখায় থাকে,
// শূন্য সাজানো হয় না। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "খরচ নিয়ন্ত্রণ", en: "Cost control" },
  empty: { bn: "এখনো কোনো খরচের বাজেট বসানো হয়নি।",
    en: "No cost budget is configured yet." },
  usageUnbound: { bn: "ব্যবহারের উৎস এখনো যুক্ত নয়; আসল খরচ অজানা, শূন্য ধরা হচ্ছে না।",
    en: "The usage source is not connected yet; actual spend is unknown, not assumed zero." },
  notifyUnbound: { bn: "জানানোর মাধ্যম এখনো যুক্ত নয়; কোনো বার্তা পাঠানো হয়নি।",
    en: "Notification delivery is not connected yet; nothing has been sent." },
  unknown: { bn: "অজানা", en: "Unknown" },
  notSent: { bn: "পাঠানো হয়নি", en: "Not sent" },
  budget: { bn: "বাজেট", en: "Budget" },
  spent: { bn: "খরচ", en: "Spent" },
  remaining: { bn: "বাকি", en: "Remaining" },
  alert: { bn: "সতর্কতা", en: "Alert" },
  noAlert: { bn: "সতর্কতা নেই", en: "No alert" },
  lowUse: { bn: "কম ব্যবহার — পর্যালোচনার প্রার্থী, প্রমাণিত অপচয় নয়",
    en: "Low utilization — review candidate, not proven waste" },
  category: { compute: { bn: "কম্পিউট", en: "Compute" },
    storage: { bn: "সংরক্ষণ", en: "Storage" },
    database: { bn: "ডাটাবেস", en: "Database" },
    bandwidth: { bn: "ব্যান্ডউইথ", en: "Bandwidth" },
    ai: { bn: "AI", en: "AI" },
    external_service: { bn: "বাইরের সেবা", en: "External service" },
    messaging: { bn: "বার্তা", en: "Messaging" } },
  capAction: { alert_only: { bn: "শুধু সতর্কতা", en: "Alert only" },
    throttle_expensive: { bn: "ব্যয়বহুল কাজ ধীর করা",
      en: "Throttle expensive work" },
    pause_expensive: { bn: "ব্যয়বহুল কাজ থামানো",
      en: "Pause expensive work" } },
  state: { unknown: { bn: "অজানা", en: "Unknown" },
    ok: { bn: "বাজেটের মধ্যে", en: "Within budget" },
    warning: { bn: "সতর্ক", en: "Warning" },
    critical: { bn: "সংকট", en: "Critical" },
    firing: { bn: "জ্বলছে", en: "Firing" },
    acknowledged: { bn: "স্বীকৃত", en: "Acknowledged" },
    resolved: { bn: "বন্ধ", en: "Resolved" } },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export const amountLabel = (minor, currency, locale = "bn") =>
  minor == null ? pick(L.unknown, locale === "en" ? "en" : "bn")
    : `${(minor / 100).toFixed(2)} ${escapeHtml(currency)}`;
export function costControlScreen({ budgets = [], alerts = [],
  usageBound = false, notificationBound = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: budgets.length ? null : pick(L.empty, loc),
    usageBound, notificationBound,
    usageLabel: usageBound ? null : pick(L.usageUnbound, loc),
    notificationLabel: notificationBound ? null
      : pick(L.notifyUnbound, loc),
    unknownCount: budgets.filter((b) => b.spentMinor == null).length,
    rows: budgets.map((b) => ({
      budgetRef: b.budgetRef, category: b.category,
      categoryLabel: pick(L.category[b.category], loc),
      serviceLabel: escapeHtml(b.serviceRef), currency: b.currency,
      capMinor: b.capMinor, spentMinor: b.spentMinor,
      remainingMinor: b.remainingMinor,
      overBudgetMinor: b.overBudgetMinor,
      utilizationBps: b.utilizationBps, usageState: b.usageState,
      usageStateLabel: pick(L.state[b.usageState] ?? L.unknown, loc),
      capAction: b.capAction,
      capActionLabel: pick(L.capAction[b.capAction], loc),
      alertState: b.alertState,
      alertLabel: b.alertState == null ? pick(L.noAlert, loc)
        : `${pick(L.alert, loc)} ${b.alertState}%`,
      lowUtilizationCandidate: b.lowUtilizationCandidate,
      lowUtilizationLabel: b.lowUtilizationCandidate
        ? pick(L.lowUse, loc) : null,
      amounts: [
        ["budget", b.capMinor], ["spent", b.spentMinor],
        ["remaining", b.remainingMinor],
      ].map(([key, minor]) => ({ key, label: pick(L[key], loc),
        amountMinor: minor,
        amountLabel: amountLabel(minor, b.currency, loc) })),
    })),
    alertRows: alerts.map((x) => ({
      alertRef: x.alertRef, budgetRef: x.budgetRef,
      categoryLabel: pick(L.category[x.category], loc),
      serviceLabel: escapeHtml(x.serviceRef), currency: x.currency,
      severity: x.severity,
      severityLabel: pick(L.state[x.severity], loc),
      state: x.state, stateLabel: pick(L.state[x.state], loc),
      occurrenceCount: x.occurrenceCount,
      lastSpentMinor: x.lastSpentMinor, capMinor: x.capMinor,
      crossedThreshold: x.crossedThreshold,
      lastNotificationState: x.lastNotificationState,
      notificationLabel: x.lastNotificationState === "not_sent"
        ? pick(L.notSent, loc) : x.lastNotificationState,
    })),
    budgets, alerts,
  };
}
export function costControlErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
