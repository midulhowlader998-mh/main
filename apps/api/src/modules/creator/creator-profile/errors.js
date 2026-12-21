// Creator-profile errors (steps 406-410): stable code + HTTP status +
// bn/en message. Messages never carry row data, other tenants' ids,
// evidence references, or private contact details.
export class CreatorProfileError extends Error {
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
  NOT_FOUND: [404, "প্রোফাইল পাওয়া যায়নি।", "Profile not found."],
  PROFILE_UNAVAILABLE: [404, "এই প্রোফাইল এখন উপলব্ধ নয়।", "This profile is not available now."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  PRIVATE_FIELD_FORBIDDEN: [422, "ইমেইল, ফোন বা পেআউট তথ্য প্রোফাইলে রাখা যায় না।", "Email, phone or payout details cannot be kept on a profile."],
  FAKE_FIELD_FORBIDDEN: [422, "অনুসারী, বিক্রি, রেটিং বা যাচাই-চিহ্ন নিজে বসানো যায় না।", "Followers, sales, ratings or verification badges cannot be set by hand."],
  CONTACT_IN_TEXT: [422, "পরিচিতিতে ইমেইল বা ফোন নম্বর লেখা যাবে না।", "Email addresses or phone numbers cannot be written in profile text."],
  CLAIM_WORD_FORBIDDEN: [422, "নামে অফিসিয়াল/যাচাইকৃত জাতীয় দাবি লেখা যাবে না।", "Official/verified claims cannot be written into a name."],
  DUPLICATE_SLUG: [409, "এই স্লাগ অন্য ক্রিয়েটর ব্যবহার করছেন।", "This slug is already used by another creator."],
  SLUG_QUARANTINED: [409, "এই স্লাগ এখন অন্য কেউ নিতে পারবেন না।", "This slug cannot be taken by someone else yet."],
  SLUG_RESERVED: [422, "এই স্লাগ সংরক্ষিত।", "This slug is reserved."],
  VERSION_CONFLICT: [409, "প্রোফাইলটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The profile changed meanwhile; reload it."],
  INVALID_TRANSITION: [409, "প্রোফাইলের এই অবস্থা-বদল চলবে না।", "This profile state change is not allowed."],
  PUBLISH_GATE_FAILED: [422, "প্রকাশের শর্ত পূরণ হয়নি।", "Publish requirements are not met."],
  CHILD_NOT_ALLOWED: [403, "শিশু অ্যাকাউন্ট থেকে ক্রিয়েটর প্রোফাইল করা যাবে না।", "A child account cannot hold a creator profile."],
  SELF_DECISION_FORBIDDEN: [403, "নিজের যাচাই আবেদনে নিজে সিদ্ধান্ত দেওয়া যাবে না।", "You cannot decide your own verification application."],
  REASON_REQUIRED: [422, "কারণ লিখতে হবে।", "A reason is required."],
  VERIFICATION_UNAVAILABLE: [503, "যাচাই ব্যবস্থা এখনো যুক্ত হয়নি।", "Verification is not connected yet."],
  VERIFICATION_REJECTED_BY_PORT: [422, "যাচাই ব্যবস্থা প্রমাণ নিশ্চিত করেনি।", "The verification provider did not confirm the evidence."],
  DUPLICATE_APPLICATION: [409, "এই স্তরের আবেদন ইতিমধ্যে অপেক্ষায় আছে।", "An application for this level is already pending."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
  LIMIT_EXCEEDED: [409, "সীমা পূর্ণ হয়ে গেছে।", "Limit reached."],
};

export function fail(code, extra = undefined) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new CreatorProfileError(code, status, bn, en, extra);
}

export function errorBody(code, extra = undefined) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  const body = { error: { code, message: { bn, en } } };
  if (extra !== undefined) body.error.detail = extra;
  return body;
}
