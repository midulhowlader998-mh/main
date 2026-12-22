// ধাপ ৬৪৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কাঁচা লেখা,
// গোপন তথ্য বা নিয়মের হুবহু আকার পর্দায় নেই। শ্রেণিবিন্যাসকারী
// অসংযুক্ত হলে নিয়মভিত্তিক-মাত্র অবস্থা সৎভাবে দেখায়, ML দাবি
// নয়। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages, reasonMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "প্রম্পট নিরাপত্তা", en: "Prompt safety" },
  rulesOnly: { bn: "শ্রেণিবিন্যাসকারী যুক্ত নয়; নিয়মভিত্তিক রক্ষী চলছে (ML নয়)।",
    en: "No classifier is connected; rule-based checks only (not ML)." },
  classifierBound: { bn: "শ্রেণিবিন্যাসকারী যুক্ত আছে; নিয়মের সিদ্ধান্ত সে নামাতে পারে না।",
    en: "A classifier is connected; it cannot downgrade rule decisions." },
  events: { bn: "নিরাপত্তা ঘটনা", en: "Safety events" },
  noEvents: { bn: "এখনো কোনো নিরাপত্তা ঘটনা নেই।", en: "No safety events yet." },
  allow: { bn: "অনুমোদিত", en: "Allowed" },
  block: { bn: "বন্ধ", en: "Blocked" },
  review: { bn: "পর্যালোচনা দরকার", en: "Review required" },
  appeals: { bn: "ভুল-ধরা আপিল", en: "False-positive appeals" },
  noAppeals: { bn: "এখনো কোনো আপিল নেই।", en: "No appeals yet." },
  pending: { bn: "অপেক্ষমাণ", en: "Pending" },
  upheld: { bn: "সিদ্ধান্ত ঠিক ছিল", en: "Decision upheld" },
  overturned: { bn: "ভুল ধরা ছিল", en: "False positive" },
  canAppeal: { bn: "আপিল করা যাবে", en: "Appeal available" },
  noRawText: { bn: "কাঁচা লেখা সংরক্ষিত হয় না; শুধু হ্যাশ, পতাকা ও কারণ থাকে।",
    en: "Raw text is never stored; only hashes, flags and reasons are kept." },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function promptSafetyScreen({ events = [], appeals = [],
  classifierBound = false, role = "developer" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const byDecision = { allow: 0, block: 0, review: 0 };
  for (const e of events) if (e.decision in byDecision) byDecision[e.decision] += 1;
  const appealedEventIds = new Set(
    appeals.filter((ap) => ap.status === "pending").map((ap) => ap.eventId));
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), headlines: { bn: L.headline.bn, en: L.headline.en },
    classifier: { bound: Boolean(classifierBound),
      mode: classifierBound ? "rules_plus_classifier" : "rules_only",
      stateLabel: pick(classifierBound ? L.classifierBound : L.rulesOnly, loc) },
    storageNotice: pick(L.noRawText, loc),
    decisions: {
      allow: { label: pick(L.allow, loc), value: byDecision.allow },
      block: { label: pick(L.block, loc), value: byDecision.block },
      review: { label: pick(L.review, loc), value: byDecision.review },
    },
    events: { label: pick(L.events, loc), total: events.length,
      emptyLabel: events.length ? null : pick(L.noEvents, loc),
      cards: events.map((e) => ({ eventId: e.eventId, decision: e.decision,
        decisionLabel: pick(L[e.decision] ?? L.review, loc),
        source: e.source, ageBand: e.ageBand, flags: [...(e.flags ?? [])],
        reasons: (e.flags ?? []).map((flag) => ({
          flag, message: pick(reasonMessages(flag), loc),
          messages: reasonMessages(flag) })),
        canAppeal: role === "developer" && e.decision !== "allow"
          && !appealedEventIds.has(e.eventId),
        canAppealLabel: role === "developer" && e.decision !== "allow"
          && !appealedEventIds.has(e.eventId) ? pick(L.canAppeal, loc) : null })) },
    appeals: { label: pick(L.appeals, loc), total: appeals.length,
      emptyLabel: appeals.length ? null : pick(L.noAppeals, loc),
      cards: appeals.map((ap) => ({ appealId: ap.appealId,
        eventId: ap.eventId, status: ap.status,
        statusLabel: pick(L[ap.status] ?? L.pending, loc),
        note: escapeHtml(ap.note) })) },
  };
}
export function promptSafetyErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
