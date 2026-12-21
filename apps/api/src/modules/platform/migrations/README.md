# platform/migrations — মাইগ্রেশন (ধাপ ১৮১–১৮৫)

তথ্যভাণ্ডারের আকার বদল নিরাপদ ক্রমে: একবারই প্রয়োগ ও রেকর্ড,
যোগ→পূরণ→বাধা আলাদা রানে, ব্যাকআপ যাচাই ছাড়া প্রয়োগ নয়,
অপরীক্ষিত মাইগ্রেশন মূল পরিবেশে নয়, ব্যর্থ হলে থামা ও সৎ অবস্থা।

আসল DDL রানার বিদ্যমান `packages/db` (`runMigrations`) — এই
মডিউল দ্বিতীয় রানার নয়, তার ওপরের নিরাপত্তা-দরজা ও রেকর্ড স্তর।
Host `runnerPort.apply({scope, environment, planHash, migrations})`
বাঁধবে (রিপোর্টে `appliedNow`, backfill-এ `rowsAffected` লাগবে)
এবং `backupPort.latestVerified()`।

- `policy.js` — SQL স্থির যাচাই: পর্যায়-নিয়ম (expand শুধু যোগ,
  backfill শুধু রূপান্তর+গণনা-ঘোষণা, contract শুধু বাধা/মোছা),
  `DROP TABLE`/`TRUNCATE`/RENAME/DO-EXECUTE সবসময় ব্লক, অনুমতি-
  টেবিল/GRANT/ভূমিকা ঘোষণা ছাড়া ব্লক, গোপন/ব্যক্তিগত আক্ষরিক
  মান ব্লক, function body-ও স্ক্যান হয়।
- `service.js` — `plan()` (dry, staff ভূমিকা), host-only `apply()`
  (`platform_admin`/`system`): drift/unknown/ক্রম-উল্টো/দ্বৈত ব্লক,
  ব্যাকআপ (verified+সতেজ) ও Architect পর্যালোচনা (নিজে নয়,
  planHash মিলিয়ে) production/staging-এ, অনুলিপি-পরীক্ষার প্রমাণ
  production-এ, অনুমতি-বদলে Security পর্যালোচনা, contract-এ
  পুরোনো-তথ্য লঙ্ঘন ০-এর precheck, রূপান্তর গণনা মেলানো,
  মাঝপথে ব্যর্থ/গণনা-অমিলে `failed` রেকর্ড + scope halt +
  সতর্কবার্তা + bn/en পরের পথ, admin স্বীকারে halt খোলে।
  পুনঃচালনা `up-to-date` (রানার ডাকাই হয় না)।
- `routes.js` — `GET /api/admin/migrations/status` (শুধু
  `platform_admin`, শুধু পড়া)। Apply-এর HTTP পথ নেই ইচ্ছে করেই।
- `screen.js` — অবস্থা ও প্রকাশ-ফলাফল পর্দা-মডেল: bn/en,
  loading/খালি/ত্রুটি/অফলাইন/সফল/ব্যর্থ/থামানো আলাদা, ৪৪px,
  `role=status|alert`, রঙ-শুধু নয়।
- `migrations/` — `migration_runs` (RLS FORCE, service-role only;
  ব্যর্থ/আটকানো রানে error_code বাধ্যতামূলক, applied রানে
  applied=planned বাধ্যতামূলক)। `schema_migrations` বিদ্যমান
  রানারের টেবিল, ছোঁয়া হয়নি। Scope: `platform_migrations`।
- `rollback/` সমান্তরাল বিষয়ের (১৮৬–১৯০), এই মডিউলের নয়;
  তাই এখানে `index.js` নেই — প্রবেশপথ `service.js`/`routes.js`/
  `screen.js`/`policy.js`/`errors.js`, Coordinator বাঁধবে।

## সৎ সীমা
জীবন্ত PostgreSQL-এ migration চালানো হয়নি (স্থির পাঠ: ১ টেবিল,
RLS FORCE)। রানার/ব্যাকআপ পোর্ট, shared wiring/OpenAPI/PROGRESS
ও আসল পর্দায় বাঁধা Coordinator-এর; এখনো live নয়। SQL নীতি
স্থির যাচাই — contract কোন কলাম মুছছে তা subject-এর সঙ্গে
মেলানো হয় না, সেটা পর্যালোচনার দায়িত্ব। গ্রাহক ০, আয় ০, পাইলট ০।
