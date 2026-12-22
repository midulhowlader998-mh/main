// ধাপ ৭৪৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। গণনা আসল
// রেকর্ডের, গেটের অবস্থা সৎ, একটিমাত্র ভাষা-বদল,
// মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ত্রুটি তালিকা", en: "Defect list" },
  unbound: { bn: "পুনঃপরীক্ষা যাচাইয়ের সেবা যুক্ত নয়; কোনো ত্রুটি বন্ধ বলে দেখানো হচ্ছে না।",
    en: "Retest verification is not connected; no defect is shown as closed." },
  bound: { bn: "পুনঃপরীক্ষা যাচাইয়ের সেবা যুক্ত; বন্ধ হতে আলাদা ব্যক্তির যাচাই ও প্রমাণ-ছাপ লাগবে।",
    en: "Retest verification is connected; closing needs a separate verifier and an evidence hash." },
  defects: { bn: "ত্রুটি", en: "Defects" },
  noDefects: { bn: "এখনো কোনো ত্রুটি নথিভুক্ত হয়নি।", en: "No defects recorded yet." },
  open: { bn: "খোলা", en: "Open" },
  blocking: { bn: "প্রকাশ আটকানো (critical/high)", en: "Blocking publish (critical/high)" },
  inRetest: { bn: "পুনঃপরীক্ষায়", en: "In retest" },
  closed: { bn: "বন্ধ (যাচাইসহ)", en: "Closed (verified)" },
  reopened: { bn: "পুনরায় খোলা", en: "Reopened" },
  gate: { bn: "প্রকাশ গেট", en: "Publish gate" },
  met: { bn: "পূর্ণ", en: "Met" },
  notMet: { bn: "পূর্ণ নয় — প্রকাশ আটকানো", en: "Not met — publish blocked" },
  hidden: { bn: "নিরাপত্তা-সংবেদনশীল (লুকানো)", en: "Security-sensitive (hidden)" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function defectListScreen({ defects = [], counts = null,
  gate = null, hiddenSensitive = 0, verificationBound = false,
  role = "qa" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const c = counts ?? { total: defects.length, open: 0, blocking: 0,
    inRetest: 0, closed: 0, reopened: 0 };
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    verification: { bound: Boolean(verificationBound),
      stateLabel: pick(verificationBound ? L.bound : L.unbound, loc) },
    summary: {
      total: c.total, open: c.open, openLabel: pick(L.open, loc),
      blocking: c.blocking, blockingLabel: pick(L.blocking, loc),
      inRetest: c.inRetest, inRetestLabel: pick(L.inRetest, loc),
      closed: c.closed, closedLabel: pick(L.closed, loc),
      reopened: c.reopened, reopenedLabel: pick(L.reopened, loc),
      hiddenSensitive, hiddenLabel: pick(L.hidden, loc),
    },
    publishGate: gate ? { label: pick(L.gate, loc), met: gate.met,
      stateLabel: pick(gate.met ? L.met : L.notMet, loc),
      message: pick(gate.messages, loc), blocking: gate.blocking } : null,
    defects: { label: pick(L.defects, loc), total: defects.length,
      emptyLabel: defects.length ? null : pick(L.noDefects, loc),
      cards: defects.map((d) => ({
        defectId: d.defectId, moduleSlug: d.moduleSlug,
        flowSlug: d.flowSlug, category: d.category,
        severity: d.severity, effectiveSeverity: d.effectiveSeverity,
        severityLabel: pick(d.severityMessages, loc),
        state: d.state, stateLabel: pick(d.stateMessages, loc),
        blocking: d.blocking, reopenCount: d.reopenCount,
        title: escapeHtml(loc === "en" ? d.titleEn : d.titleBn),
        titles: { bn: escapeHtml(d.titleBn), en: escapeHtml(d.titleEn) },
        assigneeId: d.assigneeId,
        canVerifyClose: ["qa", "architect", "reviewer",
          "security_reviewer", "super_admin"].includes(role)
          && d.state === "retest",
      })) },
  };
}
export function defectListErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
