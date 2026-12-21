// Section errors (steps 216-220): stable code + HTTP status + bn/en
// message. Messages never carry row data, other tenants' ids, or secrets.
export class SectionError extends Error {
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
  NOT_FOUND: [404, "সেকশন পাওয়া যায়নি।", "Section not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_CODE: [409, "এই কোডে সেকশন আগেই আছে।", "A section with this code already exists in this class."],
  DUPLICATE_NAME: [409, "এই নামে সেকশন আগেই আছে।", "A section with this name already exists in this class."],
  ORDER_CONFLICT: [409, "ক্রমের তালিকা মিলছে না; তালিকা আবার লোড করুন।", "Order list does not match; reload the list."],
  VERSION_CONFLICT: [409, "সেকশনটি এর মধ্যে বদলে গেছে; আবার লোড করুন।", "The section changed meanwhile; reload it."],
  SECTION_HAS_MEMBERS: [409, "সেকশনে সক্রিয় সদস্য আছে; স্বীকৃতি দিয়ে নিষ্ক্রিয় করুন।", "Section has active members; acknowledge to deactivate."],
  SECTION_INACTIVE: [409, "নিষ্ক্রিয় সেকশনে নতুন কার্যক্রম চলবে না।", "No new activity in an inactive section."],
  CLASS_INACTIVE: [409, "নিষ্ক্রিয় ক্লাসে সেকশন চলবে না।", "No section activity in an inactive class."],
  SECTION_FULL: [409, "সেকশনের ধারণক্ষমতা পূর্ণ।", "Section capacity is full."],
  CAPACITY_BELOW_MEMBERS: [409, "ধারণক্ষমতা সক্রিয় সদস্যের নিচে নামানো যাবে না।", "Capacity cannot go below active members."],
  ALREADY_ALLOCATED: [409, "শিক্ষার্থী এই ক্লাসের অন্য সেকশনে আছে।", "Student is already in another section of this class."],
  STRUCTURE_LOCKED: [409, "সদস্য থাকায় সেকশনের কাঠামো বদলানো যাবে না।", "Section structure is locked while members exist."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new SectionError(code, status, bn, en);
}

export function errorBody(code) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  return { error: { code, message: { bn, en } } };
}
