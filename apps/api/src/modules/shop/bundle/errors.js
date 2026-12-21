// Bundle (steps 476-480) errors: stable code + bn/en message.
const MESSAGES = {
  VALIDATION: ["তথ্য ঠিকভাবে দেওয়া হয়নি", "The information provided is not valid"],
  PHYSICAL_GOODS_FORBIDDEN: ["বান্ডলে শারীরিক পণ্য চলবে না", "Physical goods cannot be in a bundle"],
  PRICE_CLAIM_FORBIDDEN: ["অংশের মূল্য, ভাগ বা সাশ্রয় পাঠানো যাবে না; তা server হিসাব করে", "Component prices, allocations and savings are computed by the server and must not be sent"],
  ACTOR_REQUIRED: ["প্রথমে লগইন করতে হবে", "Please log in first"],
  FORBIDDEN: ["এই কাজের অনুমতি আপনার নেই", "You do not have permission for this"],
  NOT_FOUND: ["খুঁজে পাওয়া যায়নি", "Not found"],
  SLUG_TAKEN: ["এই বান্ডল-ঠিকানা আগেই ব্যবহৃত হচ্ছে", "This bundle address is already in use"],
  INVALID_STATE: ["বর্তমান অবস্থায় এই কাজ করা যাবে না", "This cannot be done in the current state"],
  REASON_REQUIRED: ["কারণ লিখতে হবে", "A reason is required"],
  IDEMPOTENCY_CONFLICT: ["একই অনুরোধ ভিন্ন তথ্যে আবার পাঠানো হয়েছে", "The same request key was reused with different data"],
  LIMIT_EXCEEDED: ["সীমা ছাড়িয়ে গেছে", "Limit exceeded"],
  CATALOG_PORT_UNBOUND: ["পণ্যের তালিকার ব্যবস্থা এখনো যুক্ত হয়নি; আসল মূল্য ছাড়া বান্ডল হয় না", "The product catalog is not connected yet; a bundle cannot be priced without real component prices"],
  COMPONENT_NOT_FOUND: ["বান্ডলের একটি অংশ খুঁজে পাওয়া যায়নি", "A bundle component was not found"],
  COMPONENT_NOT_PUBLISHED: ["অপ্রকাশিত পণ্য বান্ডলে যাবে না", "An unpublished product cannot be in a bundle"],
  COMPONENT_UNAVAILABLE: ["বান্ডলের একটি অংশ এখন পাওয়া যাচ্ছে না", "A bundle component is currently unavailable"],
  DUPLICATE_COMPONENT: ["একই পণ্য বান্ডলে দুইবার যাবে না", "The same product cannot appear twice in a bundle"],
  CURRENCY_MISMATCH: ["সব অংশের মুদ্রা এক হতে হবে", "All components must share one currency"],
  CO_SELLER_CONSENT_REQUIRED: ["অন্য বিক্রেতার পণ্যে তাঁর সম্মতি লাগবে", "Another seller's product needs that seller's consent"],
  BUNDLE_PRICE_EXCEEDS_COMPONENTS: ["বান্ডলের মূল্য অংশগুলোর আলাদা মূল্যের যোগফলের বেশি হতে পারে না", "The bundle price cannot exceed the sum of the separate component prices"],
  SELF_PURCHASE_FORBIDDEN: ["নিজের বান্ডল নিজে কেনা যাবে না", "You cannot buy your own bundle"],
  ALREADY_OWNED_ALL: ["বান্ডলের সব অংশই আপনার কাছে আছে", "You already own every component of this bundle"],
  AMOUNT_MISMATCH: ["পরিশোধের পরিমাণ বা মুদ্রা মেলেনি", "The payment amount or currency does not match"],
  PAYMENT_PORT_UNBOUND: ["পরিশোধের ব্যবস্থা এখনো যুক্ত হয়নি; ক্রয় অপেক্ষমাণ আছে", "Payment is not connected yet; the purchase remains pending"],
  ENTITLEMENT_PORT_UNBOUND: ["প্রবেশাধিকার দেওয়ার ব্যবস্থা এখনো যুক্ত হয়নি; ক্রয় অপেক্ষমাণ আছে", "Entitlement delivery is not connected yet; the purchase remains pending"],
  PAYMENT_NOT_VERIFIED: ["পরিশোধ যাচাই করা যায়নি", "The payment could not be verified"],
  REFUND_PORT_UNBOUND: ["ফেরতের ব্যবস্থা এখনো যুক্ত হয়নি; ফেরত অপেক্ষমাণ আছে", "Refunds are not connected yet; the refund remains pending"],
  REFUND_FAILED: ["ফেরত সম্পন্ন হয়নি", "The refund did not complete"],
  NOT_CHARGED: ["এই অংশের জন্য বান্ডলে মূল্য নেওয়া হয়নি, তাই ফেরত হয় না", "This component was not charged in the bundle, so it cannot be refunded here"],
};
export class BundleError extends Error {
  constructor(code, detail = null) {
    const [bn, en] = MESSAGES[code] ?? MESSAGES.VALIDATION;
    super(detail ? `${en}: ${detail}` : en);
    this.name = "BundleError";
    this.code = code;
    this.messageBn = bn;
    this.messageEn = en;
    if (detail) this.detail = detail;
  }
}
export const fail = (code, detail) => { throw new BundleError(code, detail); };
