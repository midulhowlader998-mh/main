// ধাপ ৫৯৬–৬০০ রাজস্ব ভাগ: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষায়।
// অন্যের বিবরণীর অস্তিত্ব বার্তায় ফাঁস হয় না (একই NOT_FOUND)।
export class RevenueShareError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Revenue share request could not be completed.");
    this.name = "RevenueShareError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new RevenueShareError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া হিসাব পাওয়া যায়নি।", en: "The requested revenue record was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  FOUR_EYES_REQUIRED: { bn: "একই ব্যক্তি প্রস্তাব ও অনুমোদন দুটোই করতে পারেন না; অন্য একজন লাগবে।", en: "The same person cannot propose and approve; a second person is required." },
  RULE_NOT_CONFIGURED: { bn: "ভাগের নিয়ম এখনো অনুমোদিত হয়নি, তাই হিসাব করা যায়নি।", en: "No revenue share rule is approved yet, so no split was calculated." },
  SALE_PORT_UNBOUND: { bn: "যাচাইকৃত বিক্রির সেবা এখনো যুক্ত নয়, তাই আয়ের ভুক্তি হয়নি।", en: "Verified sales are not connected yet, so no earnings entry was made." },
  SALE_NOT_VERIFIED: { bn: "বিক্রিটি যাচাইকৃত নয়, তাই আয়ের ভুক্তি হয়নি।", en: "This sale is not verified, so no earnings entry was made." },
  SALE_INCOMPLETE: { bn: "বিক্রির খরচ বা করের তথ্য অসম্পূর্ণ, তাই হিসাব করা যায়নি।", en: "Payment cost or tax details are incomplete, so no split was calculated." },
  COST_EXCEEDS_GROSS: { bn: "খরচ ও কর মোট বিক্রির চেয়ে বেশি; হিসাব থামানো হয়েছে, যাচাই দরকার।", en: "Costs and tax exceed the gross sale; the split was stopped for review." },
  REFUND_PORT_UNBOUND: { bn: "যাচাইকৃত ফেরতের সেবা এখনো যুক্ত নয়, তাই প্রত্যাহার ভুক্তি হয়নি।", en: "Verified refunds are not connected yet, so no clawback entry was made." },
  REFUND_NOT_VERIFIED: { bn: "ফেরতটি যাচাইকৃত নয়, তাই প্রত্যাহার ভুক্তি হয়নি।", en: "This refund is not verified, so no clawback entry was made." },
  REFUND_INCOMPLETE: { bn: "ফেরতের খরচ বা কর ফেরতের তথ্য অসম্পূর্ণ, তাই হিসাব করা যায়নি।", en: "Refund cost or tax reversal details are incomplete, so no clawback was calculated." },
  REFUND_EXCEEDS_SALE: { bn: "ফেরত মূল বিক্রির চেয়ে বেশি হতে পারে না।", en: "A refund cannot exceed the original sale." },
  PAYOUT_PORT_UNBOUND: { bn: "পেআউট সেবা এখনো যুক্ত নয়; টাকা পাঠানো হয়নি, অনুরোধ অপেক্ষমাণ আছে।", en: "Payouts are not connected yet; nothing was paid and the request stays pending." },
  PAYOUT_NOT_PAID: { bn: "পেআউট সম্পন্ন হয়নি; অনুরোধ অপেক্ষমাণ আছে।", en: "The payout did not complete; the request stays pending." },
  PAYOUT_BELOW_THRESHOLD: { bn: "পরিমাণ পেআউটের সর্বনিম্ন সীমার নিচে।", en: "The amount is below the minimum payout threshold." },
  PAYOUT_EXCEEDS_AVAILABLE: { bn: "পরিমাণ তোলার যোগ্য জমার চেয়ে বেশি।", en: "The amount exceeds the available balance." },
  MODULE_DISABLED: { bn: "রাজস্ব ভাগের নতুন লেখা বন্ধ আছে; ফেরত-প্রত্যাহার ও পাঠ তবু চলবে।", en: "New revenue share writes are disabled; refund clawbacks and reading still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "রাজস্ব ভাগের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Revenue share request could not be completed." };
