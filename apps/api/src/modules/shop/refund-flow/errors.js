// Refund flow (steps 401-405) errors: stable code + bn/en message.
const MESSAGES = {
  VALIDATION: ["তথ্য ঠিকভাবে দেওয়া হয়নি", "The information provided is not valid"],
  ACTOR_REQUIRED: ["প্রথমে লগইন করতে হবে", "Please log in first"],
  FORBIDDEN: ["এই কাজের অনুমতি আপনার নেই", "You do not have permission for this"],
  NOT_FOUND: ["খুঁজে পাওয়া যায়নি", "Not found"],
  INVALID_STATE: ["বর্তমান অবস্থায় এই কাজ করা যাবে না", "This cannot be done in the current state"],
  REASON_REQUIRED: ["কারণ-কোড দিতে হবে", "A reason code is required"],
  ORDER_NOT_REFUNDABLE: ["এই অর্ডার ফেরতের যোগ্য নয়", "This order is not eligible for a refund"],
  POLICY_EXPIRED: ["ফেরত-নীতিমালার মেয়াদ শেষ হয়ে গেছে", "The refund policy window has ended"],
  AMOUNT_EXCEEDS_PAID: ["ফেরতের অঙ্ক মূল পরিশোধের বেশি হতে পারে না", "The refund cannot exceed the amount paid"],
  DUPLICATE_REFUND: ["এই অর্ডারে ইতিমধ্যে একটি ফেরত-আবেদন চলছে", "A refund request is already open for this order"],
  IDEMPOTENCY_CONFLICT: ["একই অনুরোধ ভিন্ন তথ্যে আবার পাঠানো হয়েছে", "The same request key was reused with different data"],
  SELF_DECISION_FORBIDDEN: ["নিজের আবেদনে নিজে সিদ্ধান্ত দেওয়া যাবে না", "You cannot decide your own refund request"],
  SECOND_APPROVER_REQUIRED: ["দ্বিতীয় অনুমোদকের অনুমোদন বাকি আছে", "A second approver is still required"],
  SAME_APPROVER: ["একই ব্যক্তি দুইবার অনুমোদন দিতে পারবেন না", "The same person cannot approve twice"],
  EXECUTOR_MUST_DIFFER: ["অনুমোদক নিজে ফেরত কার্যকর করতে পারবেন না", "The approver cannot execute the refund"],
  PROVIDER_PORT_UNBOUND: ["পরিশোধ-প্রদানকারী যুক্ত হয়নি; ফেরত আটকে আছে, সম্পন্ন নয়", "The payment provider is not connected; the refund is blocked, not completed"],
  LEDGER_PORT_UNBOUND: ["খতিয়ান যুক্ত হয়নি; ফেরত আটকে আছে, সম্পন্ন নয়", "The ledger is not connected; the refund is blocked, not completed"],
  ENTITLEMENT_PORT_UNBOUND: ["প্রবেশাধিকার প্রত্যাহারের ব্যবস্থা যুক্ত হয়নি", "Entitlement revocation is not connected"],
  PROVIDER_RESULT_MISMATCH: ["প্রদানকারীর জবাবের অঙ্ক বা মুদ্রা মেলেনি", "The provider result amount or currency does not match"],
  REVOCATION_RULE: ["প্রবেশাধিকার প্রত্যাহারের তালিকা নিয়ম অনুযায়ী হয়নি", "The entitlement revocation list does not follow the rules"],
};
export class RefundFlowError extends Error {
  constructor(code, detail = null) {
    const [bn, en] = MESSAGES[code] ?? MESSAGES.VALIDATION;
    super(detail ? `${en}: ${detail}` : en);
    this.name = "RefundFlowError"; this.code = code;
    this.messageBn = bn; this.messageEn = en;
    if (detail) this.detail = detail;
  }
}
export const fail = (code, detail) => { throw new RefundFlowError(code, detail); };
