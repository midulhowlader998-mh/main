// ধাপ ৭৩১–৭৩৫ স্বয়ংক্রিয় পরীক্ষা: সব ত্রুটি, অবস্থা ও দরজার
// কারণ বাংলা ও ইংরেজি দুই ভাষায়। runner অসংযুক্ত বা ফল অসম্পূর্ণ
// হলে তা সৎভাবে বলা হয় — কখনো ভুয়া পাস নয়।
export class AutomatedTestingError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Automated testing request could not be completed.");
    this.name = "AutomatedTestingError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new AutomatedTestingError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  SUITE_SLUG_TAKEN: { bn: "এই slug-এ ইতিমধ্যে একটি পরীক্ষা-সেট আছে।", en: "A test suite with this slug already exists." },
  SUITE_ARCHIVED: { bn: "সংরক্ষিত (archived) পরীক্ষা-সেট বদলানো বা চালানো যাবে না।", en: "An archived test suite cannot be changed or run." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই idempotency-চাবিতে ভিন্ন অনুরোধ পাঠানো যাবে না।", en: "The same idempotency key cannot be reused with a different request." },
  NOT_FLAKY: { bn: "এই পরীক্ষাটি অস্থির (flaky) প্রমাণিত হয়নি; আলাদা করে রাখা যাবে না।", en: "This test is not proven flaky; it cannot be quarantined." },
  ALREADY_QUARANTINED: { bn: "এই পরীক্ষাটি ইতিমধ্যে আলাদা করে রাখা আছে।", en: "This test is already quarantined." },
  NOT_QUARANTINED: { bn: "এই পরীক্ষাটি আলাদা করে রাখা নেই।", en: "This test is not quarantined." },
  MODULE_DISABLED: { bn: "স্বয়ংক্রিয় পরীক্ষার লেখা বন্ধ আছে; রেকর্ড ছাড়া কোনো ফল দাবি করা হয় না।", en: "Automated testing writes are disabled; no result is claimed without a record." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "স্বয়ংক্রিয় পরীক্ষার অনুরোধ সম্পন্ন করা যায়নি।", en: "Automated testing request could not be completed." };

// run-এর অবস্থা: pending মানে runner-এর ফল আসেনি (পাস নয়),
// inconclusive মানে ফল অসম্পূর্ণ/বিকৃত (পাস নয়)।
export const RUN_STATUS_TEXT = Object.freeze({
  pending: { bn: "অপেক্ষমাণ (runner যুক্ত নয়; ফল আসেনি)", en: "Pending (no runner connected; no result yet)" },
  completed: { bn: "সম্পন্ন", en: "Completed" },
  inconclusive: { bn: "অনির্ণীত (ফল অসম্পূর্ণ বা বিকৃত)", en: "Inconclusive (incomplete or malformed result)" },
});
export const runStatusMessages = (s) => RUN_STATUS_TEXT[s] ?? RUN_STATUS_TEXT.inconclusive;
export const VERDICT_TEXT = Object.freeze({
  passed: { bn: "পাস করেছে", en: "Passed" },
  failed: { bn: "ব্যর্থ হয়েছে", en: "Failed" },
  inconclusive: { bn: "অনির্ণীত", en: "Inconclusive" },
});
export const verdictMessages = (v) => VERDICT_TEXT[v] ?? VERDICT_TEXT.inconclusive;
export const CASE_STATUS_TEXT = Object.freeze({
  passed: { bn: "পাস", en: "Passed" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  error: { bn: "ত্রুটি", en: "Error" },
  skipped: { bn: "বাদ দেওয়া", en: "Skipped" },
});
export const caseStatusMessages = (s) => CASE_STATUS_TEXT[s] ?? CASE_STATUS_TEXT.error;
export const RUN_REASON_TEXT = Object.freeze({
  runner_unbound: { bn: "কোনো runner যুক্ত নেই; run শুধু রেকর্ড হয়েছে, পরীক্ষা চলেনি।", en: "No runner is connected; the run is only recorded, no test executed." },
  runner_error: { bn: "runner উত্তর দেয়নি বা ব্যতিক্রম ছুড়েছে; ফল অনির্ণীত।", en: "The runner did not answer or threw; the result is inconclusive." },
  runner_timeout: { bn: "runner সময়মতো উত্তর দেয়নি; ফল অনির্ণীত।", en: "The runner did not answer in time; the result is inconclusive." },
  runner_malformed: { bn: "runner বিকৃত বা মিলহীন ফল দিয়েছে; ফল অনির্ণীত।", en: "The runner returned a malformed or mismatched result; the result is inconclusive." },
  results_incomplete: { bn: "সব পরীক্ষার ফল আসেনি; ফল অনির্ণীত, পাস নয়।", en: "Not every test result arrived; the result is inconclusive, not a pass." },
  all_skipped: { bn: "সব পরীক্ষা বাদ দেওয়া হয়েছে; পাস দাবি করা যায় না।", en: "Every test was skipped; no pass can be claimed." },
});
export const runReasonMessages = (r) => RUN_REASON_TEXT[r] ?? null;

// মার্জ-দরজার কারণ: সর্বশেষ run পাস না হলে দরজা বন্ধ।
export const GATE_TEXT = Object.freeze({
  no_run: { bn: "এই সেটের কোনো run নেই; দরজা বন্ধ।", en: "This suite has no run; the gate is closed." },
  run_pending: { bn: "সর্বশেষ run অপেক্ষমাণ (runner যুক্ত নয়); দরজা বন্ধ।", en: "The latest run is pending (no runner connected); the gate is closed." },
  run_inconclusive: { bn: "সর্বশেষ run অনির্ণীত; দরজা বন্ধ।", en: "The latest run is inconclusive; the gate is closed." },
  run_failed: { bn: "সর্বশেষ run ব্যর্থ; দরজা বন্ধ। ঠিক করে আবার চালান।", en: "The latest run failed; the gate is closed. Fix and rerun." },
  stale_revision: { bn: "সেট বদলেছে; আগের সংস্করণের run দিয়ে দরজা খুলবে না। নতুন করে চালান।", en: "The suite changed; a run of an older revision cannot open the gate. Run again." },
  flaky_unquarantined: { bn: "অস্থির (flaky) পরীক্ষা আছে যা আলাদা করে রাখা হয়নি; পর্যালোচনা ছাড়া দরজা খুলবে না।", en: "Unquarantined flaky tests exist; the gate stays closed without review." },
  passed: { bn: "সর্বশেষ run পাস করেছে; দরজা খোলা।", en: "The latest run passed; the gate is open." },
  passed_with_quarantine: { bn: "সর্বশেষ run পাস করেছে; অস্থির পরীক্ষা আলাদা করে রাখা আছে, মেরামত বাকি। দরজা খোলা।", en: "The latest run passed; flaky tests are quarantined and still need repair. The gate is open." },
});
export const gateMessages = (r) => GATE_TEXT[r] ?? GATE_TEXT.no_run;
