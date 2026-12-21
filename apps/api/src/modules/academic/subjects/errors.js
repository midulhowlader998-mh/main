// Subject errors (steps 221-225): stable code + HTTP status + bn/en
// message. Messages never carry row data, ids of other tenants, or secrets.
export class SubjectError extends Error {
  constructor(code, status, bn, en) {
    super(en);
    this.code = code;
    this.status = status;
    this.messages = { bn, en };
  }
}

const M = {
  UNAUTHENTICATED: [401, "লগইন করা নেই।", "Not signed in."],
  FORBIDDEN: [403, "এই কাজের অনুমতি নেই।", "You do not have permission for this."],
  NOT_ENROLLED: [403, "এই ক্লাসে ভর্তি নেই।", "Not enrolled in this class."],
  NOT_FOUND: [404, "বিষয় পাওয়া যায়নি।", "Subject not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_CODE: [409, "এই কোডে বিষয় আগেই আছে।", "A subject with this code already exists."],
  DUPLICATE_NAME: [409, "এই নামে বিষয় আগেই আছে।", "A subject with this name already exists."],
  ORDER_CONFLICT: [409, "ক্রমের তালিকা মিলছে না; তালিকা আবার লোড করুন।", "Order list does not match; reload the list."],
  VERSION_CONFLICT: [409, "বিষয়টি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The subject changed meanwhile; reload it."],
  SUBJECT_IN_USE: [409, "বিষয়টি ব্যবহৃত হচ্ছে; স্বীকৃতি দিয়ে নিষ্ক্রিয় করুন।", "Subject is in use; acknowledge to deactivate."],
  SUBJECT_INACTIVE: [409, "নিষ্ক্রিয় বিষয়ে নতুন কার্যক্রম চলবে না।", "No new activity on an inactive subject."],
  CLASS_INACTIVE: [409, "নিষ্ক্রিয় ক্লাসে বিষয় যুক্ত করা যাবে না।", "Cannot link a subject to an inactive class."],
  STRUCTURE_LOCKED: [409, "শিক্ষার্থীর বাছাই থাকায় কাঠামো বদলানো যাবে না।", "Structure is locked while student choices exist."],
  NOT_OPTIONAL: [409, "আবশ্যিক বিষয় বাছাই করতে হয় না।", "A compulsory subject needs no choice."],
  OPTIONAL_GROUP_CONFLICT: [409, "এই দল থেকে আগেই একটি বিষয় বাছাই করা আছে।", "One subject from this group is already chosen."],
  MARKS_STRUCTURE_INVALID: [422, "পূর্ণমানের কাঠামো মিলছে না।", "Marks structure does not add up."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new SubjectError(code, status, bn, en);
}

export function errorBody(code) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  return { error: { code, message: { bn, en } } };
}
