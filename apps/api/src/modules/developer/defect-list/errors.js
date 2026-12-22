// ধাপ ৭৪৬–৭৫০ ত্রুটি তালিকা: প্রতিটি ত্রুটি, গেটের কারণ, গুরুত্ব ও
// অবস্থার বার্তা বাংলা ও ইংরেজি দুই ভাষায়। গোপন মান কখনো
// বার্তায় আসে না।
export class DefectListError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Defect list request could not be completed.");
    this.name = "DefectListError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DefectListError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া ত্রুটি পাওয়া যায়নি।", en: "The requested defect was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  SECRET_FORBIDDEN: { bn: "বিবরণে পাসওয়ার্ড বা গোপন তথ্য লেখা নিষিদ্ধ; সরিয়ে আবার দিন।", en: "Passwords or secrets must not be written in the description; remove them and retry." },
  SEVERITY_FLOOR: { bn: "এই ধরনের ত্রুটির গুরুত্ব এর চেয়ে কম দেওয়া যাবে না।", en: "Severity for this kind of defect cannot be set this low." },
  SEVERITY_CAP: { bn: "দৃশ্য-ত্রুটির গুরুত্ব এর চেয়ে বেশি দেওয়া যাবে না।", en: "A visual defect cannot carry severity this high." },
  SELF_VERIFY: { bn: "যিনি ঠিক করেছেন তিনি নিজে যাচাই করে বন্ধ করতে পারবেন না; আলাদা ব্যক্তি লাগবে।", en: "Whoever fixed it cannot verify and close it; a separate person is required." },
  WAIVER_NOT_ALLOWED: { bn: "critical বা high ত্রুটি মওকুফ করা যায় না; ঠিক করে যাচাই করাতে হবে।", en: "Critical or high defects cannot be waived; fix them and get them verified." },
  SELF_WAIVE: { bn: "নিজের তোলা ত্রুটি নিজে মওকুফ করা যাবে না।", en: "You cannot waive a defect you reported." },
  VERIFICATION_UNBOUND: { bn: "পুনঃপরীক্ষা যাচাইয়ের সেবা যুক্ত নয়; ত্রুটি পুনঃপরীক্ষাতেই আছে, বন্ধ লেখা হয়নি।", en: "Retest verification is not connected; the defect stays in retest and was not closed." },
  RESULT_UNVERIFIED: { bn: "পুনঃপরীক্ষার প্রমাণ যাচাই হয়নি; ত্রুটি বন্ধ হয়নি।", en: "Retest evidence was not verified; the defect was not closed." },
  DUPLICATE_TARGET: { bn: "অনুলিপির মূল ত্রুটি ঠিকভাবে দিন।", en: "Give a valid original defect for this duplicate." },
  ATTACHMENT_REJECTED: { bn: "সংযুক্তি গ্রহণ করা যায়নি: ধরন, আকার বা নির্দেশ ঠিক নয়।", en: "Attachment rejected: type, size or reference is not acceptable." },
  DISPUTE_PENDING: { bn: "গুরুত্ব নিয়ে মতভেদের সিদ্ধান্ত বাকি আছে।", en: "A severity dispute decision is still pending." },
  SELF_DECIDE: { bn: "নিজের প্রস্তাবের সিদ্ধান্ত নিজে দেওয়া যাবে না।", en: "You cannot decide your own severity proposal." },
  NOT_ASSIGNEE: { bn: "এই ত্রুটির দায়িত্ব আপনার নয়; আগে দায়িত্ব বদলে নিন।", en: "This defect is not assigned to you; reassign it first." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই অনুরোধ-চাবিতে ভিন্ন তথ্য এসেছে।", en: "The same request key arrived with different details." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "ত্রুটি তালিকার নতুন লেখা বন্ধ আছে; পুনঃখোলা তবু চলবে।", en: "New defect-list writes are disabled; reopening still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ত্রুটি তালিকার কাজটি করা যায়নি।", en: "The defect-list action could not be completed." };

export const SEVERITY_TEXT = Object.freeze({
  critical: { bn: "গুরুতর (critical) — তথ্য-ক্ষতি/অর্থ-ভুল; প্রকাশ আটকায়, মওকুফ নয়", en: "Critical — data loss or money error; blocks publish, never waived" },
  high: { bn: "উচ্চ (high) — প্রকাশ আটকায়, মওকুফ নয়", en: "High — blocks publish, never waived" },
  medium: { bn: "মাঝারি (medium) — প্রতিবেদনে থাকে, কারণসহ মওকুফ চলে", en: "Medium — reported, waivable with a reason" },
  low: { bn: "নিম্ন (low) — দৃশ্য-ত্রুটির সর্বোচ্চ; কারণসহ মওকুফ চলে", en: "Low — highest for visual defects; waivable with a reason" },
  info: { bn: "তথ্য (info) — শুধু প্রতিবেদনে থাকে", en: "Info — reported only" },
});
export const severityMessages = (s) => SEVERITY_TEXT[s] ?? SEVERITY_TEXT.info;

export const STATE_TEXT = Object.freeze({
  new: { bn: "নতুন", en: "New" },
  triaged: { bn: "গৃহীত (দায়িত্ব দেওয়া)", en: "Triaged (assigned)" },
  fixing: { bn: "সংশোধনে", en: "Fixing" },
  retest: { bn: "পুনঃপরীক্ষায় (ঠিক হয়েছে, যাচাই বাকি)", en: "In retest (fixed, verification pending)" },
  closed: { bn: "বন্ধ (আলাদা ব্যক্তির যাচাইসহ)", en: "Closed (verified by a separate person)" },
  reopened: { bn: "পুনরায় খোলা", en: "Reopened" },
  duplicate: { bn: "অনুলিপি", en: "Duplicate" },
  waived: { bn: "মওকুফ (কারণসহ)", en: "Waived (with reason)" },
});
export const stateMessages = (s) => STATE_TEXT[s] ?? STATE_TEXT.new;

export const GATE_REASON_TEXT = Object.freeze({
  blocking_defects_open: { bn: "critical/high ত্রুটি খোলা বা যাচাই-হয়নি আছে; প্রকাশ আটকানো", en: "Critical/high defects are open or unverified; publish is blocked" },
  scope_unregistered: { bn: "এই পরিধিতে কোনো ত্রুটির রেকর্ড নেই; প্রমাণ ছাড়া প্রকাশের গেট খোলে না", en: "No defect records exist for this scope; the publish gate does not open without evidence" },
  gate_met: { bn: "প্রকাশ গেট পূর্ণ হয়েছে", en: "Publish gate is met" },
});
export const gateReasonMessages = (r) =>
  GATE_REASON_TEXT[r] ?? GATE_REASON_TEXT.scope_unregistered;
