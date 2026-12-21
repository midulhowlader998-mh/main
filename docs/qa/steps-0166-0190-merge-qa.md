# ধাপ ১৬৬–১৯০ Coordinator merge QA

তারিখ: ২০২৬-১২-২১। পরিধি: অ্যাক্সেসিবিলিটি ভিত্তি (১৬৬–১৭০),
API চুক্তি (১৭১–১৭৫), তথ্য মডেল (১৭৬–১৮০), মাইগ্রেশন
(১৮১–১৮৫), উল্টো মাইগ্রেশন (১৮৬–১৯০) — পাঁচ বিষয়ের shared
wiring, OpenAPI, PROGRESS। Push করা হয়নি। গ্রাহক ০, আয় ০,
পাইলট ০।

## মডিউল পরীক্ষা (Coordinator নিজে চালিয়ে গোনা)

| বিষয় | ফল |
|---|---|
| অ্যাক্সেসিবিলিটি | ২১/২১ |
| API চুক্তি | ১৯/১৯ |
| তথ্য মডেল | ২৩/২৩ |
| মাইগ্রেশন | ২১/২১ |
| উল্টো মাইগ্রেশন | ৩৪/৩৪ |
| মোট | ১১৮/১১৮, ব্যর্থ ০ |

## Wiring সিদ্ধান্ত

- ১৫টি নতুন route, প্রতিটি ঠিক একবার (router ১১০৪ → ১১১৯),
  নতুন RBAC code যোগ হয়নি: অ্যাক্সেসিবিলিটি রিপোর্ট ১
  (`authenticated` gate + মডিউলের ভূমিকা যাচাই — platform_admin
  সব ভাড়াটে, tenant owner/admin শুধু session-বাঁধা নিজের
  ভাড়াটে, query-তে অন্য ভাড়াটে নামালে প্রত্যাখ্যান; দুই পাঠক
  দুই RBAC scope-এ বলে একক catalog code দুজনকে ঢুকতে দেয়
  না), API চুক্তি ৬ (versions GET/POST, publish, test-results
  GET/POST, openapi.json), তথ্য মডেল ২, মাইগ্রেশন অবস্থা ১,
  উল্টো মাইগ্রেশন ৫ (gate/plans/plan/drill/execute)। Route
  মডিউল নাম design/platform; ভুয়া accessibility/api-contract/
  data-model/migrations/rollback মডিউল নাম নেই। নতুন
  `design/index.js` ও `platform/migrations/index.js`
  namespace re-export registry-র noEntry ত্রুটি সারিয়েছে;
  `platform/index.js`-এ apiContract/dataModel/migrations যোগ।
  ওয়েব/মোবাইল catalog ৪৪ → ৪৫ (design যোগ, পর্দা UI-not-built
  সৎ, ভুয়া তথ্য নয়)।
- সংঘর্ষ ১ (OpenAPI): spec-এর `GET /api/openapi.json` জীবন্ত
  ops-gated route-table নথির (`GET /api/v1/openapi.json`,
  SEC-19) সঙ্গে সংঘর্ষে যেত। সিদ্ধান্ত: জীবন্ত route অক্ষত,
  চুক্তির নথি `GET /api/v1/developer/api-contract/openapi.json`
  — শুধু প্রকাশিত চুক্তি থেকে, খসড়া অদৃশ্য, কিছু প্রকাশিত না
  থাকলে সৎ ৪০৪। দুটি নথি গুলিয়ে যাওয়ার পথ নেই।
- সংঘর্ষ ২ (মাইগ্রেশন অবস্থা): ১৮১–১৮৫ ও ১৮৬–১৯০ দুটোই
  `GET /api/admin/migrations/status` ঘোষণা করেছিল। একটাই
  route, ভূমিকা-ভাগে: platform_admin দুই অংশই (migrations +
  rollback) পায়; QA (platform_ops) ও security_auditor
  (platform_auditor) শুধু rollback অংশ — migrations অংশ
  অনুপস্থিত, খালি বানিয়ে দাবি নয়। Gate
  `platform.audit.read`, সদস্য gate-এই ৪০৩।
- ভূমিকা মিল (নতুন code ছাড়া, gate প্রয়োজনীয় কিন্তু যথেষ্ট
  নয় — মডিউল আবার যাচাই করে): platform_admin =
  `platform.system.configure` ধারক; QA/qa_engineer =
  platform_ops (audit.read + reserved_names.manage, মহড়ার
  আগের মিল); security_auditor = platform_auditor
  (audit.export), drill/test-results gate পেরিয়ে মডিউলে
  প্রত্যাখ্যাত। Developer/architect ভূমিকা self-registered
  developer অ্যাকাউন্টে বাঁধা হয়নি — নিবন্ধন সবার জন্য খোলা
  বলে চুক্তি প্রকাশ/পরিকল্পনার ক্ষমতা সেখানে দিলে ক্ষমতা
  বেড়ে যেত; staff grant না থাকায় লেখক/পরিকল্পক লাইভে
  admin-only, সৎভাবে নথিভুক্ত। ফলে চুক্তির লেখক নিজের পাস
  নিজে লিখতে পারে না (QA ops আলাদা), পরীক্ষায় প্রমাণিত।

## বাঁধা বনাম আটকানো

- অ্যাক্সেসিবিলিটি: write route নেই, নিবন্ধন/পরীক্ষা host-only
  (`services.accessibility166`)। Default-এ কোনো পর্দা নিবন্ধিত
  নয় — রিপোর্ট সৎ `no_data`, ভুয়া "সব পাস" নয়। Merge
  পরীক্ষায় host নিবন্ধন + পরীক্ষার পর admin ও tenant owner
  দুজনেই passing রিপোর্ট পেয়েছে, অন্য ভাড়াটের নামে ৪০৩।
  আসল পর্দায় বাঁধা ও সহায়ক প্রযুক্তিতে যাচাই বাকি।
- API চুক্তি: default-এ কোনো সংস্করণ নিবন্ধিত নয় (তালিকা
  খালি, নথি ৪০৪)। জীবন্ত প্রবাহ প্রমাণিত: admin নিবন্ধন →
  খসড়া অদৃশ্য → QA run ছাড়া publish ৪০৯ → ops QA ফল →
  publish → নথিতে শুধু চুক্তির পথ। অন্য ভাড়াটের নামে QA ফল
  ৪০৩, body-র role উপেক্ষিত।
- তথ্য মডেল: শুধু পড়া, মূল ১০ টেবিল, valid। মডিউলের সৎ
  `migrationStatus: unknown/not_wired` এখন জীবন্ত উৎসে বাঁধা:
  উত্তর আসল মাইগ্রেশন অবস্থা (`empty`, গণনাসহ,
  source `platform/migrations`) ও পুনর্নির্মিত screen মডেল
  দেয়; উৎস পড়া ব্যর্থ হলে unknown-ই থাকে, বানানো হয় না।
  অন্য মডিউলের টেবিল-সংজ্ঞা নিবন্ধন বাকি।
- মাইগ্রেশন: apply-এর HTTP route নেই (host-only)। backupPort
  আসল ব্যাকআপ সার্ভিসে বাঁধা — অবস্থায় backup
  `not_verified` মাপা সত্য, দাবি নয়। audit/alert
  পর্যবেক্ষণ dashboard-এ যায় (বাইরের গন্তব্য আটকানো)।
  runnerPort default-এ বাঁধা হয়নি, কারণ দুটি: এই সার্ভিসের
  applied-প্রতিচ্ছবি `schema_migrations` থেকে এখনো seed হয়
  না (বাঁধলে দ্বৈত পরিকল্পনা), আর `packages/db` রানার
  backfill-এর `rowsAffected` ফেরত দেয় না (বাঁধলে সৎ
  backfill-ও ব্যর্থ দেখাত)। Host apply তাই সৎ
  `MIGRATION_RUNNER_NOT_CONFIGURED`-এ থামে, ভুয়া applied নয়
  — পরীক্ষায় প্রমাণিত।
- উল্টো মাইগ্রেশন: gate ও reversible পরিকল্পনা জীবন্ত
  (exact reverse order, body-র ভুয়া status উপেক্ষিত)।
  backupPort আসল ব্যাকআপ সার্ভিসে বাঁধা, কিন্তু manifest-এ
  migration version নেই বলে তথ্য-ক্ষতি/irreversible পরিকল্পনা
  সৎ `BACKUP_VERSION_MISMATCH`-এ থামবে। drill/executor/
  approval/audit port আটকানো: drill সৎ ৫০৩
  `DRILL_NOT_CONFIGURED` ও পরিকল্পনা অপরিবর্তিত, execute
  drill-gate-এই ৪০৯ — পরীক্ষা/অনুমোদন/অডিট ছাড়া ফেরতের
  দাবি নেই। ভুয়া port বসিয়ে drill → অনুমোদিত execute →
  verified succeeded ও idempotent replay-তে down দ্বিতীয়বার
  না চলা প্রমাণিত (wiring প্রমাণ, আসল ফেরত নয়)।

## Migration আবিষ্কার সংশোধন (pg-proof scope recount)

- আগের এক-স্তর scan দুই স্তর নিচের
  `platform/migrations/rollback/migrations` নীরবে বাদ দিত
  (৬২ scope গোনা হচ্ছিল, rollback ছাড়া) — আগের merge-এ
  সারানো একই শ্রেণির ফাঁক। আবিষ্কার এখন recursive: যেকোনো
  গভীরতায় `migrations/`-সহ ডিরেক্টরি scope, আর
  `platform/migrations` নিজেই মডিউল বলে তার ভেতরে নামা হয়
  (খাঁটি SQL-ফোল্ডারে নামা হয় না)। Recount: scope ৫৮ → ৬৩
  (৬২ মডিউল + platform সবার শেষে), migration ১৩৮ → ১৪৩,
  প্রতিটির down আছে, down-অনুপস্থিত ০। নতুন scope ৫টি:
  design-accessibility, platform-api-contract,
  platform-data-model, platform-migrations,
  platform-migrations-rollback। pg-proof পরীক্ষার গণনা ও
  header আপডেট। আসল PostgreSQL-এ প্রয়োগ এখনো প্রমাণিত নয়
  (fake-pool harness যুক্তি মাত্র)।

## গোনা ফল

- Merge regression আসল HTTP-তে ৫/৫
  (`apps/api/src/server/tests/steps-0166-0190-merge.test.js`):
  route/gate/anonymous, অ্যাক্সেসিবিলিটি scope ও তথ্য মডেল,
  চুক্তির পূর্ণ প্রবাহ, একীভূত অবস্থা ও সৎ ৫০৩, ভুয়া port-এ
  drill/execute। HTTP smoke: `/health` ২০০, নতুন admin পথ ও
  দুই openapi পথই anonymous-এ ৪০১।
- সংশ্লিষ্ট পুরনো স্যুট: pg-proof/openapi/আগের merge/wiring/
  নতুন merge এক চালানোয় ৪২/৪২; syntax ৯৯৫/৯৯৫ ফাইল parse।
- OpenAPI পুনরুৎপাদন: ১১১৯ operation (৬৩০ আসল schema,
  ৪৮৯ envelope-only), ৯৬৭ path, ৪৫ মডিউল; `openapi:check`
  drift নেই। নতুন ১৫ operation-এরই আসল schema override যোগ
  (envelope-only বাড়েনি)।
- পুরো রিপো `npm test` ৩১৫০/৩১৫০ পাস, ব্যর্থ ০ (আগের ভিত্তি
  ৩০২৭ + মডিউল ১১৮ + merge ৫); `npm run typecheck` ত্রুটি ০।
  প্রথম চালানোয় ১টি ব্যর্থ ছিল (ওয়েব UI-not-built তালিকায়
  design অনুপস্থিত) — তালিকা ঠিক করে পুরো রিপো আবার চালানো
  হয়েছে।

## প্রমাণিত নয় / আটকানো

- আসল PostgreSQL-এ migration প্রয়োগ ও RLS (৬৩ scope-এর
  pg-proof জীবন্ত চালানো বাকি), মাইগ্রেশন runner বাঁধা
  (applied seed + rowsAffected), বিচ্ছিন্ন drill পরিবেশ,
  executor/approval/audit ব্যবস্থা, ব্যাকআপ manifest-এ
  migration version, অ্যাক্সেসিবিলিটির আসল পর্দা-বাঁধন ও
  সহায়ক-প্রযুক্তি যাচাই, অন্য মডিউলের তথ্য-মডেল সংজ্ঞা,
  developer/architect staff grant, ওয়েব/মোবাইল পর্দা
  (catalog-এ নাম আছে, পর্দা UI-not-built), স্থায়ী সংগ্রহ
  (সব নতুন সার্ভিস স্মৃতিতে)। কোনোটিই পাস বলে চালানো হয়নি।
  গ্রাহক ০, আয় ০, পাইলট ০। Push করা হয়নি।
