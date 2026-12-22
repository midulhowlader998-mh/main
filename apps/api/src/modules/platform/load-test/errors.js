// ধাপ ৮১৬–৮২০ বোঝা পরীক্ষা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class LoadTestError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "LoadTestError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new LoadTestError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; ফলাফল বা ধারণক্ষমতার সংখ্যা নিজে লেখা যায় না।", en: "This field must not be submitted; results and capacity numbers cannot be self-declared." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কাজটি হয় না।", en: "You are not allowed to do this; without a bound staff grant the action is denied." },
  NOT_FOUND: { bn: "বোঝা পরীক্ষার পরিকল্পনাটি পাওয়া যায়নি।", en: "The load test plan was not found." },
  PLAN_EXISTS: { bn: "এই চাবির পরিকল্পনা আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "A plan with this key already exists with a different definition." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PLAN_INSUFFICIENT: { bn: "পরিকল্পনা অসম্পূর্ণ: উদ্দেশ্য, দৃশ্য, সাফল্যের শর্ত, লক্ষ্য, বোঝার আকার, সীমা ও নিরাপত্তা-শর্ত আবশ্যিক।", en: "The plan is incomplete: objective, scenario, success criteria, target, load size, thresholds and safety conditions are required." },
  UNSAFE_PLAN: { bn: "পরিকল্পনা নিরাপদ নয়: শুধু নিজের ভাড়াটের সেবা, কৃত্রিম তথ্য, অনুমোদন-সূত্র ও থামানোর শর্ত বাধ্যতামূলক; বাইরের ঠিকানায় বোঝা পাঠানো যাবে না।", en: "The plan is unsafe: own-tenant service only, synthetic data, an authorization reference and an abort condition are mandatory; load must never be sent to an external address." },
  CAPACITY_UNPROVEN: { bn: "ধারণক্ষমতা প্রমাণিত নয়; আসল চালানো পরীক্ষা ও সীমা-পূরণ ছাড়া দাবি করা যাবে না।", en: "Capacity is not proven; without an actually executed run meeting the thresholds no claim may be made." },
  RUN_NOT_EXECUTED: { bn: "পরীক্ষা চালানো হয়নি; চালক সংযুক্ত নয় বলে ফলাফল অজানা।", en: "The test was not executed; with no runner connected the result is unknown." },
  SELF_APPROVAL: { bn: "নিজের বানানো পরিকল্পনা বা নিজের চালানো পরীক্ষা নিজে অনুমোদন করা যাবে না।", en: "You cannot approve your own plan or a run you requested." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_PLAN: { bn: "পরিকল্পনায় গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "The plan must not contain secrets; remove them and resubmit." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন পরিকল্পনা, চালানো ও অনুমোদন বন্ধ আছে; আটকানো, প্রত্যাহার ও কড়া করা তবু চলবে।", en: "New plans, runs and approvals are disabled; blocking, revoking and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "বোঝা পরীক্ষার কাজটি করা যায়নি।", en: "The load test action could not be completed." };
