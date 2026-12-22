export class OnlineEventError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "OnlineEventError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new OnlineEventError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  DIGITAL_ONLY: { bn: "এখানে শুধু অনলাইন ইভেন্ট হয়; শারীরিক স্থানের ইভেন্ট নয়।", en: "Only online events are supported here, not physical-venue events." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "ইভেন্ট বা নিবন্ধন পাওয়া যায়নি।", en: "The event or registration was not found." },
  EVENT_FULL: { bn: "সব আসন ভরে গেছে; অপেক্ষা-তালিকায় যোগ দিতে পারেন।", en: "All seats are taken; you may join the waitlist." },
  EVENT_CLOSED: { bn: "এই ইভেন্টে এখন নিবন্ধন নেওয়া হচ্ছে না।", en: "This event is not accepting registrations." },
  EVENT_PAST: { bn: "এই ইভেন্টে আর নিবন্ধন করা যাবে না।", en: "Registration for this event is no longer possible." },
  HOLD_EXPIRED: { bn: "ধরে রাখার মেয়াদ শেষ হয়ে গেছে; আবার চেষ্টা করুন।", en: "The hold has expired; please try again." },
  ALREADY_REGISTERED: { bn: "এই ইভেন্টে আপনার ইতিমধ্যে একটি নিবন্ধন আছে।", en: "You already have a registration for this event." },
  HOLD_LIMIT: { bn: "একসঙ্গে অনেক ইভেন্টে আসন ধরে রাখা যাবে না।", en: "You cannot hold seats in that many events at once." },
  PAYMENT_PORT_UNBOUND: { bn: "পেমেন্ট ব্যবস্থা এখনো যুক্ত নয়, তাই অর্থসহ নিবন্ধন নিশ্চিত করা যায়নি; আসন ধরে রাখা আছে।", en: "Payments are not connected yet, so this paid registration cannot be confirmed; the seat stays held." },
  PAYMENT_NOT_VERIFIED: { bn: "পেমেন্ট যাচাই হয়নি, তাই নিবন্ধন নিশ্চিত হয়নি।", en: "Payment was not verified, so the registration is not confirmed." },
  REFUND_PORT_UNBOUND: { bn: "ফেরতের ব্যবস্থা এখনো যুক্ত নয়; ফেরত পাওনা হিসেবে লেখা আছে, পাঠানো হয়নি।", en: "Refunds are not connected yet; the amount is recorded as owed, not sent." },
  CHILD_SAFETY: { bn: "শিশু-কিশোরের নিবন্ধনে অভিভাবকের সম্মতি ও নিরাপত্তা-নিয়ম লাগবে।", en: "Registrations for minors need guardian consent and the safeguarding rules in place." },
  CAPACITY_BELOW_BOOKED: { bn: "নিশ্চিত নিবন্ধনের চেয়ে কম আসন করা যাবে না।", en: "Capacity cannot go below confirmed registrations." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  JOIN_REVOKED: { bn: "যোগদানের অনুমতি প্রত্যাহার করা হয়েছে।", en: "Join access has been revoked." },
  JOIN_TOKEN_INVALID: { bn: "যোগদানের তথ্য মেলেনি।", en: "The join details did not match." },
  ACCOUNT_SUSPENDED: { bn: "এই অ্যাকাউন্ট স্থগিত আছে।", en: "This account is suspended." },
  MODULE_DISABLED: { bn: "অনলাইন ইভেন্টের নতুন লেখা বন্ধ আছে; বাতিল তবু চলবে।", en: "New online-event writes are disabled; cancellation still works." },
});
export const errorMessages = (code) => ERROR_TEXT[code] ?? { bn: "অনলাইন ইভেন্টের কাজটি করা যায়নি।", en: "The online-event action could not be completed." };
