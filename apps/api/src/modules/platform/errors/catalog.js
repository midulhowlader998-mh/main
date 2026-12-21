// Error catalog (steps 161-165): every code carries Bangla AND English
// title, message and guidance (what the user can do next). A code with
// one language missing is never registered; a failure never carries a
// success claim; messages never carry secrets, table names, file paths,
// SQL or stack traces. This file is the source of truth; the
// error_catalog / error_messages_bn_en tables mirror it.
export const MAX_MESSAGE_CHARS = 280;
export const MAX_TITLE_CHARS = 80;
export const CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
export const CATEGORIES = Object.freeze([
  "validation", "auth", "permission", "not_found", "conflict",
  "rate_limit", "unavailable", "network", "internal",
]);

const e = (code, httpStatus, category, retryable, bn, en) =>
  Object.freeze({ code, httpStatus, category, retryable,
    messages: Object.freeze({ bn: Object.freeze(bn), en: Object.freeze(en) }) });

export const CORE_ERROR_CATALOG = Object.freeze([
  e("VALIDATION_FAILED", 400, "validation", false,
    { title: "তথ্য ঠিক নয়", message: "দেওয়া তথ্যে ভুল আছে, তাই কাজটি হয়নি।",
      guidance: "চিহ্নিত ঘরগুলো ঠিক করে আবার জমা দিন।" },
    { title: "Invalid input", message: "Some of the information given is not valid, so nothing was saved.",
      guidance: "Fix the marked fields and submit again." }),
  e("FIELD_REQUIRED", 400, "validation", false,
    { title: "ঘরটি খালি", message: "এই ঘরটি পূরণ করা বাধ্যতামূলক।",
      guidance: "ঘরটিতে তথ্য লিখে আবার জমা দিন।" },
    { title: "Required field", message: "This field must be filled in.",
      guidance: "Enter a value in this field and submit again." }),
  e("FIELD_INVALID", 400, "validation", false,
    { title: "মানটি ঠিক নয়", message: "এই ঘরের মানটি গ্রহণযোগ্য নয়।",
      guidance: "সঠিক আকারে মানটি লিখে আবার জমা দিন।" },
    { title: "Invalid value", message: "The value in this field is not acceptable.",
      guidance: "Enter the value in the correct format and submit again." }),
  e("FIELD_TOO_SHORT", 400, "validation", false,
    { title: "খুব ছোট", message: "এই ঘরে কমপক্ষে {min} অক্ষর লাগবে।",
      guidance: "আরও কিছু অক্ষর যোগ করে আবার জমা দিন।" },
    { title: "Too short", message: "This field needs at least {min} characters.",
      guidance: "Add more characters and submit again." }),
  e("FIELD_TOO_LONG", 400, "validation", false,
    { title: "খুব লম্বা", message: "এই ঘরে সর্বোচ্চ {max} অক্ষর দেওয়া যাবে।",
      guidance: "লেখাটি ছোট করে আবার জমা দিন।" },
    { title: "Too long", message: "This field allows at most {max} characters.",
      guidance: "Shorten the text and submit again." }),
  e("INVALID_JSON", 400, "validation", false,
    { title: "অনুরোধ বোঝা যায়নি", message: "পাঠানো তথ্য পড়া যায়নি, তাই কাজটি হয়নি।",
      guidance: "পেজটি আবার লোড করে চেষ্টা করুন।" },
    { title: "Unreadable request", message: "The information sent could not be read, so nothing was done.",
      guidance: "Reload the page and try again." }),
  e("PAYLOAD_TOO_LARGE", 413, "validation", false,
    { title: "তথ্য খুব বড়", message: "পাঠানো তথ্য অনুমোদিত সীমার চেয়ে বড়।",
      guidance: "ছোট আকারে পাঠান অথবা ভাগ করে পাঠান।" },
    { title: "Too large", message: "What you sent is larger than the allowed limit.",
      guidance: "Send a smaller amount, or split it into parts." }),
  e("UNSUPPORTED_MEDIA_TYPE", 415, "validation", false,
    { title: "ধরনটি চলবে না", message: "এই ধরনের তথ্য এখানে গ্রহণ করা হয় না।",
      guidance: "সমর্থিত ধরনে আবার পাঠান।" },
    { title: "Unsupported type", message: "This kind of content is not accepted here.",
      guidance: "Send it again in a supported format." }),
  e("UNAUTHENTICATED", 401, "auth", false,
    { title: "প্রবেশ করুন", message: "এই কাজের জন্য প্রথমে প্রবেশ করতে হবে।",
      guidance: "প্রবেশ করে আবার চেষ্টা করুন।" },
    { title: "Sign in required", message: "You need to sign in before doing this.",
      guidance: "Sign in and try again." }),
  e("INVALID_CREDENTIALS", 401, "auth", false,
    { title: "প্রবেশ হয়নি", message: "দেওয়া তথ্য মেলেনি, তাই প্রবেশ হয়নি।",
      guidance: "তথ্য যাচাই করে আবার চেষ্টা করুন; ভুলে গেলে পুনরুদ্ধারের পথ নিন।" },
    { title: "Sign-in failed", message: "The details given did not match, so you were not signed in.",
      guidance: "Check your details and try again, or use account recovery." }),
  e("SESSION_EXPIRED", 401, "auth", false,
    { title: "সময় শেষ", message: "আপনার প্রবেশের মেয়াদ শেষ হয়ে গেছে।",
      guidance: "আবার প্রবেশ করে কাজটি করুন।" },
    { title: "Session expired", message: "Your sign-in has expired.",
      guidance: "Sign in again to continue." }),
  e("ACCOUNT_TEMPORARILY_LOCKED", 429, "auth", true,
    { title: "সাময়িকভাবে বন্ধ", message: "অনেকবার চেষ্টা হয়েছে, তাই কিছুক্ষণ অপেক্ষা করতে হবে।",
      guidance: "{seconds} সেকেন্ড পরে আবার চেষ্টা করুন।" },
    { title: "Temporarily locked", message: "Too many attempts were made, so you need to wait a while.",
      guidance: "Try again after {seconds} seconds." }),
  e("PERMISSION_DENIED", 403, "permission", false,
    { title: "অনুমতি নেই", message: "এই কাজের অনুমতি আপনার নেই, তাই কাজটি হয়নি।",
      guidance: "প্রয়োজন হলে দায়িত্বপ্রাপ্ত ব্যক্তির কাছে অনুমতি চান।" },
    { title: "Not allowed", message: "You do not have permission for this, so nothing was changed.",
      guidance: "Ask the responsible person for access if you need it." }),
  e("CSRF_FORBIDDEN", 403, "permission", true,
    { title: "নিরাপত্তা যাচাই ব্যর্থ", message: "নিরাপত্তা যাচাই মেলেনি, তাই কাজটি হয়নি।",
      guidance: "পেজটি আবার লোড করে চেষ্টা করুন।" },
    { title: "Security check failed", message: "The security check did not pass, so nothing was changed.",
      guidance: "Reload the page and try again." }),
  e("NOT_FOUND", 404, "not_found", false,
    { title: "পাওয়া যায়নি", message: "যা খুঁজছেন তা পাওয়া যায়নি।",
      guidance: "ঠিকানা যাচাই করুন অথবা আগের পেজে ফিরে যান।" },
    { title: "Not found", message: "What you are looking for could not be found.",
      guidance: "Check the address, or go back to the previous page." }),
  e("METHOD_NOT_ALLOWED", 405, "validation", false,
    { title: "এভাবে করা যাবে না", message: "এই কাজটি এই পদ্ধতিতে করা যায় না।",
      guidance: "পেজটি আবার লোড করে স্বাভাবিক পথে চেষ্টা করুন।" },
    { title: "Not allowed this way", message: "This action cannot be done in this way.",
      guidance: "Reload the page and use the normal path." }),
  e("CONFLICT", 409, "conflict", true,
    { title: "তথ্য বদলে গেছে", message: "এর মধ্যে তথ্য বদলে গেছে, তাই আপনার বদলটি রাখা হয়নি।",
      guidance: "সর্বশেষ তথ্য দেখে আবার চেষ্টা করুন।" },
    { title: "Changed meanwhile", message: "The information changed meanwhile, so your change was not kept.",
      guidance: "Review the latest version and try again." }),
  e("DUPLICATE", 409, "conflict", false,
    { title: "আগেই আছে", message: "একই জিনিস আগেই আছে, তাই আবার তৈরি হয়নি।",
      guidance: "আগেরটি ব্যবহার করুন অথবা আলাদা নাম দিন।" },
    { title: "Already exists", message: "The same thing already exists, so it was not created again.",
      guidance: "Use the existing one, or choose a different name." }),
  e("QUOTA_EXCEEDED", 429, "rate_limit", false,
    { title: "সীমা শেষ", message: "আপনার নির্ধারিত সীমা শেষ হয়ে গেছে।",
      guidance: "সীমা বাড়াতে পরিকল্পনা বদলান অথবা পরের মেয়াদে চেষ্টা করুন।" },
    { title: "Limit reached", message: "You have reached your set limit.",
      guidance: "Change your plan for a higher limit, or try in the next period." }),
  e("RATE_LIMITED", 429, "rate_limit", true,
    { title: "অনেক বেশি অনুরোধ", message: "অল্প সময়ে অনেক অনুরোধ হয়েছে।",
      guidance: "{seconds} সেকেন্ড পরে আবার চেষ্টা করুন।" },
    { title: "Too many requests", message: "Too many requests were made in a short time.",
      guidance: "Try again after {seconds} seconds." }),
  e("SERVICE_UNAVAILABLE", 503, "unavailable", true,
    { title: "সেবা এখন বন্ধ", message: "সেবাটি এখন পাওয়া যাচ্ছে না, কাজটি হয়নি।",
      guidance: "কিছুক্ষণ পরে আবার চেষ্টা করুন।" },
    { title: "Service unavailable", message: "The service is not available right now; nothing was done.",
      guidance: "Try again in a little while." }),
  e("NOT_CONFIGURED", 503, "unavailable", false,
    { title: "এখনো চালু হয়নি", message: "এই সুবিধাটি এখনো চালু করা হয়নি, তাই কাজটি হয়নি।",
      guidance: "চালু হলে এখানেই জানানো হবে; এখন বিকল্প পথ ব্যবহার করুন।" },
    { title: "Not set up yet", message: "This feature has not been set up yet, so nothing was done.",
      guidance: "It will be announced here when ready; use an alternative for now." }),
  e("NETWORK_UNREACHABLE", 503, "network", true,
    { title: "সংযোগ পাওয়া যায়নি", message: "সার্ভারের সঙ্গে সংযোগ হয়নি, তাই কাজটি পৌঁছায়নি।",
      guidance: "ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করুন।" },
    { title: "No connection", message: "The server could not be reached, so your action did not go through.",
      guidance: "Check your internet connection and try again." }),
  e("TIMEOUT", 504, "network", true,
    { title: "সময় পেরিয়ে গেছে", message: "উত্তর পেতে অনেক সময় লেগেছে; কাজটি হয়েছে কিনা নিশ্চিত নয়।",
      guidance: "আবার চেষ্টার আগে অবস্থা যাচাই করে নিন।" },
    { title: "Timed out", message: "The reply took too long; it is not certain whether the action completed.",
      guidance: "Check the current state before trying again." }),
  e("INTERNAL", 500, "internal", true,
    { title: "ভেতরে সমস্যা হয়েছে", message: "আমাদের দিকে সমস্যা হয়েছে, কাজটি হয়নি।",
      guidance: "আবার চেষ্টা করুন; বারবার হলে অনুরোধ-পরিচয়সহ সহায়তায় জানান।" },
    { title: "Something went wrong", message: "Something went wrong on our side; nothing was done.",
      guidance: "Try again; if it keeps happening, contact support with the request ID." }),
  e("UNKNOWN_ERROR", 500, "internal", true,
    { title: "অজানা সমস্যা", message: "অজানা সমস্যায় কাজটি হয়নি।",
      guidance: "আবার চেষ্টা করুন; বারবার হলে অনুরোধ-পরিচয়সহ সহায়তায় জানান।" },
    { title: "Unknown problem", message: "An unknown problem stopped this from completing.",
      guidance: "Try again; if it keeps happening, contact support with the request ID." }),
]);

// A message must never leak internals or claim success. Checked at
// registration time so a bad message cannot enter the catalog at all.
const FORBIDDEN = [
  [/\b(SELECT|INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM|DROP TABLE)\b/i, "sql"],
  [/(\/home\/|\/usr\/|\/var\/|node:internal|[A-Za-z]:\\)/, "file_path"],
  [/\bat\s+\S+\s+\(.+:\d+:\d+\)/, "stack_trace"],
  [/(Bearer\s+\S{8,}|eyJ[A-Za-z0-9_-]{8,}\.|(?:sk|rk|whsec|ghp|AKIA)[-_A-Za-z0-9]{8,})/, "secret_shape"],
  [/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/, "internal_name"],
  [/(সফলভাবে|সফল হয়েছে|কাজটি হয়েছে(?!\s*কিনা)|successfully|has succeeded|was successful)/i, "success_claim"],
  [/(password|api[_-]?key|secret|token)\s*[:=]/i, "secret_assignment"],
];
const PLACEHOLDER_RE = /\{([a-zA-Z]+)\}/g;
export const ALLOWED_PARAMS = Object.freeze(["min", "max", "seconds", "limit"]);

export function validateCatalogEntry(entry) {
  const problems = [];
  if (!entry || typeof entry !== "object") return ["entry_not_object"];
  if (!CODE_RE.test(entry.code ?? "")) problems.push("code_invalid");
  if (!Number.isInteger(entry.httpStatus) || entry.httpStatus < 400 || entry.httpStatus > 599)
    problems.push("http_status_invalid");
  if (!CATEGORIES.includes(entry.category)) problems.push("category_invalid");
  if (typeof entry.retryable !== "boolean") problems.push("retryable_invalid");
  for (const locale of ["bn", "en"]) {
    const m = entry.messages?.[locale];
    if (!m) { problems.push(`missing_${locale}`); continue; }
    for (const part of ["title", "message", "guidance"]) {
      const v = m[part];
      if (typeof v !== "string" || v.trim() === "") {
        problems.push(`missing_${locale}_${part}`); continue;
      }
      const cap = part === "title" ? MAX_TITLE_CHARS : MAX_MESSAGE_CHARS;
      if (v.length > cap) problems.push(`too_long_${locale}_${part}`);
      for (const [re, name] of FORBIDDEN)
        if (re.test(v)) problems.push(`forbidden_${name}_${locale}_${part}`);
      for (const [, name] of v.matchAll(PLACEHOLDER_RE))
        if (!ALLOWED_PARAMS.includes(name)) problems.push(`param_not_allowed_${name}`);
    }
    // Bangla entry must actually be Bangla, English entry not Bangla:
    // one language copied into the other is a missing translation.
    const text = `${m.title ?? ""} ${m.message ?? ""}`;
    const hasBangla = /[\u0980-\u09FF]/.test(text);
    if (locale === "bn" && !hasBangla) problems.push("bn_not_bangla");
    if (locale === "en" && hasBangla) problems.push("en_contains_bangla");
  }
  return problems;
}

export function validateCatalog(entries) {
  const problems = [];
  const seen = new Set();
  for (const entry of entries ?? []) {
    for (const p of validateCatalogEntry(entry))
      problems.push(`${entry?.code ?? "?"}:${p}`);
    if (seen.has(entry?.code)) problems.push(`${entry.code}:duplicate_code`);
    seen.add(entry?.code);
  }
  return { ok: problems.length === 0, count: seen.size, problems };
}
