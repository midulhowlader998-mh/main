export class ProposalError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = "ProposalError";
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new ProposalError(code, message, status, details);
};

/** bn/en user-facing text for every error code this module can raise. */
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  CONTACT_LEAK: {
    bn: "নিয়োগের আগে বাইরের যোগাযোগের তথ্য বা লিংক দেওয়া যাবে না।",
    en: "Outside contact details or links are not allowed before hiring.",
  },
  NOT_FOUND: { bn: "প্রস্তাব পাওয়া যায়নি।", en: "Proposal not found." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  JOB_NOT_OPEN: { bn: "কাজটি এখন প্রস্তাবের জন্য খোলা নয়।", en: "This job is not open for proposals." },
  OWN_JOB: { bn: "নিজের কাজে প্রস্তাব দেওয়া যাবে না।", en: "You cannot propose on your own job." },
  DUPLICATE_PROPOSAL: {
    bn: "এই কাজে আপনার একটি সক্রিয় প্রস্তাব ইতিমধ্যে আছে।",
    en: "You already have a live proposal on this job.",
  },
  MILESTONE_SUM_MISMATCH: {
    bn: "মাইলফলকগুলোর যোগফল মোট মূল্যের সমান হতে হবে।",
    en: "Milestone amounts must sum exactly to the total.",
  },
  RATE_LIMITED: { bn: "খুব বেশি চেষ্টা হয়েছে; পরে আবার চেষ্টা করুন।", en: "Too many attempts; please try again later." },
  SPAM_DETECTED: { bn: "একই লেখা বারবার পাঠানো যাবে না।", en: "The same text cannot be sent repeatedly." },
  INVALID_STATE: { bn: "প্রস্তাবের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This action is not allowed in the proposal's current state." },
  VERSION_CONFLICT: { bn: "প্রস্তাব বদলে গেছে; আবার দেখে সিদ্ধান্ত নিন।", en: "The proposal changed; review it again before deciding." },
  PROPOSAL_EXPIRED: { bn: "প্রস্তাবের মেয়াদ শেষ।", en: "This proposal has expired." },
  ESCROW_UNAVAILABLE: {
    bn: "এসক্রো সেবা যুক্ত নেই, তাই বাছাই সম্পন্ন হয়নি।",
    en: "Escrow is not connected, so acceptance has not completed.",
  },
  ESCROW_NOT_HELD: {
    bn: "এসক্রোতে টাকা আটকানো নিশ্চিত হয়নি, তাই বাছাই সম্পন্ন হয়নি।",
    en: "The escrow hold was not confirmed, so acceptance has not completed.",
  },
  ACCEPT_IN_PROGRESS: { bn: "বাছাই প্রক্রিয়াধীন আছে।", en: "An acceptance is already in progress." },
  JOB_PORT_UNAVAILABLE: { bn: "কাজের তথ্য যাচাই করা যাচ্ছে না।", en: "Job details cannot be verified right now." },
  MODULE_DISABLED: { bn: "প্রস্তাব সেবা বন্ধ আছে।", en: "Proposals are currently disabled." },
  CONSENT_REQUIRED: { bn: "চুক্তির শর্তে সম্মতি দিতে হবে।", en: "Consent to the contract terms is required." },
});
