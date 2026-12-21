# ধাপ ২৪১–২৪৫ — উপস্থিতি: Architect নকশা

## পরিধি ও সীমানা
ক্লাস-সেকশন ধরে শিক্ষার্থীর উপস্থিতি ও প্রতিষ্ঠান ধরে শিক্ষকের
উপস্থিতি লেখা, অনুপস্থিতির কারণ, সংশোধনের ইতিহাস, অভিভাবককে
জানানোর ভিত্তি (outbox অভিপ্রায়) এবং প্রতিবেদন। স্কুল, কলেজ,
মাদ্রাসা, বিশ্ববিদ্যালয়, পলিটেকনিক, কোচিং — সবার ক্ষেত্রে একই
ব্যবস্থা; দিনভিত্তিক (`periodOrdinal: 0`) বা পর্বভিত্তিক (১–২০)
হাজিরা প্রতিষ্ঠান বেছে নেয়, এখানে কোনো নির্দিষ্ট ছাঁচ চাপানো হয় না।
বাদ: বায়োমেট্রিক যন্ত্র, উপস্থিতি দিয়ে স্বয়ংক্রিয় শাস্তি, না-আসা
শিক্ষার্থীকে উপস্থিত দেখানো (কোনো `force` পথ নেই), ছুটি অনুমোদন
প্রবাহ (ছুটির অবস্থা লেখা যায়, অনুমোদন আলাদা ধাপ)। কাজ শুধু
`apps/api/src/modules/academic/attendance/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS,
`academic/index.js`-এ হাত নয় — মিলন Coordinator-এর কাজ। গ্রাহক ০,
আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`modules/academic/`-এ ছিল শুধু `classes/`, `sections/`, `subjects/`,
`routine/`; `academic_attendance` apps/packages-এ ০টি মিল এবং
`academic/`-এর ভেতরে `attendance` শব্দ ০টি। পুরোনো top-level
`modules/attendance/` (১০০০-ধাপের আগের) আছে, কিন্তু spec-এর জায়গা
academic মডিউল, তাই নতুন সাবমডিউল আলাদা টেবিল-নামে
(`academic_attendance_*`) বানানো হচ্ছে — পুরোনোটিতে হাত নয়, দুটোর
মিলন/অবসর Coordinator-এর সিদ্ধান্ত।

## অপরিবর্তনীয় নিয়ম (spec ২৪১–২৪৫)
1. **অবস্থা:** `present` (উপস্থিত), `absent` (অনুপস্থিত), `late`
   (দেরি), `on_leave` (ছুটিতে)। `absent`/`on_leave`-এ কারণ
   বাধ্যতামূলক — কারণ ছাড়া অনুপস্থিতি লেখা যায় না।
2. **একবার জমা, নীরব বদল নয়:** একই (প্রতিষ্ঠান, ধরন, ক্লাস, সেকশন,
   তারিখ, পর্ব) হাজিরা একবারই জমা হয়; আবার জমা দিলে
   `SESSION_ALREADY_RECORDED`। `idempotencyKey` দিয়ে হুবহু একই জমা
   আবার পাঠালে আগের ফলই ফেরে (`duplicate: true`), ভিন্ন তথ্যে
   `IDEMPOTENCY_CONFLICT`। সরাসরি সম্পাদনা/মোছার পথই নেই।
3. **সংশোধন ইতিহাসসহ:** ভুল ঠিক হয় সংশোধন-অনুরোধে (পুরোনো অবস্থা,
   নতুন অবস্থা, কারণ, অনুরোধকারী) → owner/admin-এর সিদ্ধান্তে।
   অনুরোধকারী নিজে অনুমোদন করতে পারে না (`SELF_APPROVAL`); একই
   লেখায় একটিই অপেক্ষমাণ সংশোধন (`CORRECTION_PENDING`)। অনুমোদনে
   লেখা বদলায় কিন্তু পুরোনো অবস্থা ইতিহাসে থেকে যায়; প্রত্যাখ্যানে
   কিছু বদলায় না।
4. **কে লিখতে পারবে:** owner/admin শিক্ষার্থী ও শিক্ষক দুই ধরনেরই
   হাজিরা লেখে। শিক্ষক শুধু নিজের ক্লাস/সেকশনের (host session-এর
   `classIds`/`sectionIds` দাবি) শিক্ষার্থী-হাজিরা লেখে — নিজের বা
   অন্য শিক্ষকের হাজিরা নয়, অন্য শিক্ষকের ক্লাসেও নয়। staff/ops
   শুধু পড়ে; student/guardian কখনো লেখে না।
5. **তালিকা পূর্ণতা:** host `rosterChecker` port তালিকা দিলে জমা
   হুবহু সেই তালিকা ঢাকতে হবে — কেউ বাদ গেলে `ROSTER_INCOMPLETE`
   (বাদ পড়াদের id-সহ, যাতে নতুন ভর্তি হওয়া শিক্ষার্থী নীরবে বাদ না
   যায়), তালিকার বাইরের কেউ থাকলে `NOT_ON_ROSTER`। Port না থাকলে
   এই যাচাই হয় না — সৎ সীমা, Coordinator wiring-এ বাঁধতে হবে।
   একই জমায় একই ব্যক্তি দুইবার বা খালি জমা অবৈধ; ব্যর্থ জমায়
   আংশিক লেখা থাকে না।
6. **তারিখের সুরক্ষা:** ভবিষ্যতের তারিখ অবৈধ। শিক্ষক ৭ দিনের বেশি
   পুরোনো তারিখে লিখতে পারে না (`BACKDATED_SESSION`); owner/admin
   ৩৬৬ দিন পর্যন্ত পারে, তার পুরোনো নয়। host `calendarChecker`
   port ছুটির দিন বললে `INSTITUTION_CLOSED` — ছুটির দিনে হাজিরা
   নয়। Port না থাকলে ছুটি-যাচাই হয় না (সৎ সীমা; সাপ্তাহিক ছুটি
   এখানে অনুমান করা হয় না, প্রতিষ্ঠানভেদে ভিন্ন)।
7. **অভিভাবককে জানানোর ভিত্তি:** `absent` লেখায় outbox-এ
   `guardian_absence` অভিপ্রায় (`pending`) জমে; টানা ৩+ দিন
   অনুপস্থিত হলে `guardian_long_absence`। "পাঠানো হয়েছে" দাবি নয় —
   mail/push host-এর কাজ। সংশোধনে অনুপস্থিতি এলে/গেলেও অভিপ্রায়
   জমে। প্রতিবেদনে টানা অনুপস্থিতি (≥৩ দিন) আলাদা পতাকায় ওঠে।

## সিদ্ধান্ত
- **তথ্য মডেল:** `academic_attendance_sessions`,
  `academic_attendance_records`, `academic_attendance_corrections`,
  `academic_attendance_notifications` (outbox),
  `academic_attendance_audit` (append-only)। Spec-এর
  `attendance_records` ইত্যাদি নামের বদলে `academic_` prefix —
  পুরোনো top-level মডিউলের টেবিলের সঙ্গে নাম-সংঘর্ষ এড়াতে। সব
  সারিতে `tenant_id`; composite `(tenant_id, id)` FK, RLS forced,
  app role-এর permissive policy নেই। Session-এর অনন্যতা উপরের
  ২ নম্বর নিয়মের scope-এ; লেখার অনন্যতা `(session, person)`।
- **অনুমতি-সারণি:** পড়া — owner/admin/staff/ops সব; শিক্ষক নিজের
  ক্লাস/সেকশনের শিক্ষার্থী-হাজিরা ও শিক্ষক-হাজিরায় শুধু নিজের
  লেখা; student শুধু নিজের লেখা; guardian শুধু নিজের সন্তানের
  (`childStudentIds` দাবি) লেখা। অন্যের লেখা তাদের কাছে
  `NOT_FOUND`/খালি — শিশুদের উপস্থিতি-তথ্য সদস্যদের বাইরে যায় না।
  প্রতিবেদনও একই সীমায় ছাঁটা। Audit ও বিজ্ঞপ্তি-তালিকা শুধু
  owner/admin/ops। Body/query-র ভূমিকা/tenant উপেক্ষা; actor শুধু
  host session থেকে। অন্য tenant-এর সবকিছু `NOT_FOUND`।
- **Audit আগে:** প্রতিটি বদলে audit (গণনা মাত্র, কারণ/নাম নয় —
  সংবেদনশীল তথ্য audit-এ নয়); host audit sink ব্যর্থ হলে পুরো বদল
  ফিরে যায় (`AUDIT_UNAVAILABLE`)।
- **যাচাই:** entries ১–৫০০, কারণ ≤৫০০ অক্ষর, নাম ≤১২০ (বাংলা+
  ইংরেজি), তারিখ `YYYY-MM-DD` ও বাস্তব, পর্ব ০–২০, প্রতিবেদনের
  পরিসর ≤৩৬৬ দিন। অজানা field ফেলে দেওয়া হয় (mass-assignment
  নয়)। ত্রুটি বাংলা+ইংরেজি, স্থির code-সহ; ত্রুটি-বার্তায় অন্যের
  তথ্য নেই।
- **হার সীমা:** বদল actor-প্রতি মিনিটে ১২০; বেশি হলে
  `RATE_LIMITED` (429)।

## API ও পর্দা (ধাপ ২৪৩)
`POST/GET /api/academic/attendance/sessions`,
`GET /api/academic/attendance/sessions/{id}`,
`POST /api/academic/attendance/records/{recordId}/corrections`,
`GET /api/academic/attendance/sessions/{id}/corrections`,
`POST /api/academic/attendance/corrections/{id}/decision`,
`GET /api/academic/attendance/report`,
`GET /api/academic/attendance/sessions/{id}/audit|notifications`
— pure handler; shared wiring/OpenAPI Coordinator-এর, wired না
হওয়া পর্যন্ত live দাবি নয়। পর্দা: শিক্ষকের হাজিরা-পর্দা,
প্রশাসকের প্রতিবেদন, অভিভাবকের সন্তান-দৃশ্য — বাংলা/ইংরেজি
অবস্থা-নাম, খালি অবস্থা সৎ, অবস্থা পাঠ্য-লেবেলে (রঙ alone নয়),
touch target ≥৪৪px, HTML escape করা।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো
হয়নি। Session/wiring/OpenAPI, roster/calendar port ও সদস্যতা
দাবি (`classIds`/`sectionIds`/`childStudentIds`) বাঁধা, বিজ্ঞপ্তি
পৌঁছানো, পুরোনো top-level attendance মডিউলের সঙ্গে মিলন —
Coordinator/host-এর কাজ। Wired না হওয়া পর্যন্ত কোনো পথ live দাবি
করা হয় না।
