export class EscrowStatusError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = "EscrowStatusError";
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new EscrowStatusError(code, message, status, details);
};

/** bn/en user-facing text for every error code this module can raise. */
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  NOT_FOUND: { bn: "এসক্রো পাওয়া যায়নি।", en: "Escrow not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  INVALID_STATE: {
    bn: "এসক্রোর বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This action is not allowed in the escrow's current state.",
  },
  VERSION_CONFLICT: {
    bn: "এসক্রো বদলে গেছে; আবার দেখে সিদ্ধান্ত নিন।",
    en: "The escrow changed; review it again before deciding.",
  },
  CONSENT_REQUIRED: { bn: "স্পষ্ট সম্মতি দিতে হবে।", en: "Explicit consent is required." },
  CONTRACT_UNAVAILABLE: {
    bn: "চুক্তির তথ্য যাচাই করা যাচ্ছে না, তাই এসক্রো তৈরি হয়নি।",
    en: "The contract cannot be verified, so no escrow was created.",
  },
  PROVIDER_NOT_CONNECTED: {
    bn: "এসক্রো সরবরাহকারী যুক্ত নেই; টাকা আটকানো বা ছাড় হয়েছে বলা যাবে না।",
    en: "The escrow provider is not connected; no money is held or released.",
  },
  PROVIDER_DECLINED: {
    bn: "সরবরাহকারী অনুরোধটি গ্রহণ করেনি; অবস্থা বদলায়নি।",
    en: "The provider declined the request; the state is unchanged.",
  },
  PROVIDER_UNKNOWN: {
    bn: "সরবরাহকারীর ফল জানা যায়নি; মিলকরণ ছাড়া অবস্থা বদলানো হবে না।",
    en: "The provider outcome is unknown; the state will not change without reconciliation.",
  },
  PROVIDER_MISMATCH: {
    bn: "সরবরাহকারীর তথ্য চুক্তির সঙ্গে মেলেনি; মিলকরণ প্রয়োজন।",
    en: "Provider details do not match the contract; reconciliation is required.",
  },
  NOT_FUNDED: {
    bn: "এই মাইলফলকে সরবরাহকারীর নিশ্চিত আটকানো টাকা নেই।",
    en: "This milestone has no provider-confirmed held money.",
  },
  AMOUNT_EXCEEDS_HELD: {
    bn: "অঙ্ক আটকে থাকা বাকি টাকার বেশি হতে পারে না।",
    en: "The amount cannot exceed the remaining held money.",
  },
  DISPUTE_FROZEN: {
    bn: "বিরোধ চলাকালে ছাড় বা ফেরত বন্ধ আছে।",
    en: "Release and refund are frozen while a dispute is open.",
  },
  ACTION_IN_PROGRESS: {
    bn: "এই মাইলফলকে আরেকটি কাজ চলছে।",
    en: "Another action is already in progress on this milestone.",
  },
  IDEMPOTENCY_CONFLICT: {
    bn: "একই চাবি দিয়ে ভিন্ন অনুরোধ পাঠানো যাবে না।",
    en: "The same idempotency key cannot be reused for a different request.",
  },
  MODULE_DISABLED: { bn: "এসক্রোর এই সেবা বন্ধ আছে।", en: "This escrow service is currently disabled." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts; please try again later." },
  SECOND_APPROVER_REQUIRED: {
    bn: "পরিচালনার সিদ্ধান্তে দ্বিতীয় যাচাইকারী লাগবে।",
    en: "An operations decision requires a second approver.",
  },
});
