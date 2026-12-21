# ধাপ ৩২৬–৩৩০ — ধারাবাহিকতা: Architect নকশা

## পরিধি ও সীমানা
শিক্ষার্থীর চর্চার ধারা (streak) এক জায়গা থেকে: বর্তমান ধারা, সেরা
ধারা, আজকের অবস্থা, চর্চার পঞ্জিকা ও উৎসাহ বার্তা। ড্যাশবোর্ডের
ধারাবাহিকতা কার্ড, পঞ্জিকা-দৃশ্য ও উৎসাহের জায়গা — সব একই
হিসাব-সেবা (`StreakCalculator`/`EncouragementService`) থেকে সংখ্যা
নেয়; আলাদা হিসাব কোথাও নয়। কাজ শুধু
`apps/api/src/modules/learning/streak/` ও এই বিষয়ের তিনটি নথিতে;
যৌথ wiring/OpenAPI/RBAC Coordinator-এর। গ্রাহক ০, আয় ০, পাইলট ০।

বাদ: পাঠ/অনুশীলন/মূল্যায়ন নিজে (আগের বিষয়গুলো), পুরস্কার/পয়েন্ট
(XP-র মালিক language/learning আগের মডিউল), অন্যের সঙ্গে তুলনা বা
ranking, সামাজিক ফিডে ধারা প্রকাশ, প্রতিষ্ঠানের সমষ্টি। ধারার উদ্দেশ্য অভ্যাস গড়া, চাপ নয়:
বার্তা উৎসাহের, হুমকি/ক্ষতির ভয়/লজ্জার নয়; ধারা ভাঙলে শাস্তি নয়,
সৎ নতুন শুরু।

## অপরিবর্তনীয় নিয়ম
1. **শুধু আসল নথিভুক্ত ঘটনা:** ধারা বাড়ে কেবল অর্থপূর্ণ শেখার
   ঘটনায় — `lesson_completed`, `exercise_submitted`,
   `practice_completed`, `assessment_submitted`, `review_completed`।
   পর্দা খোলা (`app_opened`, `page_viewed`) বা খালি ping ধারা
   বাড়ায় না; উত্তর সৎভাবে `counted: false` জানায়। body-তে
   পাঠানো ধারা-সংখ্যা, দিন, তারিখ বা অবস্থা কখনো বিশ্বাস করা হয়
   না (route whitelist-এ ফেলে দেওয়া হয়)।
2. **ভুয়া ঘটনা নয়:** client ping-এ `sourceRef` লাগবেই এবং
   `activityVerifier` port দিয়ে যাচাই হতে হবে যে উৎস ব্যবস্থায়
   (পাঠ/অনুশীলন/মূল্যায়ন) ঘটনাটি সত্যিই নথিভুক্ত আছে। port
   বাঁধা না থাকলে বা যাচাই ব্যর্থ হলে ঘটনা গণনা হয় না — সৎ
   আটকানো ত্রুটি, অনুমানে সাফল্য নয়। একই `sourceRef` আবার এলে
   দ্বিতীয়বার গণনা হয় না (`duplicate: true`)।
3. **দিন সার্ভারের, এলাকার পঞ্জিকায়:** কোন দিনে ঘটনা পড়ল তা
   সার্ভারের ঘড়ি ও শিক্ষার্থীর এলাকার সময়-অঞ্চল (timezone)
   দিয়ে ঠিক হয়; যন্ত্রের ঘড়ি বা client-এর পাঠানো সময় দিন ঠিক
   করে না। পেছনের দিনে ঘটনা বসানো (backdating) কোনো পথেই নয়।
   সময়-অঞ্চল profile port থেকে; না পেলে স্পষ্ট default
   `Asia/Dhaka` এবং উত্তরে `timezone` ও `timezoneSource`
   (`profile`/`default`) দেখা যায় — লুকানো অনুমান নয়।
4. **এলাকা বদল ইতিহাস বদলায় না:** প্রতিটি সক্রিয় দিন তার
   নথিভুক্ত স্থানীয় তারিখ ও সময়-অঞ্চলসহ অপরিবর্তনীয়। এলাকা
   বদলে আজকের স্থানীয় তারিখ আগের দিনের সঙ্গে মিলে গেলে একই দিন
   — দ্বিগুণ গণনা নয়; তারিখ লাফিয়ে গেলে ফাঁক সৎভাবে দেখা যায়,
   পুরোনো দিন নতুন করে লেখা হয় না।
5. **ভাঙন সৎ, সেরা আলাদা:** আজ এখনো কাজ না হলে কিন্তু গতকাল
   ধারা থাকলে ধারা জীবিত (`pendingToday: true`)। ফাঁক পড়লে
   বর্তমান ধারা ০/নতুন শুরু, `bestStreak` আলাদা অক্ষত থাকে।
   দীর্ঘ বিরতির পর ফিরলে উৎসাহের বার্তা, পুরোনো ধারা জোড়া
   লাগানো হয় না।
6. **Freeze শুধু নিয়মে, auditসহ:** টানা ৭ দিনের ধারা পূর্ণ হলে
   ১টি freeze জমা হয়, সর্বোচ্চ ২টি জমা থাকে। ঠিক এক দিনের ফাঁক
   পরের সক্রিয় দিনে সেতু হলে একটি freeze খরচ হয়; সেই দিন
   পঞ্জিকায় `frozen` — সক্রিয় বলে চালানো হয় না, সক্রিয় দিনের
   গণনায়ও ঢোকে না। দুই বা বেশি দিনের ফাঁকে freeze কাজ করে না।
   হাতে freeze/repair দেওয়ার কোনো API নেই; প্রতিটি freeze
   খরচ audit-এ ওঠে। এর বাইরে repair নেই।
7. **কে দেখতে পারে:** শিক্ষার্থী শুধু নিজের; অভিভাবক শুধু
   যাচাইকৃত সংযোগে সন্তানের (port বাঁধা না থাকলে সৎ আটকানো)।
   শিক্ষক কারো একক ধারা দেখে না, শুধু নিয়ম ১১-এর সমষ্টি।
   প্রতিষ্ঠান-admin/ops কারো ধারা দেখে না।
   প্রতিটি সারিতে `tenant_id`; অন্য ভাড়াটের তথ্য কোনো পথেই নয়।
8. **শিশু-তথ্য ন্যূনতম:** উত্তরে নাম, যোগাযোগ, বয়স, যন্ত্র বা
   প্রমাণের সূত্র থাকে না — শুধু পরিচয়সূত্র, তারিখ, গণনা, অবস্থা
   ও বার্তা। `sourceRef` সংরক্ষণে hash, উত্তরে কখনো নয়।
9. **ছুটি/বিরতি (pause):** শিক্ষার্থী আগাম ঘোষণা করে, সর্বোচ্চ
   ১৪ দিন/বার, শুরুর তারিখ আজ বা ভবিষ্যতে (আজ ইতিমধ্যে সক্রিয়
   হলে আগামীকাল থেকে), পেছনের তারিখে কখনো নয় — ভাঙন ঢাকতে
   pause নয়। Pause-এর দিন ধারা ভাঙে না, বাড়েও না, সক্রিয় দিনের
   গণনায় ঢোকে না; পঞ্জিকায় `pause` লেখা থাকে। Pause-এর দিনে
   আসল কাজ হলে দিনটি সক্রিয় হয় (কাজই বড়)। ভবিষ্যতের pause
   বাতিল করা যায়। Freeze-এর সঙ্গে মিললে pause আগে, freeze খরচ
   হয় না।
10. **সাপ্তাহিক লক্ষ্য:** শিক্ষার্থী নিজে ঠিক করে সপ্তাহে কয় দিন
    চর্চা (১–৭, পূর্বনির্ধারিত ৫)। সপ্তাহ সোম–রবি, শিক্ষার্থীর
    সময়-অঞ্চলের স্থানীয় তারিখে। উত্তরে এই সপ্তাহের সক্রিয় দিন,
    লক্ষ্য ও `goalMet` সৎ সংখ্যায়; লক্ষ্য না মিললে শাস্তি, লজ্জা
    বা ক্ষতির বার্তা নয়। লক্ষ্য বদল শুধু সামনের হিসাবের জন্য,
    পুরোনো সপ্তাহ আবার লেখা হয় না। অন্য কেউ (অভিভাবক/শিক্ষক)
    লক্ষ্য বদলাতে পারে না।
11. **শিক্ষকের শ্রেণি-সারাংশ:** শুধু সমষ্টি গণনা (মোট শিক্ষার্থী,
    আজ সক্রিয়, এই সপ্তাহে সক্রিয়) নিজের শ্রেণি-পরিধিতে
    (`teacherScope` port); নাম, id, কারো ধারা বা ranking নয়।
    Port বাঁধা না থাকলে সৎ আটকানো।

## তথ্য মডেল
Spec-এর টেবিলনাম পাশাপাশি চলা learning বিষয়গুলোর সঙ্গে সংঘর্ষ
এড়াতে `learning_streak_` উপসর্গ পায়:
`activity_events` → `learning_streak_activity_events` (append-only
ঘটনা-খাতা, একমাত্র সত্য), `learning_activity_days` →
`learning_streak_activity_days` (ঘটনা থেকে তৈরি দিনের সারি),
`streak_snapshots` → `learning_streak_snapshots` (এক হিসাবের
সংরক্ষিত অনুলিপি, দ্বিতীয় সত্য নয়), `streak_freezes` →
`learning_streak_freezes`। সঙ্গে `learning_streak_settings`
(সাপ্তাহিক লক্ষ্য), `learning_streak_pauses` (ছুটি/বিরতি), audit ও
idempotency টেবিল।
সব টেবিলে `tenant_id`, RLS enabled+forced, app role-এর জন্য
permissive policy নেই (wiring-এ Coordinator scoped policy যোগ
করবেন)। Migration এখনো live PostgreSQL-এ চলেনি — আটকানো তালিকায়।

## API চুক্তি (এর বাইরে নতুন পথ নয়)
- `POST /api/learning/activity/ping` — শিক্ষার্থী নিজের অর্থপূর্ণ
  ঘটনা জানায়: `{ type, sourceRef, idempotencyKey? }`। ফল:
  `counted`, `duplicate`, আজকের স্থানীয় তারিখ, বর্তমান/সেরা
  ধারা, freeze জমা। অ-অর্থপূর্ণ type → `counted: false`।
  যাচাই ব্যর্থ → `EVENT_NOT_VERIFIED`; verifier port নেই →
  `ACTIVITY_VERIFIER_UNAVAILABLE` (৫০৩)।
- `GET /api/learning/streak/me` — নিজের ধারা; অভিভাবকের জন্য
  `?learnerId=` যাচাইকৃত সংযোগেই কেবল। `?format=screen` ও
  `?locale=bn|en` পর্দার রূপ দেয়, সংখ্যা একই।
- `GET /api/learning/streak/history` — পঞ্জিকা: `?days=` সীমাবদ্ধ
  (১–১৮০, default ৮৪), প্রতিদিন `active`/`frozen`/`missed`/
  `pending` (আজ) অবস্থা লেখা আকারে, রঙে নয় শুধু।
Architect এই নকশাতেই যোগ করেছেন (নতুন পথের শর্ত পূরণ করে):
- `PUT /api/learning/streak/settings` — শিক্ষার্থী নিজের
  `{ weeklyGoalDays }` (১–৭) বদলায়; অন্যের নয়।
- `POST /api/learning/streak/pauses` — `{ startDate, endDate }`
  আগাম ছুটি/বিরতি (নিয়ম ৯); `DELETE /api/learning/streak/pauses/{id}`
  ভবিষ্যতের pause বাতিল।
- `GET /api/learning/streak/courses/{courseId}/summary` — শিক্ষকের
  শ্রেণি সমষ্টি (নিয়ম ১১), শুধু গণনা।
Actor/tenant/role শুধু host session থেকে; body/query-র tenant,
role, streak, date দাবি ফেলে দেওয়া হয়। ভুল ইনপুটে কোন ক্ষেত্র
কেন বাতিল তা bn/en বার্তায়; নির্ভরশীল সেবা ব্যর্থ হলে সৎ
ত্রুটি-অবস্থা, পুরোনো সংখ্যা নতুন বলে নয়।

## প্রান্তিক অবস্থা (নকশাতেই স্থির)
এলাকার পঞ্জিকা বদল (নিয়ম ৪), একই কাজ বারবার পাঠানো
(idempotency + `sourceRef` dedupe + একই দিনে বহু ঘটনা = এক দিন),
দীর্ঘ বিরতির পর ফেরা (নিয়ম ৫), যন্ত্রের ঘড়ি ভুল (client সময়
দিন ঠিক করে না; অস্বাভাবিক ভবিষ্যৎ/অতীত সময় পাঠালে বাতিল),
মাঝপথে ব্যর্থতা (mutation rollback — অর্ধেক লেখা থাকে না),
খালি তথ্য (সৎ ০ ও শুরুর উৎসাহ, ভুয়া ধারা নয়), freeze সীমানা
(ঠিক এক দিনের ফাঁকেই সেতু, জমার ঊর্ধ্বসীমা ২)।

## Port (Coordinator বাঁধবেন; না বাঁধলে সৎ আটকানো)
`activityVerifier.verify({tenantId, learnerId, type, sourceRef})`,
`guardianLinks.isVerifiedGuardian(tenantId, guardianId, learnerId)`,
`teacherScope.listLearners(tenantId, teacherId, courseId)` (শ্রেণি
সমষ্টির জন্য; practice/mistake-notebook অন্য দলের — তাদের ঘটনা
`activityVerifier` দিয়েই আসবে, সরাসরি নির্ভরতা নয়),
ঐচ্ছিক `learnerProfiles.getTimezone(tenantId, learnerId)` (না
থাকলে `Asia/Dhaka` default, উত্তরে স্পষ্ট), ঐচ্ছিক `auditSink(row)`
(ব্যর্থ হলে পুরো mutation rollback)।

## পর্দা
ছাত্র ড্যাশবোর্ডের ধারাবাহিকতা কার্ড, চর্চার পঞ্জিকা-দৃশ্য,
উৎসাহ বার্তার জায়গা — একই view থেকে, bn/en, মোবাইলের ছোট
পর্দায় ভাঙে না, স্পর্শ-লক্ষ্য ≥৪৪px, অবস্থা লেখায় (রঙে নয়
শুধু), খালি ও আটকানো অবস্থা সৎ। পর্দার সংখ্যা = API-র সংখ্যা।

## Coordinator merge হালনাগাদ (ধাপ ৩১৬–৩৪০)

Coordinator merge-এ `learning/streak` একটাই সংস্করণ (৩৬/৩৬), spec-এর ৩টি + নকশা-বাঁধা settings/pauses/teacher-summary মোট ৭টি পথ wired, gate `tenant.resource.read`, audit chain বাঁধা। `activityVerifier` আসল practice-session/assessment-attempt/mistake-review/practice-answer store-এ বাঁধা (sourceRef = নথিভুক্ত সারির id), guardianLinks verified-only, teacherScope class-শিক্ষক সদস্যতায়; `learnerProfiles` বাঁধা নয় — ঘোষিত `Asia/Dhaka` default উত্তরে স্পষ্ট। বিস্তারিত `docs/qa/steps-0316-0340-merge-qa.md`।
গ্রাহক ০, আয় ০, পাইলট ০।
