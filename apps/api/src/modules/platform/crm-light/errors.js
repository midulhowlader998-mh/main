// ধাপ ৯৪৬–৯৫০ হালকা CRM: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class CrmLightError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "CrmLightError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new CrmLightError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী ক্ষমতা চলে না।", en: "You are not allowed to do this; without a bound staff grant staff powers do not apply." },
  NOT_FOUND: { bn: "যোগাযোগ, আলোচনা, নোট বা কাজটি পাওয়া যায়নি।", en: "The contact, deal, note or task was not found." },
  CONTACT_EXISTS: { bn: "এই আইডির যোগাযোগ আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A contact with this id already exists with different details." },
  DUPLICATE_CONTACT: { bn: "একই ইমেইল, ফোন বা একই শ্রেণিতে একই নামের যোগাযোগ আগেই আছে; দ্বৈত যোগাযোগ নয়।", en: "A contact with the same email, phone or the same name in this category already exists; duplicates are not allowed." },
  CONSENT_REQUIRED: { bn: "সম্মতি ছাড়া যোগাযোগের তথ্য রাখা বা বার্তা পাঠানো যাবে না।", en: "Contact details cannot be kept and messages cannot be sent without consent." },
  PERSONAL_DATA: { bn: "ব্যক্তিগত যোগাযোগের তথ্য বা গোপন আর্থিক তথ্য এখানে লেখা যাবে না।", en: "Personal contact details or secret financial details must not be written here." },
  SOURCE_REQUIRED: { bn: "যোগাযোগের উৎস লিখতে হবে; গোপনে সংগ্রহ করা তথ্য চলবে না।", en: "The contact source is required; secretly collected details are not allowed." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা লিংক চলবে না।", en: "Plain text only; scripts, HTML or links are not allowed." },
  VALUE_LABEL_ONLY: { bn: "মূল্য শুধু লেখা-চিহ্নে দিন; সংখ্যা বা মুদ্রা দিয়ে বিক্রির হিসাব বানানো যাবে না।", en: "Give the value as a text label only; sales figures must not be built from numbers or currency." },
  DEAL_EXISTS: { bn: "এই আইডির আলোচনা আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A deal with this id already exists with different details." },
  NOTE_EXISTS: { bn: "এই আইডির নোট আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A note with this id already exists with different details." },
  TASK_EXISTS: { bn: "এই আইডির কাজ আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A task with this id already exists with different details." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  OUTCOME_REQUIRED: { bn: "আলোচনা শেষ করতে ফলাফলের নোট লিখতে হবে।", en: "An outcome note is required to close a deal." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন যোগাযোগ, আলোচনা, নোট, কাজ, আমদানি, রপ্তানি ও বার্তা বন্ধ আছে; প্রত্যাহার তবু চলবে।", en: "New contacts, deals, notes, tasks, imports, exports and messages are disabled; withdrawing still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "হালকা CRM-এর কাজটি করা যায়নি।", en: "The CRM action could not be completed." };
