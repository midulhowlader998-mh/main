# ধাপ ১৯৬–২০০ — গোপন তথ্য সুরক্ষা: Security

পরীক্ষা: `secrets/tests/security.test.js` **১০/১০ পাস**; QA-র
১৬টিসহ মোট ২৬/২৬। সব আক্রমণ সরাসরি API/service ডেকে, পর্দা
এড়িয়ে।

## হুমকি অনুযায়ী ফল
- **অ্যাডমিন পর্দা/API দিয়ে মান পড়া:** admin, auditor, developer,
  tenant_admin, actor-ছাড়া — ৪টি পথের কোনো উত্তরেই মান নেই;
  status মান পড়েই না (`describe` শুধু, পরীক্ষায় `read` ডাক ০)।
  মান পাওয়ার একমাত্র পথ server-internal `resolveForServer`,
  তাও শুধু ঘোষিত consumer মডিউলের জন্য; মান-পড়ার API পথই নেই।
- **ভূমিকা/ভাড়াটে বদলে চেষ্টা:** body/query-তে
  `role: platform_admin`/`tenantId` বসিয়েও developer rotate
  পায়নি (403); actor শুধু host session থেকে। প্ল্যাটফর্ম-স্তরের
  তথ্য, ভাড়াটের কোনো সারি নেই; DB-তে RLS forced, permissive
  policy নেই (আসল PostgreSQL-এ যাচাই আটকানো — নিচে দেখুন)।
- **অনুরোধে মান ঢোকানো:** `value`/`token`/nested `apiKey`
  ক্ষেত্র থাকলেই 400 `SECRET_VALUE_IN_REQUEST`; মান গ্রহণ, লগ
  বা উত্তরে প্রতিধ্বনি — কোনোটাই হয় না।
- **লগ/ত্রুটি দিয়ে ফাঁস:** ত্রুটি-বার্তা স্থির; vault port-এর
  কাঁচা ত্রুটি (ভেতরের ঠিকানাসহ) উত্তরে আসে না; access log-এ
  মান-ক্ষেত্রই নেই (DB schema-তেও নয়); `redact()` আসল মান ও
  bearer pattern মুছে দেয় (পরীক্ষিত)।
- **কোডের ইতিহাসে চাবি:** `scanForLeaks` private-key block,
  bearer, JWT, password-সহ connection string, api-key/password/
  token assignment ও বর্তমান আসল মানের হুবহু উপস্থিতি ধরে;
  ফলাফলে শুধু `{path,label}` — মিলে-যাওয়া লেখা কখনো নয়।
  Placeholder/env-রেফারেন্স ফাঁস নয়। এই মডিউলের নিজের ৫টি JS
  ফাইল scan-এ পরিষ্কার; repo-র `tools/secret_scan.py`-তেও
  ১১ ফাইলে ০ finding। Vault অনুপলব্ধ হলে scan `incomplete` —
  পরিষ্কার বলে দাবি হয় না।
- **ফাঁস হওয়া চাবির অপব্যবহার:** জরুরি ঘূর্ণনে পুরোনো সংস্করণ
  আগে revoke + `isValid=false` যাচাই; তারপর পুরোনো সংস্করণের
  অনুরোধ প্রত্যাখ্যান (grace নেই)। সাধারণ ঘূর্ণনেও সম্পন্নের পর
  পুরোনো প্রত্যাখ্যান।
- **এক পরিবেশের চাবি অন্য পরিবেশে:** রেফারেন্স
  `vault://<env>/<service>/<NAME>` হুবহু বাঁধা (DB CHECK-ও);
  একই মান দুই পরিবেশে বসালে resolve আটক
  (`ENVIRONMENT_KEY_REUSE`), মান ফেরত যায় না।
- **অপব্যবহারের হার:** rotate ঘণ্টায় ১০/actor (১১তম আটক,
  পরীক্ষিত), scan ঘণ্টায় ২০/actor; একই চাবিতে একসঙ্গে একটি
  ঘূর্ণন; idempotency-key ভিন্ন payload-এ সংঘর্ষ। Audit আগে —
  audit না গেলে ঘূর্ণন শুরুই নয়।

## প্রমাণিত নয় / আটকানো
আসল vault/provider-এর revoke/verify আচরণ, আসল PostgreSQL-এ
RLS/CHECK, shared wiring-এর পর live পথ — এই পরিবেশে প্রমাণিত
নয়, port-ভিত্তিক পরীক্ষা পর্যন্তই প্রমাণ। ফাঁস-scan pattern-
ভিত্তিক: অজানা আকারের চাবি ধরার নিশ্চয়তা নেই (আসল মানের হুবহু
মিল ধরা হয়)। গ্রাহক ০, আয় ০, পাইলট ০।
