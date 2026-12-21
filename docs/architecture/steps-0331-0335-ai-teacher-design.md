# ধাপ ৩৩১–৩৩৫: AI শিক্ষক — Architect নকশা

## সীমানা (আগে probe, duplicate নয়)
বিদ্যমান `apps/api/src/modules/ai/`-এ আছে: `tutor.js` (socratic/explain/quiz prompt + quiz JSON যাচাই),
`guardrails.js` (injection pattern EN/BN/HI/AR/ES/FR/DE, PII redact, output filter, untrusted wrap),
`provider.js` (`AiService`: provider না থাকলে `AI_PROVIDER_NOT_CONFIGURED`, server-side reserve, timeout abort),
`quota.js` (`CostLedger` reserve/settle/release), kill-switch, eval, postgres-store, migrations 0001–0002
(`ai_models/ai_budgets/ai_reservations/ai_requests/...`)। এগুলো **ছোঁয়া হয়নি, শুধু পড়া ও import** করা হয়েছে।

ফাঁক যা এই ধাপে `ai/ai-teacher/`-এ নতুন বানানো হলো:
1. পাঠ-প্রসঙ্গ বাঁধন — অনুমোদিত জ্ঞান-উৎস (`approvedSourceIds`) ছাড়া ব্যাখ্যা নয়; উদ্ধৃতি অনুমোদিত তালিকার বাইরে হলে উত্তর বাতিল → সৎ "জানি না"।
2. ধাপে ধাপে ইঙ্গিত-সিঁড়ি (hint ladder ১→২→৩, একই প্রশ্নে বাড়ে, ৩-এর পর শিক্ষকের কাছে পাঠানোর পরামর্শ)।
3. সরাসরি উত্তর না দেওয়া — পরীক্ষা চলমান (`examActive`) বা নকল/সরাসরি-উত্তর চাওয়া হলে hint-only বাধ্যতামূলক; hint উত্তরে "সঠিক উত্তর:/final answer:" থাকলে block + flag।
4. শিশু-নিরাপত্তা শক্ত করা — বয়স-শ্রেণি (`under13`/`13-17`/`adult`), যৌন/আত্মহত্যা/সহিংস নির্দেশ/ব্যক্তিগত যোগাযোগ চাওয়া input provider-এ যাওয়ার আগেই আটকানো; আত্মহত্যা-সংকেতে নিরাপদ বার্তা (বিশ্বস্ত বড়দের জানানো), provider ডাকা হয় না।
5. শিক্ষক তদারকি — report → safety flag; একই tenant-এর শিক্ষক flag-সারাংশ (শিশুর পুরো কথোপকথন নয়), admin খরচ-সারাংশ, অভিভাবক শুধু linked সন্তানের ব্যবহার-সারাংশ।
6. কথোপকথন মালিকানা + ভাড়াটে বিচ্ছিন্নতা — অন্যের/অন্য tenant-এর কথোপকথন 404 (অস্তিত্ব ফাঁস নয়)।
7. ব্যক্তিগত তথ্য provider-এ নয় — প্রশ্ন ও পাঠ-প্রসঙ্গ দুটোই `redactPii` দিয়ে ছাঁটা; output-ও `filterOutput`।
8. quota/খরচ ছাদ — শিক্ষার্থী-প্রতি দৈনিক প্রশ্ন-সীমা + tenant টোকেন-ছাদ, provider ডাকার আগে যাচাই; ছাদে সৎ থামা, ভুয়া উত্তর নয়।
9. বাংলা+EN পর্দা-লেখা (`screen.js`, key parity পরীক্ষিত), migration up+down।

## API চুক্তি (framework-নিরপেক্ষ handler, যৌথ wiring coordinator-এর)
- `POST /api/learning/ai-teacher/ask` → `askHandler(service, actor, body)`
- `GET /api/learning/ai-teacher/conversations` → `conversationsHandler`
- `POST /api/learning/ai-teacher/report` → `reportHandler`
- শিক্ষক/admin/অভিভাবক সারাংশ: `teacherFlagsHandler`, `adminUsageHandler`, `parentSummaryHandler`

ত্রুটি: `AI_TEACHER_PROVIDER_NOT_CONFIGURED` (503, আসল provider/key নেই — ভুয়া উত্তর নয়),
`CHILD_SAFETY_BLOCKED` (422), `EXAM_DIRECT_ANSWER_REFUSED` নয় — hint-only-তে নামিয়ে দেওয়া হয়,
`QUOTA_EXCEEDED` (429), `CONVERSATION_NOT_FOUND` (404), `FORBIDDEN_ROLE` (403), `INVALID_REQUEST` (400)।
অজানা/নিম্ন-আত্মবিশ্বাস/উৎসহীন উত্তরে সফল-আকারের সৎ `kind:"unknown"` ("জানি না"), বানানো উত্তর নয়।

## তথ্য মডেল
`ai_teacher_conversations`, `ai_teacher_messages`, `ai_teacher_safety_flags`, `ai_teacher_usage`
(migration `ai-teacher/migrations/0001_ai_teacher.sql` + `.down.sql`; প্রতিটিতে `tenant_id`, মালিক `learner_id`)।
In-memory store একই আকারে; আসল PostgreSQL wiring coordinator-এর যৌথ কাজ — এখানে দাবি করা হয়নি।

## প্রান্তিক অবস্থা
অস্পষ্ট/খালি প্রশ্ন 400; পাঠের বাইরের প্রশ্নে উৎস না মিললে unknown; একই প্রশ্ন বারবার → hint বাড়ে, সীমায় শিক্ষক-পরামর্শ;
provider ব্যর্থ/খালি/ভুল আকার → 503 সৎ ত্রুটি, কথোপকথনে ভুয়া assistant বার্তা লেখা হয় না; দ্বৈত জমায় usage একবারই গণনা (idempotencyKey)।

## আটকানো (সৎ)
আসল AI provider/key নেই → live উত্তর প্রমাণিত নয়, 503। Guardrail pattern-ভিত্তিক speed-bump, প্রমাণ নয় —
আসল সীমানা: system client-দেওয়া নয়, untrusted wrap, PII ছাঁটা, output filter, hint/exam নীতি server-এ।
গ্রাহক ০, আয় ০, পাইলট ০।

## Coordinator merge হালনাগাদ (ধাপ ৩১৬–৩৪০)

Coordinator merge-এ `ai/ai-teacher` মেরামতসহ একটাই সংস্করণ (১৫/১৫): spec-এর ৩টি + teacher-flags/admin-usage/parent-summary মোট ৬টি পথ `/api/v1/learning/ai-teacher/*`-এ wired, gate `tenant.resource.read`, audit chain বাঁধা (ব্যর্থতায় rollback)। Payload-এর actor/lesson/approvedSourceIds/examActive দাবি whitelist-এ বাদ; lesson/exam host port; অজানা বয়স অপ্রাপ্তবয়স্ক, অনুমান নয়। Provider/lessonSource/examState বাঁধা নয় — সৎ ৫০৩, কখনো canned উত্তর AI বলে নয়; শিশু-নিরাপত্তার নিরাপদ বার্তা তবু দেওয়া হয়। Migration-এ RLS enable+force যোগ হয়েছে। বিস্তারিত `docs/qa/steps-0316-0340-merge-qa.md`।
গ্রাহক ০, আয় ০, পাইলট ০।
