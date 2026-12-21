export class OnlineBookingError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "OnlineBookingError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new OnlineBookingError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  DIGITAL_ONLY: { bn: "এখানে শুধু অনলাইন সেবা বুক করা যায়; শারীরিক সেবা নয়।", en: "Only online services can be booked here, not physical ones." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "বুকিং বা খণ্ড পাওয়া যায়নি।", en: "The booking or slot was not found." },
  SLOT_FULL: { bn: "এই খণ্ডের সব আসন ভরে গেছে।", en: "All seats in this slot are taken." },
  SLOT_CLOSED: { bn: "এই খণ্ডে এখন বুকিং নেওয়া হচ্ছে না।", en: "This slot is not accepting bookings." },
  SLOT_PAST: { bn: "এই খণ্ড আর বুক করা যাবে না।", en: "This slot can no longer be booked." },
  HOLD_EXPIRED: { bn: "ধরে রাখার মেয়াদ শেষ হয়ে গেছে; আবার বেছে নিন।", en: "The hold has expired; please choose again." },
  ALREADY_BOOKED: { bn: "এই খণ্ডে আপনার ইতিমধ্যে একটি বুকিং আছে।", en: "You already have a booking in this slot." },
  HOLD_LIMIT: { bn: "একসঙ্গে অনেক খণ্ড ধরে রাখা যাবে না।", en: "You cannot hold that many slots at once." },
  PAYMENT_PORT_UNBOUND: { bn: "পেমেন্ট ব্যবস্থা এখনো যুক্ত নয়, তাই অর্থসহ বুকিং নিশ্চিত করা যায়নি; আসন ধরে রাখা আছে।", en: "Payments are not connected yet, so this paid booking cannot be confirmed; the seat stays held." },
  PAYMENT_NOT_VERIFIED: { bn: "পেমেন্ট যাচাই হয়নি, তাই বুকিং নিশ্চিত হয়নি।", en: "Payment was not verified, so the booking is not confirmed." },
  REFUND_PORT_UNBOUND: { bn: "ফেরতের ব্যবস্থা এখনো যুক্ত নয়; ফেরত পাওনা হিসেবে লেখা আছে, পাঠানো হয়নি।", en: "Refunds are not connected yet; the amount is recorded as owed, not sent." },
  CHILD_SAFETY: { bn: "শিশু-কিশোরের বুকিংয়ে অভিভাবকের সম্মতি ও নিরাপত্তা-নিয়ম লাগবে।", en: "Bookings for minors need guardian consent and the safeguarding rules in place." },
  CAPACITY_BELOW_BOOKED: { bn: "নিশ্চিত বুকিংয়ের চেয়ে কম আসন করা যাবে না।", en: "Capacity cannot go below confirmed bookings." },
  INVALID_STATE: { bn: "বুকিংয়ের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the booking's current state." },
  MODULE_DISABLED: { bn: "অনলাইন বুকিংয়ের নতুন লেখা বন্ধ আছে; বাতিল তবু চলবে।", en: "New online-booking writes are disabled; cancellation still works." },
});
export const errorMessages = (code) => ERROR_TEXT[code] ?? { bn: "অনলাইন বুকিং করা যায়নি।", en: "Online booking could not be completed." };
