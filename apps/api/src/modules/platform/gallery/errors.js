// ধাপ ৯০৬–৯১০ গ্যালারি: প্রতিটি ত্রুটির বাংলা ও ইংরেজি বার্তা।
export class GalleryError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(code); this.name = "GalleryError";
    this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new GalleryError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না; দর্শক-সংখ্যা, প্রতিক্রিয়া, অনুসরণ, অবস্থান-তথ্য বা সরাসরি ফাইল-লিংকের কোনো ক্ষেত্র নেই।", en: "This field must not be submitted; there are no view-count, reaction, follower, location or direct file-link fields." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই; ভূমিকা ভাড়াটে-সদস্যপদ থেকেই আসে, কর্মী ভূমিকায় এই মডিউল খোলে না।", en: "You are not allowed to do this; roles come from tenant membership and staff roles do not open this module." },
  NOT_FOUND: { bn: "অ্যালবাম বা ছবিটি পাওয়া যায়নি।", en: "The album or photo was not found." },
  SLUG_EXISTS: { bn: "একই ঠিকানা-নামে (slug) ভিন্ন অ্যালবাম আগেই আছে; ঠিকানা-নাম স্থায়ী।", en: "A different album already uses this slug; slugs are permanent." },
  RIGHTS_REQUIRED: { bn: "ছবির অধিকার ঘোষণা, কৃতিত্ব ও লাইসেন্স তথ্য আবশ্যিক; অন্যের ছবি কৃতিত্ব ছাড়া প্রকাশ করা যাবে না।", en: "A rights attestation, credit and licence note are required; others' photos must not be published without credit." },
  RIGHTS_CONFLICT: { bn: "হুবহু একই ছবি অন্য মালিকের নামে আগেই আছে; অন্যের ছবি নিজের বলে প্রকাশ করা যাবে না।", en: "The identical photo already exists under another owner; others' photos must not be published as your own." },
  CHILD_SAFETY: { bn: "শিশু সুরক্ষার শর্ত পূরণ হয়নি: শিশুর ছবি শুধু কড়া সুরক্ষা শ্রেণিতে, অভিভাবকের সম্মতি ও সুরক্ষা-নোটসহ, কখনো প্রকাশ্য নয়।", en: "Child-safety conditions are not met: photos of children belong only in the strict safety class, with guardian consent and a safeguarding note, never public." },
  EMPTY_ALBUM: { bn: "প্রস্তুত (যাচাই-শেষ) ছবি ছাড়া অ্যালবাম প্রকাশ করা যাবে না।", en: "An album cannot be published without at least one ready (scan-passed) photo." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  LOOSENING_FORBIDDEN: { bn: "দৃশ্যমানতা এভাবে শিথিল করা যাবে না; শুধু কড়া করা যায়, শিথিল করতে প্রকাশ-প্রবাহ লাগবে।", en: "Visibility cannot be loosened this way; it can only be tightened, loosening needs the publish flow." },
  SELF_REVIEW: { bn: "নিজের অ্যালবাম নিজে পর্যালোচনা/অনুমোদন করা যাবে না; পর্যালোচনা মালিকের থেকে আলাদা।", en: "You cannot review or approve your own album; review is separate from ownership." },
  PLAIN_TEXT_ONLY: { bn: "শুধু সাধারণ লেখা চলবে; স্ক্রিপ্ট, HTML বা বাইরের/ক্ষতিকর লিংক চলবে না।", en: "Plain text only; scripts, HTML or external/harmful links are not allowed." },
  CONTACT_NOT_ALLOWED: { bn: "বিবরণ বা কৃতিত্বে যোগাযোগের তথ্য (ইমেইল/ফোন) প্রকাশ করা যাবে না।", en: "Contact details (email/phone) must not be published in captions or credits." },
  SECRET_IN_CONTENT: { bn: "বিবরণে গোপন তথ্য রাখা যাবে না; সরিয়ে আবার জমা দিন।", en: "Captions must not contain secrets; remove them and resubmit." },
  FILE_TYPE_NOT_ALLOWED: { bn: "এই ধরনের ফাইল চলবে না; শুধু JPEG, PNG, WebP বা AVIF ছবি।", en: "This file type is not allowed; only JPEG, PNG, WebP or AVIF images." },
  FILE_TOO_LARGE: { bn: "ছবিটি অনুমোদিত আকারের চেয়ে বড়।", en: "The photo is larger than the allowed size." },
  REASON_REQUIRED: { bn: "কারণ লিখতে হবে।", en: "A reason is required." },
  REVISION_CONFLICT: { bn: "একই সঙ্গে অন্য কেউ বদলেছেন; সর্বশেষ রূপ দেখে আবার চেষ্টা করুন।", en: "Someone else changed this at the same time; reload and retry." },
  LIMIT_REACHED: { bn: "সীমা পূর্ণ হয়েছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "নতুন অ্যালবাম, ছবি, প্রকাশ ও অনুমতি দেওয়া বন্ধ আছে; প্রত্যাহার, অনুমতি বাতিল ও কড়া করা তবু চলবে।", en: "New albums, photos, publishing and grants are disabled; withdrawing, revoking grants and tightening still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "গ্যালারির কাজটি করা যায়নি।", en: "The gallery action could not be completed." };
