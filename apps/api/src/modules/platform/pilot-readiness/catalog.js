// ধাপ ৮০১ প্রস্তুতি-তালিকার নির্দিষ্ট বাধ্যতামূলক শর্ত। তালিকা
// কোডে বাঁধা: কর্মী শর্ত যোগ/বাদ দিয়ে গেট হালকা করতে পারে না।
export const CHECKLIST_ITEMS = Object.freeze([
  { key: "identity_roles", nameBn: "পরিচয় ও ভূমিকা", nameEn: "Identity and roles" },
  { key: "tenant_isolation", nameBn: "ভাড়াটে বিচ্ছিন্নতা", nameEn: "Tenant isolation" },
  { key: "mail_honest_state", nameBn: "মেইল সৎ অবস্থা", nameEn: "Honest mail state" },
  { key: "audit_log", nameBn: "অডিট লগ", nameEn: "Audit log" },
  { key: "feature_flag_kill_switch", nameBn: "বৈশিষ্ট্য-পতাকা ও কিল-সুইচ", nameEn: "Feature flag and kill switch" },
  { key: "consent_bilingual", nameBn: "দ্বিভাষিক সম্মতিপত্র", nameEn: "Bilingual consent text" },
  { key: "support_contact", nameBn: "সহায়তার যোগাযোগ", nameEn: "Support contact" },
  { key: "evidence_plan", nameBn: "প্রমাণ সংগ্রহের পরিকল্পনা", nameEn: "Evidence collection plan" },
].map(Object.freeze));
export const CHECKLIST_KEYS = Object.freeze(
  CHECKLIST_ITEMS.map((i) => i.key));
export const itemByKey = (key) =>
  CHECKLIST_ITEMS.find((i) => i.key === key) ?? null;
