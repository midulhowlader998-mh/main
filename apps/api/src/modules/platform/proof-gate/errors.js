// ধাপ ৭৯৬–৮০০ প্রমাণের দরজা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class ProofGateError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "ProofGateError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new ProofGateError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে দরজা খোলে না।", en: "You are not allowed to do this; without a bound staff grant the gate stays closed." },
  NOT_FOUND: { bn: "প্রমাণের দরজা বা প্রমাণটি পাওয়া যায়নি।", en: "The proof gate or evidence was not found." },
  GATE_EXISTS: { bn: "এই চাবির দরজা আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "A gate with this key already exists with a different definition." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  DEFINITION_INSUFFICIENT: { bn: "সম্পন্নের সংজ্ঞা অসম্পূর্ণ: কোন কাজ, কোন ফল, কোথায় দেখা যাবে এবং শেষ-থেকে-শেষ বা জীবন্ত ফলের প্রমাণ আবশ্যিক।", en: "The definition of done is incomplete: the work, the outcome, where it is observed, and end-to-end or live-outcome evidence are required." },
  EVIDENCE_INSUFFICIENT: { bn: "পৃষ্ঠা খোলা, কোড থাকা বা সাফল্যের বার্তা প্রমাণ নয়।", en: "A page opening, code existing, or a success message is not proof." },
  STALE_EVIDENCE: { bn: "প্রমাণটি পুরনো সংস্করণের; চলতি সংস্করণের প্রমাণ দিন।", en: "This evidence is for an old version; submit evidence for the current subject version." },
  EVIDENCE_CONFLICT: { bn: "একই প্রমাণ-সূত্র ভিন্ন বিবরণ নিয়ে আগেই জমা পড়েছে।", en: "The same evidence reference was already submitted with different details." },
  GATE_BLOCKED: { bn: "প্রমাণ অসম্পূর্ণ বা অযাচাইকৃত; দরজা বন্ধই থাকবে।", en: "Evidence is missing or unverified; the gate stays closed." },
  SELF_VERIFICATION: { bn: "নিজের দাবি বা নিজের জমা দেওয়া প্রমাণ নিজে যাচাই করা যাবে না।", en: "You cannot verify your own claim or evidence you submitted." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SECRET_IN_EVIDENCE: { bn: "প্রমাণে গোপন তথ্য রাখা যাবে না; সূত্রটি সরিয়ে আবার জমা দিন।", en: "Evidence must not contain secrets; remove them and resubmit." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন দাবি, প্রমাণ ও পাস বন্ধ আছে; আটকানো, প্রত্যাহার ও কড়া করা তবু চলবে।", en: "New claims, evidence and passes are disabled; blocking, revoking and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "প্রমাণের দরজার কাজটি করা যায়নি।", en: "The proof gate action could not be completed." };
