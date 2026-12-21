# ধাপ ৩৪৬–৩৫০ — ছাত্র ড্যাশবোর্ড: Architect নকশা

গ্রাহক ০, আয় ০, পাইলট ০। মডিউল:
`apps/api/src/modules/learning/student-dashboard/` (নতুন, বিচ্ছিন্ন;
বিদ্যমান learning মডিউল অপরিবর্তিত)। Routes factory তৈরি, shared
router/OpenAPI-তে **wired নয়** — Coordinator wiring করবেন।
মূল প্রশ্ন: "এখন কী করব" — প্রতিটি কার্ড সেই উত্তর দেবে।

## মূল নিয়ম (ব্যর্থতা আগে)

- প্রতিটি সংখ্যা কেবল বাঁধা source port থেকে আসবে। Core
  `enrollments` port না বাঁধা/ব্যর্থ হলে সৎ আটকানো
  `503 SOURCE_UNAVAILABLE` — ভুয়া খালি ড্যাশবোর্ড নয়।
- Optional widget port (`progress`, `streak`, `mistakes`,
  `languagePath`) না বাঁধা/ব্যর্থ/অবৈধ হলে কেবল সেই কার্ড
  সংখ্যাহীন `blocked`, বাকি লোড হয়, view-এ `partial: true`।
  পুরোনো তথ্য নতুন বলে দেখানো হয় না; snapshot কখনো fresh
  হিসেবে পরিবেশিত হয় না, প্রতিটি read port থেকে পুনঃগণনা।
- পরের পাঠ কেবল শিক্ষার্থীর নিজের অসম্পন্ন, চলমান কোর্সের আসল
  অসম্পন্ন পাঠ থেকে। সম্পন্ন কোর্স আবার শুরু বলে দেখানো হয়
  না; সম্পন্ন পাঠ পরামর্শে আসে না; বিজ্ঞাপন/sponsored স্লট
  আকারেই নেই। বাছাই: চলমান কোর্স আগে, তারপর সাম্প্রতিক
  কার্যকলাপ, তারপর courseId — নির্ধারিত ও পরীক্ষাযোগ্য।
- কোনো কোর্স না থাকলে সৎ খালি অবস্থা ও শুরু করার পথ; সব
  সম্পন্ন হলে সেই অবস্থাই; চলমান কোর্সে পরের পাঠ না থাকলে
  সৎ `blocked` কার্ড, অনুমানে পাঠ বানানো নয়।
- অন্য শিক্ষার্থীর তথ্য কখনো মেশে না: port অন্য learner-এর
  সারি ফেরত দিলে তা ফেলে গণনা করা হয় (`droppedRows`)।
  Ranking/শ্রেণি-গড়/সহপাঠীর ক্ষেত্র whitelist-এ ফেলে দেওয়া
  হয় — schedule-এ ranking অনুমোদিত নয়, তাই suppression-এর
  প্রশ্নই নেই, ক্ষেত্রটাই নেই।
- অবৈধ সারি (completed > total, খারাপ শিরোনাম/সংখ্যা) মেরামত
  না করে ফেলা হয়; শতাংশ কেবল বাঁধা সংখ্যা থেকে, মোট ০ হলে
  `percent: null`। Status দাবি ও গণনা বিরোধে গণনাই জেতে।
- শিক্ষার্থী কেবল নিজেরটা। অভিভাবক কেবল বাঁধা
  `guardianLinks` port-এ যাচাইকৃত সংযোগে summary-রূপ (সমষ্টি ও
  কোর্স-অগ্রগতি; ভুলের খাতা/ভাষা-পথ কার্ড ও পরের পাঠের বিবরণ
  নেই); port না বাঁধা হলে সৎ ৫০৩। শিক্ষক/admin/ops এই
  ব্যক্তিগত পর্দা দেখবে না।
- Audit hook বাঁধা থাকলে প্রতিটি read নথিভুক্ত; ব্যর্থ হলে
  fail-closed ৫০৩। না বাঁধা থাকলে view-এ `audit: "unbound"`
  সৎভাবে লেখা থাকে।
- শিশুর তথ্য সর্বনিম্ন: নাম, যোগাযোগ, বয়স, ছবি, যন্ত্র —
  কোনো ক্ষেত্রই নেওয়া/রাখা/দেখানো হয় না।

## তথ্য মডেল

Schedule-এর টেবিলই: `student_dashboard_cache` (এক গণনার সঞ্চিত
রূপ, দ্বিতীয় সত্য নয়), `next_lesson_suggestions` (append-only;
sponsored reason মানই নেই), `student_widgets` (কেবল layout
পছন্দ, সংখ্যা কখনো নয়), `enrollment_summaries`, সঙ্গে
`student_dashboard_audit`। প্রতিটি সারিতে `tenant_id` +
`learner_id`, RLS enable+force (scoped policy Coordinator
wiring-এ যোগ করবেন)। Migration আসল PostgreSQL-এ এখনো চালানো
হয়নি — সৎ আটকানো।

## API চুক্তি

Schedule-এর তিন পথই, নতুন পথ যোগ হয়নি:
`GET /api/dashboard/student`, `GET /api/dashboard/student/next`,
`GET /api/dashboard/student/courses` (`?format=screen&locale=bn|en`
পর্দা-রূপ)। Actor/tenant/role কেবল host session থেকে;
query-র tenant/role/সংখ্যা-দাবি whitelist-এ ফেলে দেওয়া হয়।
`learnerId` কেবল বাতিল/scope-যাচাইয়ের জন্য পাস হয়। ত্রুটি:
স্থিতিশীল code + bn/en বার্তা, সারির তথ্য ছাড়া।

## পর্দা

মূল ড্যাশবোর্ড, আমার কোর্সের তালিকা, পরের পাঠের কার্ড — একই
view থেকে render, তাই পর্দা ও API-র সংখ্যা মেলে। bn/en, সৎ
খালি/সব-সম্পন্ন/আংশিক-আটকানো অবস্থা, অবস্থা লেখা হিসেবে,
≥44px স্পর্শ-লক্ষ্য, ছোট পর্দায় wrap, সব মান HTML-escape।

## Wiring নির্দেশ (Coordinator)

1. `learning/index.js`-এ export যোগ করে registry-তে নথিভুক্ত
   করুন; `createStudentDashboardRoutes(service)` shared router-এ
   বসান ও OpenAPI হালনাগাদ করুন।
2. `new StudentDashboardService({ enrollments, progress, streak,
   mistakes, languagePath, guardianLinks, auditSink })` — আসল
   port বাঁধুন; না বাঁধলে core ৫০৩ ও widget কার্ড আটকানোই
   থাকবে (সেটাই সঠিক)।
3. Migration চালিয়ে `app.tenant_id`-ভিত্তিক scoped RLS policy
   যোগ করুন ও আসল PostgreSQL-এ বিচ্ছিন্নতা প্রমাণ করুন।

## আটকানো (সৎ)

আসল PostgreSQL/RLS প্রমাণ, আসল source port-এর আচরণ, shared
wiring/OpenAPI, আসল যন্ত্রে পর্দা যাচাই — কোনোটিই হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।

## Wiring অবস্থা (merge)

Shared wiring হয়েছে (`wiring-steps-0341-0365.js`, merge QA
`docs/qa/steps-0341-0365-merge-qa.md`): enrollments/progress/
streak/mistakes/languagePath/guardianLinks আসল store-এ বাঁধা
(অভিভাবক শুধু যাচাই-করা সংযোগে), audit chain বাঁধা। আসল
PostgreSQL migration/RLS প্রমাণিত নয়।
