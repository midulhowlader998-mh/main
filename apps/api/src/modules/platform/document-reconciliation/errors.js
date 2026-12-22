// ধাপ ৮৪৬–৮৫০ নথি মিলন: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class DocumentReconciliationError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "DocumentReconciliationError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DocumentReconciliationError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে মিলন এগোয় না।", en: "You are not allowed to do this; without a bound staff grant reconciliation does not proceed." },
  NOT_FOUND: { bn: "নথি, দাবি বা অমিলটি পাওয়া যায়নি।", en: "The document, claim or mismatch was not found." },
  DOC_EXISTS: { bn: "এই চাবির নথি আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "A document with this key already exists with a different definition." },
  CLAIM_CONFLICT: { bn: "একই দাবি-চাবি ভিন্ন বিবরণ নিয়ে আগেই আছে।", en: "The same claim key already exists with different details." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  NO_CLAIMS: { bn: "কোনো দাবি সংগ্রহ হয়নি; খালি নথিকে মিলেছে বলা যাবে না।", en: "No claims have been collected; an empty document cannot be called reconciled." },
  RECONCILIATION_INCOMPLETE: { bn: "সব দাবি যাচাই হয়নি বা অমিল খোলা আছে; নমুনা দেখে পুরো নথিকে সঠিক বলা যাবে না।", en: "Not every claim is verified or mismatches remain open; a sample cannot certify the whole document." },
  SELF_VERIFICATION: { bn: "নিজের সংগ্রহ করা দাবি বা নিজের সংশোধন নিজে যাচাই করা যাবে না।", en: "You cannot verify a claim you collected or a correction you made." },
  SECRET_IN_DOC: { bn: "নথিতে গোপন মান পাওয়া গেছে; তা ত্রুটি হিসেবে লেখা হয়েছে, মান সংরক্ষণ বা ফেরত দেওয়া হয়নি। সরিয়ে সংশোধন করুন।", en: "A secret value was found in the document; it is recorded as a defect and the value was neither stored nor returned. Remove it and correct the document." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  TRUTH_SOURCE_REQUIRED: { bn: "কোড, পর্দা ও নথির মধ্যে কোনটিকে সত্য ধরা হলো তা লিখতে হবে।", en: "State which of code, screen or document is taken as the truth." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট বা HTML চলবে না।", en: "Plain text only; scripts or HTML are not allowed." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন নথি, দাবি, যাচাই ও মিলন বন্ধ আছে; আটকানো, প্রত্যাহার ও মিলন ফেরত নেওয়া তবু চলবে।", en: "New documents, claims, verification and reconciliation are disabled; blocking, withdrawing and revoking reconciliation still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "নথি মিলনের কাজটি করা যায়নি।", en: "The document reconciliation action could not be completed." };
