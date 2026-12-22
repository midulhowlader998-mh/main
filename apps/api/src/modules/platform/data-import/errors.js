// ধাপ ৮৪১–৮৪৫ আমদানি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
// কোনো বার্তায় সময়ের প্রতিশ্রুতি নেই; আংশিক সাফল্য কখনো
// পুরো সাফল্য বলে দেখানো হয় না।
export class DataImportError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "DataImportError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new DataImportError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী কাজ চলে না।", en: "You are not allowed to do this; staff actions need a bound staff grant." },
  NOT_FOUND: { bn: "আমদানিটি পাওয়া যায়নি।", en: "The import was not found." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না; আগে শুকনো-চালনা শেষ করুন।", en: "This cannot be done in the current state; finish the dry run first." },
  IMPORT_CONFLICT: { bn: "একই অনুরোধ-চাবি ভিন্ন বিবরণ নিয়ে আগেই ব্যবহৃত হয়েছে।", en: "The same request key was already used with different details." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে; আগের আমদানি শেষ বা প্রত্যাহার করে আবার চেষ্টা করুন।", en: "The limit has been reached; finish or revoke an earlier import and retry." },
  MODULE_DISABLED: { bn: "নতুন আমদানি ও লেখা বন্ধ আছে; প্রত্যাহার ও ফিরিয়ে নেওয়া তবু চলবে।", en: "New imports and writes are disabled; revoking and rollback still work." },
  SOURCE_UNBOUND: { bn: "ফাইলের উৎস সংযুক্ত নয়, তাই আমদানি অপেক্ষমাণ আছে।", en: "The file source is not connected, so the import stays pending." },
  STORAGE_UNBOUND: { bn: "তথ্য লেখার ব্যবস্থা সংযুক্ত নয়, তাই কোনো সারি লেখা হয়নি।", en: "The write storage is not connected, so no rows were written." },
  MAPPING_REQUIRED: { bn: "আগে ক্ষেত্রের মিল ঠিক করুন।", en: "Set the field mapping first." },
  PARTIAL_ACK_REQUIRED: { bn: "কিছু সারিতে ভুল বা দ্বৈত আছে; কোন সারি ঢুকবে না জেনে নিশ্চিত করুন।", en: "Some rows have errors or duplicates; confirm knowing which rows will not be imported." },
  NO_VALID_ROWS: { bn: "লেখার মতো বৈধ সারি নেই; ভুলের প্রতিবেদন দেখুন।", en: "There are no valid rows to write; see the error report." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "আমদানির কাজটি করা যায়নি।", en: "The import action could not be completed." };
