// ধাপ ৮৩৬–৮৪০ রপ্তানি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
// কোনো বার্তায় সময়ের প্রতিশ্রুতি নেই।
export class DataExportError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "DataExportError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DataExportError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী কাজ চলে না।", en: "You are not allowed to do this; staff actions need a bound staff grant." },
  NOT_FOUND: { bn: "রপ্তানিটি পাওয়া যায়নি।", en: "The export was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  EXPORT_CONFLICT: { bn: "একই অনুরোধ-চাবি ভিন্ন বিবরণ নিয়ে আগেই ব্যবহৃত হয়েছে।", en: "The same request key was already used with different details." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে; আগের রপ্তানি শেষ বা প্রত্যাহার করে আবার চেষ্টা করুন।", en: "The limit has been reached; finish or revoke an earlier export and retry." },
  MODULE_DISABLED: { bn: "নতুন রপ্তানি ও নামানো বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New exports and downloads are disabled; revoking still works." },
  EXPORT_NOT_READY: { bn: "রপ্তানির ফাইল এখনো তৈরি নয়; তৈরি হলে এখানেই দেখা যাবে।", en: "The export file is not ready yet; it will appear here when ready." },
  DELIVERY_UNBOUND: { bn: "নামানোর ব্যবস্থা সংযুক্ত নয়, তাই নামানোর লিংক দেওয়া যাচ্ছে না।", en: "Download delivery is not connected, so no download link can be issued." },
  DELIVERY_FAILED: { bn: "নামানোর লিংক তৈরি করা যায়নি; আবার চেষ্টা করুন।", en: "The download link could not be created; please retry." },
  EXPORT_EXPIRED: { bn: "এই রপ্তানির মেয়াদ শেষ; নতুন রপ্তানি অনুরোধ করুন।", en: "This export has expired; request a new export." },
  LINK_ALREADY_ISSUED: { bn: "এই রপ্তানির নামানোর লিংক আগেই দেওয়া হয়েছে; প্রয়োজনে নতুন রপ্তানি করুন।", en: "A download link was already issued for this export; request a new export if needed." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "রপ্তানির কাজটি করা যায়নি।", en: "The export action could not be completed." };
