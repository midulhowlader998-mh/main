// ধাপ ৭২৬–৭৩০ QA কৌশল: প্রতিটি ত্রুটি, গেটের কারণ, গুরুত্ব ও
// অবস্থার বার্তা বাংলা ও ইংরেজি দুই ভাষায়। প্রমাণের বিষয়বস্তু
// বা গোপন মান কখনো বার্তায় আসে না।
export class QaStrategyError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "QA strategy request could not be completed.");
    this.name = "QaStrategyError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new QaStrategyError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া QA তথ্য পাওয়া যায়নি।", en: "The requested QA item was not found." },
  DUPLICATE_PLAN: { bn: "এই পরীক্ষা-পরিকল্পনা আগেই আছে।", en: "This test plan already exists." },
  DUPLICATE_CASE: { bn: "এই পরীক্ষা-ক্ষেত্র আগেই আছে।", en: "This test case already exists." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SELF_REVIEW: { bn: "নিজের পরিকল্পনা নিজে অনুমোদন করা যাবে না।", en: "You cannot approve your own test plan." },
  FOUR_EYES: { bn: "সাইন-অফ চার-চোখ: তৈরিকারী বা অনুমোদক নিজে সাইন-অফ করতে পারবেন না।", en: "Sign-off is four-eyes: the creator or approver cannot sign off." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  ENTRY_GATE_NOT_MET: { bn: "প্রবেশ গেট পূর্ণ হয়নি; ঘাটতিগুলো আগে পূরণ করুন।", en: "The entry gate is not met; fill the gaps first." },
  COVERAGE_INCOMPLETE: { bn: "কভারেজ ম্যাট্রিক্স পূর্ণ নয়; ফাঁকা ঘরগুলো আগে ঢাকুন।", en: "The coverage matrix is incomplete; cover the empty cells first." },
  EXIT_GATE_NOT_MET: { bn: "প্রস্থান গেট পূর্ণ হয়নি; সাইন-অফ করা যাবে না।", en: "The exit gate is not met; sign-off is not allowed." },
  EXECUTION_UNBOUND: { bn: "পরীক্ষা চালানোর সেবা যুক্ত নয়; ক্ষেত্রটি অচালিতই আছে, পাস লেখা হয়নি।", en: "Test execution is not connected; the case stays unexecuted and no pass was recorded." },
  RESULT_UNVERIFIED: { bn: "ফলের প্রমাণ যাচাই হয়নি; ক্ষেত্রের অবস্থা বদলায়নি।", en: "The result evidence was not verified; the case state did not change." },
  REAL_DATA_FORBIDDEN: { bn: "আসল ব্যবহারকারীর তথ্য দিয়ে পরীক্ষা নিষিদ্ধ; শুধু কৃত্রিম তথ্য চলবে।", en: "Testing with real user data is forbidden; synthetic data only." },
  PRODUCTION_ENV_FORBIDDEN: { bn: "আসল (production) পরিবেশে এই পরিকল্পনা চলবে না।", en: "This plan cannot run in the production environment." },
  WAIVER_NOT_ALLOWED: { bn: "critical বা high ত্রুটি মওকুফ করা যায় না; ঠিক করে যাচাই করাতে হবে।", en: "Critical or high defects cannot be waived; fix them and get them verified." },
  SELF_VERIFY: { bn: "যিনি ঠিক করেছেন তিনি নিজে যাচাই করতে পারবেন না।", en: "Whoever fixed a defect cannot verify it themselves." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "QA কৌশলের নতুন লেখা বন্ধ আছে; সংরক্ষণাগার ও ত্রুটি পুনঃখোলা তবু চলবে।", en: "New QA-strategy writes are disabled; archiving and reopening defects still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "QA কৌশলের কাজটি করা যায়নি।", en: "The QA-strategy action could not be completed." };

export const SEVERITY_TEXT = Object.freeze({
  critical: { bn: "গুরুতর (critical) — প্রস্থান আটকায়, মওকুফ নয়", en: "Critical — blocks exit, never waived" },
  high: { bn: "উচ্চ (high) — প্রস্থান আটকায়, মওকুফ নয়", en: "High — blocks exit, never waived" },
  medium: { bn: "মাঝারি (medium) — প্রতিবেদনে থাকে, কারণসহ মওকুফ চলে", en: "Medium — reported, waivable with a reason" },
  low: { bn: "নিম্ন (low) — প্রতিবেদনে থাকে, কারণসহ মওকুফ চলে", en: "Low — reported, waivable with a reason" },
  info: { bn: "তথ্য (info) — শুধু প্রতিবেদনে থাকে", en: "Info — reported only" },
});
export const severityMessages = (s) => SEVERITY_TEXT[s] ?? SEVERITY_TEXT.info;

export const CASE_STATUS_TEXT = Object.freeze({
  not_executed: { bn: "চালানো হয়নি", en: "Not executed" },
  passed: { bn: "পাস করেছে (প্রমাণ যাচাইসহ)", en: "Passed (evidence verified)" },
  failed: { bn: "ব্যর্থ হয়েছে", en: "Failed" },
  blocked: { bn: "আটকে আছে", en: "Blocked" },
});
export const caseStatusMessages = (s) =>
  CASE_STATUS_TEXT[s] ?? CASE_STATUS_TEXT.not_executed;

export const PLAN_STATE_TEXT = Object.freeze({
  draft: { bn: "খসড়া", en: "Draft" },
  submitted: { bn: "জমা দেওয়া", en: "Submitted" },
  approved: { bn: "অনুমোদিত", en: "Approved" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  signed_off: { bn: "সাইন-অফ হয়েছে", en: "Signed off" },
  archived: { bn: "সংরক্ষণাগারে", en: "Archived" },
});
export const planStateMessages = (s) => PLAN_STATE_TEXT[s] ?? PLAN_STATE_TEXT.draft;

export const GATE_REASON_TEXT = Object.freeze({
  entry_criteria_missing: { bn: "প্রবেশ শর্ত বাকি আছে", en: "Entry criteria are missing" },
  no_cases: { bn: "কোনো পরীক্ষা-ক্ষেত্র নেই", en: "There are no test cases" },
  coverage_incomplete: { bn: "কভারেজ ম্যাট্রিক্স পূর্ণ নয়", en: "Coverage matrix is incomplete" },
  plan_not_approved: { bn: "পরিকল্পনা অনুমোদিত নয়", en: "Plan is not approved" },
  mandatory_not_passed: { bn: "বাধ্যতামূলক ক্ষেত্র পাস করেনি বা চালানো হয়নি", en: "Mandatory cases have not passed or were not executed" },
  blocking_defects_open: { bn: "critical/high ত্রুটি খোলা বা যাচাই-হয়নি আছে", en: "Critical/high defects are open or unverified" },
  gate_met: { bn: "গেট পূর্ণ হয়েছে", en: "Gate is met" },
});
export const gateReasonMessages = (r) =>
  GATE_REASON_TEXT[r] ?? GATE_REASON_TEXT.coverage_incomplete;
