export class ReportSystemError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "ReportSystemError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => { throw new ReportSystemError(code, message, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; অবস্থা, অগ্রাধিকার ও সংখ্যা ব্যবস্থা নিজে হিসাব করে।", en: "This field must not be submitted; status, priority and counts are derived by the system." },
  NOT_FOUND: { bn: "এই অভিযোগ পাওয়া যায়নি।", en: "This report was not found." },
  TARGET_NOT_FOUND: { bn: "অভিযোগের বস্তুটি পাওয়া যায়নি।", en: "The reported item was not found." },
  TARGET_GONE: { bn: "বস্তুটি ইতিমধ্যে সরানো হয়েছে; নতুন অভিযোগের দরকার নেই।", en: "The item has already been removed; a new report is not needed." },
  TARGET_UNVERIFIABLE: { bn: "বস্তুটি এখন যাচাই করা যাচ্ছে না, তাই অভিযোগ জমা হয়নি।", en: "The item cannot be verified right now, so the report was not filed." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  AUTH_REQUIRED: { bn: "অভিযোগ জানাতে প্রবেশ করতে হবে।", en: "Sign in to file a report." },
  AGE_RESTRICTED: { bn: "পর্যালোচনার কাজ প্রাপ্তবয়স্ক পর্যালোচকের জন্য।", en: "Review work is for adult reviewers." },
  INVALID_STATE: { bn: "অভিযোগের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the report's current state." },
  VERSION_CONFLICT: { bn: "অভিযোগটি বদলে গেছে; আবার দেখে চেষ্টা করুন।", en: "The report changed; review it and try again." },
  SELF_REPORT: { bn: "নিজের বস্তুর বিরুদ্ধে অভিযোগ করা যায় না; নিজের বস্তু নিজে বদলান বা সরান।", en: "You cannot report your own item; edit or remove it yourself." },
  CONFLICT_OF_INTEREST: { bn: "নিজের অভিযোগ, নিজের বস্তু বা নিজের সিদ্ধান্ত নিজে পর্যালোচনা করা যাবে না।", en: "You cannot review your own report, your own item, or your own decision." },
  DESCRIPTION_REQUIRED: { bn: "অভিযোগের কারণ সংক্ষেপে লিখুন।", en: "Briefly describe the problem." },
  PERSONAL_INFO: { bn: "ব্যক্তিগত যোগাযোগের তথ্য অভিযোগের লেখায় দেওয়া যাবে না।", en: "Personal contact information must not be included in the report text." },
  EVIDENCE_INVALID: { bn: "প্রমাণ ফাইল গ্রহণযোগ্য নয়; ধরন ও আকার যাচাই করুন।", en: "The evidence file is not acceptable; check its type and size." },
  EVIDENCE_NOT_CONNECTED: { bn: "প্রমাণ ফাইল খোলার ব্যবস্থা এখনো যুক্ত নয়; ফাইল খোলা হয়েছে বলে দাবি করা হচ্ছে না।", en: "Evidence file access is not connected yet; no claim is made that the file was opened." },
  ENFORCEMENT_FAILED: { bn: "ব্যবস্থা কার্যকর করা যায়নি, তাই সিদ্ধান্ত লেখা হয়নি; অভিযোগ পর্যালোচনাধীনই আছে।", en: "The action could not be applied, so no decision was recorded; the report remains under review." },
  REPORTER_RESTRICTED: { bn: "বারবার ভিত্তিহীন অভিযোগের কারণে সাধারণ অভিযোগ এখন সীমিত; শিশু-নিরাপত্তার অভিযোগ সবসময় করা যাবে।", en: "Ordinary reporting is limited after repeated bad-faith reports; child-safety reports are always allowed." },
  RATE_LIMITED: { bn: "খুব বেশি অভিযোগ জমা হয়েছে; সীমা পেরিয়ে গেছে।", en: "Too many reports; the limit has been reached." },
  MODULE_DISABLED: { bn: "সাধারণ অভিযোগ জমা বন্ধ আছে; শিশু-নিরাপত্তার অভিযোগ ও চলমান পর্যালোচনা চলবে।", en: "Ordinary report filing is disabled; child-safety reports and ongoing review continue." },
  REASON_REQUIRED: { bn: "প্রতিটি সিদ্ধান্তে কারণ লিখতে হবে।", en: "Every decision requires a written reason." },
  IDEMPOTENCY_CONFLICT: { bn: "একই জমা-চাবি ভিন্ন তথ্যে ব্যবহার হয়েছে।", en: "The same submission key was used with different details." },
});
