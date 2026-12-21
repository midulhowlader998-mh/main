export class DisputeError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = "DisputeError";
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new DisputeError(code, message, status, details);
};

/** bn/en user-facing text for every error code this module can raise. */
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  NOT_FOUND: { bn: "বিরোধ পাওয়া যায়নি।", en: "Dispute not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  CONTRACT_PORT_UNAVAILABLE: {
    bn: "চুক্তির তথ্য যাচাই করা যাচ্ছে না, তাই বিরোধ খোলা হয়নি।",
    en: "The contract cannot be verified, so no dispute was opened.",
  },
  CONTRACT_NOT_DISPUTABLE: {
    bn: "এই চুক্তির বর্তমান অবস্থায় বিরোধ খোলা যাবে না।",
    en: "A dispute cannot be opened for this contract in its current state.",
  },
  ESCROW_FREEZE_UNAVAILABLE: {
    bn: "এসক্রো আটকানোর সেবা যুক্ত নেই, তাই বিরোধ খোলা হয়নি।",
    en: "The escrow freeze service is not connected, so no dispute was opened.",
  },
  ESCROW_NOT_FROZEN: {
    bn: "এসক্রোর টাকা আটকানো নিশ্চিত হয়নি, তাই বিরোধ খোলা হয়নি।",
    en: "The escrow freeze was not confirmed, so no dispute was opened.",
  },
  DUPLICATE_DISPUTE: {
    bn: "এই চুক্তিতে ইতিমধ্যে একটি সক্রিয় বিরোধ আছে।",
    en: "An active dispute already exists for this contract.",
  },
  DISPUTE_LIMIT: {
    bn: "এই চুক্তিতে বিরোধ খোলার সীমা শেষ হয়েছে।",
    en: "The dispute limit for this contract has been reached.",
  },
  INVALID_STATE: { bn: "বিরোধের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the dispute's current state." },
  VERSION_CONFLICT: { bn: "বিরোধ বদলে গেছে; আবার দেখে সিদ্ধান্ত নিন।", en: "The dispute changed; review it again before deciding." },
  DECIDER_CONFLICT: {
    bn: "সিদ্ধান্তদাতা নিজে এই বিরোধের পক্ষ হতে পারবেন না।",
    en: "The decider must not be a party to this dispute.",
  },
  DECIDER_REQUIRED: { bn: "আগে নিরপেক্ষ সিদ্ধান্তদাতা নিয়োগ করতে হবে।", en: "A neutral decider must be assigned first." },
  SPLIT_SUM_MISMATCH: {
    bn: "ফেরত, ছাড় ও ফি-র যোগফল এসক্রোর পুরো অঙ্কের সমান হতে হবে।",
    en: "Refund, release and fee must sum exactly to the escrow amount.",
  },
  EVIDENCE_REJECTED: {
    bn: "এই প্রমাণ গ্রহণ করা যায়নি।",
    en: "This evidence could not be accepted.",
  },
  EVIDENCE_LIMIT: { bn: "প্রমাণ জমার সীমা শেষ হয়েছে।", en: "The evidence limit has been reached." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts; please try again later." },
  EXECUTION_BLOCKED: {
    bn: "টাকা এখনো সরানো হয়নি; কার্যকর করা আটকে আছে।",
    en: "No money has moved yet; execution is blocked.",
  },
  APPEAL_NOT_ALLOWED: { bn: "এই অবস্থায় আপিল করা যাবে না।", en: "An appeal is not allowed in this state." },
  MODULE_DISABLED: { bn: "বিরোধ সেবা বন্ধ আছে।", en: "Disputes are currently disabled." },
});
