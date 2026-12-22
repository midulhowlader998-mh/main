// ধাপ ৬৮৬–৬৯০ লাইসেন্স যাচাই: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি
// দুই ভাষায়। প্রমাণের বিষয়বস্তু, অন্য ভাড়াটের অস্তিত্ব বা
// পোর্টের ভিতরের বিবরণ বার্তায় ফাঁস হয় না।
export class LicenseVerificationError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en
      ?? "License verification request could not be completed.");
    this.name = "LicenseVerificationError"; this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new LicenseVerificationError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।",
    en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না। প্রমাণের বিষয়বস্তু এখানে পাঠানো যায় না; শুধু প্রমাণের রেফারেন্স ও ছাপ চলবে।",
    en: "This field must not be submitted. Evidence contents cannot be sent here; only an evidence reference and hash are accepted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।",
    en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া লাইসেন্স ঘোষণা পাওয়া যায়নি।",
    en: "The requested license declaration was not found." },
  INVALID_DECLARATION: { bn: "লাইসেন্স ঘোষণা ঠিক আকারে দিন: ধরন, বিষয়, অধিকারের পরিধি ও প্রমাণ-রেফারেন্স লাগবে।",
    en: "The license declaration is invalid: type, subject, rights scope and evidence references are required." },
  EVIDENCE_REQUIRED: { bn: "এই ধরনের ঘোষণায় নির্দিষ্ট প্রমাণ-রেফারেন্স বাধ্যতামূলক; প্রমাণ ছাড়া যাচাই এগোবে না।",
    en: "This declaration type requires specific evidence references; without evidence, verification cannot proceed." },
  ATTESTATION_REQUIRED: { bn: "ঘোষণাকারীর সত্যতা-ঘোষণা বাধ্যতামূলক।",
    en: "The declarant attestation is mandatory." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  EXPIRED: { bn: "লাইসেন্সের মেয়াদ পেরিয়ে গেছে; নতুন প্রমাণসহ নবায়ন ছাড়া প্রকাশ বা বিক্রি নয়।",
    en: "The license has expired; no publishing or selling without renewal with new evidence." },
  REVOKED: { bn: "লাইসেন্স প্রত্যাহার করা হয়েছে; প্রকাশ বা বিক্রি আটকানো আছে।",
    en: "The license has been revoked; publishing and selling are blocked." },
  CONFLICT_HOLD: { bn: "একই বিষয়ে আরেকটি দাবি আছে; বিরোধ মীমাংসা না হলে যাচাই বা প্রকাশ এগোবে না।",
    en: "Another claim exists for the same subject; verification and publishing cannot proceed until the conflict is resolved." },
  REASON_REQUIRED: { bn: "কারণের কোড বাধ্যতামূলক।",
    en: "A reason code is mandatory." },
  IDEMPOTENCY_CONFLICT: { bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার করা যায় না।",
    en: "The same idempotency key cannot be reused for a different request." },
  VERIFICATION_PORT_UNBOUND: { bn: "লাইসেন্স যাচাই সেবা যুক্ত নয়, তাই যাচাই হয়নি; ঘোষণা অপেক্ষমাণ আছে, যাচাইকৃত বলে ধরা হয়নি।",
    en: "The license verification service is not connected, so nothing was verified; the declaration stays pending and is not treated as verified." },
  VERIFICATION_FAILED: { bn: "লাইসেন্স যাচাই মেলেনি; ঘোষণা অপেক্ষমাণ আছে।",
    en: "License verification did not succeed; the declaration stays pending." },
  RATE_LIMITED: { bn: "অল্প সময়ে অনেক চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।",
    en: "Too many attempts in a short time; try again later." },
  LIMIT_EXCEEDED: { bn: "ঘোষণার সীমা ছাড়িয়ে গেছে।",
    en: "The declaration limit would be exceeded." },
  MODULE_DISABLED: { bn: "নতুন লেখা বন্ধ আছে; প্রত্যাহার, বাতিল ও প্রকাশ-দরজার সৎ উত্তর তবু চলবে।",
    en: "New writes are disabled; withdraw, revoke and the honest publish-gate answer still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "লাইসেন্স যাচাইয়ের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "License verification request could not be completed." };
