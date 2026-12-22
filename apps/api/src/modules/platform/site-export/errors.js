// ধাপ ৯৯৬–১০০০ সাইট রপ্তানি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class SiteExportError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "SiteExportError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new SiteExportError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী কাজ চলে না।", en: "You are not allowed to do this; staff actions need a bound staff grant." },
  NOT_FOUND: { bn: "সাইট বা রপ্তানিটি পাওয়া যায়নি।", en: "The site or export was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  EXPORT_CONFLICT: { bn: "একই অনুরোধ-চাবি ভিন্ন বিবরণ নিয়ে আগেই ব্যবহৃত হয়েছে।", en: "The same request key was already used with different details." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে; আগের রপ্তানি শেষ বা প্রত্যাহার করে আবার চেষ্টা করুন।", en: "The limit has been reached; finish or revoke an earlier export and retry." },
  MODULE_DISABLED: { bn: "নতুন রপ্তানি ও নামানো বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New exports and downloads are disabled; revoking still works." },
  SITE_DIRECTORY_UNBOUND: { bn: "সাইট যাচাইয়ের ব্যবস্থা সংযুক্ত নয়, তাই রপ্তানি শুরু করা যাচ্ছে না।", en: "Site verification is not connected, so the export cannot start." },
  SITE_KIND_EXCLUDED: { bn: "এই ধরনের সাইট এই প্ল্যাটফর্মে রপ্তানির আওতায় নেই।", en: "This kind of site is outside the export scope of this platform." },
  EXPORT_NOT_READY: { bn: "রপ্তানির প্যাকেজ এখনো তৈরি নয়; তৈরি হলে এখানেই দেখা যাবে।", en: "The export package is not ready yet; it will appear here when ready." },
  PORT_UNBOUND: { bn: "রপ্তানি তৈরির ব্যবস্থা পুরোপুরি সংযুক্ত নয়, তাই প্যাকেজ তৈরি করা যাচ্ছে না।", en: "Export preparation is not fully connected, so the package cannot be built." },
  EXPORT_EXPIRED: { bn: "এই রপ্তানির মেয়াদ শেষ; নতুন রপ্তানি অনুরোধ করুন।", en: "This export has expired; request a new export." },
  TOKEN_INVALID: { bn: "নামানোর টোকেনটি ঠিক নয়, ব্যবহৃত বা প্রত্যাহার করা।", en: "The download token is invalid, already used, or revoked." },
  TOKEN_ALREADY_ISSUED: { bn: "এই রপ্তানির নামানোর টোকেন আগেই দেওয়া হয়েছে; প্রয়োজনে নতুন রপ্তানি করুন।", en: "A download token was already issued for this export; request a new export if needed." },
  CHECKSUM_MISMATCH: { bn: "চেকসাম মেলেনি; প্যাকেজটি ব্যবহার করবেন না, নতুন রপ্তানি করুন।", en: "The checksum does not match; do not use the package, request a new export." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "রপ্তানির কাজটি করা যায়নি।", en: "The export action could not be completed." };
