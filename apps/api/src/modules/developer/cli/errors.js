// ধাপ ৫৬৬–৫৭০ CLI: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// ভিতরের বিবরণ (কোন চাবি মিলল না, অন্য ভাড়াটের অস্তিত্ব) বার্তায় ফাঁস হয় না।
export class CliError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "CLI request could not be completed.");
    this.name = "CliError"; this.code = code; this.status = status;
    this.exitCode = EXIT_CODES[code] ?? 1;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => { throw new CliError(code, status, details); };
// প্রস্থান-সংকেত: ০ সফল, ১ অভ্যন্তরীণ, ২ ব্যবহার/যাচাই, ৩ প্রমাণীকরণ/
// স্কোপ/অনুমতি, ৪ পাওয়া যায়নি, ৫ অবস্থা/সংঘর্ষ/নিশ্চিতকরণ, ৬ হার-সীমা,
// ৭ অসংযুক্ত পোর্ট।
export const EXIT_CODES = Object.freeze({
  VALIDATION: 2, FORBIDDEN_FIELD: 2, UNKNOWN_COMMAND: 2, INVALID_SCOPE: 2,
  INVALID_MANIFEST: 2, INVALID_PACKAGE: 2, SECRET_FILE_IN_PACKAGE: 2,
  SECRET_IN_PROFILE: 2, SECRET_IN_ARGV: 2,
  FORBIDDEN: 3, INVALID_KEY: 3, SCOPE_DENIED: 3,
  DEVICE_DENIED: 3, DEVICE_EXPIRED: 3,
  NOT_FOUND: 4,
  CONFIRM_REQUIRED: 5, INVALID_STATE: 5, PROJECT_EXISTS: 5,
  SUBMISSION_EXISTS: 5, KEY_LIMIT: 5, DEVICE_PENDING: 5,
  RATE_LIMITED: 6,
  PORT_UNBOUND: 7, PORT_RESPONSE_INVALID: 7, MODULE_DISABLED: 7,
  INTERNAL: 1,
});
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  UNKNOWN_COMMAND: { bn: "এই আদেশ চেনা যায়নি; help চালিয়ে তালিকা দেখুন।", en: "Unknown command; run help to see the list." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_KEY: { bn: "CLI চাবি গ্রহণ করা যায়নি।", en: "The CLI key was not accepted." },
  SCOPE_DENIED: { bn: "এই চাবির এই আদেশের অনুমতি (স্কোপ) নেই।", en: "This key does not have the scope for this command." },
  INVALID_SCOPE: { bn: "স্কোপ ঠিক নয়; তালিকার বাইরের বা ওয়াইল্ডকার্ড স্কোপ দেওয়া যায় না।", en: "Invalid scope; unknown or wildcard scopes are never granted." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।", en: "Rate limit exceeded; please retry later." },
  KEY_LIMIT: { bn: "সক্রিয় চাবির সীমা পূর্ণ; আগে একটি বাতিল করুন।", en: "Active key limit reached; revoke one first." },
  CONFIRM_REQUIRED: { bn: "এটি ধ্বংসাত্মক কাজ; লক্ষ্যের পরিচয় লিখে নিশ্চিত করুন, অথবা আগে শুকনো-চালনা দেখুন।", en: "This is destructive; confirm by typing the target id, or run with dry-run first." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  PROJECT_EXISTS: { bn: "এই নামের প্রকল্প আগে থেকেই আছে।", en: "A project with this name already exists." },
  SUBMISSION_EXISTS: { bn: "এই প্যাকেজ-সংস্করণ আগে জমা দেওয়া হয়েছে।", en: "This package version was already submitted." },
  INVALID_MANIFEST: { bn: "ঘোষণাপত্র ঠিক নয়; যাচাইয়ের তালিকা দেখুন।", en: "The manifest is invalid; see the check list." },
  INVALID_PACKAGE: { bn: "প্যাকেজের ফাইল-তালিকা ঠিক নয়।", en: "The package file list is invalid." },
  SECRET_FILE_IN_PACKAGE: { bn: "প্যাকেজে গোপন ফাইল আছে; সরিয়ে আবার বাঁধুন।", en: "The package contains a secret file; remove it and rebuild." },
  SECRET_IN_PROFILE: { bn: "প্রোফাইলে গোপন তথ্য রাখা যায় না; পরিবেশ-চলকের নাম দিন।", en: "Profiles must not hold secrets; give the environment variable name instead." },
  SECRET_IN_ARGV: { bn: "আদেশ-লাইনে গোপন তথ্য দেওয়া যায় না; পরিবেশ-চলক ব্যবহার করুন।", en: "Secrets must not be passed on the command line; use an environment variable." },
  DEVICE_PENDING: { bn: "ডিভাইস অনুমোদনের অপেক্ষায় আছে।", en: "The device is still waiting for approval." },
  DEVICE_DENIED: { bn: "ডিভাইস অনুমোদন প্রত্যাখ্যাত হয়েছে।", en: "The device approval was denied." },
  DEVICE_EXPIRED: { bn: "ডিভাইস-কোডের মেয়াদ শেষ; আবার শুরু করুন।", en: "The device code has expired; start again." },
  PORT_UNBOUND: { bn: "এই সেবা এখনো যুক্ত নয়, তাই কাজটি করা যায়নি।", en: "This service is not connected yet, so the operation was not performed." },
  PORT_RESPONSE_INVALID: { bn: "যুক্ত সেবার উত্তর বিশ্বাস করা যায়নি; কাজ হয়েছে বলে ধরা হয়নি।", en: "The connected service response could not be trusted; nothing is assumed done." },
  MODULE_DISABLED: { bn: "CLI-এর নতুন লেখা বন্ধ আছে; বাতিল ও প্রত্যাহার তবু চলবে।", en: "New CLI writes are disabled; revocation and withdrawal still work." },
  INTERNAL: { bn: "CLI অনুরোধ সম্পন্ন করা যায়নি।", en: "CLI request could not be completed." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "CLI অনুরোধ সম্পন্ন করা যায়নি।", en: "CLI request could not be completed." };
