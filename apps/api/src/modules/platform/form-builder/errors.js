// ধাপ ৮৭১–৮৭৫ ফর্ম নির্মাতা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class FormBuilderError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "FormBuilderError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new FormBuilderError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "ফর্মের তথ্য ঠিকভাবে দিন।", en: "Please correct the form details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; স্ক্রিপ্ট, সূত্র বা বাইরের উৎস চলবে না।", en: "This field must not be submitted; scripts, formulas or external sources are not allowed." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী ক্ষমতা খোলে না।", en: "You are not allowed to do this; without a bound staff grant, staff powers stay closed." },
  NOT_FOUND: { bn: "ফর্মটি পাওয়া যায়নি।", en: "The form was not found." },
  FORM_EXISTS: { bn: "এই ঠিকানার ফর্ম আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "A form with this slug already exists with a different definition." },
  DUPLICATE_FIELD: { bn: "একই ফর্মে একই চাবি বা নামের ক্ষেত্র দুইবার দেওয়া যাবে না।", en: "The same field key or name cannot appear twice in one form." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  FORM_IMMUTABLE: { bn: "প্রকাশিত ফর্মের ক্ষেত্র বদলানো যাবে না; নতুন ফর্ম বানান।", en: "A published form's fields cannot change; create a new form." },
  SENSITIVE_COLLECTION_FORBIDDEN: { bn: "পাসওয়ার্ড, টোকেন, কার্ড বা এমন সংবেদনশীল তথ্য সংগ্রহের ফর্ম বানানো যাবে না।", en: "Forms collecting passwords, tokens, card data or similar sensitive data cannot be created." },
  CHILD_DATA_FORBIDDEN: { bn: "শিশু বা অপ্রাপ্তবয়স্কের ব্যক্তিগত তথ্য সংগ্রহের ফর্ম বানানো যাবে না।", en: "Forms collecting a child's or minor's personal information cannot be created." },
  PERSONAL_PURPOSE_REQUIRED: { bn: "ব্যক্তিগত বা সংবেদনশীল ক্ষেত্রে বাংলা ও ইংরেজিতে উদ্দেশ্য লিখতে হবে।", en: "A personal or sensitive field must state its purpose in Bangla and English." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  SUBMISSIONS_CLOSED: { bn: "এই ফর্মে জমা এখন বন্ধ আছে; জমা গ্রহণ করা হয়নি।", en: "Submissions to this form are closed; nothing was accepted." },
  SPAM_REJECTED: { bn: "জমাটি স্প্যাম হিসেবে আটকানো হয়েছে; গ্রহণ করা হয়নি।", en: "The submission was blocked as spam; it was not accepted." },
  IDEMPOTENCY_CONFLICT: { bn: "একই পুনরাবৃত্তি-চাবিতে ভিন্ন জমা পাঠানো হয়েছে।", en: "A different submission was sent with the same idempotency key." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন ফর্ম, বদল, প্রকাশ ও জমা বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New forms, changes, publishing and submissions are disabled; revoking still works." },
});
// মান-যাচাইয়ের ত্রুটি: জমা দেওয়া মান নিজে কখনো উত্তরে ফেরত যায় না।
export const VALUE_ERROR_TEXT = Object.freeze({
  REQUIRED: { bn: "এই ক্ষেত্রটি বাধ্যতামূলক।", en: "This field is required." },
  TOO_SHORT: { bn: "লেখাটি খুব ছোট।", en: "The text is too short." },
  TOO_LONG: { bn: "লেখাটি খুব বড়।", en: "The text is too long." },
  PATTERN_MISMATCH: { bn: "লেখাটি নির্ধারিত আকারে নেই।", en: "The text is not in the required format." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট বা HTML চলবে না।", en: "Plain text only; scripts or HTML are not allowed." },
  NOT_A_NUMBER: { bn: "সংখ্যা দিন।", en: "Enter a number." },
  OUT_OF_RANGE: { bn: "সংখ্যাটি অনুমোদিত সীমার বাইরে।", en: "The number is outside the allowed range." },
  INVALID_DATE: { bn: "সঠিক তারিখ দিন।", en: "Enter a valid date." },
  DATE_OUT_OF_RANGE: { bn: "তারিখটি অনুমোদিত সীমার বাইরে।", en: "The date is outside the allowed range." },
  INVALID_BOOLEAN: { bn: "হ্যাঁ বা না বাছুন।", en: "Choose yes or no." },
  INVALID_CHOICE: { bn: "তালিকা থেকে একটি পছন্দ বাছুন।", en: "Choose one of the listed options." },
  DUPLICATE_SELECTION: { bn: "একই পছন্দ দুইবার দেওয়া যাবে না।", en: "The same option cannot be selected twice." },
  TOO_MANY_SELECTIONS: { bn: "অনুমোদিত সংখ্যার বেশি পছন্দ দেওয়া হয়েছে।", en: "More options were selected than allowed." },
  INVALID_FILE: { bn: "ফাইলের বিবরণ ঠিক নেই।", en: "The file details are not valid." },
  FILE_TOO_LARGE: { bn: "ফাইলটি অনুমোদিত আকারের চেয়ে বড়।", en: "The file is larger than allowed." },
  FILE_TYPE_NOT_ALLOWED: { bn: "এই ধরনের ফাইল চলবে না।", en: "This file type is not allowed." },
  FILE_VALIDATION_UNAVAILABLE: { bn: "ফাইল যাচাই সংযুক্ত নয় বা যাচাই হয়নি; জমা গ্রহণ করা হয়নি।", en: "File validation is not connected or did not verify; the submission was not accepted." },
  HIDDEN_FIELD_VALUE: { bn: "লুকানো ক্ষেত্রে মান দেওয়া যাবে না।", en: "A hidden field must not carry a value." },
  UNKNOWN_FIELD: { bn: "অজানা ক্ষেত্রের মান দেওয়া হয়েছে।", en: "A value was given for an unknown field." },
  SECRET_VALUE_REJECTED: { bn: "গোপন তথ্য এখানে দেওয়া যাবে না।", en: "Secret data must not be entered here." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? VALUE_ERROR_TEXT[code]
  ?? { bn: "ফর্ম নির্মাতার কাজটি করা যায়নি।", en: "The form builder action could not be completed." };
