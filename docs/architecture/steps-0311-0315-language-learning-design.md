# ধাপ ৩১১–৩১৫: ভাষা শেখা — Architect নকশা

## সীমানা (duplicate নয়)

বিদ্যমান `apps/api/src/modules/language/`-এ আগেই আছে: শব্দভাণ্ডার ও
বাক্য-কাঠামো (provenance-সহ import), SM-2 SRS কার্ড, frame drill,
enrollment, XP/streak অগ্রগতি, kill-switch, PostgreSQL store। এই স্তর
(`language/language-learning/`) সেগুলোর কোনোটিই আবার বানায় না।
নতুন শুধু:

- **শেখার পথ (path)**: লক্ষ্য ভাষা + উৎস ভাষা (default বাংলা) + CEFR
  স্তর-সিলিং + লিপির দিক (ltr/rtl) অনুযায়ী সাজানো পাঠক্রম।
- **একক (unit) ও পাঠ (lesson)**: ক্রমিক অবস্থান; প্রতিটি পাঠ
  বিদ্যমান বিষয়বস্তুর **রেফারেন্স** ধরে (`vocab`/`frame` id) —
  বিষয়বস্তু নিজে এখানে থাকে না, বানিয়েও ভরা হয় না।
- **অনুশীলন-ক্রম**: পাঠের ভেতরে ধাপের ক্রম (শব্দ-পর্যালোচনা →
  বাক্য-অনুশীলন → উচ্চারণ → কথোপকথন-প্রম্পট) পাঠের ধরন ও
  রেফারেন্স থেকে সার্ভারেই তৈরি হয়।
- **ক্রমিক gating**: আগের পাঠ সম্পন্ন না হলে পরের পাঠ তালাবদ্ধ;
  কঠিন স্তর আগে আসে না (এককের CEFR পথের সিলিংয়ের বেশি হতে
  পারবে না, এককের ক্রমে CEFR কমতে পারবে না)।
- **SRS-সংযোগ**: পাঠ সম্পন্ন বা শব্দ-চেষ্টার পর সেই রেফারেন্স SRS
  পোর্টে পাঠানো হয়; SRS নিজে বিদ্যমান মডিউলেরই থাকে। পোর্ট না
  থাকলে `srsStatus: "unbound"` সৎভাবে ফেরে — SRS অগ্রগতি বানানো
  হয় না, অগ্রগতি শুধু আসল চেষ্টা/সম্পন্নের রেকর্ড থেকে গণনা হয়।
- **উচ্চারণ-চেষ্টা**: রেকর্ড থাকে, বিচার বাইরের speech পোর্টের;
  পোর্ট না থাকলে `unavailable`, আত্মবিশ্বাস কম হলে `uncertain`,
  মাইক্রোফোন অনুমতি না পেলে `mic_denied` — কখনো ভুয়া পাস নয়।
- **সৎ ‘জানি না’**: শব্দ খোঁজে বিষয়বস্তু-পোর্টে না থাকলে
  `known: false, meanings: []`; অর্থ বানানো নিষেধ। একই শব্দের
  একাধিক অর্থ থাকলে সবগুলোই ফেরে, একটা বেছে দেওয়া হয় না।
  বিষয়বস্তু-পোর্টই না থাকলে সৎ 503 — খালি ফলকে ‘জানি না’ বলে
  চালানো হয় না।

## পোর্ট (host বাঁধবে; না বাঁধলে সৎ আটকানো)

- `contentSource.resolveRef` / `lookup` / `checkVocabAnswer`:
  রেফারেন্স প্রকাশিত কিনা, শব্দের অর্থ, উত্তর ঠিক কিনা। উৎস/
  লাইসেন্সের দাবি এই স্তর বানায় না; পোর্ট যা দেয় শুধু তাই ফেরে।
- `evidenceVerifier.verifyCompletion`: পাঠ সম্পন্নের প্রমাণ যাচাই।
  না থাকলে সম্পন্ন ধরা হয় না (503), প্রমাণ না মিললে 422।
- `speechJudge.judgePronunciation`: উচ্চারণের বিচার ও আত্মবিশ্বাস।
- `childSafety.check`: শিশু শিক্ষার্থীর বয়স-উপযোগিতা দরজা। শিশু
  হলে পোর্ট ছাড়া ভর্তি/সম্পন্ন/চেষ্টা/খোঁজ আটকানো (503);
  `adults_only` বা `minAge`-এর নিচে হলে স্থানীয়ভাবেই আটক।
- `auditSink`: প্রতিটি mutation-এর audit হুক; হুক ব্যর্থ হলে পুরো
  mutation rollback।
- `srsPort.recordAttempts`: আসল চেষ্টা থেকে SRS-এ পাঠানো।

## তথ্য মডেল

`language_learning_paths`, `language_learning_units`,
`language_learning_lessons`, `language_learning_enrollments`,
`language_learning_progress`,
`language_learning_pronunciation_attempts`,
`language_learning_vocab_attempts`, `language_learning_audit`,
`language_learning_idempotency` — প্রতিটিতে `tenant_id`, composite
`(tenant_id, id)` FK, RLS enable + force, app role-এর permissive
policy নেই (coordinator wiring-এ scoped policy বসাবে)। Spec-এর
`language_courses` / `language_units` / `language_progress` /
`pronunciation_attempts` ধারণা এই টেবিলগুলোতেই; `vocabulary_items`
ও `sentence_frames` বিদ্যমান মডিউলের বিষয়বস্তু, এখানে শুধু
রেফারেন্স — দ্বিতীয় কপি নয়।

## API চুক্তি

- `POST /api/learning/language/paths` (teacher/admin/owner: খসড়া)
- `GET /api/learning/language/paths`,
  `GET /api/learning/language/paths/{id}` (ভূমিকা অনুযায়ী দৃশ্য)
- `POST /api/learning/language/paths/{id}/units`,
  `POST .../units/{unitId}/lessons` (খসড়ায় কাঠামো; মালিক/admin)
- `POST .../paths/{id}/publish|archive` (admin/owner/ops; নিজের তৈরি
  নিজে প্রকাশ নয়; প্রকাশ-শর্ত: অন্তত একটি একক ও পাঠ, প্রতিটি পাঠে
  রেফারেন্স, বিষয়বস্তু-পোর্টে সব রেফারেন্স প্রকাশিত ও উপযোগী,
  শিশু-উপযোগিতা চিহ্নিত)
- `GET /api/learning/language/path?targetLanguage=..` (শিক্ষার্থীর
  নিজের পথ: ক্রম, তালা/খোলা, সম্পন্ন গণনা — spec-এর মূল পথ)
- `POST /api/learning/language/paths/{id}/enroll|drop`
- `POST /api/learning/language/lessons/{id}/complete` (spec-এর পথ;
  প্রমাণ-পোর্ট যাচাই ছাড়া সম্পন্ন নয় — ভুয়া সম্পন্নে স্তর বাড়ে না)
- `POST /api/learning/language/pronunciation` (spec-এর পথ)
- `POST /api/learning/language/vocab-attempts` (শব্দ অনুশীলন;
  বিচার বিষয়বস্তু-পোর্টের, না থাকলে 503)
- `GET /api/learning/language/lookup?targetLanguage=..&term=..`
- `GET .../paths/{id}/summary` (teacher/admin: শুধু গণনা, নাম নয়)
- `GET .../child-level?childId=..` (অভিভাবক: host-এর `childIds`
  দাবির ভেতরের সন্তানই শুধু)
- `GET .../quality` (admin/owner/ops: রেফারেন্স-ঘাটতির তালিকা)
- `GET .../paths/{id}/audit`, `GET .../paths/{id}/screen`,
  `GET .../path/screen` (বাংলা/EN পর্দা)

Actor/tenant/role/শিশু-দাবি শুধু host session থেকে; body-র
tenantId/role/status/level/score/ageYears ফেলে দেওয়া হয়। অন্য
tenant-এর পথ `NOT_FOUND`। `evidenceRef`/`audioRef` কোনো দৃশ্য,
পর্দা বা audit detail-এ যায় না।

## প্রান্তিক অবস্থা

অজানা শব্দ → সৎ জানি-না। RTL লিপি → পর্দায় `dir="rtl"` ও
`unicode-bidi:isolate`, ভাঙন নয়; পরিচিত RTL ভাষায় ltr দাবি
বাতিল। মাইক্রোফোন অনুমতি না পাওয়া → `mic_denied` চেষ্টা হিসেবে
রেকর্ড, বিচার নয়। একাধিক অর্থ → সব অর্থ। দ্বৈত জমা →
idempotency চাবি ও সম্পন্নের duplicate ফল। Version conflict 409।
হার-সীমা অতিক্রমে 429। বাইরের পোর্ট না থাকলে সৎ 503 বা
`unavailable` অবস্থা — ভুয়া সাফল্য নয়।

## আটকানো (সৎ)

আসল ভাষা-বিষয়বস্তু (শব্দ/বাক্য) এই স্তরে নেই — বিদ্যমান মডিউলে
provenance-সহ import হতে হবে এবং `contentSource` পোর্ট বাঁধতে
হবে। অডিও/TTS/speech-recognition সরবরাহকারী নেই। প্রমাণ-যাচাই ও
শিশু-সুরক্ষা পোর্ট host-এর বাঁধা বাকি। PostgreSQL migration লাইভে
চালানো হয়নি। যৌথ wiring/OpenAPI/RBAC coordinator-এর। গ্রাহক ০,
আয় ০, পাইলট ০।
