# ধাপ ১৮৬–১৯০ — উল্টো মাইগ্রেশন: Architect নকশা

## পরিধি ও সীমানা
নতুন আকারে সমস্যা হলে আগের আকারে ফেরার **পরীক্ষিত** পথ, আর যেখানে
ফেরা যায় না সেখানে ব্যাকআপ থেকে পুনরুদ্ধারের সৎ সিদ্ধান্ত। অন্তর্ভুক্ত:
প্রতিটি মাইগ্রেশনের উল্টো ধাপের release gate, তথ্য হারানোর ঝুঁকির
চিহ্ন, মহড়ায় (অনুলিপিতে) ফেরত যাচাই, অনুমোদন-বাঁধা প্রয়োগ ও ফেরতের
পর গণনা+মূল প্রবাহ পুনর্যাচাই। বাদ: তথ্য মুছে ফেলা বদলকে উল্টানো যায়
বলে দাবি, পরীক্ষা ছাড়া ফেরত, চলমান তথ্যে সরাসরি পরীক্ষা, caller-এর
পাঠানো কাঁচা SQL চালানো। কাজ শুধু
`apps/api/src/modules/platform/migrations/rollback/` ও এই বিষয়ের
তিনটি ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS, মূল
মাইগ্রেশন বিষয়ে (১৮১–১৮৫) হাত নয়। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`migration_rollback` apps/packages-এ **০টি** মিল; `platform/migrations/`
ডিরেক্টরিই ছিল না। বিভিন্ন মডিউলে `.down.sql` ফাইল আছে, কিন্তু উল্টো
পথের gate, ক্রম-বাঁধা পরিকল্পনা, মহড়া, অনুমোদন বা আংশিক-ফেরতের সৎ
রেকর্ড — কিছুই ছিল না। `schema_migrations`/`migration_runs` (১৮১–১৮৫)
ও `backup_artifacts` (১৫১–১৫৫) এই বিষয় তৈরি করে না; port দিয়ে পড়ে,
FK Coordinator ক্রম ঠিক করে যোগ করবে।

## অপরিবর্তনীয় নিয়ম (spec ১৮৬–১৯০)
1. **উল্টো পথ না থাকলে মাইগ্রেশন প্রকাশ পায় না** — ব্যতিক্রমে
   Architect-এর লিখিত কারণ + `restore_from_backup` সিদ্ধান্তসহ waiver।
   ধ্বংসাত্মক up বদল (drop/alter) down ধাপে ফেরে না: শ্রেণি
   `irreversible`, waiver ছাড়া gate আটকায়।
2. **উল্টালে কোন তথ্য হারাবে তা আগেই লেখা থাকে** — নতুন টেবিল/ক্ষেত্রে
   জমা নতুন সারি (`newRows`) down ধাপে হারাবেই; "ক্ষতি নেই" ঘোষণা
   হলে `LOSS_DECLARATION_MISMATCH`। ঘোষণাই না থাকলে
   `DATA_LOSS_UNDECLARED`। বাধা-লঙ্ঘন (`constraintViolations > 0`)
   থাকলে `CONSTRAINT_BLOCKS_ROLLBACK`।
3. **ফেরতের পর গণনা ও মূল প্রবাহ ফের যাচাই হয়** — সাফল্য যাচাই থেকে
   হিসাব হয়, দাবি থেকে নয়।

## সিদ্ধান্ত
- **শ্রেণিবিন্যাস:** `reversible` / `reversible_with_data_loss` /
  `irreversible`; পরিকল্পনার সিদ্ধান্ত `down_migration` অথবা
  `restore_from_backup` (একটি ধাপও irreversible হলে পুরো পরিকল্পনা
  restore পথে)।
- **ক্রম কঠোর:** শুধু প্রয়োগ-স্তূপের ওপর থেকে exact reverse order;
  caller-এর দেওয়া ক্রম মিল না হলে `ORDER_VIOLATION` (নীরবে ঠিক করা
  হয় না)। অপ্রয়োগিত লক্ষ্য `TARGET_NOT_APPLIED`, খালি ফেরত
  `NOTHING_TO_ROLLBACK`।
- **ব্যাকআপ বাধ্যতামূলক** তথ্য-ক্ষতি/irreversible হলে: যাচাই-পাস,
  encrypted, বর্তমান head সংস্করণে নেওয়া (`BACKUP_REQUIRED` /
  `BACKUP_NOT_VERIFIED` / `BACKUP_VERSION_MISMATCH`); port না থাকলে
  সৎ 503। DB স্তরেও CHECK: backup ছাড়া এমন পরিকল্পনা ঢুকবে না।
- **মহড়া ছাড়া আসল ফেরত নয়:** `copy-`/`drill-` পরিবেশ ছাড়া মহড়া
  নয় (`ENVIRONMENT_NOT_ISOLATED`); ধাপের ক্রম, ঘোষিত ক্ষতির বাইরে
  গণনা-হ্রাস/বৃদ্ধি/টেবিল-অনুপস্থিতি, মূল প্রবাহ — তিনটিই পাস লাগে।
  মহড়া plan-hash-এ বাঁধা; পরিকল্পনা বদলালে মহড়া অকার্যকর।
- **অনুমোদন:** execute শুধু `platform_admin`; অনুমোদন plan-hash-এ
  বাঁধা, অনুমোদনকারী ভিন্ন `architect`/`platform_admin`
  (`SELF_APPROVAL_FORBIDDEN`, DB CHECK-ও আছে)। তথ্য-ক্ষতি স্পষ্টভাবে
  মেনে নিতে হয় (`DATA_LOSS_NOT_ACKNOWLEDGED`)।
- **অডিট আগে:** audit লেখা না গেলে ফেরত শুরুই হয় না
  (`AUDIT_UNAVAILABLE`); audit port না থাকলে 503। ফেরতের নামে
  খতিয়ান/অডিট/অনুমতি/`schema_migrations` টেবিল ছোঁয়া gate-এই আটকায়
  (`PROTECTED_TARGET`), দুর্বল অনুমতি-আকারে ফেরা
  `PERMISSION_REGRESSION`।
- **আংশিক ফেরত সৎভাবে:** মাঝপথে ব্যর্থ হলে `partial_failed`,
  completed/remaining ধাপ, `alert`, fix-forward-or-restore নির্দেশনা;
  একই পরিকল্পনা অর্ধেক অবস্থার ওপর আবার চালানো যায় না। যাচাই ব্যর্থ
  হলে `verification_failed` — সফল নয়।
- **Port-ভিত্তিক, ভুয়া সফল নয়:** `backupPort`, `drillPort`,
  `executorPort` (applyDown/restoreFromBackup/verify),
  `approvalPort`, `auditPort` host দেয়; অনুপস্থিত হলে নির্দিষ্ট 503।
  Port-এর ত্রুটি-বার্তা (connection string থাকতে পারে) কখনো রেকর্ডে/
  উত্তরে যায় না। কাঁচা SQL caller থেকে নেওয়াই হয় না — down ধাপ
  reviewed artifact ref + checksum মাত্র; descriptor-এর অজানা field
  (sql/role/tenant/status) ফেলে দেওয়া হয়।
- **ভূমিকা:** gate developer/architect/admin; plan architect/admin;
  drill qa/admin; execute শুধু admin; পড়া admin/architect/qa/
  security_auditor। Actor host session থেকে; body/query-র ভূমিকা/
  ভাড়াটে উপেক্ষা। প্ল্যাটফর্ম-স্তরের কাজ, ভাড়াটের তথ্য নেই।
  Drill/execute আলাদা rate-limit bucket (ঘণ্টায় ১০), একসঙ্গে একটি
  execute, idempotency key-তে একই run ফেরত, ভিন্ন payload-এ সংঘর্ষ।

## API ও পর্দা (ধাপ ১৮৮)
`GET /api/admin/migrations/status` (spec),
`POST /api/admin/migrations/rollback/gate|plans`,
`GET …/plans/{id}`, `POST …/plans/{id}/drill|execute` — pure handler;
shared wiring/OpenAPI Coordinator-এর, wired না হওয়া পর্যন্ত live দাবি
নয়। পর্দা: অ্যাডমিন মাইগ্রেশন অবস্থা + ফেরতের ফলাফল, বাংলা/ইংরেজি
দুই লেবেল, ঘোষিত তথ্য-ক্ষতির সতর্কতা সবসময় দৃশ্যমান, touch target
≥৪৪px, রং-মাত্র নয় পাঠ্য লেবেল।

## তথ্য মডেল
`migration_rollback_plans`, `migration_rollback_steps`,
`migration_rollback_runs` — RLS forced, app role-এর permissive policy
নেই; run→plan `ON DELETE RESTRICT` (ইতিহাস মোছা যায় না)। নিজের
down migration শুধু নিজের তিন টেবিল ফেলে, নিজেই
`reversible_with_data_loss` হিসেবে চিহ্নিত।
