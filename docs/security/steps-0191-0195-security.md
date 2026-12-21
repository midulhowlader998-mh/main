# ধাপ ১৯১–১৯৫ — বন্ধ সুইচ: Security যাচাই

পরীক্ষা: `kill-switch/tests/security.test.js` — **৯/৯ পাস**
(মোট তালিকা ২৭/২৭)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি service/API
স্তরে চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ১৯৫)
- **সুইচ বদলে নিরাপত্তা পথ খুলে দেওয়া — অসম্ভব।** `auth.login`,
  `security.mfa`, `rbac.permissions`, `audit.log`, `session.check`,
  `rate-limit.global`, `payments.webhook-verify`,
  `tenant-isolation.check` — ৮টি নামের প্রতিটিতে নিবন্ধন, বদল ও
  মূল্যায়ন তিনটিই `SECURITY_FLAG_FORBIDDEN`; `security` category-ও
  আটক। DB-তেও category ও key-নামের CHECK আছে।
- **অন্য ভাড়াটের সুবিধা বন্ধ করে ক্ষতি — আটকানো।** সাধারণ সদস্য ও
  ভাড়াটে-অ্যাডমিন নিজের ভাড়াটের জন্যও বদলাতে পারে না (403);
  অন্য ভাড়াটের লক্ষ্যে চেষ্টাও 403। শুধু platform_admin পারে, আর
  তখন বদলের রেকর্ডে লক্ষ্য ভাড়াটে ও বদলকারী থাকে; ক্ষতিগ্রস্ত
  ভাড়াটে সৎ বার্তা দেখে, ভেতরের কারণ নয়।
- **বদলের রেকর্ড মুছে ফেলা — কোনো পথ নেই।** DELETE/PUT/POST সব
  405; service-এ delete পদ্ধতিই নেই; ফেরত দেওয়া রেকর্ড copy —
  বদলালে ভেতরের অবস্থা বদলায় না। DB-তে `flag_changes` →
  `feature_flags` `ON DELETE RESTRICT`, RLS forced, app role-এর
  permissive policy নেই।
- **সাধারণ সদস্যের সুইচ বদলানো — আটকানো।** member/tenant_admin
  403, actor ছাড়া 401; body/query-তে `role: platform_admin` বা
  অন্যের `accountId` বসিয়েও PATCH ও তালিকা দুটোতেই 403। Actor শুধু
  host session থেকে।
- **গোপন তথ্য ফাঁস — নেই।** কার্যকর অবস্থায় কারণ, বদলকারী, অন্য
  ভাড়াটের ব্যতিক্রম — কিছুই নেই; কারণে `api_key=...` জাতীয় লেখা
  থাকলে বদলই প্রত্যাখ্যান; audit port-এর ত্রুটি-বার্তা (পরীক্ষায়
  connection-string-সহ) উত্তরে/রেকর্ডে যায় না।
- **বারবার চেষ্টা — হার সীমা।** নিষিদ্ধ চেষ্টাসহ বদলের চেষ্টা
  ঘণ্টায় সীমার পর `RATE_LIMITED` (429)। বিকৃত চাবি/scope/ভাড়াটে
  পরিচয় প্রত্যাখ্যান, অবস্থা অক্ষত; নিবন্ধনে পাঠানো ভুয়া
  enabled/version/override ফেলে দেওয়া হয়।

## সৎ সীমা
অডিট port ও প্রতিটি সুবিধার কোডে guard বাঁধা Coordinator-এর;
এখানে চুক্তি ও আক্রমণ-প্রতিরোধ যুক্তি প্রমাণিত, আসল PostgreSQL-এ
প্রয়োগ নয়। Wired না হওয়া পর্যন্ত live দাবি নেই।
