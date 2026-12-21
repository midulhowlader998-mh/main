// Multi-vendor errors (steps 526-530): stable code + bn/en. Messages
// never carry another vendor's or tenant's ids, balances or payout refs.
export class MultiVendorError extends Error{
 constructor(code,status,bn,en){super(en);this.code=code;this.status=status;this.messages={bn,en};}
}
const M={
 UNAUTHENTICATED:[401,"লগইন করা নেই।","Not signed in."],
 FORBIDDEN:[403,"এই কাজের অনুমতি নেই।","You do not have permission for this."],
 NOT_FOUND:[404,"খুঁজে পাওয়া যায়নি।","Not found."],
 METHOD_NOT_ALLOWED:[405,"এই পদ্ধতি চলবে না।","Method not allowed."],
 VALIDATION:[422,"তথ্য ঠিক নেই।","Invalid input."],
 EXTRA_FIELD:[422,"অতিরিক্ত তথ্য গ্রহণ করা হয় না।","Extra fields are not accepted."],
 SLUG_TAKEN:[409,"এই দোকান-নাম আগেই নেওয়া হয়েছে।","This store name is already taken."],
 SLUG_RESERVED:[422,"এই দোকান-নাম ব্যবহার করা যাবে না।","This store name cannot be used."],
 APPLICATION_EXISTS:[409,"আপনার আবেদন বা দোকান আগেই আছে।","You already have an application or a store."],
 INVALID_TRANSITION:[409,"এই অবস্থায় এই কাজ করা যাবে না।","This cannot be done in the current state."],
 VENDOR_NOT_APPROVED:[403,"অনুমোদিত বিক্রেতা ছাড়া এই কাজ করা যাবে না।","Only an approved vendor can do this."],
 VENDOR_SUSPENDED:[403,"দোকান স্থগিত আছে; এই কাজ এখন করা যাবে না।","This store is suspended; this cannot be done now."],
 LISTING_UNAVAILABLE:[422,"পণ্যটি এখন কেনা যাবে না।","This product cannot be bought now."],
 SELF_PURCHASE:[422,"নিজের দোকান থেকে কেনা যাবে না।","You cannot buy from your own store."],
 CURRENCY_MISMATCH:[422,"এক অর্ডারে একই মুদ্রা লাগবে।","One order needs one currency."],
 ORDER_UNAVAILABLE:[503,"অর্ডার যাচাইয়ের ব্যবস্থা যুক্ত হয়নি; বিক্রি লেখা হয়নি।","Order verification is not connected; no sale was recorded."],
 ORDER_NOT_VERIFIED:[409,"যাচাইকৃত পরিশোধিত অর্ডার ছাড়া বিক্রি বা কমিশন লেখা যাবে না।","A sale or commission can only be recorded for a verified paid order."],
 ORDER_MISMATCH:[409,"অর্ডারের হিসাব মেলেনি; কিছু লেখা হয়নি।","The order totals do not match; nothing was recorded."],
 REFUND_UNAVAILABLE:[503,"ফেরত যাচাইয়ের ব্যবস্থা যুক্ত হয়নি; হিসাব বদলায়নি।","Refund verification is not connected; balances were not changed."],
 REFUND_NOT_VERIFIED:[409,"যাচাইকৃত ফেরত ছাড়া হিসাব বদলানো যাবে না।","Balances can only change for a verified refund."],
 PAYOUT_UNAVAILABLE:[503,"পেআউটের ব্যবস্থা যুক্ত হয়নি; কোনো পেআউট শুরু হয়নি।","Payout is not connected; no payout was started."],
 PAYOUT_FAILED:[502,"পেআউট সম্পন্ন হয়নি; টাকা কাটা হয়নি।","The payout did not complete; no money was taken."],
 INSUFFICIENT_BALANCE:[409,"পেআউটের জন্য পর্যাপ্ত যাচাইকৃত ব্যালেন্স নেই।","There is not enough verified balance for a payout."],
 CONFLICT:[409,"একই পরিচয়ে ভিন্ন তথ্য এসেছে।","Different data arrived under the same identity."],
 AUDIT_UNAVAILABLE:[503,"অডিট লেখা যাচ্ছে না; বদল হয়নি।","Audit unavailable; nothing was changed."],
 LIMIT_EXCEEDED:[409,"সীমা পূর্ণ হয়ে গেছে।","Limit reached."],
};
export function fail(code){const[s,bn,en]=M[code]??M.VALIDATION;throw new MultiVendorError(code,s,bn,en);}
export function errorBody(code){const[,bn,en]=M[code]??M.VALIDATION;return{error:{code,message:{bn,en}}};}
