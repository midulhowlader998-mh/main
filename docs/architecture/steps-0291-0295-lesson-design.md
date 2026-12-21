# ধাপ ২৯১–২৯৫ — পাঠ: Architect নকশা

## পরিধি ও সীমানা
এই স্তর নতুন কোর্স বা নতুন পাঠ-তালিকা বানায় না। পাশের learning
core-এ পাঠের শিরোনাম, ধরন, অবস্থান, `contentRef`, free-preview ও
ভর্তির `completedLessonIds` আছে; course-catalog-এ module-এর ভেতরে
পাঠের কাঠামো, প্রকাশ-পর্যালোচনা ও ভর্তি আছে। এই বিষয় সেই পাঠের
ওপর গভীর পাঠ-অভিজ্ঞতা: বিষয়বস্তু ব্লক (লেখা, ভিডিও, শব্দ,
অনুশীলনী, ফাইল, বাইরের লিংক), ব্লকের ক্রম, পাঠের পূর্বশর্ত,
সম্পন্নতার নিয়ম ও প্রমাণ, প্রকাশিত সংস্করণ ও সংশোধন, শিক্ষকের
পূর্বরূপ ও শিক্ষার্থীর পড়ার পর্দা। চাবি হলো বাইরের
`(courseId, lessonId)` জোড়া; একই জোড়ায় একটাই সক্রিয় খসড়া ও
একটাই প্রকাশিত সংস্করণ থাকে, তাই duplicate পাঠ-সত্তা তৈরি হয় না।
route-ও আলাদা: `/api/lesson-experiences` — learning-এর
`/api/v1/learning/lessons` বা course-catalog-এর route পুনরাবৃত্তি নয়।

বাদ: অন্যের ভিডিও/লেখা অনুমতি ছাড়া তোলা, পাঠ না পড়ে সম্পন্ন
দেখানো, বিজ্ঞাপনকে পাঠ বলা, আসল ফাইল সংরক্ষণ, ভর্তি/মূল্য
সংগ্রহ, অনুশীলনীর প্রশ্ন-ব্যাংক। কাজ শুধু
`apps/api/src/modules/learning/lesson/` ও এই বিষয়ের তিনটি নথিতে;
shared wiring, OpenAPI, PROGRESS, catalog ও pg-proof গণনা
Coordinator-এর। গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোডের আগে probe)
learning core ও course-catalog ঘেঁটে পাওয়া গেছে: পাঠ মানে একটাই
`kind` + একটাই `contentRef`; বিষয়বস্তু ব্লক, ব্লক-ক্রম বদল,
পাঠ-ভিত্তিক পূর্বশর্ত (শুধু কোর্সের sequential অবস্থান আছে),
ধরন অনুযায়ী সম্পন্নতার সংজ্ঞা (ভিডিও কত শতাংশ, অনুশীলনীতে কত
নম্বর), উৎস-লেখা/অধিকার ঘোষণা, শিশুদের বাইরের লিংকের নিয়ম,
প্রকাশিত পাঠের সংস্করণ/snapshot ও সংশোধন-প্রবাহ, মাধ্যম ব্যর্থ
হলে সৎ অবস্থা — এগুলোর কোনোটাই নেই; সম্পন্নতা শুধু
`completedLessonIds`-এ id যোগ, প্রমাণ ছাড়াই। এই ফাঁকগুলোই এই বিষয়;
আগের জিনিস নতুন বলে চালানো হচ্ছে না।

## অপরিবর্তনীয় নিয়ম (spec ২৯১–২৯৫)
1. **অবস্থা ও সংস্করণ:** `draft → published → archived`, সংশোধনে
   `published` থেকে নতুন খসড়া revision (আগের প্রকাশিত তখনো
   শিক্ষার্থীর কাছে চালু), নতুনটি প্রকাশ পেলে আগেরটি
   `superseded`। প্রকাশে ব্লকসহ snapshot ও hash জমে
   (`lesson_versions`)। প্রকাশিত/আর্কাইভ অবস্থায় সম্পাদনা
   `LESSON_LOCKED`; বদল শুধু revision দিয়ে। খসড়া শিক্ষার্থী ও
   অন্য শিক্ষকের কাছে `NOT_FOUND`।
2. **প্রকাশের দরজা:** অন্তত একটি ব্লক ও অন্তত একটি আবশ্যিক ব্লক,
   বাংলা+ইংরেজি শিরোনাম, প্রতিটি লেখা-ব্লকে বাংলা+ইংরেজি লেখা,
   মাধ্যম/অনুশীলনী/বাইরের ব্লকে উৎস-লেখা ও অধিকার ঘোষণা
   (`own`/`licensed`/`public_domain`; নিজের না হলে উৎস বাধ্যতামূলক),
   শিশু-উপযোগিতা ঘোষিত, পূর্বশর্ত পাঠগুলো প্রকাশিত। ঘাটতি
   `PUBLISH_GATE_FAILED`-এ তালিকাসহ; খালি পাঠ প্রকাশ অসম্ভব।
3. **ব্লক ও ক্রম:** ধরন `text`/`video`/`audio`/`exercise`/`file`/
   `external_link`। অবস্থান অনন্য ও ধনাত্মক; ক্রম বদল পুরো
   permutation হতে হবে (বাদ/দ্বৈত/অন্য পাঠের ব্লক চলবে না),
   `expectedVersion` মিল না হলে `VERSION_CONFLICT`। মাঝের ব্লক
   সরালে অবস্থান আবার সাজানো হয়, অগ্রগতির পুরোনো প্রমাণ মোছে না।
   ক্রম বদলালে সম্পন্নতা নতুন নিয়মে আবার গণনা হয় — প্রমাণ
   ব্লকের id ধরে থাকে, অবস্থান ধরে নয়।
4. **পূর্বশর্ত:** একই কোর্সের অন্য পাঠ; নিজেকে বা চক্র
   (A→B→A) ধরা পড়লে `PREREQUISITE_CYCLE`। পূর্বশর্ত সম্পন্ন না
   হলে পাঠ খোলে না (`PREREQUISITE_NOT_MET`), free-preview হলেও
   সম্পন্নতা লেখা যায় না। অন্য পাঠ যার ওপর নির্ভর করে, তাকে
   সরাসরি archive করা যায় না (`DEPENDENT_LESSONS`)।
5. **সম্পন্নতা প্রমাণে, দাবিতে নয়:** নিয়ম `all_required` বা
   `required_percent` (আবশ্যিক ব্লকের শতাংশ)। ব্লক অনুযায়ী প্রমাণ:
   লেখা/ফাইল/বাইরের লিংকে পড়া-নিশ্চিতকরণ, ভিডিও/শব্দে দেখার
   শতাংশ সীমা (৫০–১০০, ধরন অনুযায়ী ঠিক করা) পেরোনো,
   অনুশীলনীতে পাস-শতাংশ — কিন্তু অনুশীলনীর নম্বর শিক্ষার্থীর
   পাঠানো মানে বিশ্বাস নয়: injected exercise port যাচাই করে
   নম্বর দিলেই প্রমাণ জমে; port না থাকলে সৎ
   `blocked/not_configured`, ভুয়া পাস নয়। body-র
   `completed`/`status`/`score` উপেক্ষা। প্রমাণ একমুখী (দেখার
   শতাংশ/সেরা নম্বর কমে না), দ্বৈত সম্পন্ন গণনা বাড়ায় না।
   নতুন revision-এ আবশ্যিক ব্লক বাড়লে আগের সম্পন্নতা আবার
   অসম্পন্ন হতে পারে — সম্পন্নতা সবসময় বর্তমান প্রকাশিত
   নিয়ম থেকে derived, জমে থাকা পতাকা নয়।
6. **প্রবেশ ও শিশু নিরাপত্তা:** free-preview ব্লক-বিষয়বস্তু
   ভর্তি ছাড়া খোলে; বাকিটা entitlement port সত্য বললেই খোলে,
   port না থাকলে `NOT_ENROLLED` — সরাসরি লিংক ছড়িয়ে পাশ
   কাটানো যায় না, locked অবস্থায় লেখা/`mediaRef`/বাইরের URL
   উত্তরে থাকে না। `childSuitability`
   (`all_ages`/`guardian_required`/`adults_only`) ও `minAge`
   host session-এর `isChild`/`ageYears`/`guardianConsent` দাবি
   ধরে যাচাই; body-র বয়স/সম্মতি উপেক্ষা। বাইরের লিংক শুধু
   https, credential/IP/localhost নয়; শিশুদের জন্য উপযোগী
   পাঠে বাইরের লিংক শুধু injected allowlist-এর domain-এ —
   allowlist না থাকলে সেই ব্লক যোগই আটক (`blocked`), অনুমান
   করে খোলা নয়।
7. **মাধ্যম ব্যর্থতায় সৎ অবস্থা:** `mediaRef` অস্বচ্ছ চাবি মাত্র।
   আসল ঠিকানা media port দিলেই আসে; port না থাকলে
   `not_configured`, port না বললে/ভাঙলে `unavailable` — কখনো
   বানানো signed URL বা সাফল্য নয়। বড় মাধ্যম আপলোড এই স্তরের
   কাজ নয়; ফাইল-ব্যবস্থা না থাকলে সেই পথ blocked লেখা থাকে।

## সিদ্ধান্ত
- **তথ্য মডেল:** `lesson_experiences`, `lesson_content_blocks`,
  `lesson_prerequisites`, `lesson_progress_records`,
  `lesson_versions`, `lesson_audit`, `lesson_idempotency`।
  Spec-এর `lessons`/`lesson_contents`/`lesson_progress` নামে
  prefix বদলানো হয়েছে যাতে learning core-এর পাঠ-টেবিলের সঙ্গে
  সংঘর্ষ না হয়। সব সারিতে `tenant_id`, composite
  `(tenant_id, id)` FK, RLS forced, app role-এর permissive
  policy নেই। অগ্রগতি `(tenant, course, lesson, learner)` ধরে
  একটাই সারি — revision বদলালেও ইতিহাস এক থাকে।
- **অনুমতি-সারণি:** তৈরি `teacher`/`institution_admin`/`owner`;
  সম্পাদনা/প্রকাশ/archive শুধু মালিক বা admin; পড়া: প্রকাশিত
  সবাই (বিষয়বস্তু প্রবেশ অনুযায়ী), খসড়া মালিক/admin/reviewer
  (`course_reviewer`/`lesson_reviewer`, শুধু পড়া); অগ্রগতি শুধু
  শিক্ষার্থী নিজের; পূর্বরূপ মালিক/admin/reviewer, অগ্রগতি লেখে
  না। Ops (`isOps`) শুধু metadata পড়ে, বিষয়বস্তু নয়, বদলায় না।
  Tenant/ভূমিকা/বয়স-দাবি শুধু host session থেকে।
- **Tenant বিচ্ছিন্নতা:** অন্য tenant-এর পাঠ পড়া/বদল/অগ্রগতি/
  audit সব `NOT_FOUND`; তালিকা ও গণনায় অন্য tenant-এর সারি ০।
- **দ্বৈত জমা ও দুই সম্পাদক:** তৈরি `idempotencyKey`-তে একই ফল,
  ভিন্ন payload-এ `IDEMPOTENCY_CONFLICT`; বদলে
  `expectedVersion` না মিললে `VERSION_CONFLICT`।
- **Audit আগে:** প্রতিটি বদলে audit; host audit sink ব্যর্থ হলে
  পুরো বদল ফিরে যায় (`AUDIT_UNAVAILABLE`)। Audit-এ লেখা,
  `mediaRef`, বাইরের URL বা idempotency key নেই।
- **যাচাই:** শিরোনাম ১–২০০ অক্ষর (বাংলা+ইংরেজি), লেখা ≤২০০০০,
  সীমা-শতাংশ ৫০–১০০, অবস্থান ধনাত্মক অনন্য, `minAge` ০–২৫,
  বাইরের URL https ও নিরাপদ host। অজানা field ফেলে দেওয়া হয়।
  ত্রুটি বাংলা+ইংরেজি, স্থির code-সহ। বদল actor-প্রতি মিনিটে
  ১২০; বেশি হলে `RATE_LIMITED` (429)।

## API ও পর্দা (ধাপ ২৯৩)
`POST/GET /api/lesson-experiences`, `GET/PATCH …/{id}`,
`POST …/{id}/blocks`, `PATCH/DELETE …/{id}/blocks/{blockId}`,
`POST …/{id}/blocks/reorder`, `POST …/{id}/prerequisites`,
`POST …/{id}/publish|archive|revision`, `GET …/{id}/preview`,
`POST/GET …/{id}/progress`, `POST …/{id}/blocks/{blockId}/media`,
`GET …/{id}/versions|audit|screen`,
`GET /api/lesson-experiences/my-progress` — pure handler; shared
wiring/OpenAPI Coordinator-এর, wired না হওয়া পর্যন্ত live দাবি
নয়। পর্দা: শিক্ষকের পাঠ-সম্পাদক তালিকা ও শিক্ষার্থীর পড়ার পর্দা
(ব্লক, locked/সম্পন্ন চিহ্ন পাঠ্যে) — বাংলা/ইংরেজি, খালি অবস্থা
সৎ, touch target ≥৪৪px, HTML escape, `mediaRef` পর্দায় কখনো নয়।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো
হয়নি। Session/wiring/OpenAPI, entitlement (ভর্তি) port,
exercise যাচাই port, media সংরক্ষণ ও signed URL, বাইরের লিংকের
allowlist-এর আসল তালিকা, বয়স-দাবির আসল উৎস — Coordinator/host-এর
কাজ; এগুলো না থাকলে সংশ্লিষ্ট পথ blocked/not_configured থাকে,
ভুয়া সাফল্য নয়। ভিডিও দেখার শতাংশ শিক্ষার্থীর যন্ত্র থেকে আসা
প্রতিবেদন — সার্ভার তা একমুখী ও সীমাবদ্ধ রাখে, কিন্তু যন্ত্রের
বাইরে থেকে সত্যিকারের দেখা প্রমাণ করা এই স্তরের সাধ্যের বাইরে;
অনুশীলনীর নম্বর সেই কারণেই port-যাচাই ছাড়া গ্রহণ হয় না।
Wired না হওয়া পর্যন্ত কোনো পথ live দাবি করা হয় না।
