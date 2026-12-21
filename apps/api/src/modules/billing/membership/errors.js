// Membership errors (steps 531-535): stable code + bn/en, no internals.
const MESSAGES = {
  VALIDATION: ["তথ্য ঠিকভাবে দেওয়া হয়নি", "The information provided is not valid", 422],
  FORBIDDEN_FIELD: ["এই ক্ষেত্র পাঠানো যাবে না; তা server ঠিক করে", "This field must not be sent; the server decides it", 422],
  UNAUTHENTICATED: ["সাইন ইন প্রয়োজন", "Sign in required", 401],
  FORBIDDEN: ["এই কাজের অনুমতি আপনার নেই", "You do not have permission for this", 403],
  NOT_FOUND: ["খুঁজে পাওয়া যায়নি", "Not found", 404],
  PLAN_NOT_FOUND: ["পরিকল্পনা পাওয়া যায়নি", "Plan not found", 404],
  PLAN_NOT_PUBLISHED: ["এই পরিকল্পনায় এখন যোগ দেওয়া যাবে না", "This plan is not open for joining", 409],
  PLAN_NAME_TAKEN: ["একই নামে পরিকল্পনা ইতিমধ্যে আছে", "A plan with this name already exists", 409],
  PLAN_VERSION_CONFLICT: ["পরিকল্পনাটি অন্য কেউ বদলেছে — আবার পড়ে চেষ্টা করুন", "The plan was changed by someone else — reload and retry", 409],
  PRICE_NOT_FOUND: ["এই মুদ্রা ও চক্রে পরিকল্পনার দাম নেই", "No price for this currency and interval", 422],
  MEMBERSHIP_EXISTS: ["আপনার একটি চলমান বা অপেক্ষমাণ সদস্যপদ ইতিমধ্যে আছে", "You already have a current or pending membership", 409],
  INVALID_STATE: ["বর্তমান অবস্থায় এই কাজ করা যাবে না", "This cannot be done in the current state", 409],
  IDEMPOTENCY_KEY_REQUIRED: ["idempotency চাবি আবশ্যিক", "An idempotency key is required", 422],
  IDEMPOTENCY_CONFLICT: ["একই চাবিতে ভিন্ন অনুরোধ পাঠানো হয়েছে", "The idempotency key was reused with a different request", 409],
  PAYMENT_PORT_UNBOUND: ["পেমেন্ট যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি — সদস্যপদ সক্রিয় হয়নি, অপেক্ষমাণ আছে", "Payment verification is not connected yet — the membership is not active and remains pending", 503],
  PAYMENT_NOT_VERIFIED: ["পেমেন্ট যাচাই করা যায়নি — অধিকার দেওয়া হয়নি", "The payment could not be verified — no entitlement was granted", 402],
  AMOUNT_MISMATCH: ["পরিশোধের পরিমাণ বা মুদ্রা server-এর হিসাবের সঙ্গে মেলেনি", "The payment amount or currency does not match the server amount", 422],
  PAYMENT_REFERENCE_REUSED: ["এই পেমেন্ট-তথ্য আগেই ব্যবহৃত হয়েছে", "This payment reference was already used", 409],
  REFUND_PORT_UNBOUND: ["ফেরত যাচাইয়ের ব্যবস্থা এখনো যুক্ত হয়নি — ফেরত সম্পন্ন হয়নি, অপেক্ষমাণ আছে", "Refund verification is not connected yet — the refund is not completed and remains pending", 503],
  REFUND_NOT_VERIFIED: ["ফেরত যাচাই করা যায়নি — অবস্থা বদলায়নি", "The refund could not be verified — nothing changed", 402],
  REFUND_EXCEEDS_PAID: ["ফেরত পরিশোধিত অর্থের বেশি হতে পারে না", "A refund cannot exceed the amount paid", 422],
  SEAT_LIMIT_EXCEEDED: ["আসনের সীমা পূর্ণ — নতুন আসন দেওয়া যাবে না", "The seat limit is full — no new seat can be assigned", 409],
  SEAT_NOT_FOUND: ["এই আসনটি পাওয়া যায়নি", "Seat assignment not found", 404],
  DOWNGRADE_SEATS_BLOCK: ["বর্তমান আসনসংখ্যা নতুন পরিকল্পনার সীমার বেশি — আগে আসন কমান", "Assigned seats exceed the new plan limit — reduce seats first", 409],
  RATE_LIMITED: ["অতিরিক্ত চেষ্টা — কিছুক্ষণ পরে আবার করুন", "Too many attempts — retry later", 429],
};
export class MembershipError extends Error {
  constructor(code, detail = null) {
    const [bn, en, statusCode] = MESSAGES[code] ?? MESSAGES.VALIDATION;
    super(detail ? `${en}: ${detail}` : en);
    this.name = "MembershipError";
    this.code = code;
    this.messageBn = bn;
    this.messageEn = en;
    this.statusCode = statusCode;
    if (detail) this.detail = detail;
  }
}
export const fail = (code, detail) => { throw new MembershipError(code, detail); };
