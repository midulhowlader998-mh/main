// ধাপ ৬২৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কাঁচা গোপন/হ্যাশ/
// পেলোডের মান পর্দায় নেই, শুধু উপসর্গ ও খাতা। একটিমাত্র ভাষা-বদল,
// মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ডেভেলপার ওয়েবহুক", en: "Developer webhooks" },
  endpoints: { bn: "ঠিকানা", en: "Endpoints" },
  noEndpoints: { bn: "এখনো কোনো ওয়েবহুক ঠিকানা নেই।", en: "No webhook endpoints yet." },
  deliveries: { bn: "পৌঁছানোর ইতিহাস", en: "Delivery history" },
  noDeliveries: { bn: "এখনো কোনো পাঠানোর রেকর্ড নেই।", en: "No deliveries yet." },
  active: { bn: "সক্রিয়", en: "Active" },
  disabled: { bn: "বন্ধ", en: "Disabled" },
  pending: { bn: "অপেক্ষমাণ (পৌঁছেছে বলে ধরা হয়নি)", en: "Pending (not counted as delivered)" },
  delivered: { bn: "পৌঁছেছে", en: "Delivered" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  test: { bn: "পরীক্ষামূলক", en: "Test" },
  secretOnce: { bn: "স্বাক্ষর-গোপন শুধু তৈরি বা ঘূর্ণনের উত্তরে একবার দেখানো হয়।",
    en: "The signing secret is shown only once, at creation or rotation." },
  failures: { bn: "পরপর ব্যর্থতা", en: "Consecutive failures" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
const stateLabel = (s, loc) => pick(
  s === "active" ? L.active : s === "disabled" ? L.disabled
    : s === "delivered" ? L.delivered : s === "failed" ? L.failed : L.pending, loc);
export function webhookScreen({ endpoints = [], deliveries = [],
  role = "developer" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), headlines: { bn: L.headline.bn, en: L.headline.en },
    secretNotice: pick(L.secretOnce, loc),
    endpoints: { label: pick(L.endpoints, loc), total: endpoints.length,
      emptyLabel: endpoints.length ? null : pick(L.noEndpoints, loc),
      cards: endpoints.map((e) => ({ endpointId: e.endpointId,
        name: escapeHtml(e.name), url: escapeHtml(e.url),
        events: [...(e.events ?? [])], secretPrefix: e.secretPrefix,
        state: e.state, stateLabel: stateLabel(e.state, loc),
        failuresLabel: `${pick(L.failures, loc)}: ${e.consecutiveFailures ?? 0}`,
        canTest: role === "developer" && e.state === "active",
        canDisable: e.state === "active"
          && (role === "developer" || role === "super_admin"),
        canEnable: role === "developer" && e.state === "disabled",
        canRotateSecret: role === "developer" })) },
    deliveries: { label: pick(L.deliveries, loc), total: deliveries.length,
      emptyLabel: deliveries.length ? null : pick(L.noDeliveries, loc),
      cards: deliveries.map((d) => ({ deliveryId: d.deliveryId,
        eventType: d.eventType, testLabel: d.test ? pick(L.test, loc) : null,
        state: d.state, stateLabel: stateLabel(d.state, loc),
        attemptCount: d.attemptCount, maxAttempts: d.maxAttempts,
        lastStatusCode: d.lastStatusCode, lastErrorCode: d.lastErrorCode,
        nextAttemptAt: d.nextAttemptAt })) },
    canRegister: role === "developer",
  };
}
export function webhookErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
