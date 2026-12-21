// Coupon errors (steps 471-475): stable code + bn/en. Messages never
// carry another tenant's ids, coupon internals or payment refs.
export class CouponError extends Error{
 constructor(code,status,bn,en){super(en);this.code=code;this.status=status;this.messages={bn,en};}
}
const M={
 UNAUTHENTICATED:[401,"লগইন করা নেই।","Not signed in."],
 FORBIDDEN:[403,"এই কাজের অনুমতি নেই।","You do not have permission for this."],
 NOT_FOUND:[404,"খুঁজে পাওয়া যায়নি।","Not found."],
 METHOD_NOT_ALLOWED:[405,"এই পদ্ধতি চলবে না।","Method not allowed."],
 VALIDATION:[422,"তথ্য ঠিক নেই।","Invalid input."],
 CLIENT_AMOUNT_FORBIDDEN:[422,"ছাড়ের হিসাব সার্ভারে হয়; পাঠানো অঙ্ক চলবে না।","Discounts are calculated on the server; sent amounts are not accepted."],
 COUPON_INVALID:[422,"কুপনটি এখন চলবে না।","This coupon cannot be used now."],
 COUPON_EXPIRED:[422,"কুপনের মেয়াদ শেষ।","This coupon has expired."],
 COUPON_NOT_STARTED:[422,"কুপনটি এখনো শুরু হয়নি।","This coupon has not started yet."],
 COUPON_INACTIVE:[422,"কুপনটি বন্ধ আছে।","This coupon is inactive."],
 COUPON_WRONG_PRODUCT:[422,"কুপনটি এই পণ্যে চলবে না।","This coupon does not apply to these products."],
 COUPON_MIN_NOT_MET:[422,"ন্যূনতম অঙ্ক পূর্ণ হয়নি।","The minimum amount has not been reached."],
 COUPON_LIMIT_REACHED:[409,"কুপনের ব্যবহারের সীমা পূর্ণ।","This coupon's usage limit has been reached."],
 COUPON_PER_BUYER_LIMIT:[409,"আপনার জন্য কুপনের সীমা পূর্ণ।","Your usage limit for this coupon has been reached."],
 COUPON_TAKEN:[409,"এই কোড আগেই আছে।","This code already exists."],
 ORDER_NOT_PAID:[409,"পরিশোধ সম্পন্ন অর্ডার ছাড়া কুপন ব্যবহার লেখা যাবে না।","A coupon can only be redeemed on a paid order."],
 ORDER_MISMATCH:[409,"অর্ডারের হিসাব কুপনের হিসাবের সঙ্গে মেলেনি।","The order totals do not match the coupon calculation."],
 CATALOG_UNAVAILABLE:[503,"পণ্যের মূল্য যাচাইয়ের ব্যবস্থা যুক্ত হয়নি।","Price lookup is not connected yet."],
 ORDER_UNAVAILABLE:[503,"অর্ডার যাচাইয়ের ব্যবস্থা যুক্ত হয়নি।","Order lookup is not connected yet."],
 RATE_LIMITED:[429,"অনেকবার চেষ্টা হয়েছে; একটু পরে আবার চেষ্টা করুন।","Too many attempts; try again shortly."],
 AUDIT_UNAVAILABLE:[503,"অডিট লেখা যাচ্ছে না; বদল হয়নি।","Audit unavailable; nothing was changed."],
 LIMIT_EXCEEDED:[409,"সীমা পূর্ণ হয়ে গেছে।","Limit reached."],
 INVALID_TRANSITION:[409,"এই অবস্থায় এই কাজ করা যাবে না।","This cannot be done in the current state."],
};
export function fail(code){const[s,bn,en]=M[code]??M.VALIDATION;throw new CouponError(code,s,bn,en);}
export function errorBody(code){const[,bn,en]=M[code]??M.VALIDATION;return{error:{code,message:{bn,en}}};}
