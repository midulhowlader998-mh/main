// ধাপ ৭৩৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। রানার অসংযুক্ত হলে
// সৎ অবস্থা দেখায়, বানানো ফল নয়। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম,
// সৎ খালি অবস্থা। গণনা আসল রেকর্ড থেকে।
import { errorMessages, gateMessages, tierMessages, verdictMessages,
  triageMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "রিগ্রেশন পরীক্ষা", en: "Regression testing" },
  noRunner: { bn: "পরীক্ষা চালানোর রানার যুক্ত নেই; কোনো ফল বানিয়ে দেখানো হয় না এবং প্রকাশের দরজা বন্ধ থাকে।",
    en: "No test runner is connected; no results are fabricated and the release gate stays closed." },
  runnerBound: { bn: "রানার যুক্ত আছে; ফল শুধু তার আসল উত্তর থেকে আসে।",
    en: "A runner is connected; results come only from its real answers." },
  suites: { bn: "রিগ্রেশন দল", en: "Regression suites" },
  noSuites: { bn: "এখনো কোনো রিগ্রেশন দল নেই। দল ছাড়া প্রকাশ নয়।", en: "No regression suites yet. No release without a suite." },
  runs: { bn: "চালনার ফল", en: "Run results" },
  noRuns: { bn: "এখনো কোনো চালনা হয়নি।", en: "No runs yet." },
  cases: { bn: "পরীক্ষা-ক্ষেত্র", en: "Test cases" },
  defectLinked: { bn: "ত্রুটির সঙ্গে যুক্ত ক্ষেত্র", en: "Defect-linked cases" },
  baseline: { bn: "ভিত্তিরেখা", en: "Baseline" },
  noBaseline: { bn: "ভিত্তিরেখা ঠিক করা হয়নি", en: "No baseline set" },
  newFailures: { bn: "নতুন ব্যর্থতা", en: "New failures" },
  fixed: { bn: "ঠিক হয়েছে", en: "Fixed" },
  flaky: { bn: "অস্থির ক্ষেত্র", en: "Flaky cases" },
  untriaged: { bn: "শ্রেণিবিন্যাস বাকি ব্যর্থতা", en: "Untriaged failures" },
  canRelease: { bn: "প্রকাশ করা যাবে", en: "Can release" },
  cannotRelease: { bn: "প্রকাশ করা যাবে না", en: "Cannot release" },
  passed: { bn: "পাস", en: "Passed" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  skipped: { bn: "বাদ পড়েছে", en: "Skipped" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function regressionScreen({ suites = [], runs = [], gate = null,
  runnerBound = false, role = "developer" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const untriaged = runs.flatMap((r) => r.results ?? [])
    .filter((x) => x.status === "failed" && x.triage === "untriaged").length;
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    runner: { bound: Boolean(runnerBound),
      mode: runnerBound ? "runner_bound" : "no_runner",
      stateLabel: pick(runnerBound ? L.runnerBound : L.noRunner, loc) },
    untriagedFailures: { label: pick(L.untriaged, loc), value: untriaged },
    gate: gate ? { canRelease: Boolean(gate.canRelease),
      reason: gate.reason,
      label: pick(gate.canRelease ? L.canRelease : L.cannotRelease, loc),
      message: pick(gate.messages ?? gateMessages(gate.reason), loc),
      messages: gate.messages ?? gateMessages(gate.reason) } : null,
    suites: { label: pick(L.suites, loc), total: suites.length,
      emptyLabel: suites.length ? null : pick(L.noSuites, loc),
      cards: suites.map((s) => ({ suiteId: s.suiteId,
        subjectId: s.subjectId, version: s.version, tier: s.tier,
        tierLabel: pick(tierMessages(s.tier), loc),
        title: escapeHtml(loc === "en" ? s.titleEn : s.titleBn),
        revision: s.revision,
        caseCount: s.caseCount, casesLabel: pick(L.cases, loc),
        defectLinkedCases: s.defectLinkedCases,
        defectLinkedLabel: pick(L.defectLinked, loc),
        baselineRunId: s.baselineRunId,
        baselineLabel: s.baselineRunId
          ? pick(L.baseline, loc) : pick(L.noBaseline, loc) })) },
    runs: { label: pick(L.runs, loc), total: runs.length,
      emptyLabel: runs.length ? null : pick(L.noRuns, loc),
      cards: runs.map((r) => ({ runId: r.runId, suiteId: r.suiteId,
        tier: r.tier, tierLabel: pick(tierMessages(r.tier), loc),
        verdict: r.verdict,
        verdictLabel: pick(verdictMessages(r.verdict), loc),
        runnerBound: Boolean(r.runnerBound),
        counts: { ...r.counts },
        countLabels: { passed: pick(L.passed, loc),
          failed: pick(L.failed, loc), skipped: pick(L.skipped, loc) },
        comparison: r.comparison ? {
          counts: { ...r.comparison.counts },
          newFailuresLabel: pick(L.newFailures, loc),
          fixedLabel: pick(L.fixed, loc),
          flakyLabel: pick(L.flaky, loc) } : null,
        failures: (r.results ?? []).filter((x) => x.status === "failed")
          .map((x) => ({ caseId: x.caseId, triage: x.triage,
            triageLabel: pick(triageMessages(x.triage), loc),
            triageNote: x.triageNote == null
              ? null : escapeHtml(x.triageNote) })) })) },
  };
}
export function regressionErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
