// Class errors (steps 211-215): stable code + HTTP status + bn/en message.
// Messages never carry row data, ids of other tenants, or secrets.
export class ClassError extends Error {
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
  NOT_FOUND: [404, "ক্লাস পাওয়া যায়নি।", "Class not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_CODE: [409, "এই কোডে ক্লাস আগেই আছে।", "A class with this code already exists."],
  DUPLICATE_NAME: [409, "এই নামে ক্লাস আগেই আছে।", "A class with this name already exists."],
  DUPLICATE_LEVEL: [409, "এই কোডে স্তর আগেই আছে।", "A level with this code already exists."],
  ORDER_CONFLICT: [409, "ক্রমের তালিকা মিলছে না; তালিকা আবার লোড করুন।", "Order list does not match; reload the list."],
  VERSION_CONFLICT: [409, "ক্লাসটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The class changed meanwhile; reload it."],
  CLASS_HAS_MEMBERS: [409, "ক্লাসে সক্রিয় সদস্য আছে; স্বীকৃতি দিয়ে নিষ্ক্রিয় করুন।", "Class has active members; acknowledge to deactivate."],
  CLASS_INACTIVE: [409, "নিষ্ক্রিয় ক্লাসে নতুন কার্যক্রম চলবে না।", "No new activity in an inactive class."],
  CLASS_FULL: [409, "ক্লাসের ধারণক্ষমতা পূর্ণ।", "Class capacity is full."],
  CAPACITY_BELOW_MEMBERS: [409, "ধারণক্ষমতা সক্রিয় শিক্ষার্থীর নিচে নামানো যাবে না।", "Capacity cannot go below active students."],
  STRUCTURE_LOCKED: [409, "সদস্য থাকায় ক্লাসের কাঠামো বদলানো যাবে না।", "Class structure is locked while members exist."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new ClassError(code, status, bn, en);
}

export function errorBody(code) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  return { error: { code, message: { bn, en } } };
}
