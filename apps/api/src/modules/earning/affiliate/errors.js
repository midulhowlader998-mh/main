export class AffiliateError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "AffiliateError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => { throw new AffiliateError(code, message, status, details); };
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; কমিশন, হার ও অবস্থা যাচাইকৃত বিক্রি থেকে ব্যবস্থা নিজে হিসাব করে।", en: "This field must not be submitted; commission, rate and status are derived by the system from a verified sale." },
  NOT_FOUND: { bn: "লিংক বা রূপান্তর পাওয়া যায়নি।", en: "Link or conversion not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the current state." },
  DISCLOSURE_REQUIRED: { bn: "সুপারিশের প্রকাশ-লেখা বাংলা ও ইংরেজি দুই ভাষাতেই দিতে হবে।", en: "The referral disclosure is required in both Bangla and English." },
  CATALOG_UNAVAILABLE: { bn: "পণ্য যাচাইয়ের ব্যবস্থা যুক্ত নেই, তাই লিংক তৈরি হয়নি।", en: "Product verification is not connected, so no link was created." },
  PRODUCT_NOT_ELIGIBLE: { bn: "এই পণ্যের জন্য অ্যাফিলিয়েট লিংক করা যাবে না।", en: "This product is not eligible for an affiliate link." },
  SALE_UNVERIFIED: { bn: "বিক্রি যাচাই করা যায়নি, তাই কমিশন তৈরি হয়নি।", en: "The sale could not be verified, so no commission was created." },
  REFUND_UNVERIFIED: { bn: "ফেরত যাচাই করা যায়নি, তাই হিসাব বদলানো হয়নি।", en: "The refund could not be verified, so nothing was changed." },
  SELF_REFERRAL: { bn: "নিজের কেনাকাটায় নিজের কমিশন হয় না।", en: "You cannot earn commission on your own purchase." },
  LINK_INACTIVE: { bn: "এই লিংক বন্ধ আছে।", en: "This link is not active." },
  CLICK_INVALID: { bn: "এই ক্লিকের সংযোগ বৈধ নয় বা মেয়াদ পেরিয়ে গেছে।", en: "This click attribution is not valid or has expired." },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts; please try again later." },
  MODULE_DISABLED: { bn: "নতুন অ্যাফিলিয়েট লিংক, ক্লিক ও রূপান্তর বন্ধ আছে; দেখা, লিংক বন্ধ করা ও ফেরতের হিসাব চলবে।", en: "New affiliate links, clicks and conversions are disabled; viewing, disabling links and refund accounting still work." },
  CONFIRM_REQUIRED: { bn: "এই কাজের জন্য স্পষ্ট নিশ্চিতকরণ দরকার।", en: "Explicit confirmation is required for this action." },
});
