// ধাপ ৮৬১–৮৬৫ ট্যাক্সোনমি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class TaxonomyError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "TaxonomyError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new TaxonomyError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; কর্মী-অনুমতি বাঁধা না থাকলে কর্মী ক্ষমতা চলে না।", en: "You are not allowed to do this; without a bound staff grant staff powers do not apply." },
  NOT_FOUND: { bn: "শ্রেণি, পদ বা বিষয়বস্তুটি পাওয়া যায়নি।", en: "The taxonomy, term or entry was not found." },
  TAXONOMY_EXISTS: { bn: "এই চাবির শ্রেণি আগেই আছে ভিন্ন সংজ্ঞা নিয়ে।", en: "A taxonomy with this key already exists with a different definition." },
  TERM_EXISTS: { bn: "এই স্লাগের পদ আগেই আছে ভিন্ন বিবরণ নিয়ে।", en: "A term with this slug already exists with different details." },
  DUPLICATE_TERM: { bn: "একই পিতার নিচে একই নামের পদ আগেই আছে।", en: "A term with the same name already exists under the same parent." },
  ALIAS_EXISTS: { bn: "এই উপনাম আগেই ব্যবহৃত হয়েছে।", en: "This alias is already in use." },
  CYCLE: { bn: "পদের গাছে বৃত্ত তৈরি করা যাবে না।", en: "A cycle cannot be created in the term tree." },
  DEPTH_LIMIT: { bn: "পদের গাছের গভীরতার সীমা পেরিয়ে যাচ্ছে।", en: "This would exceed the maximum term tree depth." },
  FLAT_TAXONOMY: { bn: "ট্যাগ-শ্রেণিতে পিতা-পদ থাকে না।", en: "A flat (tag) taxonomy has no parent terms." },
  TERM_IN_USE: { bn: "ব্যবহৃত পদ মোছা যাবে না; প্রত্যাহার করুন বা অন্য পদে মিলিয়ে দিন।", en: "A term in use cannot be deleted; withdraw it or merge it into another term." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের লিংক চলবে না।", en: "Plain text only; scripts, HTML or external links are not allowed." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন শ্রেণি, পদ ও বাঁধা বন্ধ আছে; প্রত্যাহার ও বাঁধা খোলা তবু চলবে।", en: "New taxonomies, terms and assignments are disabled; withdrawing and unassigning still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ট্যাক্সোনমির কাজটি করা যায়নি।", en: "The taxonomy action could not be completed." };
