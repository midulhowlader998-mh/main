// ধাপ ৭৩৬–৭৪০ রিগ্রেশন: সব ত্রুটি, গেট-কারণ ও শ্রেণিবিন্যাসের
// বার্তা বাংলা ও ইংরেজি দুই ভাষায়। অন্য ভাড়াটের অস্তিত্ব, গোপন মান
// বা রানারের ভেতরের বিবরণ ফাঁস হয় না।
export class RegressionError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Regression request could not be completed.");
    this.name = "RegressionError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new RegressionError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  SUITE_EXISTS: { bn: "এই বিষয়ের এই স্তরের রিগ্রেশন দল ইতিমধ্যে আছে।", en: "A regression suite for this subject and tier already exists." },
  CASE_EXISTS: { bn: "এই পরিচয়ে পরীক্ষা-ক্ষেত্র ইতিমধ্যে আছে।", en: "A test case with this id already exists." },
  SUITE_EMPTY: { bn: "খালি দল চালানো যায় না; আগে পরীক্ষা-ক্ষেত্র যোগ করুন।", en: "An empty suite cannot run; add test cases first." },
  RUNNER_NOT_BOUND: { bn: "পরীক্ষা চালানোর রানার যুক্ত নেই; ফল বানিয়ে দেখানো হয় না, প্রকাশের দরজা বন্ধ।", en: "No test runner is connected; results are never fabricated and the release gate stays closed." },
  BASELINE_NOT_ALLOWED: { bn: "শুধু সম্পূর্ণ পাস করা, হালনাগাদ দলের চালনাই ভিত্তিরেখা হতে পারে।", en: "Only a fully passed run of the current suite revision can become the baseline." },
  TRIAGE_NOT_ALLOWED: { bn: "শুধু ব্যর্থ ক্ষেত্রের শ্রেণিবিন্যাস করা যায়।", en: "Only a failed case can be triaged." },
  MODULE_DISABLED: { bn: "রিগ্রেশনের লেখা বন্ধ আছে; রেকর্ড ছাড়া প্রকাশের অনুমতি দেওয়া হয় না।", en: "Regression writes are disabled; nothing is cleared to release without a record." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "রিগ্রেশন অনুরোধ সম্পন্ন করা যায়নি।", en: "Regression request could not be completed." };

// প্রকাশ-দরজার কারণ: যেকোনো সন্দেহে বন্ধ (fail-closed)।
export const GATE_TEXT = Object.freeze({
  no_suite: { bn: "প্রকাশ-পূর্ব রিগ্রেশন দল নেই; দরজা বন্ধ।", en: "No pre-release regression suite exists; the gate is closed." },
  no_baseline: { bn: "ভিত্তিরেখা ঠিক করা হয়নি; তুলনা ছাড়া প্রকাশ নয়।", en: "No baseline is set; no release without comparison." },
  no_run: { bn: "কোনো চালনা হয়নি; চালনা ছাড়া প্রকাশ নয়।", en: "No run has happened; no release without a run." },
  runner_unbound: { bn: "রানার যুক্ত ছিল না; আসল ফল নেই, দরজা বন্ধ।", en: "The runner was not connected; there are no real results and the gate is closed." },
  runner_error: { bn: "রানার উত্তর দেয়নি বা বিকৃত উত্তর দিয়েছে; দরজা বন্ধ।", en: "The runner did not answer or answered malformed; the gate is closed." },
  incomplete: { bn: "সব ক্ষেত্রের ফল আসেনি; অসম্পূর্ণ চালনায় প্রকাশ নয়।", en: "Not every case reported a result; no release on an incomplete run." },
  failures: { bn: "ব্যর্থ ক্ষেত্র আছে; ঠিক করে আবার চালান। শ্রেণিবিন্যাসে দরজা খোলে না।", en: "Failed cases exist; fix and rerun. Triage never opens the gate." },
  new_failures: { bn: "ভিত্তিরেখার তুলনায় নতুন ব্যর্থতা আছে; দরজা বন্ধ।", en: "New failures versus the baseline; the gate is closed." },
  missing_cases: { bn: "ভিত্তিরেখার কিছু ক্ষেত্র এই চালনায় নেই; দরজা বন্ধ।", en: "Some baseline cases are missing from this run; the gate is closed." },
  skipped_critical: { bn: "গুরুতর ক্ষেত্র বাদ পড়েছে (skipped); দরজা বন্ধ।", en: "A critical case was skipped; the gate is closed." },
  skipped: { bn: "প্রকাশ-পূর্ব চালনায় ক্ষেত্র বাদ পড়েছে; দরজা বন্ধ।", en: "Cases were skipped in the pre-release run; the gate is closed." },
  stale_suite: { bn: "চালনার পর দল বদলেছে; নতুন করে চালাতে হবে।", en: "The suite changed after the run; run it again." },
  untriaged: { bn: "ব্যর্থতার শ্রেণিবিন্যাস বাকি আছে; দরজা বন্ধ।", en: "Failure triage is still pending; the gate is closed." },
  passed: { bn: "প্রকাশ-পূর্ব রিগ্রেশন পাস, ভিত্তিরেখায় নতুন ব্যর্থতা নেই; দরজা খোলা।", en: "Pre-release regression passed with no new failures versus baseline; the gate is open." },
});
export const gateMessages = (reason) => GATE_TEXT[reason] ?? GATE_TEXT.no_run;

export const TIER_TEXT = Object.freeze({
  core: { bn: "মূল দল", en: "Core suite" },
  extended: { bn: "বিস্তৃত দল", en: "Extended suite" },
  pre_release: { bn: "প্রকাশ-পূর্ব দল", en: "Pre-release suite" },
});
export const tierMessages = (t) => TIER_TEXT[t] ?? TIER_TEXT.core;

export const VERDICT_TEXT = Object.freeze({
  passed: { bn: "পাস করেছে", en: "Passed" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  not_run: { bn: "চালানো হয়নি (রানার নেই)", en: "Not run (no runner)" },
  runner_error: { bn: "রানার ত্রুটি", en: "Runner error" },
  incomplete: { bn: "অসম্পূর্ণ", en: "Incomplete" },
});
export const verdictMessages = (v) => VERDICT_TEXT[v] ?? VERDICT_TEXT.failed;

export const TRIAGE_TEXT = Object.freeze({
  untriaged: { bn: "শ্রেণিবিন্যাস বাকি", en: "Untriaged" },
  product_defect: { bn: "পণ্যের ত্রুটি", en: "Product defect" },
  test_defect: { bn: "পরীক্ষার নিজের ত্রুটি", en: "Test defect" },
  flaky: { bn: "অস্থির পরীক্ষা (flaky)", en: "Flaky test" },
  environment: { bn: "পরিবেশের সমস্যা", en: "Environment problem" },
  expected_change: { bn: "প্রত্যাশিত পরিবর্তন", en: "Expected change" },
});
export const triageMessages = (t) => TRIAGE_TEXT[t] ?? TRIAGE_TEXT.untriaged;

export const SEVERITY_TEXT = Object.freeze({
  critical: { bn: "গুরুতর", en: "Critical" },
  high: { bn: "উচ্চ", en: "High" },
  normal: { bn: "সাধারণ", en: "Normal" },
});
export const severityMessages = (s) => SEVERITY_TEXT[s] ?? SEVERITY_TEXT.normal;
