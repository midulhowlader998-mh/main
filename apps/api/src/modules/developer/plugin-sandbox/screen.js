// Screen model (step 558): renders exactly what the server returned.
// Capability descriptions are shown before enabling so the owner grants
// with eyes open; failed/auto-disabled states are honest; one language
// control (bn|en), mobile-first cards, no invented counts.
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
export const CAPABILITY_LABELS = Object.freeze({
  "site.read": { bn: "সাইটের তথ্য পড়তে পারবে", en: "Can read site information" },
  "content.read": { bn: "বিষয়বস্তু পড়তে পারবে", en: "Can read content" },
  "media.read": { bn: "মিডিয়া পড়তে পারবে", en: "Can read media" },
  "ui.block.render": { bn: "পৃষ্ঠায় একটি ব্লক দেখাতে পারবে", en: "Can render a block on the page" },
  "analytics.read.aggregate": { bn: "সমষ্টিগত পরিসংখ্যান পড়তে পারবে", en: "Can read aggregate analytics" },
  "storage.kv": { bn: "নিজের আলাদা জায়গায় তথ্য রাখতে পারবে", en: "Can store data in its own isolated space" },
  "content.write.draft": { bn: "খসড়া বিষয়বস্তু লিখতে পারবে", en: "Can write draft content" },
  "notify.send": { bn: "বিজ্ঞপ্তি পাঠাতে পারবে", en: "Can send notifications" },
});
const LABELS = {
  headline: { bn: "প্লাগইন স্যান্ডবক্স", en: "Plugin sandbox" },
  empty: { bn: "এই সাইটে এখন কোনো প্লাগইন চালু নেই।", en: "No plugins are enabled on this site yet." },
  sandboxNote: { bn: "প্লাগইন শুধু ঘোষিত ও অনুমোদিত ক্ষমতার ভিতরে চলবে; সরাসরি ডেটাবেস, নেটওয়ার্ক বা সার্ভার কোডে প্রবেশ নেই।", en: "Plugins run only within declared and granted capabilities; no direct database, network or server-code access." },
  states: {
    enabled: { bn: "চালু", en: "Enabled" },
    disabled: { bn: "বন্ধ", en: "Disabled" },
    circuit_open: { bn: "বারবার ব্যর্থ হয়ে নিজে থেকে বন্ধ", en: "Auto-disabled after repeated failures" },
    pending_review: { bn: "পর্যালোচনার অপেক্ষায়", en: "Pending review" },
    approved: { bn: "অনুমোদিত", en: "Approved" },
    rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  },
  disable: { bn: "বন্ধ করুন", en: "Disable" },
  granted: { bn: "অনুমোদিত ক্ষমতা", en: "Granted capabilities" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
export function pluginSandboxScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const rows = result?.installations ?? [];
  return {
    state: rows.length ? "results" : "empty",
    locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    sandboxNote: pick(LABELS.sandboxNote, loc),
    sandboxNotes: { bn: LABELS.sandboxNote.bn, en: LABELS.sandboxNote.en },
    emptyLabel: rows.length ? null : pick(LABELS.empty, loc),
    total: result?.total ?? rows.length,
    cards: rows.map((i) => ({
      id: i.id, pluginSlug: escapeHtml(i.pluginSlug), version: i.version,
      state: i.state,
      stateLabel: pick(LABELS.states[i.state] ?? LABELS.states.disabled, loc),
      grantedLabel: pick(LABELS.granted, loc),
      capabilities: i.grantedCapabilities.map((c) => ({
        capability: c,
        label: pick(CAPABILITY_LABELS[c] ?? { bn: c, en: c }, loc),
        labelBn: CAPABILITY_LABELS[c]?.bn ?? c,
        labelEn: CAPABILITY_LABELS[c]?.en ?? c,
      })),
      invocationCount: i.invocationCount, failureCount: i.failureCount,
      canDisable: i.state !== "disabled",
      disableLabel: i.state !== "disabled" ? pick(LABELS.disable, loc) : null,
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function pluginSandboxErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44 };
}
