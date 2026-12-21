# ধাপ ২৪১–২৬৫ Coordinator merge QA

পরিধি: উপস্থিতি (২৪১–২৪৫), ভর্তি (২৪৬–২৫০), ফি
(২৫১–২৫৫), নোটিশ (২৫৬–২৬০), পরীক্ষা (২৬১–২৬৫) — পাঁচ
বিষয়ের shared wiring, pg-proof পুনঃগণনা, OpenAPI, PROGRESS।
Push করা হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল পরীক্ষা (Coordinator নিজে চালিয়ে গোনা)

| বিষয় | ফল |
|---|---|
| উপস্থিতি | ১৭/১৭ |
| ভর্তি | ৪১/৪১ |
| ফি | ৩৬/৩৬ |
| নোটিশ | ২০/২০ |
| পরীক্ষা | ১৬/১৬ |
| মোট | ১৩০/১৩০, ব্যর্থ ০ |

## Wiring সিদ্ধান্ত

- ৪৮টি নতুন operation, প্রতিটি ঠিক একবার (উপস্থিতি ৯, ভর্তি
  ৫, ফি ৮, নোটিশ ১২, পরীক্ষা ১৪); router ১২৪৫ → ১২৯৩।
  উপস্থিতি/নোটিশ/পরীক্ষার ৩৫টি
  `wiring-steps-0241-0265.js` থেকে academic/communication/exam
  নামে; ভর্তি ও ফির ১৩টি বিদ্যমান education-wiring-এ একই
  service-এ (দ্বিতীয় service বসালে store ভাগ হতো)। নতুন RBAC
  code যোগ হয়নি — বিদ্যমান catalog gate প্রয়োজনীয়, মডিউল
  নিজে সঠিক ভূমিকা আবার যাচাই করে। `communication` আসল নতুন
  discovered মডিউল (catalog ৪৬ → ৪৭, ওয়েব/মোবাইল catalog-এ
  সৎ UI-not-built পর্দা); ভুয়া notice/institution-exam/
  academic-attendance মডিউল নাম নেই।
  `academic/index.js`-এ attendance, `exam/index.js`-এ
  institutionExam, নতুন `communication/index.js`-এ notice
  namespace।
- সংঘর্ষ মেলানো: পুরনো top-level উপস্থিতি (`/attendance`
  রুটিন/ছুটি) ও অনলাইন পরীক্ষা (`/exam` MCQ/CQ attempt)
  আলাদা পরিধিতে থাকে — নতুন `/academic/attendance` ও
  `/institution-exams`-এর সঙ্গে কোনো route মেলে না, তাই কিছু
  অবসর দেওয়া হয়নি। Hard-delete শুধু নোটিশের খসড়া বাতিল ও
  পরীক্ষার বিষয়/পরীক্ষার্থী সারি মোছা (নকশা অনুযায়ী);
  প্রকাশিত নোটিশ প্রত্যাহার, উপস্থিতি/পরীক্ষা মোছা যায় না।
- Gate: উপস্থিতি পড়া `tenant.attendance.read`, জমা/সংশোধন
  `tenant.attendance.write`, সিদ্ধান্ত/audit/বিজ্ঞপ্তি
  `tenant.attendance.manage`। নোটিশ পড়া ও পড়া-চিহ্ন
  `tenant.institution.read`, তৈরি `tenant.resource.create`,
  সম্পাদনা/বাতিল/প্রত্যাহার `tenant.resource.update`, প্রকাশ
  `tenant.resource.publish` (মডিউলে owner/admin-ই, লেখকের
  নিজের প্রকাশ নয়), পড়া-তালিকা/audit/বিজ্ঞপ্তি
  `tenant.institution.manage`। পরীক্ষা পড়া
  `tenant.exam.read`, লেখা `tenant.exam.manage` (মডিউলে
  কাঠামো owner/admin, নম্বর শুধু নির্ধারিত মূল্যায়নকারী
  শিক্ষক — প্রশাসক নম্বর বসাতে পারে না)। ভর্তির
  অভিভাবক-সম্মতি/দৃশ্য `authenticated` (পরিচয় session থেকে,
  body-র guardianId নয়), সেকশন বরাদ্দ/সিদ্ধান্ত/আসন-তালিকা
  `tenant.admission.review`। ফির statement/রসিদ-যাচাই/ছাড়-
  তালিকা `tenant.fees.read`, ছাড় অনুরোধ/বাতিল
  `tenant.fees.collect`, অনুমোদন/প্রত্যাখ্যান/ফেরত
  `tenant.fees.manage` (চার-চোখ মডিউলে)।
- ভূমিকা: session-বাঁধা tenant membership থেকে প্রতি অনুরোধে
  নতুন করে পড়া (owner/admin নিজ নামে, manager→staff,
  member→student, viewer→guardian) — তবে manager-এর আসল
  শিক্ষক-প্রমাণ থাকলে (ক্লাসে শিক্ষক সদস্যতা, সেকশনে শিক্ষক
  সারি, বা বিষয়ে শিক্ষক নির্ধারণ) এই পাঁচ বিষয়ে তিনি
  `teacher`, কারণ হাজিরা/নোটিশ-খসড়া/নম্বর শিক্ষক-পরিধির।
  classIds/sectionIds/childStudentIds আসল ক্লাস/সেকশন
  সদস্যতা থেকে; body/query-র role/tenant বিশ্বাস করা হয় না।
  Ops read-all tenant route-এ বাঁধা হয়নি।
- বাঁধা port: উপস্থিতি/নোটিশ/পরীক্ষার auditSink আসল
  per-tenant audit chain-এ (ব্যর্থ হলে মডিউলের ভেতরে
  rollback); উপস্থিতির `rosterChecker` আসল ক্লাস/সেকশন
  শিক্ষার্থী-সদস্যতায় (অজানা ক্লাস/সেকশনে খালি তালিকা —
  জমা `ROSTER_INCOMPLETE`/`NOT_ON_ROSTER`-এ আটকায়, যাচাই
  ছাড়া পাস নয়; শিক্ষক-ধরনের তালিকা সৎ অজানা, পূর্ণ শিক্ষক
  directory নেই); নোটিশের `audienceChecker` আসল ক্লাস/সেকশন
  অস্তিত্বে (অজানা দর্শক-ক্লাস ৪২২)। ফির অভিভাবক
  `childAccountIds` আসল ক্লাস সদস্যতা থেকে education-wiring
  হয়ে আসে। প্রতিটি সফল উত্তরে `portsBound` সৎ অবস্থা
  জানায়।
- ছাড় route ও স্থায়িত্ব একসঙ্গে: ফির ছাড়ের ৫টি mutating
  method ও `discounts` collection (`upsertDiscount`)
  write-through-এ যোগ করে তবেই ৬টি ছাড় route খোলা হয়েছে —
  অনুমোদিত ছাড় restart-এ হারিয়ে চূড়ান্ত দেখানোর ভুয়া
  সাফল্য নেই। ভর্তির `recordGuardianConsent` ও
  `assignSection` write-through mutating তালিকায় যোগ।
- আটকানো port (সৎ অবস্থা, ভুয়া সাফল্য নয়): উপস্থিতির
  `calendarChecker` বাঁধা নয় — প্রতিষ্ঠানের ছুটির ক্যালেন্ডার
  উৎস নেই বলে ছুটির দিন যাচাই হয় না; নোটিশের
  `attachmentChecker` বাঁধা নয় — সংযুক্তির অস্তিত্ব/byte
  যাচাই এখানে নয় (allowlist আকার যাচাই হয়)। অভিভাবক ও
  নোটিশ বিজ্ঞপ্তি outbox `pending` মাত্র, কখনো "পাঠানো
  হয়েছে" নয়।

## pg-proof পুনঃগণনা

- Scope ৭৩ → ৭৬, migration ১৫৩ → ১৫৮ — ডিস্ক থেকে গোনা।
  নতুন তিন scope: academic-attendance, communication-notice,
  exam-institution-exam (প্রতিটিতে ১টি migration); ভর্তি ও
  ফির ০০০৫ করে আরও ২টি। প্রতিটির down আছে, platform scope
  শেষে। Fake-pool harness শুধু আবিষ্কার/orchestration প্রমাণ
  করে; আসল PostgreSQL-এ migration/RLS প্রয়োগ প্রমাণিত নয়।

## গোনা ফল

- Merge regression আসল HTTP-তে ৩/৩ (route/gate একবার করে ও
  বেনামি প্রত্যাখ্যান; হাজিরা তালিকা→নোটিশ পর্যালোচনা→পরীক্ষার
  নম্বর শৃঙ্খল শিক্ষক-প্রমাণসহ; অভিভাবক-সম্মতি ও ছাড়
  চার-চোখসহ statement); আগের দুই merge ও সংশ্লিষ্ট
  education/pg-proof/RLS স্যুটসহ ২৯/২৯।
- Syntax ১১০৭/১১০৭ ফাইল parse।
- OpenAPI পুনরুৎপাদন: ১২৯৩ operation (৬৬৯ আসল schema,
  ৬২৪ envelope-only — নতুন ৪৮টিই envelope-only), ১১১৫
  path, ৪৭ মডিউল; `openapi:check` drift নেই।
- পুরো রিপো `npm test` ৩৫০৮/৩৫০৮ পাস, ব্যর্থ ০;
  typecheck ত্রুটি ০। প্রথম পূর্ণ চালানোয় ২টি ব্যর্থ ছিল
  (wired-তালিকা ও ওয়েব UI-not-built তালিকায় communication
  বাদ) — ঠিক করে পুনঃচালানোয় সব পাস।
- HTTP smoke: `GET /health` ২০০; বেনামি
  `/academic/attendance/sessions`,
  `/admission/applications/x/guardian-view`, `/fees/discounts`,
  `/communication/notices`, `/institution-exams` সব ৪০১।
  Router ১২৯৩, discovered ৪৭, wired ৪৬ (avatars আবিষ্কৃত,
  import নয় — আগের অবস্থা)।

## প্রমাণিত নয় / আটকানো

- আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof; নতুন
  সার্ভিসগুলো in-memory (স্থায়ী সংগ্রহ নয়)।
- ছুটির ক্যালেন্ডার উৎস, সংযুক্তির অস্তিত্ব যাচাই ও আপলোড,
  প্রশ্নপত্র ফাইলের আসল সংরক্ষণ, অভিভাবকের আসল পরিচয়-যাচাই
  (ঘোষিত guardianId-র সঙ্গে session মিল মাত্র)।
- অভিভাবক/নোটিশ বিজ্ঞপ্তি পৌঁছানো (outbox pending মাত্র),
  ওয়েব/মোবাইল পর্দা (communication UI-not-built সৎ),
  শিক্ষক-ধরনের হাজিরার পূর্ণ তালিকা যাচাই।
- গ্রাহক ০, আয় ০, পাইলট ০। Push করা হয়নি।
