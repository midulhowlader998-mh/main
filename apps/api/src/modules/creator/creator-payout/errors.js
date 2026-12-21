// Creator-payout errors (steps 421-425): stable code + HTTP status +
// bn/en message. Messages never carry account numbers, destination
// references, other tenants' ids, KYC evidence or provider secrets.
export class CreatorPayoutError extends Error {
  constructor(code, status, bn, en, extra = undefined) {
    super(en);
    this.code = code;
    this.status = status;
    this.messages = { bn, en };
    if (extra !== undefined) this.extra = extra;
  }
}

const M = {
  UNAUTHENTICATED: [401, "লগইন করা নেই।", "Not signed in."],
  FORBIDDEN: [403, "এই কাজের অনুমতি নেই।", "You do not have permission for this."],
  NOT_FOUND: [404, "পেআউট তথ্য পাওয়া যায়নি।", "Payout record not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  RAW_DESTINATION_FORBIDDEN: [422, "পূর্ণ অ্যাকাউন্ট বা ওয়ালেট নম্বর এখানে দেওয়া যাবে না; লাইসেন্সপ্রাপ্ত প্রদানকারীর টোকেন ব্যবহার করুন।", "Full account or wallet numbers cannot be sent here; use the licensed provider's token."],
  FAKE_FIELD_FORBIDDEN: [422, "অবস্থা, ব্যালান্স, ফি বা পরিশোধের প্রমাণ নিজে বসানো যায় না।", "Status, balance, fee or payment proof cannot be set by hand."],
  CHILD_NOT_ALLOWED: [403, "শিশু অ্যাকাউন্ট থেকে পেআউট করা যাবে না।", "A child account cannot receive payouts."],
  KYC_UNAVAILABLE: [503, "পরিচয় যাচাই ব্যবস্থা এখনো যুক্ত হয়নি; পেআউট এগোবে না।", "Identity verification is not connected yet; the payout cannot proceed."],
  KYC_NOT_VERIFIED: [422, "পরিচয় যাচাই সম্পন্ন হয়নি; পেআউট করা যাবে না।", "Identity verification is not complete; payout is not allowed."],
  LEDGER_UNAVAILABLE: [503, "আয় খাতা যুক্ত হয়নি বা খাতার হোল্ড নিশ্চিত হয়নি; অঙ্ক আটকানো হয়নি।", "The earnings ledger is not connected or the hold was not confirmed; nothing was held."],
  PROVIDER_UNBOUND: [503, "লাইসেন্সপ্রাপ্ত পরিশোধ প্রদানকারী যুক্ত হয়নি; টাকা পাঠানো হয়নি।", "No licensed payout provider is connected; no money was sent."],
  PROVIDER_UNAVAILABLE: [503, "প্রদানকারীর জবাব নিশ্চিত হয়নি; পেআউট সম্পন্ন ধরা হয়নি।", "The provider response was not confirmed; the payout is not treated as completed."],
  PROVIDER_RESPONSE_INVALID: [502, "প্রদানকারীর জবাব যাচাই করা যায়নি; পেআউট সম্পন্ন ধরা হয়নি।", "The provider response could not be verified; the payout is not treated as completed."],
  METHOD_NOT_VERIFIED: [422, "পরিশোধ-মাধ্যম যাচাই করা নয় বা বন্ধ আছে।", "The payout method is not verified or is disabled."],
  METHOD_VERIFICATION_FAILED: [422, "প্রদানকারী মাধ্যমটি নিশ্চিত করেনি।", "The provider did not confirm this payout method."],
  DUPLICATE_METHOD: [409, "এই মাধ্যম ইতিমধ্যে নথিভুক্ত আছে।", "This payout method is already registered."],
  INSUFFICIENT_ELIGIBLE: [422, "যোগ্য ব্যালান্সে এই অঙ্ক নেই; এসক্রোর টাকা পেআউটের যোগ্য নয়।", "The eligible balance does not cover this amount; escrowed money is not payout-eligible."],
  BELOW_MINIMUM: [422, "অঙ্কটি ন্যূনতম পেআউট অঙ্কের কম।", "The amount is below the minimum payout amount."],
  SELF_DECISION_FORBIDDEN: [403, "নিজের পেআউটে নিজে সিদ্ধান্ত বা পাঠানোর কাজ করা যাবে না।", "You cannot decide or dispatch your own payout."],
  FOUR_EYES_REQUIRED: [403, "অনুমোদনকারী ও পাঠানকারী আলাদা ব্যক্তি হতে হবে।", "The approver and the dispatcher must be different people."],
  INVALID_TRANSITION: [409, "পেআউটের এই অবস্থা-বদল চলবে না।", "This payout state change is not allowed."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  IDEMPOTENCY_REQUIRED: [422, "পেআউট আবেদনে idempotency চাবি লাগবে।", "A payout request needs an idempotency key."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new CreatorPayoutError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
