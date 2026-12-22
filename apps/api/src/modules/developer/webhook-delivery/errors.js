// ধাপ ৬২১–৬২৫ ডেভেলপার ওয়েবহুক: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি
// দুই ভাষায়। ভিতরের বিবরণ (কোন ঠিকানা অভ্যন্তরীণ, অন্য ভাড়াটের
// অস্তিত্ব, গোপন মান) বার্তায় ফাঁস হয় না।
export class WebhookDeliveryError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en ?? "Webhook request could not be completed.");
    this.name = "WebhookDeliveryError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new WebhookDeliveryError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।", en: "The requested item was not found." },
  INVALID_URL: { bn: "ওয়েবহুকের ঠিকানা ঠিক নয়।", en: "The webhook URL is invalid." },
  INSECURE_URL: { bn: "ওয়েবহুকের ঠিকানা নিরাপদ (https) হতে হবে।",
    en: "The webhook URL must be secure (https)." },
  SSRF_BLOCKED: { bn: "এই ঠিকানায় ওয়েবহুক পাঠানো যাবে না।",
    en: "Webhooks cannot be sent to this address." },
  ENDPOINT_UNRESOLVABLE: { bn: "ঠিকানাটি যাচাই করা যায়নি; পরে আবার চেষ্টা করুন।",
    en: "The address could not be verified; please retry later." },
  INVALID_EVENT: { bn: "ঘটনার ধরন ঠিক নয়; তালিকার বাইরের বা ওয়াইল্ডকার্ড ঘটনা দেওয়া যায় না।",
    en: "Invalid event type; unknown or wildcard events are never accepted." },
  ENDPOINT_LIMIT: { bn: "সক্রিয় ওয়েবহুক ঠিকানার সীমা পূর্ণ; আগে একটি বন্ধ করুন।",
    en: "Active webhook endpoint limit reached; disable one first." },
  DUPLICATE_ENDPOINT: { bn: "একই ঠিকানা ও ঘটনায় ওয়েবহুক আগেই আছে।",
    en: "A webhook with the same URL and events already exists." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  ENDPOINT_DISABLED: { bn: "এই ওয়েবহুক ঠিকানা বন্ধ আছে; পাঠানো হয়নি।",
    en: "This webhook endpoint is disabled; nothing was sent." },
  PAYLOAD_TOO_LARGE: { bn: "ঘটনার তথ্য অতিরিক্ত বড়; ছোট করে পাঠান।",
    en: "The event payload is too large; send a smaller one." },
  FORBIDDEN_PAYLOAD_FIELD: { bn: "ঘটনার তথ্যে গোপন বা ব্যক্তিগত ক্ষেত্র পাঠানো যাবে না।",
    en: "Secret or personal fields must not be included in the event payload." },
  TRANSPORT_UNBOUND: { bn: "পাঠানোর ব্যবস্থা এখনো যুক্ত নয়; ঘটনা অপেক্ষমাণ আছে, পৌঁছেছে বলে ধরা হয়নি।",
    en: "Delivery transport is not connected yet; the event stays pending and is not counted as delivered." },
  SECRET_UNAVAILABLE: { bn: "স্বাক্ষরের গোপন তথ্য এখন পাওয়া যাচ্ছে না; পাঠানো হয়নি।",
    en: "The signing secret is unavailable right now; nothing was sent." },
  RATE_LIMITED: { bn: "হার-সীমা পেরিয়ে গেছে; কিছুক্ষণ পরে আবার চেষ্টা করুন।",
    en: "Rate limit exceeded; please retry later." },
  MODULE_DISABLED: { bn: "ওয়েবহুকের নতুন লেখা বন্ধ আছে; ঠিকানা বন্ধ করা তবু চলবে।",
    en: "New webhook writes are disabled; disabling an endpoint still works." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "ওয়েবহুক অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Webhook request could not be completed." };
