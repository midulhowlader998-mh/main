export class PluginSandboxError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "PluginSandboxError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new PluginSandboxError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  CODE_NOT_ALLOWED: { bn: "সার্ভারে চালানোর মতো কোড জমা দেওয়া যায় না; শুধু ঘোষণামূলক প্লাগইন চলবে।", en: "Executable code cannot be submitted; only declarative plugins run." },
  CAPABILITY_NEVER: { bn: "এই ক্ষমতা কখনো দেওয়া হয় না।", en: "This capability is never granted." },
  CAPABILITY_UNKNOWN: { bn: "অজানা ক্ষমতা ঘোষণা করা যাবে না।", en: "Unknown capabilities cannot be declared." },
  CAPABILITY_NOT_DECLARED: { bn: "প্লাগইন এই ক্ষমতা ঘোষণা করেনি।", en: "The plugin did not declare this capability." },
  CAPABILITY_NOT_GRANTED: { bn: "সাইট মালিক এই ক্ষমতার অনুমতি দেননি।", en: "The site owner has not granted this capability." },
  CAPABILITY_EXPANSION: { bn: "নতুন সংস্করণে ক্ষমতা বাড়াতে আবার পর্যালোচনা ও মালিকের অনুমতি লাগবে।", en: "Expanded capabilities need fresh review and owner consent." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "প্লাগইন বা ইনস্টলেশন পাওয়া যায়নি।", en: "The plugin or installation was not found." },
  NOT_REVIEWED: { bn: "পর্যালোচনায় অনুমোদিত না হলে প্লাগইন চালু করা যাবে না।", en: "Unreviewed plugins cannot be enabled." },
  PLUGIN_DISABLED: { bn: "প্লাগইন বন্ধ আছে; আহ্বান চলবে না।", en: "The plugin is disabled; invocation is blocked." },
  INSTALLATION_DISABLED: { bn: "এই সাইটে প্লাগইন বন্ধ আছে।", en: "The plugin is disabled on this site." },
  CIRCUIT_OPEN: { bn: "বারবার ব্যর্থ হওয়ায় প্লাগইন নিজে থেকে বন্ধ হয়ে গেছে।", en: "Repeated failures auto-disabled this plugin." },
  HANDLER_UNBOUND: { bn: "এই হ্যান্ডলার হোস্টে যুক্ত নয়, তাই আহ্বান চালানো যায়নি।", en: "This handler is not bound on the host, so the invocation cannot run." },
  HANDLER_FAILED: { bn: "প্লাগইন ব্যর্থ হয়েছে; মূল সাইট ঠিক আছে।", en: "The plugin failed; the main site is unaffected." },
  INVOCATION_TIMEOUT: { bn: "প্লাগইন নির্ধারিত সীমার মধ্যে শেষ হয়নি; থামিয়ে দেওয়া হয়েছে।", en: "The plugin exceeded its run budget and was stopped." },
  PAYLOAD_TOO_LARGE: { bn: "পাঠানো তথ্য সীমার চেয়ে বড়।", en: "The submitted payload is too large." },
  OUTPUT_TOO_LARGE: { bn: "প্লাগইনের উত্তর সীমার চেয়ে বড়; গ্রহণ করা হয়নি।", en: "The plugin output is too large and was rejected." },
  OUTPUT_INVALID: { bn: "প্লাগইনের উত্তর গ্রহণযোগ্য আকারে নেই।", en: "The plugin output is not in an acceptable form." },
  QUOTA_EXCEEDED: { bn: "এই ইনস্টলেশনের আহ্বানের সীমা শেষ।", en: "This installation has reached its invocation quota." },
  CONCURRENCY_LIMIT: { bn: "একসঙ্গে অনেক আহ্বান চলছে; পরে চেষ্টা করুন।", en: "Too many concurrent invocations; try again later." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  DUPLICATE: { bn: "এই নামে প্লাগইন ইতিমধ্যে আছে।", en: "A plugin with this slug already exists." },
  MODULE_DISABLED: { bn: "প্লাগইন স্যান্ডবক্সের নতুন লেখা বন্ধ আছে; বন্ধ করা তবু চলবে।", en: "New plugin-sandbox writes are disabled; disabling still works." },
});
export const errorMessages = (code) => ERROR_TEXT[code] ?? { bn: "প্লাগইন স্যান্ডবক্সের কাজ করা যায়নি।", en: "The plugin sandbox operation could not be completed." };
