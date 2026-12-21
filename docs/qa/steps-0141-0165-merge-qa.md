# ধাপ ১৪১–১৬৫ Coordinator merge QA

তারিখ: ২০২৬-১২-২১। পরিধি: হার সীমা (১৪১–১৪৫), পর্যবেক্ষণ
(১৪৬–১৫০), ব্যাকআপ (১৫১–১৫৫), পুনরুদ্ধার মহড়া
(১৫৬–১৬০), ত্রুটি বার্তা (১৬১–১৬৫) — পাঁচ বিষয়ের shared wiring,
OpenAPI, PROGRESS। Push করা হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল পরীক্ষা (Coordinator নিজে চালিয়ে গোনা)

| বিষয় | ফল |
|---|---|
| হার সীমা | ২২/২২ |
| পর্যবেক্ষণ | ২৫/২৫ |
| ব্যাকআপ | ২০/২০ |
| পুনরুদ্ধার মহড়া | ২৬/২৬ |
| ত্রুটি বার্তা | ২৪/২৪ |
| মোট | ১১৭/১১৭, ব্যর্থ ০ |

## Wiring সিদ্ধান্ত

- ১২টি নতুন route, প্রতিটি ঠিক একবার, বিদ্যমান RBAC catalog gate-এ
  (নতুন code যোগ হয়নি): হার সীমা ২ (`GET/PATCH
  /api/v1/admin/rate-limits[/:id]`, `platform.system.configure`),
  পর্যবেক্ষণ ৩ (health/errors `platform.audit.read`, alerts
  `platform.system.configure`), ব্যাকআপ ৩ (run/runs/verify,
  `platform.system.configure`; download/delete route নেই),
  পুনরুদ্ধার মহড়া ৩ (POST `platform.system.configure`, GET
  তালিকা/বিস্তারিত `platform.audit.read`), ত্রুটি catalog ১
  (`GET /api/v1/admin/errors/catalog`,
  `platform.system.configure`, read-only)। Route মডিউল নাম
  platform/observability/backup-এর ভেতরে; ভুয়া rate-limit/
  restore-drill/errors মডিউল নাম নেই। নতুন
  `apps/api/src/modules/platform/index.js` namespace re-export
  registry-র noEntry ত্রুটি সারিয়েছে (আগে readiness লাল ছিল)।
- ভূমিকা মিল (নতুন RBAC code ছাড়া): system.configure ধারক =
  platform_admin; পর্যবেক্ষণে platform_ops = operations,
  platform_auditor gate পেরিয়ে মডিউলে প্রত্যাখ্যাত (নকশা অনুযায়ী);
  মহড়া পাঠে platform_auditor = security_auditor, platform_ops =
  qa_engineer। Tenant প্রসঙ্গ platform পর্দায় জোর করে null।
- ওয়েব/মোবাইল module catalog-এ platform/observability/backup যোগ
  (৪১ → ৪৪); ওয়েব পর্দা এখনো তৈরি নয় — UI-not-built সৎ, ভুয়া
  তথ্য নয়।

## হার সীমা দ্বৈত-গণনা মেলানো

- শ্রেণি-স্তরই এক কর্তৃপক্ষ: login subject+IP, search/upload/
  payment/general user/tenant/IP। একই মাত্রা দুই নিয়মে গোনা হয়
  না: login ও login/MFA পথে সার্ভারের auth-strict bucket ও
  declared identity IP bucket চাপা থাকে (শ্রেণি-স্তর চালু থাকলে)।
- যা থাকে: সব পথে global per-IP ও per-account সমষ্টি ছাদ (404/
  401 বন্যা শ্রেণি-স্তর দেখে না), sso/webhook/slug/invite strict
  bucket, নিবন্ধনের declared ১০/ঘণ্টা সীমা (আলাদা কঠোর নীতি),
  বাকি credential পথে auth-strict। স্বাক্ষর-যাচাই ওয়েবহুক শ্রেণি-
  স্তর থেকে ছাড় — per-provider strict bucket-ই তার কর্তৃপক্ষ।
- পরীক্ষা বিন্দু: routing/auth/permission/CSRF-এর পরে, body
  parse-এর আগে; ঠিক login route body parse-এর পরে subject+IP
  একবার গোনে। `rateLimit.enabled=false` হলে শ্রেণি-স্তরও বন্ধ,
  চাপা bucket ফিরে আসে, admin route `middlewareEnabled:false`
  বলে সৎ। Shared store একই (database mode-এ PostgreSQL);
  `steps141:` namespace, cost-aware store-এ এক hit, unit store-এ
  cost-বার hit (upload খরচ কম গোনা হয় না)। PostgreSQL store-এ
  cost সমর্থন যোগ (`supportsCost`, খালি জানালায় বড় প্রথম hit
  পুরো গোনা)।
- জীবন্ত প্রমাণ: ভুল login-এ store hit ঠিক ৩টি (global ১ +
  শ্রেণি subject/IP ২; auth-strict/declared hit নেই); একই
  subject-এর ১০টি চেষ্টা handler-এ পৌঁছায়, পরেরটি ৪২৯ — details-এ
  শুধু `retryAfterSeconds`, guidance-এ সেকেন্ড, bucket-এর নাম
  ফাঁস নেই; অন্য subject একই IP থেকে তখনো পৌঁছায়।

## পর্যবেক্ষণ, ব্যাকআপ, মহড়া, ত্রুটি — বাঁধা বনাম আটকানো

- পর্যবেক্ষণ probe আসল: api (উত্তর দিচ্ছে), database (PostgreSQL
  থাকলে live check, না থাকলে degraded), mail (provider না থাকলে
  degraded, send_failed হলে down), backup (port+verified না হলে
  degraded), rate-limit (বন্ধ হলে degraded)। Health পাঠে probe
  তাজা চলে; request/error/latency সমষ্টি ও 5xx ঘটনা app pipeline
  hook থেকে আসে (OPTIONS ও /health বাদ)। Default অবস্থা কখনো
  ভুয়া healthy নয়। notify/audit port আটকানো — সতর্কতা
  `not_configured`, পাঠানো বলে দাবি নেই। Revenue/customers
  metric প্রত্যাখ্যান।
- ব্যাকআপ port (source/storage/key) আটকানো: run সৎ ৫০৩
  `BACKUP_SOURCE_NOT_CONFIGURED`, ব্যর্থ run নথিভুক্ত, সতর্কতা
  পর্যবেক্ষণ dashboard-এ পৌঁছায় (বাইরের গন্তব্য আটকানো)।
  Scheduler default নেই; host interval দিলে তবেই। ভুয়া port
  বসিয়ে পরীক্ষায় run → awaiting_verification → verify →
  verified প্রমাণিত (wiring প্রমাণ, আসল ব্যাকআপ নয়)।
- মহড়া: backupPort আসল ব্যাকআপ সার্ভিসে বাঁধা (আসল যাচাই অবস্থা/
  checksum/fileCount), কিন্তু manifest-এ tableCounts/
  migrationVersion নেই — verified ব্যাকআপেও সৎ ৪০৯
  `BACKUP_MANIFEST_INCOMPLETE`, সংখ্যা বানানো হয়নি। Restore
  পরিবেশ আটকানো: POST সৎ ৫০৩ `RESTORE_NOT_CONFIGURED`, কোনো
  মহড়া নথি তৈরি হয় না। পূর্ণ ভুয়া manifest+restore port-এ
  মহড়া passed (wiring প্রমাণ মাত্র)।
- ত্রুটি catalog (২৬ code, bn+en title/message/guidance সম্পূর্ণ)
  প্রতিটি catalog-জানা API ত্রুটির খামে জীবন্ত: title, guidance,
  retryable, প্রয়োজনে fields/retryAfterSeconds/localeFallback;
  অজানা code নিজের code/message রাখে, UNKNOWN_ERROR-এ ভাঁজ হয়
  না। Success পতাকা যোগ হয়নি।

## Migration আবিষ্কার সংশোধন

- `discoverMigrationPlan` nested submodule migration (platform/
  rate-limit, platform/restore-drill, platform/errors সহ আগের
  billing-invoices, payments-webhooks ইত্যাদি) নীরবে বাদ দিত।
  এখন এক স্তর নিচে খোঁজে: scope ৪২ → ৫৮, migration ১৩৮, প্রতিটির
  down আছে, platform সবার শেষে। আসল PostgreSQL-এ প্রয়োগ এখনো
  প্রমাণিত নয় (fake-pool harness যুক্তি মাত্র)।

## গোনা ফল

- Merge regression আসল HTTP-তে ৫/৫
  (`apps/api/src/server/tests/steps-0141-0165-merge.test.js`):
  route/gate/anonymous, admin প্রবাহ, জীবন্ত হার সীমা ও দ্বৈত-
  গণনা নেই, store adapter cost, ভুয়া port-এ ব্যাকআপ/মহড়া।
- সংশ্লিষ্ট পুরনো স্যুট: wiring/openapi/rate-limit-wave21/login/
  security ৬৪/৬৪; postgres-wiring/passkey/invite/infra ৩০/৩০;
  pg-proof ৪/৪; আগের merge (১১৬–১৪০) ৩/৩।
- OpenAPI পুনরুৎপাদন: ১১০৪ operation (৬১৫ আসল schema, ৪৮৯
  envelope-only), ৯৫৪ path, ৪৪ মডিউল; `openapi:check` drift নেই।
  ErrorEnvelope-এ নতুন ঐচ্ছিক ক্ষেত্র নথিভুক্ত।
- পুরো রিপো `npm test` ৩০২৭/৩০২৭ পাস, ব্যর্থ ০;
  `npm run typecheck` ত্রুটি ০।

## প্রমাণিত নয় / আটকানো

- আসল PostgreSQL-এ migration প্রয়োগ ও RLS, বহু-instance হার
  সীমা (shared-store code পথ আছে, জীবন্ত প্রমাণ নেই), আসল ব্যাকআপ
  source/storage/key ও scheduler, বাইরের সতর্কতা গন্তব্য ও
  platform audit chain, বিচ্ছিন্ন restore পরিবেশ ও manifest-এর
  tableCounts/migrationVersion, পর্যবেক্ষণ/নিয়মের স্থায়ী সংগ্রহ,
  catalog-এর DB sync, ওয়েব/মোবাইল পর্দা (catalog-এ নাম আছে,
  পর্দা UI-not-built)। কোনোটিই পাস বলে চালানো হয়নি।
  গ্রাহক ০, আয় ০, পাইলট ০। Push করা হয়নি।
