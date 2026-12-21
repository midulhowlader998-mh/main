export class PortfolioItemError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = "PortfolioItemError";
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new PortfolioItemError(code, message, status, details);
};

/** bn/en user-facing text for every error code this module can raise. */
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  CONTACT_LEAK: {
    bn: "পোর্টফোলিওতে বাইরের যোগাযোগের তথ্য বা লিংক দেওয়া যাবে না।",
    en: "Outside contact details or links are not allowed in a portfolio.",
  },
  NOT_FOUND: { bn: "নমুনা পাওয়া যায়নি।", en: "Portfolio item not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  RIGHTS_DECLARATION_REQUIRED: {
    bn: "কাজের অধিকার সম্পর্কে ঘোষণা ও সম্মতি দিতে হবে।",
    en: "A rights declaration with consent is required.",
  },
  CLIENT_CONSENT_REQUIRED: {
    bn: "ক্লায়েন্টের সম্মতি ছাড়া নাম বা গোপন তথ্য প্রকাশ করা যাবে না।",
    en: "Client name or confidential material needs client consent.",
  },
  DUPLICATE_ITEM: {
    bn: "একই নমুনা ইতিমধ্যে যোগ করা আছে।",
    en: "This sample has already been added.",
  },
  RIGHTS_REVIEW_REQUIRED: {
    bn: "অধিকার পর্যালোচনা শেষ না হলে এই নমুনা প্রকাশ করা যাবে না।",
    en: "This sample cannot be published until rights review is cleared.",
  },
  ITEM_LIMIT: { bn: "নমুনার সংখ্যার সীমা পূর্ণ হয়েছে।", en: "The portfolio item limit is reached." },
  MEDIA_LIMIT: { bn: "মাধ্যমের সংখ্যার সীমা পূর্ণ হয়েছে।", en: "The media limit for this item is reached." },
  FILE_REJECTED: {
    bn: "ফাইলটি গ্রহণ করা যায়নি; ধরন, আকার বা যাচাই ঠিক নেই।",
    en: "The file was not accepted; type, size or scanning failed.",
  },
  FILE_PORT_UNAVAILABLE: {
    bn: "ফাইল সেবা যুক্ত নেই, তাই মাধ্যম যোগ হয়নি।",
    en: "File service is not connected, so media was not added.",
  },
  VERIFIED_WORK_UNAVAILABLE: {
    bn: "সম্পন্ন কাজ যাচাইয়ের সেবা যুক্ত নেই, তাই যাচাই-চিহ্ন দেওয়া হয়নি।",
    en: "Completed-work verification is not connected, so no verified badge was given.",
  },
  VERIFIED_WORK_MISMATCH: {
    bn: "সম্পন্ন কাজটি আপনার বলে যাচাই হয়নি।",
    en: "The completed work could not be verified as yours.",
  },
  INVALID_STATE: {
    bn: "নমুনার বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This action is not allowed in the item's current state.",
  },
  VERSION_CONFLICT: {
    bn: "নমুনা বদলে গেছে; আবার দেখে সিদ্ধান্ত নিন।",
    en: "The item changed; review it again before deciding.",
  },
  REPORT_OPEN: {
    bn: "খোলা অভিযোগ থাকায় সম্পাদনা বন্ধ আছে।",
    en: "Editing is paused while a report is open.",
  },
  DUPLICATE_REPORT: {
    bn: "এই নমুনায় আপনার একটি খোলা অভিযোগ ইতিমধ্যে আছে।",
    en: "You already have an open report on this item.",
  },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts; please try again later." },
  MODULE_DISABLED: { bn: "পোর্টফোলিও সেবা বন্ধ আছে।", en: "Portfolio is currently disabled." },
});
