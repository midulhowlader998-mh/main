# ধাপ ২৮৬–২৯০ — কোর্স: Architect নকশা

## পরিধি ও সীমানা
ডিজিটাল কোর্স তৈরি, module-ভিত্তিক পাঠের কাঠামো, মূল্য বা বিনামূল্যের
অবস্থা, ভর্তি ও অগ্রগতির ভিত্তি, প্রকাশের পর্যালোচনা — প্রতিষ্ঠান ও
স্বতন্ত্র শিক্ষক উভয়ের জন্য। স্কুল, কলেজ, মাদ্রাসা, বিশ্ববিদ্যালয়,
পলিটেকনিক, কোচিং — ধরন তথ্য হিসেবে থাকে (বা স্বতন্ত্র শিক্ষকে
`institutionType: null`), কোনো এক ধরনের ছাঁচ অন্য ধরনে চাপানো হয় না।

বাদ: শারীরিক পণ্য বিক্রি, ভুয়া শিক্ষার্থী-সংখ্যা/বানানো পর্যালোচনা,
পর্যালোচনা ছাড়া প্রকাশ, পাঠের গভীর বিষয়বস্তু/কুইজ/সার্টিফিকেট
(২৯১–৩০০ ও আগের learning/courses মডিউল), আসল পেমেন্ট সংগ্রহ।
কাজ শুধু `apps/api/src/modules/learning/course-catalog/` ও এই বিষয়ের
তিনটি ডকে (নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS,
পাশের learning/courses ফাইলে হাত নয় — মিলন Coordinator-এর কাজ।
গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`learning/` মডিউলে কোর্স/পাঠ/ভর্তি আছে, কিন্তু `course_modules`,
`coverRef`, `ageRating`/`childSafe`, `enrollmentOpen`, আলাদা
`reviewer` — apps/packages-এ ০টি মিল। অর্থাৎ: (১) module-কাঠামো,
বিষয় ও প্রচ্ছদ-ছবি নেই; (২) মালিক নিজেই `draft → in_review →
published` চালাতে পারে (`assertCanManageCourse`) — পর্যালোচনা পাশ
কাটানো যায়, প্রত্যাখ্যানের কারণ/ইতিহাস নেই; (৩) শিশু-উপযোগিতার
চিহ্ন নেই, শিশু যেকোনো কোর্সে ভর্তি হতে পারে; (৪) প্রকাশিত কোর্স
সরাসরি সম্পাদনা ও পাঠ archive করা যায় — সংস্করণ/snapshot নেই,
ভর্তি শিক্ষার্থীর মূল্য-snapshot নেই; (৫) ভর্তি বন্ধ করা, শিক্ষক
ছাড়লে মালিকানা হস্তান্তর — কোনোটাই নেই। এই ফাঁকগুলোই এই বিষয়।

## অপরিবর্তনীয় নিয়ম (spec ২৮৬–২৯০)
1. **অবস্থা-প্রবাহ:** `draft → in_review → published → archived`;
   `in_review → draft` শুধু reviewer-এর প্রত্যাখ্যানে (কারণ
   বাধ্যতামূলক) বা মালিকের প্রত্যাহারে। ধাপ লাফানো নেই
   (`INVALID_TRANSITION`)। খসড়া/in_review কোর্স শিক্ষার্থী ও অন্য
   শিক্ষকের কাছে `NOT_FOUND` — অস্তিত্বও ফাঁস নয়।
2. **পর্যালোচনা আলাদা মানুষ:** প্রকাশ শুধু `course_reviewer`/
   `institution_admin`/`owner` ভূমিকার, এবং তিনি কোর্সের মালিক হতে
   পারবেন না (`SELF_REVIEW_FORBIDDEN` — admin নিজের কোর্সও নয়)।
   প্রতিটি সিদ্ধান্ত append-only ইতিহাসে (কে, কখন, কারণ)।
   জমা ও অনুমোদন — দুই জায়গাতেই প্রকাশ-দরজা যাচাই: প্রচ্ছদ,
   বাংলা+ইংরেজি বিবরণ, বিষয়, ≥১ module, কোনো খালি module নয়,
   প্রতিটি পাঠে `contentRef`, শিশু-উপযোগিতা ঘোষিত
   (`PUBLISH_GATE_FAILED`, ঘাটতির তালিকাসহ)। পাঠহীন/প্রচ্ছদহীন
   প্রকাশ অসম্ভব।
3. **কাঠামো জমে যায়:** module/পাঠ/শিরোনাম/প্রচ্ছদ/উপযোগিতা শুধু
   খসড়ায় বদলায়; in_review/published/archived-এ
   `COURSE_LOCKED`। প্রকাশিত কোর্স বদলাতে হলে নতুন edition
   (খসড়া, `supersedesId`সহ) আবার পর্যালোচনা দিয়ে যাবে; পুরোনো
   edition ও তার ভর্তি শিক্ষার্থী অক্ষত। প্রতিটি প্রকাশে
   version-snapshot (শিরোনাম/মূল্য/module-পাঠ গণনা) জমে।
4. **মূল্য ও ভর্তির অধিকার:** মূল্য integer minor unit, float নয়;
   ০ = বিনামূল্যে। প্রকাশিত কোর্সের মূল্য বদলানো যায় (audit-সহ),
   কিন্তু ভর্তি শিক্ষার্থীর snapshot (মূল্য/মুদ্রা/edition) ও প্রবেশ
   বদলায় না; নতুন ভর্তি নতুন মূল্যে। Paid ভর্তি
   `pending_payment` — entitlement port সত্য বললেই `active`;
   port না থাকলে কখনো ভুয়া paid নয়। এক শিক্ষার্থী-কোর্সে একটাই
   ভর্তি-সারি; দ্বৈত জমা একই ফল (`duplicate: true`)।
5. **শিশু নিরাপত্তা:** প্রতিটি কোর্সে `childSuitability`
   (`all_ages`/`guardian_required`/`adults_only`) ও `minAge`।
   Host session-এর `isChild`/`ageYears` দাবি ধরে সার্ভারে যাচাই:
   শিশু `adults_only`-তে কখনো নয়, `guardian_required`-এ
   `guardianConsent` দাবি ছাড়া নয়, `minAge`-এর নিচে নয়
   (`CHILD_NOT_SUITABLE`)। Body-তে বয়স/সম্মতি বসিয়ে পাশ কাটানো
   যায় না — দাবি শুধু session থেকে।
6. **বিষয়বস্তুর গোপনীয়তা:** পাঠের `contentRef` শুধু মালিক/admin,
   পর্যালোচনার সময় reviewer, সক্রিয় ভর্তি শিক্ষার্থী, আর
   `freePreview` পাঠে সবার। ভর্তি ছাড়া/pending/বাদ-পড়া
   শিক্ষার্থীর উত্তরে `contentRef: null` + `locked: true`।
   শিক্ষার্থী-সংখ্যা শুধু আসল ভর্তি থেকে গণনা; body-র
   `learnerCount`/`rating` whitelist-এ ফেলে দেওয়া হয়।
7. **বন্ধ ও হস্তান্তর:** `enrollmentOpen` বন্ধ করলে নতুন ভর্তি
   আটক (`ENROLLMENT_CLOSED`), পুরোনোদের প্রবেশ থাকে। Archive
   করলেও ভর্তি শিক্ষার্থীর প্রবেশ/অগ্রগতি থাকে, নতুন ভর্তি নয়।
   শিক্ষক প্রতিষ্ঠান ছাড়লে admin/মালিক কারণসহ মালিকানা
   হস্তান্তর করে (audit); পুরোনো মালিকের সম্পাদনা-অধিকার শেষ।

## সিদ্ধান্ত
- **তথ্য মডেল:** `course_catalog_courses`,
  `course_catalog_modules`, `course_catalog_module_lessons`,
  `course_catalog_enrollments`,
  `course_catalog_publication_reviews`, `course_catalog_versions`,
  `course_catalog_audit`, `course_catalog_idempotency`। Spec-এর
  `courses`/`course_modules`/`course_enrollments` নামে
  `course_catalog_` prefix — `learning_courses`/`courses_courses`
  ও সমান্তরাল পাঠ-বিষয়ের (২৯১–২৯৫) সঙ্গে নাম-সংঘর্ষ এড়াতে।
  সব সারিতে `tenant_id`; composite `(tenant_id, id)` FK, RLS
  forced, app role-এর permissive policy নেই। Slug tenant-এ অনন্য
  (archived বাদে); একই শিরোনামের কোর্স চলবে, slug আলাদা হতে হবে।
- **অনুমতি-সারণি:** তৈরি `teacher`/`institution_admin`/`owner`;
  সম্পাদনা/module/জমা শুধু মালিক বা admin; প্রকাশ/প্রত্যাখ্যান
  শুধু মালিক-নন reviewer/admin; ভর্তি `learner` (নিজের কোর্সে
  মালিক নয়); পড়া: প্রকাশিত সবাই, খসড়া শুধু মালিক/admin/
  reviewer, archive শুধু ভর্তি শিক্ষার্থী+মালিক/admin। Ops
  (`isOps`) শুধু পড়ে (contentRef ছাড়া), কখনো বদলায় না।
  Tenant/ভূমিকা/বয়স-দাবি শুধু host session থেকে; body/query-র
  ভূমিকা/tenant/status উপেক্ষা।
- **Tenant বিচ্ছিন্নতা:** অন্য tenant-এর কোর্স পড়া/বদল/ভর্তি/
  audit সব `NOT_FOUND`; তালিকা ও গণনায় অন্য tenant-এর সারি ০।
- **দ্বৈত জমা ও দুই সম্পাদক:** তৈরি ও ভর্তি `idempotencyKey`-তে
  একই ফল, ভিন্ন payload-এ `IDEMPOTENCY_CONFLICT`। বদলে
  `expectedVersion` মিল না হলে `VERSION_CONFLICT`।
- **Audit আগে:** প্রতিটি বদলে audit; host audit sink ব্যর্থ হলে
  পুরো বদল ফিরে যায় (`AUDIT_UNAVAILABLE`)। Audit-এ contentRef
  বা idempotency key নেই।
- **অগ্রগতির ভিত্তি:** ভর্তিতে edition-এর মোট পাঠ-গণনা snapshot;
  `markLessonComplete` শুধু সক্রিয় ভর্তি ও ওই কোর্সের পাঠে,
  দ্বৈত সম্পন্ন গণনায় বাড়ে না; শতাংশ গণনা থেকে derived।
- **যাচাই:** শিরোনাম ১–২০০ অক্ষর (বাংলা+ইংরেজি), বিবরণ ≤৫০০০,
  slug ছোট-হাতের, মূল্য ≥০ integer, মুদ্রা ৩ অক্ষর, module/পাঠ
  অবস্থান অনন্য ও ধনাত্মক, `minAge` ০–২৫। অজানা field ফেলে
  দেওয়া হয়। ত্রুটি বাংলা+ইংরেজি, স্থির code-সহ।
- **হার সীমা:** বদল actor-প্রতি মিনিটে ১২০; বেশি হলে
  `RATE_LIMITED` (429)।

## API ও পর্দা (ধাপ ২৮৮)
`POST/GET /api/course-catalog/courses`, `GET/PATCH …/{id}`,
`POST …/{id}/modules|submit|review|price|enrollment-toggle|archive|edition|transfer|enroll`,
`PATCH/DELETE …/{id}/modules/{moduleId}`,
`POST …/{id}/modules/{moduleId}/lessons`,
`DELETE …/{id}/modules/{moduleId}/lessons/{lessonId}`,
`POST …/{id}/lessons/{lessonId}/complete`,
`GET …/{id}/reviews|audit|screen`, `GET /api/course-catalog/my-enrollments`
— pure handler; shared wiring/OpenAPI Coordinator-এর, wired না
হওয়া পর্যন্ত live দাবি নয়। পর্দা: শিক্ষকের কোর্স-সম্পাদক তালিকা,
শিক্ষার্থীর কোর্স-তালিকা ও বিবরণ (module/পাঠ, locked চিহ্ন) —
বাংলা/ইংরেজি, খালি অবস্থা সৎ, touch target ≥৪৪px, HTML escape,
contentRef পর্দায় কখনো নয়।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো
হয়নি। Session/wiring/OpenAPI, entitlement (পেমেন্ট) port বাঁধা,
প্রচ্ছদ/content ফাইলের আসল সংরক্ষণ ও signed URL, বয়স-দাবির আসল
উৎস (identity/শিশু-নিরাপত্তা বিষয়) — Coordinator/host-এর কাজ।
Wired না হওয়া পর্যন্ত কোনো পথ live দাবি করা হয় না।
