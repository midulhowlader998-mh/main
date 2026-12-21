# ধাপ ৩৩৬–৩৪০ — অভিভাবক সংযোগ: Security

পরীক্ষা: `safety/guardian-link/tests/security.test.js`
**৮/৮ পাস** (মোট ১৬/১৬, `node --test`)। আটকানো অপব্যবহার-চেষ্টা
গণনা: নিচের ৮টি পরীক্ষায় সব চেষ্টা আটকানো; খোলা পথ ০।
গ্রাহক ০, আয় ০, পাইলট ০।

## চালানো অপব্যবহার-চেষ্টা (সব আটকানো)

- **জোর করে সংযোগ:** admin/owner/ops/teacher সংকেত তৈরি,
  অনুরোধ, গ্রহণ, ছিন্ন, তালিকা — সব `FORBIDDEN`; admin কেবল
  বিতর্কে access log, ops তাও নয়।
- **দাবি দিয়ে প্রবেশ:** session-এ `linkedChildIds` দাবি বা
  অপেক্ষমাণ অনুরোধ — সন্তান-তালিকা খালি, access-check
  `NOT_FOUND`; কেবল সক্রিয় সংযোগই প্রবেশ দেয়।
- **অন্য tenant-এর তথ্য:** অন্য tenant-এর আমন্ত্রণ/সংযোগ/
  তালিকা/নথি/audit অদৃশ্য বা `NOT_FOUND`।
- **সংকেত ফাঁস:** plaintext/hash দৃশ্য, তালিকা, audit, access
  log ও ত্রুটিতে যায় না; ভুল সংকেত গণনা, বন্ধ ও rate limit
  (accept-বন্যা আটকানো)।
- **Mass assignment:** body-র role/tenant/status/basis/
  জন্মতারিখ/ইমেইল/ফোন ফেলে দেওয়া হয়; actor কেবল host
  session থেকে।
- **প্রমাণ অপব্যবহার:** evidence ref কেবল safety officer-এর
  দৃশ্যে; port না বাঁধা/ব্যর্থ/অসত্য ফলে যাচাই হয় না, সংযোগ
  হয় না — ভুয়া সাফল্য নেই।
- **অখণ্ডতা:** audit hook ব্যর্থ হলে বদল rollback (গ্রহণ/ছিন্ন
  হয় না) ও প্রবেশ fail-closed।
- **View-only সীমা:** জমা/সম্পাদনা/বার্তা/অর্থ/মুছে ফেলা —
  সব `VIEW_ONLY` ও access log-এ বাতিল হিসেবে নথিভুক্ত।

## আটকানো (সৎ)

Migration আসল PostgreSQL-এ চালিয়ে RLS প্রমাণ করা হয়নি।
Evidence/document port ও profile port বাঁধা নেই বলে সেই
পথের আসল আচরণ অপ্রমাণিত ও সৎভাবে আটকানো (503/অস্পষ্ট
পরিচয়)। Shared wiring হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## Coordinator merge হালনাগাদ (ধাপ ৩১৬–৩৪০)

Coordinator merge-এ `safety/guardian-link` বিজয়ী (১৬/১৬); সংঘর্ষের `safety/parent-link` (১৩/১৩) রিপোর বাইরে `retired-duplicates-316-340/safety-parent-link`-এ সংরক্ষিত, তার নকশা নথিও সেখানে। ১৫টি পথ `/api/v1/guardian/*`-এ wired, gate `tenant.resource.read`, audit chain বাঁধা (action dot-নামে), সক্রিয় সংযোগ এই চক্রের সব guardian-প্রবেশে verified প্রমাণ। `evidencePort` বাঁধা নয় — প্রমাণ-পথ সৎ ৫০৩; safety_officer self-registered অ্যাকাউন্টে বাঁধা নয়। বিস্তারিত `docs/qa/steps-0316-0340-merge-qa.md`।
গ্রাহক ০, আয় ০, পাইলট ০।
