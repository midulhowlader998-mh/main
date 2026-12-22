// ধাপ ৬৭৬–৬৮০ প্লাগইন ছাঁচ: সব ত্রুটি-বার্তা বাংলা ও ইংরেজিতে।
// ভিতরের বিবরণ (অন্য ভাড়াটের অস্তিত্ব, হ্যান্ডলারের ভিতরের ত্রুটি)
// বার্তায় ফাঁস হয় না।
export class PluginTemplatesError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en
      ?? "Plugin template request could not be completed.");
    this.name = "PluginTemplatesError"; this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new PluginTemplatesError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।",
    en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।",
    en: "This field must not be submitted." },
  CODE_NOT_ALLOWED: { bn: "সার্ভারে চালানোর মতো কোড জমা দেওয়া যায় না; শুধু ঘোষণামূলক ছাঁচ চলবে।",
    en: "Executable code cannot be submitted; only declarative templates are allowed." },
  INVALID_MANIFEST: { bn: "ছাঁচের ঘোষণা ঠিক আকারে দিন।",
    en: "The template manifest format is invalid." },
  CAPABILITY_NEVER: { bn: "এই ক্ষমতা কখনো দেওয়া হয় না।",
    en: "This capability is never granted." },
  CAPABILITY_UNKNOWN: { bn: "অজানা ক্ষমতা ঘোষণা করা যাবে না।",
    en: "Unknown capabilities cannot be declared." },
  CAPABILITY_NOT_DECLARED: { bn: "ছাঁচ এই ক্ষমতা ঘোষণা করেনি।",
    en: "The template did not declare this capability." },
  CAPABILITY_NOT_GRANTED: { bn: "সাইট মালিক এই ক্ষমতার সম্মতি দেননি।",
    en: "The site owner has not consented to this capability." },
  ATTESTATION_REQUIRED: { bn: "মৌলিক কাজের ঘোষণা ও উৎস-বিবরণ বাধ্যতামূলক।",
    en: "An original-work attestation and source declaration are required." },
  COPY_HOLD: { bn: "মৌলিকত্ব যাচাই শেষ না হলে এই ছাঁচ অনুমোদিত হবে না।",
    en: "This template cannot be approved until the originality check is cleared." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।",
    en: "You are not allowed to do this." },
  SELF_REVIEW: { bn: "নিজের ছাঁচ নিজে পর্যালোচনা করা যাবে না।",
    en: "You cannot review your own template." },
  NOT_FOUND: { bn: "চাওয়া ছাঁচ বা ইনস্টলেশন পাওয়া যায়নি।",
    en: "The requested template or installation was not found." },
  NOT_PUBLISHED: { bn: "প্রকাশিত না হলে ছাঁচ বসানো বা থেকে নতুন ছাঁচ বানানো যাবে না।",
    en: "Unpublished templates cannot be installed or instantiated." },
  TEMPLATE_YANKED: { bn: "এই সংস্করণ প্রত্যাহার করা হয়েছে; আহ্বান চলবে না।",
    en: "This version has been yanked; invocation is blocked." },
  CONSENT_REQUIRED: { bn: "ক্ষমতার তালিকা দেখে মালিকের স্পষ্ট সম্মতি লাগবে।",
    en: "Explicit owner consent to the capability list is required." },
  HANDLER_UNBOUND: { bn: "এই হ্যান্ডলার হোস্টে যুক্ত নয়, তাই আহ্বান চালানো যায়নি।",
    en: "This handler is not bound on the host, so the invocation cannot run." },
  HANDLER_FAILED: { bn: "প্লাগইন ব্যর্থ হয়েছে; মূল সাইট ঠিক আছে।",
    en: "The plugin failed; the main site is unaffected." },
  CIRCUIT_OPEN: { bn: "বারবার ব্যর্থ হওয়ায় এই ইনস্টলেশন নিজে থেকে বন্ধ হয়ে গেছে।",
    en: "Repeated failures auto-disabled this installation." },
  INSTALLATION_DISABLED: { bn: "এই সাইটে প্লাগইন বন্ধ আছে।",
    en: "The plugin is disabled on this site." },
  PAYLOAD_TOO_LARGE: { bn: "পাঠানো তথ্য সীমার চেয়ে বড়।",
    en: "The submitted payload is too large." },
  OUTPUT_INVALID: { bn: "প্লাগইনের উত্তর গ্রহণযোগ্য আকারে নেই।",
    en: "The plugin output is not in an acceptable form." },
  QUOTA_EXCEEDED: { bn: "নির্ধারিত সীমা শেষ।",
    en: "The configured limit has been reached." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ বাধ্যতামূলক।",
    en: "A reason is mandatory." },
  DUPLICATE: { bn: "এই নামে ছাঁচ ইতিমধ্যে আছে।",
    en: "A template with this slug already exists." },
  VERSION_IMMUTABLE: { bn: "এই সংস্করণ ইতিমধ্যে আছে; বদলানো যাবে না।",
    en: "This version already exists and cannot be changed." },
  VERSION_NOT_NEWER: { bn: "নতুন সংস্করণ আগের সব সংস্করণের চেয়ে বড় হতে হবে।",
    en: "A new version must be greater than every existing version." },
  IDEMPOTENCY_CONFLICT: { bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার করা যায় না।",
    en: "The same idempotency key cannot be reused for a different request." },
  MODULE_DISABLED: { bn: "নতুন লেখা বন্ধ আছে; বন্ধ করা ও প্রত্যাহার তবু চলবে।",
    en: "New writes are disabled; disabling and yanking still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "প্লাগইন ছাঁচের অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Plugin template request could not be completed." };
