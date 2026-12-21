// Teacher-invitation errors (steps 226-230): stable code + HTTP status
// + bn/en message. Messages never carry tokens, other tenants' ids,
// or whether an email belongs to an existing account.
export class TeacherInvitationError extends Error {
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
  NOT_FOUND: [404, "আমন্ত্রণ পাওয়া যায়নি।", "Invitation not found."],
  METHOD_NOT_ALLOWED: [405, "এই পদ্ধতি চলবে না।", "Method not allowed."],
  VALIDATION: [422, "তথ্য ঠিক নেই।", "Invalid input."],
  DUPLICATE_PENDING: [409, "এই ব্যক্তির কাছে আগেই একটি অপেক্ষমাণ আমন্ত্রণ আছে; পুনঃপাঠান বা বাতিল করুন।", "A pending invitation for this person already exists; resend or revoke it."],
  ALREADY_MEMBER: [409, "এই ব্যক্তি আগেই এই প্রতিষ্ঠানের সদস্য।", "This person is already a member of this institution."],
  INVITATION_CLOSED: [409, "এই আমন্ত্রণ আর খোলা নেই।", "This invitation is no longer open."],
  INVITATION_EXPIRED: [410, "আমন্ত্রণের মেয়াদ শেষ; প্রশাসককে নতুন আমন্ত্রণ পাঠাতে বলুন।", "The invitation has expired; ask the admin to send a new one."],
  TOKEN_INVALID: [403, "আমন্ত্রণ-লিংকটি বৈধ নয়।", "The invitation link is not valid."],
  INVITEE_MISMATCH: [403, "এই আমন্ত্রণ অন্য ব্যক্তির জন্য; আমন্ত্রিত অ্যাকাউন্ট দিয়ে লগইন করুন।", "This invitation is for someone else; sign in with the invited account."],
  EMAIL_UNVERIFIED: [403, "আমন্ত্রিত ইমেইল যাচাই করা নেই; আগে ইমেইল যাচাই করুন।", "The invited email is not verified; verify it first."],
  INSTITUTION_INACTIVE: [409, "প্রতিষ্ঠানটি এখন সক্রিয় নয়; আমন্ত্রণ এগোনো যাবে না।", "The institution is not active; the invitation cannot proceed."],
  ROLE_NOT_INVITABLE: [403, "এই ভূমিকার আমন্ত্রণ এই পথে পাঠানো যাবে না।", "This role cannot be invited through this path."],
  MEMBERSHIP_LIMIT: [409, "একজন ব্যক্তির প্রতিষ্ঠান-সদস্যপদের সীমা পূর্ণ।", "This person has reached the institution-membership limit."],
  RESEND_LIMIT: [429, "পুনঃপাঠানোর সীমা পূর্ণ; নতুন আমন্ত্রণ তৈরি করুন।", "Resend limit reached; create a new invitation."],
  RESEND_TOO_SOON: [429, "একটু পরে আবার পুনঃপাঠান।", "Wait a little before resending."],
  IDEMPOTENCY_CONFLICT: [409, "একই চাবিতে ভিন্ন তথ্য পাঠানো হয়েছে।", "Same key sent with different data."],
  RATE_LIMITED: [429, "খুব বেশি অনুরোধ; একটু পরে চেষ্টা করুন।", "Too many requests; try again shortly."],
  AUDIT_UNAVAILABLE: [503, "অডিট লেখা যাচ্ছে না; বদল হয়নি।", "Audit unavailable; nothing was changed."],
};

export function fail(code) {
  const [status, bn, en] = M[code] ?? M.VALIDATION;
  throw new TeacherInvitationError(code, status, bn, en);
}

export function errorBody(code) {
  const [, bn, en] = M[code] ?? M.VALIDATION;
  return { error: { code, message: { bn, en } } };
}
