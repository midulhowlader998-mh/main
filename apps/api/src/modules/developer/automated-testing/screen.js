// ধাপ ৭৩৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। runner অসংযুক্ত
// হলে pending সৎভাবে দেখায়, পাস সাজানো হয় না। কভারেজ echo-তে না
// থাকলে unavailable। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "স্বয়ংক্রিয় পরীক্ষা", en: "Automated testing" },
  runnerUnbound: { bn: "কোনো runner যুক্ত নেই; run শুধু রেকর্ড হয়, পরীক্ষা চলে না এবং পাস দাবি করা হয় না।",
    en: "No runner is connected; runs are only recorded, no test executes and no pass is claimed." },
  runnerBound: { bn: "runner যুক্ত আছে; ফল শুধু তার ফেরত-ফল (echo) থেকে গণনা হয়।",
    en: "A runner is connected; results are counted only from its echo." },
  declarative: { bn: "পরীক্ষা-সেট ঘোষণামূলক তালিকা মাত্র; এখানে কোনো কমান্ড বা কোড চলে না।",
    en: "Test suites are declarative lists only; no command or code runs here." },
  suites: { bn: "পরীক্ষা-সেট", en: "Test suites" },
  noSuites: { bn: "এখনো কোনো পরীক্ষা-সেট নিবন্ধিত হয়নি।", en: "No test suite registered yet." },
  runs: { bn: "run-এর ফল", en: "Run results" },
  noRuns: { bn: "এখনো কোনো run হয়নি। run ছাড়া দরজা বন্ধ।", en: "No runs yet. The gate is closed without a run." },
  pending: { bn: "অপেক্ষমাণ (ফল আসেনি)", en: "Pending (no result yet)" },
  completed: { bn: "সম্পন্ন", en: "Completed" },
  inconclusive: { bn: "অনির্ণীত", en: "Inconclusive" },
  passed: { bn: "পাস করেছে", en: "Passed" },
  failed: { bn: "ব্যর্থ হয়েছে", en: "Failed" },
  flaky: { bn: "অস্থির (flaky) পরীক্ষা", en: "Flaky tests" },
  noFlaky: { bn: "সম্পন্ন run-এর গণনায় কোনো অস্থির পরীক্ষা পাওয়া যায়নি।",
    en: "No flaky test found in completed-run counts." },
  quarantined: { bn: "আলাদা করে রাখা আছে", en: "Quarantined" },
  coverage: { bn: "কভারেজ", en: "Coverage" },
  coverageUnavailable: { bn: "কভারেজ পাওয়া যায়নি (runner-এর ফলে ছিল না); বানানো হয়নি।",
    en: "Coverage unavailable (not in the runner result); not invented." },
  canMerge: { bn: "মার্জ করা যাবে", en: "Can merge" },
  cannotMerge: { bn: "মার্জ করা যাবে না", en: "Cannot merge" },
  cases: { bn: "পরীক্ষা", en: "tests" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function automatedTestingScreen({ suites = [], runs = [],
  flaky = [], gates = {}, runnerBound = false,
  role = "developer" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const byStatus = { pending: 0, completed: 0, inconclusive: 0 };
  for (const r of runs) if (r.status in byStatus) byStatus[r.status] += 1;
  const latestCoverage = [...runs].reverse()
    .find((r) => r.status === "completed" && r.coverage)?.coverage ?? null;
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    runner: { bound: Boolean(runnerBound),
      state: runnerBound ? "bound" : "unbound", executesCode: false,
      stateLabel: pick(runnerBound ? L.runnerBound : L.runnerUnbound, loc) },
    declarativeNotice: pick(L.declarative, loc),
    coverage: { label: pick(L.coverage, loc), value: latestCoverage,
      state: latestCoverage ? "runner_echo" : "unavailable",
      stateLabel: latestCoverage
        ? `${latestCoverage.covered}/${latestCoverage.total} (${latestCoverage.percent}%)`
        : pick(L.coverageUnavailable, loc) },
    suites: { label: pick(L.suites, loc), total: suites.length,
      emptyLabel: suites.length ? null : pick(L.noSuites, loc),
      cards: suites.map((s) => {
        const gate = gates[s.suiteId] ?? null;
        return { suiteId: s.suiteId, slug: escapeHtml(s.slug),
          title: escapeHtml(loc === "en" ? s.titleEn : s.titleBn),
          titles: { bn: escapeHtml(s.titleBn), en: escapeHtml(s.titleEn) },
          revision: s.revision, status: s.status,
          caseCount: s.caseCount, criticalCount: s.criticalCount,
          casesLabel: pick(L.cases, loc),
          canMerge: Boolean(gate?.canMerge),
          mergeLabel: pick(gate?.canMerge ? L.canMerge : L.cannotMerge, loc),
          gateReason: gate ? pick(gate.messages, loc) : null };
      }) },
    runs: { label: pick(L.runs, loc), total: runs.length, byStatus,
      emptyLabel: runs.length ? null : pick(L.noRuns, loc),
      cards: runs.map((r) => ({ runId: r.runId, suiteId: r.suiteId,
        slug: escapeHtml(r.slug), revision: r.revision,
        status: r.status,
        statusLabel: pick(L[r.status] ?? L.inconclusive, loc),
        verdict: r.verdict,
        verdictLabel: r.verdict
          ? pick(L[r.verdict] ?? L.inconclusive, loc) : null,
        reasonLabel: r.reasonMessages ? pick(r.reasonMessages, loc) : null,
        counts: r.counts, declaredCaseCount: r.declaredCaseCount,
        missingCaseIds: r.missingCaseIds,
        coverage: r.coverage, coverageState: r.coverageState })) },
    flaky: { label: pick(L.flaky, loc),
      total: flaky.filter((f) => f.flaky).length,
      emptyLabel: flaky.some((f) => f.flaky) ? null : pick(L.noFlaky, loc),
      cards: flaky.filter((f) => f.flaky).map((f) => ({
        suiteId: f.suiteId ?? null, caseId: f.caseId,
        observations: f.observations, passed: f.passed,
        failed: f.failed, error: f.error, skipped: f.skipped,
        transitions: f.transitions, quarantined: f.quarantined,
        quarantinedLabel: f.quarantined ? pick(L.quarantined, loc) : null })) },
  };
}
export function automatedTestingErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
