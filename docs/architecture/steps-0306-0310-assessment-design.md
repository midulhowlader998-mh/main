# ধাপ ৩০৬–৩১০ — মূল্যায়ন: Architect নকশা

## probe: যা আছে, যা নেই (গণনা থেকে)

- `learning` মূল অংশে সাধারণ quiz আছে: শুধু MCQ (`correctIndex`),
  `passPercent`, `maxAttempts`, সঙ্গে-সঙ্গে জমা। নেই: শুরু-করা
  চেষ্টা ও সার্ভার-ঘড়ির সময়-সীমা, খসড়া উত্তর সংরক্ষণ (autosave),
  লিখিত উত্তর ও রুব্রিক, শিক্ষকের নম্বর, ফল প্রকাশ আটকে রাখা,
  প্রশ্ন বাতিলে পুনঃহিসাব, প্রশ্নভিত্তিক নম্বর/ঋণাত্মক নম্বর,
  পুনঃচেষ্টার নীতি (সেরা/সর্বশেষ), অভিভাবকের দৃষ্টি, মেয়াদ-শেষ
  চেষ্টার সৎ নিষ্পত্তি।
- `exam` মডিউল প্রতিষ্ঠান-পরীক্ষার (MCQ+CQ, merit, window) —
  কোর্সের সঙ্গে বাঁধা নয়। `exam/question-bank` প্রশ্নের ভাণ্ডার,
  চেষ্টা/নম্বর নয়। `exam/institution-exam/result` প্রতিষ্ঠানভিত্তিক।
- `learning/assessment` নামে কিছু ছিল না (grep-এ ০ মিল)।

**নতুন স্তরের সীমানা:** কোর্স-ভিত্তিক মূল্যায়ন — একটি কোর্সের
(`courseId`) অধীনে কুইজ/পরীক্ষা/লিখিত মূল্যায়ন, তার প্রশ্ন, চেষ্টা,
নম্বর, পাস নিয়ম, পুনঃচেষ্টা ও ফল প্রকাশ। প্রতিষ্ঠান-পরীক্ষা,
প্রশ্নব্যাংক ও সাধারণ quiz-এর কাজ এখানে আবার বানানো হয় না;
প্রশ্ন এখানে মূল্যায়নের নিজের সারি (ব্যাংক থেকে বাছাই হলে
`questionBankRef` শুধু সূত্র, উত্তর-চাবি এই মডিউলেই গোপন থাকে)।

## অটল নিয়ম

1. উত্তর-চাবি (সঠিক বিকল্প, model answer, রুব্রিক, ব্যাখ্যা)
   শিক্ষার্থী/অভিভাবক/ops-এর কোনো view, পর্দা, audit detail বা
   ত্রুটিতে কখনো নয়; শিক্ষক/প্রশাসক নিজের মূল্যায়নেই দেখেন।
2. নম্বর সার্ভারে গণনা: body-র `score/passed/percent/role/tenantId`
   whitelist-এই বাদ। প্রতিটি নম্বরের পেছনে প্রশ্নভিত্তিক হিসাব
   (earned/max/অবস্থা) থাকে; ফল প্রতিবার সংরক্ষিত উত্তর+নম্বর+
   বাতিল-অবস্থা থেকে হিসাব হয়, cache নয় — পুনঃনম্বর/বাতিলে
   পুরোনো মোট থাকে না।
3. চেষ্টা-সীমা ও সময়-সীমা সার্ভার-ঘড়িতে (`now()` host থেকে):
   `deadline = startedAt + timeLimitSec`; client-এর পাঠানো সময়
   বিশ্বাস নয়। মেয়াদ পেরিয়ে জমা এলে চেষ্টা `expired` হয়ে
   autosave করা উত্তরেই নম্বর হয় — ভুয়া `submitted` নয়।
4. জমার পর উত্তর বদল নয়; একই idempotency চাবিতে একই জমা
   duplicate, ভিন্ন জমা conflict; খালি উত্তরপত্র বৈধ (০)।
5. লিখিত উত্তর শিক্ষকের নম্বর ছাড়া চূড়ান্ত নয়: বাকি থাকলে
   `pending_marking`, মোট/শতাংশ/পাস `null` — আংশিক যোগফল
   চূড়ান্ত ফল সাজে না। নিজের খাতা নিজে দেখা (নম্বর দেওয়া) নয়;
   পুনঃনম্বরে কারণ বাধ্যতামূলক, ইতিহাস append-only।
6. অপ্রকাশিত ফল শিক্ষার্থী/অভিভাবক দেখে না (`resultRelease:
   manual` হলে শিক্ষক `publish-results` না করা পর্যন্ত)।
   অভিভাবক শুধু session-এর `linkedLearnerIds`-এর প্রকাশিত ফল।
7. প্রকাশিত মূল্যায়নের প্রশ্ন জমে যায় (বদল/মোছা নয়); ভুল
   প্রশ্ন কারণসহ বাতিল (`void`) — বাতিল প্রশ্ন সর্বোচ্চ ও প্রাপ্ত
   দুই থেকেই বাদ, সব চেষ্টার ফল পুনঃহিসাব হয়।
8. ভর্তি যাচাই host-এর `courseAccess` port দিয়ে; port না থাকলে
   বা উত্তর না মিললে চেষ্টা শুরু হয় না (`ACCESS_UNAVAILABLE`) —
   ভুয়া প্রবেশ নয়। `requiresEnrollment: false` হলে port লাগে না।
9. tenant বিচ্ছিন্নতা সব সারিতে; অন্য tenant-এর id `NOT_FOUND`
   (অস্তিত্ব ফাঁস নয়)। ops শুধু সমষ্টি গণনা, উত্তর-চাবি/খাতা নয়।
10. সব বদল snapshot-rollback (audit sink ব্যর্থ হলেও পুরো বদল
    ফিরে যায়), `expectedVersion` সংঘাতে `VERSION_CONFLICT`,
    rate limit, বাংলা+EN ত্রুটি/পর্দা।

## তথ্য মডেল (migration `0001_course_assessment.sql`)

Spec-এর নামগুলো `course_assessment_` উপসর্গে (learning_quizzes/
exam_attempts আগেই আছে): `course_assessment_assessments`,
`course_assessment_questions`, `course_assessment_attempts`,
`course_assessment_attempt_answers`, `course_assessment_results`
(প্রকাশ-অবস্থা ও চূড়ান্ত snapshot-সূত্র; হিসাব সেবায়),
`course_assessment_marking_rubrics`, সঙ্গে `..._marking_history`,
`..._audit`, `..._idempotency`। প্রতিটি টেবিলে `tenant_id`,
composite `(tenant_id, id)` FK, forced RLS (permissive policy
ছাড়া; wiring-এ Coordinator scoped policy যোগ করবেন), down ফাইল।
নম্বর শতাংশ-এককে পূর্ণসংখ্যা (`marks_hundredths`) — float ভুল নয়।

## API চুক্তি

Spec-এর তিনটি পথসহ (নকশায় এখানে স্থির): `POST
/api/learning/assessments`, `GET /api/learning/assessments`,
`GET/PATCH /api/learning/assessments/{id}`, `POST
.../{id}/questions`, `DELETE .../{id}/questions/{qid}`, `POST
.../{id}/publish|close|publish-results`, `POST
.../{id}/questions/{qid}/void`, `POST
/api/learning/assessments/{id}/attempts`, `POST
/api/learning/attempts/{id}/answers` (autosave), `POST
/api/learning/attempts/{id}/submit`, `GET
/api/learning/attempts/{id}`, `POST /api/learning/attempts/{id}/mark`,
`GET /api/learning/results/me`, `GET
/api/learning/assessments/{id}/results`, `GET .../{id}/screen`।
Actor/tenant/role/linkedLearnerIds শুধু host session থেকে।

## অনুমতির ছক

| কাজ | শিক্ষক (মালিক) | প্রতিষ্ঠান প্রশাসক | শিক্ষার্থী | অভিভাবক | ops |
|---|---|---|---|---|---|
| তৈরি/প্রশ্ন/প্রকাশ/বন্ধ/বাতিল/ফল-প্রকাশ | নিজের | সব (নিজ tenant) | না | না | না |
| চেষ্টা শুরু/autosave/জমা | না | না | নিজের, ভর্তি থাকলে | না | না |
| লিখিত নম্বর | নিজের মূল্যায়ন, নিজের খাতা নয় | হ্যাঁ, নিজের খাতা নয় | না | না | না |
| ফল দেখা | নিজের মূল্যায়নের সব | সব | নিজের, প্রকাশিত হলে | সংযুক্ত সন্তানের প্রকাশিত | শুধু গণনা |
| উত্তর-চাবি | নিজের | হ্যাঁ | কখনো নয় | কখনো নয় | কখনো নয় |

## ধাপের সীমানা

- ৩০৬ ক: এই নকশা। ৩০৭ খ: service মূল প্রবাহ (তৈরি→প্রশ্ন→
  প্রকাশ→চেষ্টা→autosave→জমা→সার্ভার-নম্বর→লিখিত নম্বর→ফল)।
  ৩০৮ গ: routes + বাংলা/EN পর্দা (শুরু, প্রশ্নোত্তর, ফল, খাতা)।
  ৩০৯ ঘ: প্রান্তিক — দ্বৈত জমা, মেয়াদ-শেষ, খালি পত্র, বাতিল
  প্রশ্নে পুনঃহিসাব, চেষ্টা-সীমা, অপ্রকাশিত ফল, version/audit।
  ৩১০ ঙ: Security — উত্তর-চাবি টানা, অন্যের ফল, নম্বর বদলে
  পাঠানো, পাস এড়িয়ে দাবি, tenant পেরোনো।

সৎ সীমা: in-memory reference store; migration আসল PostgreSQL-এ
চালানো হয়নি; session/wiring/OpenAPI ও `courseAccess` port বাঁধা
Coordinator/host-এর কাজ — wired না হওয়া পর্যন্ত live দাবি নয়।
গ্রাহক ০, আয় ০, পাইলট ০।
