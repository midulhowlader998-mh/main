export class MiniAppPermissionError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "MiniAppPermissionError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new MiniAppPermissionError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  CODE_NOT_ALLOWED: { bn: "সার্ভারে চালানোর মতো কোড জমা দেওয়া যায় না; শুধু ক্ষমতা ঘোষণা চলবে।", en: "Executable code cannot be submitted; only capability declarations are accepted." },
  CAPABILITY_NEVER: { bn: "এই ক্ষমতা কখনো দেওয়া হয় না।", en: "This capability is never granted." },
  CAPABILITY_UNKNOWN: { bn: "অজানা ক্ষমতা ঘোষণা করা যাবে না।", en: "Unknown capabilities cannot be declared." },
  CAPABILITY_NOT_DECLARED: { bn: "মিনি-অ্যাপ এই ক্ষমতা ঘোষণা করেনি, তাই অনুমতি দেওয়া যাবে না।", en: "The mini-app did not declare this capability, so it cannot be granted." },
  CAPABILITY_NOT_GRANTED: { bn: "আপনি এই ক্ষমতার অনুমতি দেননি।", en: "You have not granted this capability." },
  PURPOSE_REQUIRED: { bn: "প্রতিটি ক্ষমতার উদ্দেশ্য সহজ ভাষায় লিখতে হবে।", en: "Each capability needs a plain-language purpose." },
  HIGH_RISK_CONFIRMATION_REQUIRED: { bn: "উচ্চ ঝুঁকির অনুমতিতে বাড়তি নিশ্চিতকরণ লাগবে।", en: "High-risk permissions need extra confirmation." },
  GRANT_EXPIRED: { bn: "এই অনুমতির ডাক-সীমা শেষ; আবার অনুমতি দিতে হবে।", en: "This grant has reached its call limit; consent is needed again." },
  RECONSENT_REQUIRED: { bn: "নতুন সংস্করণে ক্ষমতা বেড়েছে; আবার সম্মতি দিতে হবে।", en: "The new version expanded capabilities; fresh consent is required." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "মিনি-অ্যাপ বা বসানো পাওয়া যায়নি।", en: "The mini-app or installation was not found." },
  NOT_REVIEWED: { bn: "পর্যালোচনায় অনুমোদিত না হলে মিনি-অ্যাপ বসানো যাবে না।", en: "Unreviewed mini-apps cannot be installed." },
  APP_DISABLED: { bn: "মিনি-অ্যাপ বন্ধ আছে; ডাক চলবে না।", en: "The mini-app is disabled; calls are blocked." },
  INSTALLATION_DISABLED: { bn: "এই বসানো বন্ধ আছে।", en: "This installation is disabled." },
  HANDLER_UNBOUND: { bn: "এই হ্যান্ডলার হোস্টে যুক্ত নয়, তাই ডাক চালানো যায়নি।", en: "This handler is not bound on the host, so the call cannot run." },
  HANDLER_FAILED: { bn: "মিনি-অ্যাপের ডাক ব্যর্থ হয়েছে; মূল ব্যবস্থা ঠিক আছে।", en: "The mini-app call failed; the main system is unaffected." },
  PAYLOAD_TOO_LARGE: { bn: "পাঠানো তথ্য সীমার চেয়ে বড়।", en: "The submitted payload is too large." },
  OUTPUT_INVALID: { bn: "মিনি-অ্যাপের উত্তর গ্রহণযোগ্য আকারে নেই।", en: "The mini-app output is not in an acceptable form." },
  QUOTA_EXCEEDED: { bn: "এই বসানোর সংরক্ষণের সীমা শেষ।", en: "This installation has reached its storage limit." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the current state." },
  DUPLICATE: { bn: "এই নামে মিনি-অ্যাপ ইতিমধ্যে আছে।", en: "A mini-app with this slug already exists." },
  MODULE_DISABLED: { bn: "মিনি-অ্যাপ অনুমতির নতুন লেখা বন্ধ আছে; প্রত্যাহার ও বন্ধ করা তবু চলবে।", en: "New mini-app permission writes are disabled; revoking and disabling still work." },
});
export const errorMessages = (code) => ERROR_TEXT[code] ?? { bn: "মিনি-অ্যাপ অনুমতির কাজ করা যায়নি।", en: "The mini-app permission operation could not be completed." };
