// Digital shop (steps 381-385) errors: stable code + bn/en message.
const MESSAGES = {
  VALIDATION: ["তথ্য ঠিকভাবে দেওয়া হয়নি", "The information provided is not valid"],
  PHYSICAL_GOODS_FORBIDDEN: ["এটি কেবল ডিজিটাল পণ্যের দোকান; শারীরিক পণ্যের তথ্য চলবে না", "This is a digital-only shop; physical-goods fields are not allowed"],
  ACTOR_REQUIRED: ["প্রথমে লগইন করতে হবে", "Please log in first"],
  FORBIDDEN: ["এই কাজের অনুমতি আপনার নেই", "You do not have permission for this"],
  NOT_FOUND: ["খুঁজে পাওয়া যায়নি", "Not found"],
  SLUG_TAKEN: ["এই দোকান-ঠিকানা আগেই ব্যবহৃত হচ্ছে", "This shop address is already in use"],
  INVALID_STATE: ["বর্তমান অবস্থায় এই কাজ করা যাবে না", "This cannot be done in the current state"],
  SELLER_NOT_VERIFIED: ["বিক্রেতা যাচাই শেষ না হলে দোকান খোলা বা পণ্য প্রকাশ করা যাবে না", "The shop cannot open or publish until seller verification is complete"],
  STORE_NOT_OPEN: ["দোকান এখন খোলা নেই", "The shop is not open right now"],
  SELF_REVIEW_FORBIDDEN: ["নিজের দোকান বা পণ্য নিজে পর্যালোচনা করা যাবে না", "You cannot review your own shop or listing"],
  SELF_PURCHASE_FORBIDDEN: ["নিজের পণ্য নিজে কেনা যাবে না", "You cannot buy your own listing"],
  REASON_REQUIRED: ["কারণ লিখতে হবে", "A reason is required"],
  IDEMPOTENCY_CONFLICT: ["একই অনুরোধ ভিন্ন তথ্যে আবার পাঠানো হয়েছে", "The same request key was reused with different data"],
  AMOUNT_MISMATCH: ["পরিশোধের পরিমাণ বা মুদ্রা মেলেনি", "The payment amount or currency does not match"],
  PAYMENT_PORT_UNBOUND: ["পরিশোধের ব্যবস্থা এখনো যুক্ত হয়নি; অর্ডার পরিশোধ-অপেক্ষমাণ আছে", "Payment is not connected yet; the order remains pending payment"],
  ENTITLEMENT_PORT_UNBOUND: ["পণ্যের অধিকার দেওয়ার ব্যবস্থা এখনো যুক্ত হয়নি; অর্ডার পরিশোধ-অপেক্ষমাণ আছে", "Entitlement delivery is not connected yet; the order remains pending payment"],
  PAYMENT_NOT_VERIFIED: ["পরিশোধ যাচাই করা যায়নি", "The payment could not be verified"],
  LIMIT_EXCEEDED: ["সীমা ছাড়িয়ে গেছে", "Limit exceeded"],
};
export class DigitalShopError extends Error {
  constructor(code, detail = null) {
    const [bn, en] = MESSAGES[code] ?? MESSAGES.VALIDATION;
    super(detail ? `${en}: ${detail}` : en);
    this.name = "DigitalShopError";
    this.code = code;
    this.messageBn = bn;
    this.messageEn = en;
    if (detail) this.detail = detail;
  }
}
export const fail = (code, detail) => { throw new DigitalShopError(code, detail); };
