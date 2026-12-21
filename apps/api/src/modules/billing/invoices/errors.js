// Invoice errors (steps 106-110). Every error carries bn/en messages.
const MESSAGES = {
  INVOICE_NOT_FOUND: [404, "চালান পাওয়া যায়নি।", "Invoice not found."],
  FORBIDDEN: [403, "এই কাজের অনুমতি নেই।", "You do not have permission for this."],
  UNAUTHENTICATED: [401, "সাইন ইন প্রয়োজন।", "Sign in required."],
  VALIDATION_FAILED: [422, "তথ্য যাচাই ব্যর্থ।", "Validation failed."],
  HAND_ENTERED_AMOUNT: [422, "অঙ্ক হাতে বসানো যায় না; অঙ্ক সার্ভার হিসাব করে।",
    "Amounts cannot be hand-entered; the server computes them."],
  PRICE_NOT_FOUND: [422, "এই সেবার দাম সার্ভারে পাওয়া যায়নি।",
    "No server-side price exists for this item."],
  DEPENDENCY_UNAVAILABLE: [503, "প্রয়োজনীয় সেবা এখন অনুপলব্ধ; কিছু বদলায়নি।",
    "A required service is unavailable; nothing was changed."],
  GATEWAY_UNAVAILABLE: [503, "পেমেন্ট গেটওয়ে অনুপলব্ধ; কোনো অর্থ কাটা হয়নি।",
    "Payment gateway unavailable; no money was taken."],
  INVOICE_IMMUTABLE: [409, "জারি করা চালান বদলানো যায় না; বাতিল বা বাতিল-নোট করুন।",
    "An issued invoice cannot be changed; void it or issue a credit note."],
  INVOICE_STATE_INVALID: [409, "চালানের বর্তমান অবস্থায় এই কাজ করা যায় না।",
    "The invoice state does not allow this operation."],
  AMOUNT_MISMATCH: [409, "অঙ্ক চালানের মোটের সঙ্গে মিলছে না; কিছু বদলায়নি।",
    "Amount does not match the invoice total; nothing was changed."],
  IDEMPOTENCY_KEY_REQUIRED: [400, "এই কাজে পুনরাবৃত্তি-চাবি আবশ্যক।",
    "An idempotency key is required for this operation."],
  IDEMPOTENCY_CONFLICT: [409, "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার হয়েছে।",
    "Idempotency key was already used with a different request."],
  SUBSCRIPTION_EVENT_CONFLICT: [409, "এই সাবস্ক্রিপশন ঘটনার চালান আগেই আছে ভিন্ন তথ্যে।",
    "An invoice already exists for this subscription event with different data."],
  PAYMENT_NOT_VERIFIED: [400, "পেমেন্ট ঘটনা যাচাই হয়নি; গ্রহণ করা হয়নি।",
    "Payment event was not verified; not accepted."],
  INTEGRITY_MISMATCH: [409, "চালানের লাইন ও মোট মিলছে না; কাজ আটকানো হয়েছে।",
    "Invoice lines and total do not agree; operation blocked."],
  PDF_FAILED: [502, "PDF তৈরি ব্যর্থ; চালান অপরিবর্তিত, আবার চেষ্টা করুন।",
    "PDF generation failed; the invoice is unchanged, please retry."],
  RATE_LIMITED: [429, "অতিরিক্ত চেষ্টা; কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    "Too many attempts; please retry later."],
  INVOICE_DISABLED: [503, "চালান সেবা বন্ধ আছে।", "Invoice service is disabled (kill-switch)."],
};
export class InvoiceError extends Error {
  constructor(code, details) {
    const [status, bn, en] = MESSAGES[code] ?? [500, "অভ্যন্তরীণ ত্রুটি।", "Internal error."];
    super(en);
    this.name = "InvoiceError";
    this.code = code; this.status = status; this.statusCode = status;
    this.messageBn = bn; this.details = details;
  }
}
export const fail = (code, details) => { throw new InvoiceError(code, details); };
export const errorBody = (e) => ({ error: { code: e.code ?? "INTERNAL",
  message: { bn: e.messageBn ?? "অভ্যন্তরীণ ত্রুটি।", en: e.message },
  ...(e.details ? { details: e.details } : {}) } });
