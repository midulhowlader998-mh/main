// Tax errors (steps 131-135). Every error carries bn/en messages.
const MESSAGES = {
  FORBIDDEN: [403, "এই কাজের অনুমতি নেই।", "You do not have permission for this."],
  UNAUTHENTICATED: [401, "সাইন ইন প্রয়োজন।", "Sign in required."],
  VALIDATION_FAILED: [422, "তথ্য যাচাই ব্যর্থ।", "Validation failed."],
  TAX_RULE_NOT_FOUND: [422, "এই সেবা ও অঞ্চলের জন্য কোনো কর নিয়ম নেই; চালান আটকানো হয়েছে, শূন্য কর ধরা হয়নি।",
    "No tax rule exists for this service and region; blocked, zero tax was not assumed."],
  TAX_RULE_AMBIGUOUS: [409, "একই সেবায় একাধিক কর নিয়ম মিলছে; হিসাব আটকানো হয়েছে।",
    "More than one tax rule matches this service; calculation blocked."],
  TAX_RULE_VERSION_CONFLICT: [409, "একই কার্যকর তারিখে এই পরিধির নিয়ম আগেই আছে।",
    "A rule for this scope already exists with the same effective date."],
  TAX_SOURCE_REQUIRED: [422, "কর নিয়মের উৎস নথি আবশ্যক; উৎস ছাড়া হার বসানো যায় না।",
    "A documented source is required; a rate cannot be set without one."],
  CLIENT_TAX_REJECTED: [422, "করের অঙ্ক বা হার পর্দা থেকে পাঠানো যায় না; সার্ভার হিসাব করে।",
    "Tax amounts or rates cannot be sent by the client; the server computes them."],
  REGION_MISMATCH: [422, "দেশ/অঞ্চল সার্ভারের ভাড়াটে তথ্য থেকে আসে; পাঠানো মান মিলছে না।",
    "Country/region comes from server tenant records; the sent value does not match."],
  CALCULATION_NOT_FOUND: [404, "কর হিসাব পাওয়া যায়নি।", "Tax calculation not found."],
  DEPENDENCY_UNAVAILABLE: [503, "প্রয়োজনীয় সেবা এখন অনুপলব্ধ; কিছু বদলায়নি।",
    "A required service is unavailable; nothing was changed."],
  IDEMPOTENCY_KEY_REQUIRED: [400, "এই কাজে পুনরাবৃত্তি-চাবি আবশ্যক।",
    "An idempotency key is required for this operation."],
  IDEMPOTENCY_CONFLICT: [409, "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার হয়েছে।",
    "Idempotency key was already used with a different request."],
  INTEGRITY_MISMATCH: [409, "কর লাইনের যোগফল ও মোট মিলছে না; কাজ আটকানো হয়েছে।",
    "Tax lines and total do not agree; operation blocked."],
  RATE_LIMITED: [429, "অতিরিক্ত চেষ্টা; কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    "Too many attempts; please retry later."],
  TAX_DISABLED: [503, "কর হিসাব সেবা বন্ধ আছে।", "Tax service is disabled (kill-switch)."],
};
export class TaxError extends Error {
  constructor(code, details) {
    const [status, bn, en] = MESSAGES[code] ?? [500, "অভ্যন্তরীণ ত্রুটি।", "Internal error."];
    super(en);
    this.name = "TaxError";
    this.code = code; this.status = status; this.statusCode = status;
    this.messageBn = bn; this.details = details;
  }
}
export const fail = (code, details) => { throw new TaxError(code, details); };
export const errorBody = (e) => ({ error: { code: e.code ?? "INTERNAL",
  message: { bn: e.messageBn ?? "অভ্যন্তরীণ ত্রুটি।", en: e.message },
  ...(e.details ? { details: e.details } : {}) } });
