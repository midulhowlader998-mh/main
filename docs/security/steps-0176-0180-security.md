# ধাপ ১৭৬–১৮০ — তথ্য মডেল: Security

পরীক্ষা: `apps/api/src/modules/platform/data-model/tests/
security.test.js` — **৯/৯ পাস** (মোট ২৩/২৩-এর অংশ)।

## হুমকি ধরে যাচাই
- **ভাড়াটে পরিচয় ছাড়া টেবিলে তথ্য মেশা:** tenant scope-এ
  tenant_id/সূচি/RLS ছাড়া নিবন্ধন প্রত্যাখ্যান, registry
  অপরিবর্তিত (১০টিই থাকে)। ভাড়াটে→ভাড়াটে FK-তে
  sameTenant ঘোষণা সরালে যাচাইয়ে ধরা
  (`tenant_fk_not_same_tenant`)।
- **বাধা না থাকায় ঋণাত্মক ব্যালেন্স:** wallet থেকে
  non-negative বাধা সরালে প্রত্যাখ্যান; অর্থ float করলে
  float+money দুই কারণেই প্রত্যাখ্যান।
- **খতিয়ান/অডিট বদলে হিসাব মেলানো:** ledger/audit-কে soft
  delete বানানোর চেষ্টা দুই নিয়মেই আটকায়; deletePlan
  সবসময় never; migration-এও CHECK বাধা
  (`append_only → delete_rule='never'`, ledger/audit নামে
  একই বাধা)।
- **প্রয়োজনের বেশি ব্যক্তিগত তথ্য:** plaintext `password`
  ক্ষেত্র নিষিদ্ধ; উদ্দেশ্য/মেয়াদ ছাড়া sensitive PII
  প্রত্যাখ্যান; মূল মডেলের প্রতিটি PII ক্ষেত্রে উদ্দেশ্য ও
  মেয়াদ গুনে মেলানো।
- **ভুয়া সংজ্ঞা বসানো / অনুমতি বাড়ানো:** write পথ নেই
  (POST/PUT/PATCH/DELETE সব 405, admin হলেও); query-তে
  role/tenantId বসিয়ে member-এর পড়া 403, উত্তরে টেবিলের
  নামও ফাঁস নয়।
- **ভেতরের বিবরণ ফাঁস:** ত্রুটি-বার্তায় পথ/SQL/password/hash/
  stack নেই; bn+en দুটোই থাকে।
- **নিবন্ধিত সংজ্ঞা বদলে ফেলা:** admin-এর পাওয়া অনুলিপি
  বদলালেও registry অক্ষত (structuredClone + freeze)।
- **Migration স্থির পাঠ:** `model_registry` entity unique,
  hash আকার বাধা, ২ টেবিলেই RLS ENABLE+FORCE, down-এ দুটিই
  drop।

## সৎ সীমা
জীবন্ত PostgreSQL-এ RLS/migration প্রমাণ হয়নি (স্থির পাঠ +
কোড-স্তরের পরীক্ষা)। হার-সীমা shared স্তরের (ধাপ ১৪১–১৪৫),
এই মডিউলে আলাদা করে বাঁধা হয়নি। অন্য মডিউলের টেবিলগুলো
নিবন্ধিত না হওয়া পর্যন্ত তাদের ভাড়াটে-বিচ্ছিন্নতা এই
যাচাইকারীর আওতায় আসে না — Coordinator/host নিবন্ধন বাকি।
গ্রাহক ০, আয় ০, পাইলট ০।
