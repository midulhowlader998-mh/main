export class SearchQualityError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "SearchQualityError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new SearchQualityError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; ক্রম শুধু আসল সংকেত থেকে হয়, অর্থ বা ভুয়া সংখ্যা দিয়ে নয়।", en: "This field must not be submitted; ranking uses real signals only, never payment or invented counts." },
  SPONSOR_DISCLOSURE_REQUIRED: { bn: "অর্থায়িত ফলাফলে বিজ্ঞাপনদাতা ও স্পষ্ট চিহ্ন থাকতেই হবে; চিহ্ন ছাড়া তা দেখানো হবে না।", en: "Sponsored results must name the advertiser and carry a clear label; undisclosed placement is never shown." },
  QUERY_TOO_LONG: { bn: "অনুসন্ধানের লেখা খুব লম্বা; ছোট করে আবার চেষ্টা করুন।", en: "The search text is too long; please shorten it and try again." },
  QUERY_TOO_MANY_TERMS: { bn: "একবারে খুব বেশি শব্দ দেওয়া হয়েছে; কম শব্দে খুঁজুন।", en: "Too many search terms at once; please use fewer words." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "অনুসন্ধান মানের এই বিষয় পাওয়া যায়নি।", en: "This search-quality item was not found." },
  NOT_CONNECTED: { bn: "সূচকের উৎস যুক্ত নেই, তাই পুনঃসূচক করা যায়নি; ভুয়া সাফল্য দেখানো হচ্ছে না।", en: "The index source is not connected, so reindexing cannot run; no fake success is shown." },
  MODULE_DISABLED: { bn: "অনুসন্ধান মানের লেখা বন্ধ আছে; অপসারণ তবু চলবে।", en: "Search-quality writes are disabled; removal still works." },
});
export const errorMessages = (code) => ERROR_TEXT[code] ?? { bn: "অনুসন্ধান করা যায়নি।", en: "Search could not be completed." };
