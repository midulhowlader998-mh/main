// Bilingual (bn/en) errors for community groups (steps 481-485).
export const ERROR_TEXT = {
  NOT_FOUND: ["Group not found.", "গ্রুপ পাওয়া যায়নি।"],
  FORBIDDEN: ["You do not have permission for this action.", "এই কাজের অনুমতি আপনার নেই।"],
  VALIDATION: ["Some fields are invalid.", "কিছু ক্ষেত্র ভুল আছে।"],
  ADULT_ONLY: ["This community is for verified adults only.", "এই কমিউনিটি শুধু যাচাইকৃত প্রাপ্তবয়স্কদের জন্য।"],
  BANNED: ["You were removed from this group and cannot rejoin.", "আপনাকে এই গ্রুপ থেকে বহিষ্কার করা হয়েছে; আবার যোগ দিতে পারবেন না।"],
  INVITE_REQUIRED: ["A valid invite is required to join.", "যোগ দিতে বৈধ আমন্ত্রণ লাগবে।"],
  INVITE_INVALID: ["This invite is invalid, expired, revoked or used up.", "এই আমন্ত্রণ অবৈধ, মেয়াদোত্তীর্ণ, প্রত্যাহৃত বা শেষ হয়ে গেছে।"],
  READ_ONLY: ["You can read this group but cannot post.", "আপনি এই গ্রুপ পড়তে পারবেন, কিন্তু পোস্ট করতে পারবেন না।"],
  OWNER_MUST_TRANSFER: ["Transfer ownership before leaving.", "ছাড়ার আগে মালিকানা হস্তান্তর করুন।"],
  ARCHIVED: ["This group is archived and read-only.", "এই গ্রুপ সংরক্ষিত ও শুধু-পড়া।"],
  RATE_LIMITED: ["Too many actions. Please slow down.", "অনেক বেশি কাজ হয়েছে। একটু ধীরে করুন।"],
  DUPLICATE: ["This looks like a duplicate submission.", "এটি দ্বৈত জমা বলে মনে হচ্ছে।"],
  CONTACT_INFO: ["Do not share phone numbers or email addresses in posts.", "পোস্টে ফোন নম্বর বা ইমেইল ঠিকানা দেবেন না।"],
  FAKE_FIELD: ["Counts and roles are computed by the system and cannot be supplied.", "সংখ্যা ও ভূমিকা ব্যবস্থা নিজে হিসাব করে; বাইরে থেকে দেওয়া যায় না।"],
  CONFIRM_REQUIRED: ["Type the group name to confirm deletion.", "মুছতে নিশ্চিত করতে গ্রুপের নাম লিখুন।"],
  SAME_MODERATOR: ["An appeal must be decided by a different moderator.", "আপিলের সিদ্ধান্ত অন্য পরিচালককে দিতে হবে।"],
};
const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, ADULT_ONLY: 403, BANNED: 403, READ_ONLY: 403, INVITE_REQUIRED: 403, RATE_LIMITED: 429 };
export class CommunityGroupError extends Error {
  constructor(code, detail = "") {
    const [en, bn] = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
    super(detail ? `${en} ${detail}` : en);
    this.code = code; this.messageEn = this.message; this.messageBn = bn;
    this.httpStatus = STATUS[code] ?? 400;
  }
}
export const fail = (code, detail) => { throw new CommunityGroupError(code, detail); };
export function requireText(v, field, max) {
  if (typeof v !== "string" || !v.trim()) fail("VALIDATION", field);
  const t = v.trim();
  if (t.length > max) fail("VALIDATION", `${field} too long`);
  return t;
}
export function optionalText(v, field, max) {
  if (v === undefined || v === null || v === "") return "";
  return requireText(v, field, max);
}
const FAKE = ["memberCount", "member_count", "postCount", "role", "ownerId", "tenantId", "actorId", "isVerified", "popularity"];
export function rejectFakeFields(input = {}) {
  for (const k of FAKE) if (k in input) fail("FAKE_FIELD", k);
}
