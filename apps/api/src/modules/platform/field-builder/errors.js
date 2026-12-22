// ধাপ ৮৫৬–৮৬০ ফিল্ড নির্মাতা: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class FieldBuilderError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "FieldBuilderError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new FieldBuilderError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "ক্ষেত্রের তথ্য ঠিকভাবে দিন।", en: "Please correct the field details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; স্ক্রিপ্ট, সূত্র, যথেচ্ছ নিয়ম বা বাইরের উৎস চলবে না।", en: "This field must not be submitted; scripts, formulas, arbitrary rules or external sources are not allowed." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী ক্ষমতা খোলে না।", en: "You are not allowed to do this; without a bound staff grant, staff powers stay closed." },
  NOT_FOUND: { bn: "ক্ষেত্রটি পাওয়া যায়নি।", en: "The field was not found." },
  FIELD_EXISTS: { bn: "এই মালিকের অধীনে এই চাবির ক্ষেত্র আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "A field with this key already exists under this owner with a different definition." },
  DUPLICATE_FIELD_NAME: { bn: "একই মালিকের অধীনে একই নামের ক্ষেত্র আগেই আছে।", en: "A field with the same name already exists under this owner." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  FIELD_IMMUTABLE: { bn: "প্রকাশিত ক্ষেত্রের ধরন, পছন্দ, নিয়ম বা শর্ত বদলানো যাবে না; নতুন ক্ষেত্র বানান।", en: "A published field's type, options, rules or condition cannot change; create a new field." },
  SENSITIVE_COLLECTION_FORBIDDEN: { bn: "পাসওয়ার্ড, টোকেন, গোপন চাবি, OTP বা এমন সংবেদনশীল তথ্য সংগ্রহের ক্ষেত্র বানানো যাবে না।", en: "Fields collecting passwords, tokens, secret keys, OTPs or similar sensitive data cannot be created." },
  CHILD_DATA_FORBIDDEN: { bn: "শিশু বা অপ্রাপ্তবয়স্কের ব্যক্তিগত তথ্য সংগ্রহের ক্ষেত্র বানানো যাবে না।", en: "Fields collecting a child's or minor's personal information cannot be created." },
  PERSONAL_PURPOSE_REQUIRED: { bn: "ব্যক্তিগত তথ্যের ক্ষেত্রে বাংলা ও ইংরেজিতে উদ্দেশ্য লিখতে হবে।", en: "A personal-data field must state its purpose in Bangla and English." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  VISIBILITY_CYCLE: { bn: "শর্তের বৃত্ত তৈরি হয়েছে; ক্ষেত্র নিজের ওপর বা বৃত্তে নির্ভর করতে পারে না।", en: "The visibility condition forms a cycle; a field cannot depend on itself or in a loop." },
  DEPENDENCY_NOT_FOUND: { bn: "শর্তে উল্লেখ করা ক্ষেত্রটি একই মালিকের অধীনে পাওয়া যায়নি।", en: "The field named in the condition was not found under the same owner." },
  DEPENDENCY_NOT_PUBLISHED: { bn: "শর্তের ক্ষেত্রটি আগে প্রকাশ করতে হবে।", en: "The field named in the condition must be published first." },
  OWNER_PORT_UNBOUND: { bn: "মালিক যাচাই সংযুক্ত নয়; ক্ষেত্র খসড়াই থাকবে, প্রকাশ হবে না।", en: "Owner verification is not connected; the field stays a draft and cannot be published." },
  OWNER_UNVERIFIED: { bn: "মালিকের অস্তিত্ব যাচাই হয়নি; ক্ষেত্র খসড়াই থাকবে।", en: "The owner's existence was not verified; the field stays a draft." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন ক্ষেত্র, বদল ও প্রকাশ বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New fields, changes and publishing are disabled; revoking still works." },
});
// মান-যাচাইয়ের ত্রুটি: মান নিজে কখনো উত্তরে ফেরত যায় না।
export const VALUE_ERROR_TEXT = Object.freeze({
  REQUIRED: { bn: "এই ক্ষেত্রটি বাধ্যতামূলক।", en: "This field is required." },
  TOO_SHORT: { bn: "লেখাটি খুব ছোট।", en: "The text is too short." },
  TOO_LONG: { bn: "লেখাটি খুব বড়।", en: "The text is too long." },
  PATTERN_MISMATCH: { bn: "লেখাটি নির্ধারিত আকারে নেই।", en: "The text is not in the required format." },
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
  FILE_VALIDATION_UNAVAILABLE: { bn: "ফাইল যাচাই সংযুক্ত নয় বা যাচাই হয়নি; মান গ্রহণ করা হয়নি।", en: "File validation is not connected or did not verify; the value was not accepted." },
  HIDDEN_FIELD_VALUE: { bn: "লুকানো ক্ষেত্রে মান দেওয়া যাবে না।", en: "A hidden field must not carry a value." },
  UNKNOWN_FIELD: { bn: "অজানা ক্ষেত্রের মান দেওয়া হয়েছে।", en: "A value was given for an unknown field." },
  NO_PUBLISHED_FIELDS: { bn: "এই মালিকের প্রকাশিত ক্ষেত্র নেই।", en: "This owner has no published fields." },
  SECRET_VALUE_REJECTED: { bn: "গোপন তথ্য এখানে দেওয়া যাবে না।", en: "Secret data must not be entered here." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? VALUE_ERROR_TEXT[code]
  ?? { bn: "ফিল্ড নির্মাতার কাজটি করা যায়নি।", en: "The field builder action could not be completed." };
