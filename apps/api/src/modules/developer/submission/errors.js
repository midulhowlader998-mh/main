export class SubmissionError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "SubmissionError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new SubmissionError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  CODE_NOT_ALLOWED: { bn: "কোড বা স্ক্রিপ্ট জমা দেওয়া যায় না; শুধু ঘোষণামূলক ঘোষণাপত্র চলবে।", en: "Code or scripts cannot be submitted; only a declarative manifest is accepted." },
  SECRET_NOT_ALLOWED: { bn: "গোপন চাবি বা পাসওয়ার্ড জমায় রাখা যাবে না।", en: "Secrets or passwords must not be included in a submission." },
  ATTESTATION_REQUIRED: { bn: "মৌলিক কাজের ঘোষণা ও উৎস-বিবরণ বাধ্যতামূলক।", en: "An original-work attestation and source declaration are required." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "জমা পাওয়া যায়নি।", en: "The submission was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  DUPLICATE_SLUG: { bn: "এই নাম ইতিমধ্যে নেওয়া হয়েছে।", en: "This slug is already taken." },
  DUPLICATE_VERSION: { bn: "এই সংস্করণ ইতিমধ্যে জমা আছে; একই সংস্করণ আবার জমা দেওয়া যায় না।", en: "This version is already submitted and cannot be submitted again." },
  VERSION_NOT_GREATER: { bn: "নতুন সংস্করণ আগের জমা দেওয়া সংস্করণের চেয়ে বড় হতে হবে।", en: "A new version must be greater than the last submitted version." },
  ACTIVE_SUBMISSION_EXISTS: { bn: "এই কাজের একটি সক্রিয় জমা ইতিমধ্যে আছে; সেটি শেষ বা প্রত্যাহার না হলে নতুন জমা নয়।", en: "An active submission for this item already exists; finish or withdraw it first." },
  PACKAGE_PORT_UNBOUND: { bn: "ফাইল সংরক্ষণের ব্যবস্থা যুক্ত নয়, তাই প্যাকেজ গ্রহণ করা যায়নি। আপলোড হয়েছে বলে ধরা হয়নি।", en: "File storage is not connected, so the package could not be received. Nothing was uploaded." },
  PACKAGE_PORT_FAILED: { bn: "ফাইল সংরক্ষণ ব্যর্থ হয়েছে; জমার অবস্থা বদলায়নি।", en: "File storage failed; the submission state is unchanged." },
  PACKAGE_REQUIRED: { bn: "জমা দেওয়ার আগে প্যাকেজ যুক্ত করতে হবে।", en: "Attach the package before submitting." },
  PACKAGE_MISMATCH: { bn: "প্যাকেজের আকার বা হ্যাশ ঘোষণার সঙ্গে মেলেনি; গ্রহণ করা হয়নি।", en: "The package size or hash does not match the declaration; it was not accepted." },
  PACKAGE_INVALID: { bn: "প্যাকেজের ফাইল-তালিকা গ্রহণযোগ্য নয়; শুধু ঘোষণামূলক ফাইল চলবে।", en: "The package file list is not acceptable; only declarative files are allowed." },
  ASSET_REQUIRED: { bn: "জমা দেওয়ার আগে অন্তত একটি পর্দার ছবি যুক্ত করতে হবে।", en: "Attach at least one screenshot before submitting." },
  CHECK_FAILED: { bn: "স্বয়ংক্রিয় যাচাইয়ে জমা আটকেছে; কারণ দেখে সংশোধন করে আবার জমা দিন।", en: "Automated checks stopped this submission; fix the listed reasons and resubmit." },
  COPY_HOLD: { bn: "মৌলিকত্ব যাচাই শেষ না হলে এই জমা পর্যালোচনায় যাবে না।", en: "This submission cannot enter review until the originality check is cleared." },
  RATE_LIMITED: { bn: "অল্প সময়ে অনেক চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts in a short time; try again later." },
  IDEMPOTENCY_CONFLICT: { bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন তথ্যে ব্যবহার হয়েছে।", en: "The same idempotency key was used with different details." },
  PAYLOAD_TOO_LARGE: { bn: "পাঠানো তথ্য সীমার চেয়ে বড়।", en: "The submitted payload is too large." },
  MODULE_DISABLED: { bn: "জমা দেওয়ার নতুন লেখা বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New submission writes are disabled; withdrawing still works." },
});
export const errorMessages = (code) => ERROR_TEXT[code] ?? { bn: "জমা দেওয়ার কাজ করা যায়নি।", en: "The submission operation could not be completed." };
