// Institution onboarding errors (steps 206-210). Every code carries a
// bn+en message: the wizard shows the server's honest reason and the
// next action, never a bare failure or a fake success.
export class OnboardingError extends Error {
  constructor(code, message, statusCode = 400, details = null) {
    super(message);
    this.name = "OnboardingError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

const M = {
  VALIDATION: [422, "তথ্য ঠিক নেই; চিহ্নিত ঘর ঠিক করে আবার দিন।",
    "Some information is not valid; fix the marked field and retry."],
  ACTOR_REQUIRED: [401, "প্রবেশ করা অ্যাকাউন্ট লাগবে।",
    "A signed-in account is required."],
  NOT_FOUND: [404, "প্রতিষ্ঠান অনবোর্ডিং পাওয়া যায়নি।",
    "Institution onboarding not found."],
  FORBIDDEN: [403, "এই কাজের অনুমতি আপনার নেই।",
    "You do not have permission for this action."],
  INVALID_TYPE: [422, "প্রতিষ্ঠানের ধরন ঠিক নয়।",
    "Institution type is not valid."],
  STEP_OUT_OF_ORDER: [409, "আগের ধাপ শেষ করে তারপর এই ধাপে আসুন।",
    "Finish the earlier step before this one."],
  VERSION_CONFLICT: [409, "তথ্য এর মধ্যে বদলে গেছে; নতুন করে পড়ে আবার চেষ্টা করুন।",
    "The draft changed meanwhile; reload and retry."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবি ভিন্ন তথ্যে ব্যবহার হয়েছে।",
    "The same idempotency key was used with different data."],
  SUBDOMAIN_RESERVED: [422, "এই subdomain সংরক্ষিত বা সংরক্ষিতের খুব কাছাকাছি।",
    "This subdomain is reserved or too similar to a reserved name."],
  SUBDOMAIN_TAKEN: [409, "এই subdomain ইতিমধ্যে নেওয়া হয়েছে; অন্য নাম বেছে নিন।",
    "This subdomain is already taken; choose another name."],
  SUBDOMAIN_UNAVAILABLE: [503, "subdomain প্রাপ্যতা এখন যাচাই করা যাচ্ছে না; পরে আবার চেষ্টা করুন।",
    "Subdomain availability cannot be checked right now; retry later."],
  EIIN_ALREADY_CLAIMED: [409, "এই EIIN অন্য প্রতিষ্ঠানে দাবি করা আছে; ops পর্যালোচনা লাগবে।",
    "This EIIN is already claimed by another institution; ops review is required."],
  STRUCTURE_FAILED: [503, "কাঠামো তৈরি ব্যর্থ হয়েছে; কোনো আংশিক কাঠামো রাখা হয়নি, আবার চেষ্টা করুন।",
    "Structure creation failed; no partial structure was kept, please retry."],
  STRUCTURE_RESET_UNAVAILABLE: [409, "কাঠামো বসার পর ধরন বদলাতে কাঠামো পুনঃস্থাপন লাগবে, যা এখন পাওয়া যাচ্ছে না।",
    "Changing type after structure is built needs a structure reset, which is unavailable."],
  INCOMPLETE: [409, "বাধ্যতামূলক ধাপ বাকি আছে; শেষ করে তারপর সম্পন্ন করুন।",
    "Mandatory steps remain; finish them before completing."],
  ALREADY_COMPLETED: [409, "অনবোর্ডিং ইতিমধ্যে সম্পন্ন; বদল অনুমোদিত পথে করুন।",
    "Onboarding is already completed; use the approved change path."],
  NOT_COMPLETED: [409, "অনবোর্ডিং সম্পন্ন হয়নি; প্রকাশ করা যাবে না।",
    "Onboarding is not completed; it cannot be published."],
  SELF_APPROVAL_FORBIDDEN: [403, "নিজের প্রতিষ্ঠান নিজে অনুমোদন করা যায় না।",
    "You cannot approve your own institution."],
  CHILD_SAFETY_REQUIRED: [422, "শিশু নিরাপত্তা স্বীকৃতি ছাড়া এই ধরনের প্রতিষ্ঠান প্রকাশ করা যাবে না।",
    "This institution type cannot be published without the child-safety acknowledgement."],
  VERIFICATION_UNAVAILABLE: [503, "EIIN যাচাই সেবা পাওয়া যাচ্ছে না; যাচাইকৃত বলে দাবি করা হয়নি।",
    "EIIN verification is unavailable; nothing was claimed as verified."],
  RATE_LIMITED: [429, "অনেকবার চেষ্টা হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    "Too many attempts; please retry later."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  INTERNAL: [500, "ভেতরের ত্রুটি হয়েছে।", "Internal error."],
};

export function fail(code, details = null) {
  const [status, , en] = M[code] ?? M.INTERNAL;
  throw new OnboardingError(code, en, status, details);
}
export function errorMessages(code) {
  const [, bn, en] = M[code] ?? M.INTERNAL;
  return { bn, en };
}
