// ধাপ ৮২১–৮২৫ নিরাপত্তা নিরীক্ষা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SecurityAuditError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "SecurityAuditError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SecurityAuditError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে নিরীক্ষার কাজ হয় না।", en: "You are not allowed to do this; without a bound staff grant audit work does not proceed." },
  NOT_FOUND: { bn: "নিরীক্ষা বা ত্রুটিটি পাওয়া যায়নি।", en: "The audit or finding was not found." },
  RUN_EXISTS: { bn: "এই চাবির নিরীক্ষা আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "An audit with this key already exists with a different definition." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  SCOPE_INSUFFICIENT: { bn: "পরিধি অসম্পূর্ণ: কী নিরীক্ষা হবে, কী বাদ থাকবে, কোন মডিউল ও কোন সংস্করণ — সব লিখতে হবে।", en: "The scope is incomplete: what is audited, what is excluded, which modules and which version must all be stated." },
  CHECKS_INCOMPLETE: { bn: "পরীক্ষা অসম্পূর্ণ বা অজানা খাত আছে; নিরীক্ষা বন্ধ করা যাবে না, অপরীক্ষিত অংশ অপরীক্ষিতই থাকবে।", en: "Checks are incomplete or unknown; the audit cannot close and untested areas stay untested." },
  OPEN_FINDINGS: { bn: "খোলা ত্রুটি আছে; সংশোধন ও স্বতন্ত্র পুনঃপরীক্ষা ছাড়া নিরীক্ষা বন্ধ নয়।", en: "Open findings remain; the audit cannot close without remediation and independent retest." },
  SELF_AUDIT: { bn: "নিজের কাজ, নিজের লেখা ত্রুটি বা নিজের সংশোধন নিজে যাচাই/অনুমোদন করা যাবে না।", en: "You cannot verify or approve your own work, finding or remediation." },
  AUTOMATED_ONLY: { bn: "এই খাত স্বয়ংক্রিয়; হাতে পাস লেখা যাবে না, স্ক্যানার অসংযুক্ত থাকলে ফল অজানা।", en: "This check is automated; it cannot be passed by hand and stays unknown while the scanner is unbound." },
  EVIDENCE_REQUIRED: { bn: "প্রমাণ-সূত্র লাগবে; শুধু দাবি প্রমাণ নয়।", en: "An evidence reference is required; a claim alone is not proof." },
  EXCEPTION_INVALID: { bn: "ব্যতিক্রম চলবে না: কারণ, ক্ষতিপূরণ-নিয়ন্ত্রণ ও সংস্করণে বাঁধা মেয়াদ লাগবে; critical ত্রুটিতে ব্যতিক্রম হয় না।", en: "The exception is invalid: reason, compensating control and a version-bound term are required; critical findings cannot be excepted." },
  FINDING_CONFLICT: { bn: "একই ত্রুটি ভিন্ন বিবরণ নিয়ে আগেই লেখা আছে।", en: "The same finding was already recorded with different details." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_EVIDENCE: { bn: "প্রমাণে আসল গোপন মান রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Evidence must not contain real secret values; remove them and resubmit." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন নিরীক্ষা, পরীক্ষা, সংশোধন ও বন্ধ করা বন্ধ আছে; আটকানো, আবার খোলা ও প্রত্যাহার তবু চলবে।", en: "New audits, checks, remediations and closing are disabled; blocking, reopening and revoking still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "নিরাপত্তা নিরীক্ষার কাজটি করা যায়নি।", en: "The security audit action could not be completed." };
