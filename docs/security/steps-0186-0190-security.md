# ধাপ ১৮৬–১৯০ — উল্টো মাইগ্রেশন: Security যাচাই

পরীক্ষা: `rollback/tests/security.test.js` — **১০/১০ পাস**
(মোট তালিকা ৩৪/৩৪)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি service/API
স্তরে চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ১৯০)
- **ফেরতের নামে খতিয়ান/অডিট মোছা — আটকানো।** down ধাপের target
  `audit_log`, `ledger_entries`, `rbac_permissions`,
  `schema_migrations`, `user_roles` হলে gate-এ `PROTECTED_TARGET`;
  ধ্বংসাত্মক up বদলেও একই। DB-তে run→plan `ON DELETE RESTRICT`,
  RLS forced ও app role-এর কোনো permissive policy নেই।
- **পুরোনো দুর্বল আকারে ফিরে অনুমতি ফাঁক — আটকানো।** change বা down
  ধাপে `weakensPermissions` থাকলেই `PERMISSION_REGRESSION`, পরিকল্পনাই
  তৈরি হয় না।
- **অনুমোদন ছাড়া ফেরত — আটকানো।** অনুমোদন না থাকলে/অস্বীকৃত হলে
  `APPROVAL_INVALID`; অন্য পরিকল্পনার hash-এ বাঁধা অনুমোদন অকার্যকর;
  নিজের ফেরত নিজে অনুমোদন `SELF_APPROVAL_FORBIDDEN` (সঠিক hash
  হলেও; DB CHECK `approved_by <> requested_by`-ও আছে)। অনুমোদন
  port না থাকলে 503, executor চলে না।
- **ফেরতের লগে গোপন তথ্য — নেই।** Port-এর ত্রুটি-বার্তা (পরীক্ষায়
  connection-string-সহ) রেকর্ড/উত্তরে যায় না, শুধু স্থির code;
  waiver কারণে `password=` জাতীয় লেখা থাকলে waiver অসম্পূর্ণ ধরা
  হয়; ব্যাকআপের checksum উত্তরে ফেরত যায় না, শুধু artifact id।
- **ভূমিকা বদল / অন্য ভাড়াটের পরিচয় — আটকানো।** body/query-তে
  `role: platform_admin`, `tenantId`, `accountId` বসিয়েও tenant_admin
  execute/status দুটোতেই 403; actor না থাকলে 401। Actor শুধু host
  session থেকে।
- **কাঁচা SQL ঢোকানো — অসম্ভব।** descriptor-এ `sql`/`downSql`/down-এর
  ভেতরে `sql` পাঠালে অজানা field ফেলে দেওয়া হয়, রেকর্ডে থাকে না;
  down ধাপ শুধু reviewed artifact ref + checksum।
- **অডিট ছাড়া ধ্বংসাত্মক কাজ — আটকানো।** audit লেখা ব্যর্থ হলে
  `AUDIT_UNAVAILABLE` ও executor একবারও চলে না; audit port অনুপস্থিত
  হলে 503।
- **বারবার চেষ্টা — হার সীমা।** execute ঘণ্টায় ১০টির পর
  `RATE_LIMITED` (429); drill-এর bucket আলাদা। একসঙ্গে একটির বেশি
  execute চলে না; idempotency key ভিন্ন payload-এ সংঘর্ষ।

## সৎ সীমা
অনুমোদন/অডিট/executor port-এর আসল বাঁধন Coordinator-এর; এখানে
চুক্তি ও আক্রমণ-প্রতিরোধ যুক্তি প্রমাণিত, আসল PostgreSQL-এ ফেরত
প্রয়োগ নয়। Wired না হওয়া পর্যন্ত live দাবি নেই।
