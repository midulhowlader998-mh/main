// ধাপ ৮৪৬–৮৫০ নথি মিলন: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
// কোনো বার্তায় সময়ের প্রতিশ্রুতি নেই।
export class DocumentMergeError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "DocumentMergeError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DocumentMergeError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী কাজ চলে না।", en: "You are not allowed to do this; staff actions need a bound staff grant." },
  NOT_FOUND: { bn: "ছাঁচ বা নথিটি পাওয়া যায়নি।", en: "The template or document was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  TEMPLATE_UNSAFE: { bn: "ছাঁচে স্ক্রিপ্ট, বাইরের লিংক বা অনিরাপদ অংশ রাখা যাবে না।", en: "Templates must not contain scripts, external links or unsafe parts." },
  TEMPLATE_ARCHIVED: { bn: "এই ছাঁচ সংরক্ষিত; নতুন নথিতে অন্য ছাঁচ বেছে নিন।", en: "This template is archived; choose another template for a new document." },
  MERGE_CONFLICT: { bn: "একই অনুরোধ-চাবি ভিন্ন বিবরণ নিয়ে আগেই ব্যবহৃত হয়েছে।", en: "The same request key was already used with different details." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে; আগের নথি শেষ বা প্রত্যাহার করে আবার চেষ্টা করুন।", en: "The limit has been reached; finish or revoke an earlier document and retry." },
  MODULE_DISABLED: { bn: "নতুন ছাঁচ, নথি ও নামানো বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New templates, documents and downloads are disabled; revoking still works." },
  DOCUMENT_NOT_READY: { bn: "নথিটি এখনো তৈরি নয়; তৈরি হলে এখানেই দেখা যাবে।", en: "The document is not ready yet; it will appear here when ready." },
  STORAGE_UNBOUND: { bn: "নথি সংরক্ষণের ব্যবস্থা সংযুক্ত নয়, তাই নামানো যাচ্ছে না।", en: "Document storage is not connected, so the document cannot be downloaded." },
  DOWNLOAD_FAILED: { bn: "নথিটি যাচাই করে নামানো যায়নি; আবার চেষ্টা করুন।", en: "The document could not be verified for download; please retry." },
  DOCUMENT_EXPIRED: { bn: "এই নথির মেয়াদ শেষ; নতুন নথি তৈরি করুন।", en: "This document has expired; create a new document." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "নথি মিলনের কাজটি করা যায়নি।", en: "The document merge action could not be completed." };
