/**
 * Bangla/English messages with identical meaning (step 43: screen and
 * API tell the same truth). Every availability status and every error
 * code the layer can return has both languages; tests assert parity.
 */
export const AVAILABILITY_MESSAGES = Object.freeze({
  available: {
    bn: "এই ঠিকানা পাওয়া যাচ্ছে।",
    en: "This address is available.",
  },
  yours: {
    bn: "এটি আপনার বর্তমান ঠিকানা।",
    en: "This is your current address.",
  },
  taken: {
    bn: "এই ঠিকানা অন্য কেউ ব্যবহার করছেন।",
    en: "This address is already in use.",
  },
  reserved: {
    bn: "এই নাম ব্যবস্থার জন্য সংরক্ষিত, ব্যবহার করা যাবে না।",
    en: "This name is reserved for the system and cannot be used.",
  },
  reuse_banned: {
    bn: "এই ঠিকানা সম্প্রতি ছাড়া হয়েছে; এখনই অন্য কেউ নিতে পারবেন না।",
    en: "This address was released recently and cannot be taken by someone else yet.",
  },
  invalid: {
    bn: "নামটি ৩–৪০ অক্ষরের হবে: ছোট হাতের অক্ষর, সংখ্যা ও একক হাইফেন; শুরু বা শেষে হাইফেন নয়।",
    en: "Use 3-40 characters: lowercase letters, digits and single hyphens; no hyphen at the start or end.",
  },
});

export const ERROR_MESSAGES = Object.freeze({
  VALIDATION_ERROR: {
    bn: "তথ্য ঠিকভাবে দেওয়া হয়নি।",
    en: "The information provided is not valid.",
  },
  SUBDOMAIN_FORBIDDEN: {
    bn: "এই কাজের অনুমতি আপনার নেই।",
    en: "You do not have permission for this action.",
  },
  TENANT_HOST_MISMATCH: {
    bn: "এই ঠিকানা আপনার প্রতিষ্ঠানের নয়।",
    en: "This address does not belong to your workspace.",
  },
  SLUG_NOT_YOURS: {
    bn: "আপনার কোনো সক্রিয় ঠিকানা নেই।",
    en: "You have no active address.",
  },
  TENANT_HAS_SLUG: {
    bn: "আপনার ইতিমধ্যে একটি ঠিকানা আছে; বদলাতে চাইলে বদলের অপশন ব্যবহার করুন।",
    en: "You already have an address; use rename to change it.",
  },
  SLUG_TAKEN: {
    bn: "এই ঠিকানা অন্য কেউ ব্যবহার করছেন।",
    en: "This address is already in use.",
  },
  SLUG_REUSE_BANNED: {
    bn: "এই ঠিকানা সম্প্রতি ছাড়া হয়েছে; এখনই নেওয়া যাবে না।",
    en: "This address was released recently and cannot be taken yet.",
  },
  NAME_RESERVED: {
    bn: "এই নাম ব্যবস্থার জন্য সংরক্ষিত, ব্যবহার করা যাবে না।",
    en: "This name is reserved for the system and cannot be used.",
  },
  IDEMPOTENCY_CONFLICT: {
    bn: "একই অনুরোধ-চাবি ভিন্ন তথ্যে ব্যবহার হয়েছে; নতুন করে চেষ্টা করুন।",
    en: "The same request key was used with different information; please retry.",
  },
  RENAME_LIMIT_EXCEEDED: {
    bn: "ঠিকানা বদলের সীমা শেষ; কিছুদিন পরে আবার চেষ্টা করুন।",
    en: "The address-change limit is reached; please try again later.",
  },
  SUBDOMAIN_RATE_LIMITED: {
    bn: "অনেকবার চেষ্টা হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    en: "Too many attempts; please try again later.",
  },
  RESERVED_CHECK_UNAVAILABLE: {
    bn: "নাম যাচাই এখন সম্ভব নয়; পরে আবার চেষ্টা করুন।",
    en: "Name checking is unavailable right now; please try again later.",
  },
  SUBDOMAIN_DISABLED: {
    bn: "ঠিকানা বদলের সুবিধা এখন বন্ধ আছে।",
    en: "Address changes are currently disabled.",
  },
  SUBDOMAIN_FAILED: {
    bn: "কাজটি সম্পন্ন হয়নি; আগের ঠিকানা অক্ষত আছে।",
    en: "The action did not complete; your previous address is unchanged.",
  },
});

export const SETTINGS_LABELS = Object.freeze({
  title: { bn: "প্রতিষ্ঠানের ঠিকানা", en: "Workspace address" },
  currentAddress: { bn: "বর্তমান ঠিকানা", en: "Current address" },
  noAddress: {
    bn: "এখনো কোনো ঠিকানা নেওয়া হয়নি।",
    en: "No address has been claimed yet.",
  },
  chooseAddress: { bn: "ঠিকানা বেছে নিন", en: "Choose an address" },
  changeAddress: { bn: "ঠিকানা বদলান", en: "Change address" },
  releaseAddress: { bn: "ঠিকানা ছেড়ে দিন", en: "Release address" },
  checkAvailability: { bn: "পাওয়া যাচ্ছে কিনা দেখুন", en: "Check availability" },
  oldAddressNote: {
    bn: "বদলালে পুরোনো ঠিকানা বন্ধ হয়ে যাবে এবং কিছুদিন অন্য কেউ নিতে পারবেন না।",
    en: "After a change the old address stops working and nobody else can take it for a while.",
  },
  dnsUnproven: {
    bn: "ডোমেইন এখনো চালু হয়নি; ঠিকানা সংরক্ষিত আছে, কিন্তু ওয়েব ঠিকানা হিসেবে এখনো কাজ করবে না।",
    en: "The domain is not live yet; the address is reserved but will not work as a web address yet.",
  },
  dnsProven: {
    bn: "এই ঠিকানা ওয়েব ঠিকানা হিসেবে কাজ করছে।",
    en: "This address works as a web address.",
  },
});

export function localized(map, key, locale) {
  const entry = map[key];
  if (!entry) return null;
  return locale === "en" ? entry.en : entry.bn;
}
