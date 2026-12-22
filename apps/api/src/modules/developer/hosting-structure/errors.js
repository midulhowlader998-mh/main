// ধাপ ৬৬১–৬৬৫ হোস্টিং কাঠামো: সব ত্রুটি-বার্তা বাংলা ও ইংরেজি
// দুই ভাষায়। ভিতরের বিবরণ (অন্য ভাড়াটের অস্তিত্ব, পোর্টের
// ভিতরের অবস্থা) বার্তায় ফাঁস হয় না।
export class HostingStructureError extends Error {
  constructor(code, status = 400, details = undefined) {
    super(ERROR_TEXT[code]?.en
      ?? "Hosting structure request could not be completed.");
    this.name = "HostingStructureError"; this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, status = 400, details) => {
  throw new HostingStructureError(code, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।",
    en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।",
    en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।",
    en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "চাওয়া তথ্য পাওয়া যায়নি।",
    en: "The requested item was not found." },
  INVALID_STRUCTURE: { bn: "কাঠামোর ঘোষণা ঠিক আকারে দিন।",
    en: "The structure declaration format is invalid." },
  INVALID_QUOTA: { bn: "সম্পদের সীমা অনুমোদিত পরিসরে দিন।",
    en: "Resource quotas must be within the allowed range." },
  QUOTA_EXCEEDED: { bn: "সম্পদের সীমা ছাড়িয়ে গেছে।",
    en: "The resource quota would be exceeded." },
  INVALID_DOMAIN: { bn: "ডোমেইনের নাম ঠিক আকারে দিন।",
    en: "The domain name format is invalid." },
  DOMAIN_TAKEN: { bn: "এই ডোমেইন অন্য কোথাও বাঁধা আছে।",
    en: "This domain is bound elsewhere." },
  INVALID_VERSION: { bn: "সংস্করণের আকার ঠিক নয়; বড়.মাঝারি.ছোট আকারে দিন।",
    en: "The version format is invalid; use major.minor.patch." },
  INVALID_FINGERPRINT: { bn: "বিষয়বস্তুর আঙুলের ছাপ ঠিক আকারে দিন।",
    en: "The content fingerprint format is invalid." },
  FINGERPRINT_CONFLICT: { bn: "একই সংস্করণে ভিন্ন বিষয়বস্তু বসানো যায় না।",
    en: "Different content cannot be placed under the same version." },
  INVALID_STATE: { bn: "বর্তমান অবস্থায় এই কাজ করা যাবে না।",
    en: "This cannot be done in the current state." },
  REASON_REQUIRED: { bn: "কারণ বাধ্যতামূলক।",
    en: "A reason is mandatory." },
  IDEMPOTENCY_CONFLICT: { bn: "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার করা যায় না।",
    en: "The same idempotency key cannot be reused for a different request." },
  DOMAIN_PORT_UNBOUND: { bn: "ডোমেইন যাচাই সেবা যুক্ত নয়, তাই যাচাই হয়নি; বাঁধন অপেক্ষমাণ আছে।",
    en: "The domain verification service is not connected, so nothing was verified; the binding stays pending." },
  DOMAIN_NOT_VERIFIED: { bn: "ডোমেইন যাচাই হয়নি, তাই এই কাজ করা যাবে না।",
    en: "The domain is not verified, so this cannot be done." },
  SSL_PORT_UNBOUND: { bn: "SSL সেবা যুক্ত নয়, তাই সনদ দেওয়া হয়নি; অনুরোধ অপেক্ষমাণ আছে।",
    en: "The SSL service is not connected, so no certificate was issued; the request stays pending." },
  VERIFICATION_FAILED: { bn: "ডোমেইন যাচাই মেলেনি; বাঁধন অপেক্ষমাণ আছে।",
    en: "Domain verification did not match; the binding stays pending." },
  SSL_FAILED: { bn: "SSL সনদ দেওয়া যায়নি; অনুরোধ অপেক্ষমাণ আছে।",
    en: "The SSL certificate could not be issued; the request stays pending." },
  MODULE_DISABLED: { bn: "নতুন লেখা বন্ধ আছে; নিরাপত্তার পথ তবু চলবে।",
    en: "New writes are disabled; safety paths still work." },
});
export const errorMessages = (code) =>
  ERROR_TEXT[code] ?? { bn: "হোস্টিং কাঠামোর অনুরোধ সম্পন্ন করা যায়নি।",
    en: "Hosting structure request could not be completed." };
