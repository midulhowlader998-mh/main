// ধাপ ৭২৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। ঘোষিত কভারেজ
// আর চালানো কভারেজ আলাদা; অচালিত ক্ষেত্র অচালিত বলেই দেখায়।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "QA কৌশল", en: "QA strategy" },
  unbound: { bn: "পরীক্ষা চালানোর সেবা যুক্ত নয়; কোনো ক্ষেত্র পাস বলে দেখানো হচ্ছে না।",
    en: "Test execution is not connected; no case is shown as passed." },
  bound: { bn: "পরীক্ষা চালানোর সেবা যুক্ত; ফল প্রমাণ-ছাপ যাচাই ছাড়া লেখা হয় না।",
    en: "Test execution is connected; results need verified evidence hashes." },
  synthetic: { bn: "শুধু কৃত্রিম তথ্যে পরীক্ষা; আসল ব্যবহারকারীর তথ্য নিষিদ্ধ।",
    en: "Synthetic data only; real user data is forbidden." },
  plans: { bn: "পরীক্ষা-পরিকল্পনা", en: "Test plans" },
  noPlans: { bn: "এখনো কোনো পরীক্ষা-পরিকল্পনা নেই।", en: "No test plans yet." },
  declared: { bn: "ঘোষিত কভারেজ", en: "Declared coverage" },
  executed: { bn: "চালানো হয়েছে", en: "Executed" },
  notExecuted: { bn: "চালানো হয়নি", en: "Not executed" },
  passed: { bn: "পাস", en: "Passed" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  blocked: { bn: "আটকানো", en: "Blocked" },
  entryGate: { bn: "প্রবেশ গেট", en: "Entry gate" },
  exitGate: { bn: "প্রস্থান গেট", en: "Exit gate" },
  met: { bn: "পূর্ণ", en: "Met" },
  notMet: { bn: "পূর্ণ নয়", en: "Not met" },
  defects: { bn: "খোলা ত্রুটি (critical/high)", en: "Open defects (critical/high)" },
  canSignOff: { bn: "চার-চোখ সাইন-অফ করা যাবে", en: "Four-eyes sign-off available" },
  cannotSignOff: { bn: "সাইন-অফ করা যাবে না", en: "Sign-off not available" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function qaStrategyScreen({ plans = [], executionBound = false,
  role = "qa" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    execution: { bound: Boolean(executionBound),
      stateLabel: pick(executionBound ? L.bound : L.unbound, loc) },
    dataNotice: pick(L.synthetic, loc),
    plans: { label: pick(L.plans, loc), total: plans.length,
      emptyLabel: plans.length ? null : pick(L.noPlans, loc),
      cards: plans.map((p) => {
        const cov = p.coverage;
        const canSignOff = ["reviewer", "security_reviewer", "super_admin"]
          .includes(role) && p.state === "approved"
          && p.exitGate?.met === true;
        return {
          slug: p.slug, riskLevel: p.riskLevel, state: p.state,
          stateLabel: pick(p.stateMessages, loc),
          title: escapeHtml(loc === "en" ? p.titleEn : p.titleBn),
          titles: { bn: escapeHtml(p.titleBn), en: escapeHtml(p.titleEn) },
          declaredCoverage: { label: pick(L.declared, loc),
            cellsCovered: cov.declared.cellsCovered,
            cellsTotal: cov.declared.cellsTotal,
            percent: cov.declared.percent,
            complete: cov.complete },
          executedCoverage: { label: pick(L.executed, loc),
            executed: cov.executed.executed, total: cov.executed.total,
            notExecuted: cov.executed.notExecuted,
            notExecutedLabel: pick(L.notExecuted, loc),
            passed: cov.executed.passed,
            passedLabel: pick(L.passed, loc),
            failed: cov.executed.failed,
            failedLabel: pick(L.failed, loc),
            blocked: cov.executed.blocked,
            blockedLabel: pick(L.blocked, loc),
            state: cov.executed.state },
          entryGate: { label: pick(L.entryGate, loc),
            met: p.entryGate.met,
            stateLabel: pick(p.entryGate.met ? L.met : L.notMet, loc),
            message: pick(p.entryGate.messages, loc) },
          exitGate: { label: pick(L.exitGate, loc),
            met: p.exitGate.met,
            stateLabel: pick(p.exitGate.met ? L.met : L.notMet, loc),
            message: pick(p.exitGate.messages, loc),
            blockingDefects: p.exitGate.blockingDefectIds.length,
            blockingLabel: pick(L.defects, loc) },
          canSignOff,
          signOffLabel: pick(canSignOff ? L.canSignOff : L.cannotSignOff, loc),
        };
      }) },
  };
}
export function qaStrategyErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
