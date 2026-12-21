# ধাপ ৩১৬–৩৪০ — merge QA (Coordinator)

দুই স্ট্রিমের সংঘর্ষ মেলানো হয়েছে, duplicate রাখা হয়নি, প্রতি
বিষয়ে একটাই সংস্করণ। অন্য স্ট্রিম সক্রিয় থাকায় প্রথমে
অপেক্ষা করে স্থিতিশীলতা নিশ্চিত করা হয়েছে (সংশ্লিষ্ট
ডিরেক্টরিতে সাম্প্রতিক বদল নেই), তারপর প্রতিটি প্রার্থীর
নিজের পরীক্ষা Coordinator নিজে চালিয়ে গণনা করেছেন।
গ্রাহক ০, আয় ০, পাইলট ০।

## বিজয়ী বাছাই (গণনা + spec-মিল)
- **অনুশীলন (৩১৬–৩২০):** `learning/practice` — ২৬/২৬ পাস,
  spec-এর ঠিক ৩টি পথ। নকশা/QA/Security এই মডিউলেরই
  (বাদে উত্তর-চাবি ফাঁস ও অঘোষিত উপযোগিতায় শিশু-প্রবেশ —
  দুই ত্রুটি ধরা পড়ে ঠিক করা, নতুন পরীক্ষাসহ)।
- **ভুলের খাতা (৩২১–৩২৫):** `learning/mistake-notebook` —
  ৩৬/৩৬ পাস, spec-এর ঠিক ৩টি পথ (spec-এর
  `learning/mistake-book` নামের মডিউল এটাই)। দুই লেখকের
  মিশ্র কাজ এক সংস্করণে মেলানো; নকশা/QA/Security চূড়ান্ত
  কোডের সঙ্গে মিলিয়ে হালনাগাদ।
- **ধারাবাহিকতা (৩২৬–৩৩০):** `learning/streak` — ৩৬/৩৬
  পাস। Spec-এর ৩টি পথের সঙ্গে নকশা-বাঁধা settings/pauses/
  শিক্ষক-সারাংশ route (নকশায় Architect-যোগ, প্রতিটি
  পরীক্ষিত) — মোট ৭টি operation। মিশ্র চালানে আগের
  ব্যর্থতা আর নেই।
- **AI শিক্ষক (৩৩১–৩৩৫):** `ai/ai-teacher` — Coordinator
  মেরামতের পর ১৫/১৫ পাস (spec-এর `learning/ai-teacher`
  নামের মডিউল এটাই)। মেরামত: একীভূত route তালিকা
  (spec-এর ৩টি + teacher-flags/admin-usage/parent-summary),
  payload-এর actor/lesson/approvedSourceIds/examActive দাবি
  whitelist-এ বাদ (lesson/exam host port), অজানা বয়স
  অপ্রাপ্তবয়স্ক — অনুমান নয়, audit hook ব্যর্থতায় rollback,
  বাংলা+EN ত্রুটি, migration-এ RLS enable+force।
- **অভিভাবক সংযোগ (৩৩৬–৩৪০):** `safety/guardian-link` —
  ১৬/১৬ পাস, ১৫টি operation। অন্য বাস্তবায়ন
  `safety/parent-link` ১৩/১৩ — রিপোর বাইরে
  `retired-duplicates-316-340/safety-parent-link`তে
  সংরক্ষিত (নকশা নথিসহ), মুছে ফেলা হয়নি। Audit action
  dot-নামে ঠিক করা হয়েছে যাতে tenant audit chain গ্রহণ করে।

মোট মডিউল পরীক্ষা ২৬+৩৬+৩৬+১৫+১৬ = ১২৯/১২৯ পাস।

## Wiring
- নতুন `apps/api/src/server/wiring-steps-0316-0340.js`
  (আগের চক্রের ধাঁচে): অনুশীলন ৩, ভুলের খাতা ৩,
  ধারাবাহিকতা ৭, AI শিক্ষক ৬, অভিভাবক সংযোগ ১৫ = ৩৪টি
  operation, প্রতিটি ঠিক একবার, বিদ্যমান catalog gate
  `tenant.resource.read`-এ, নতুন RBAC code ছাড়া (gate
  প্রয়োজনীয়, যথেষ্ট নয় — প্রতিটি মডিউল নিজের ভূমিকা-ছক
  আবার যাচাই করে)। মডিউল নাম learning/ai/safety (ভুয়া নাম
  নেই), catalog ৪৯-ই থাকে। Router ১৪৬৪ → ১৪৯৮। Hard
  delete শুধু streak pause বাতিলে; guardian DELETE মানে
  status বদলে ছিন্ন করা, সারি মোছা নয়।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। অনুশীলন/ভুলের
  খাতা/ধারাবাহিকতায় admin→institution_admin; AI শিক্ষকে
  student/staff→learner, guardian→parent, owner/admin→admin;
  অভিভাবক সংযোগে student/guardian/owner/admin যেমন আছে।
  অভিভাবকের সন্তান-সংযোগ এই চক্রে শুধু যাচাই-করা সংযোগ
  (child-safety verified + সক্রিয় guardian-link) — শ্রেণি
  থেকে অনুমান করা child id অভিভাবক-প্রমাণ নয়। বয়স-দাবি
  child-safety store থেকে (প্রোফাইল না থাকলে অজানা,
  বানানো নয়)। safety_officer self-registered অ্যাকাউন্টে
  বাঁধা হয়নি — প্রমাণ-সিদ্ধান্ত সৎভাবে FORBIDDEN।
- বাঁধা port: পাঁচটিরই audit chain; অনুশীলনের
  guardianLinks/roster, ভুলের খাতা ও ধারাবাহিকতার
  guardianLinks/teacherScope যাচাই-করা সংযোগ ও আসল
  শ্রেণি-শিক্ষক সদস্যতায়; ভুলের খাতার `attempts` আসল
  practice-উত্তর ও প্রকাশিত assessment-উত্তর store-এ
  (লুকানো answer key কখনো খাতায় ঢোকে না); ধারাবাহিকতার
  `activityVerifier` আসল practice-session/
  assessment-attempt/mistake-review/practice-answer store-এ
  (sourceRef = নথিভুক্ত সারির id, বাকি সব সৎ not-verified)।
- সৎ আটকানো port: অনুশীলনের `questionSource` (৫০৩,
  উদ্ভাবিত প্রশ্ন নয়) ও `writtenGrader` (লিখিত উত্তর
  `pending_review`); ধারাবাহিকতার `learnerProfiles`
  (ঘোষিত `Asia/Dhaka` default, উত্তরে স্পষ্ট); AI শিক্ষকের
  provider (৫০৩ — কখনো canned উত্তর AI বলে নয়),
  lessonSource (৫০৩, শিশু-নিরাপত্তার নিরাপদ বার্তা তবু
  দেওয়া হয়) ও examState (সরাসরি-উত্তর চাওয়া তবু
  hint-only-তে নামে); অভিভাবক সংযোগের evidencePort
  (প্রমাণ-পথ ৫০৩)।

## গোনা ফল
- Merge regression আসল HTTP-তে ২/২
  (`steps-0316-0340-merge.test.js`): ৩৪টি route ঠিক একবার
  ও gate মিল, বেনামি ৪০১, portsBound সৎ; শৃঙ্খল —
  যাচাই-করা সংযোগ ছাড়া অভিভাবক কিছুই দেখে না, শিক্ষার্থীর
  code-এ admin ছাড়া সংযোগ, view-only বাতিল, অনুশীলনে
  উত্তর-চাবি আগে ফাঁস নয় ও ভুলে ব্যাখ্যা, ভুলের খাতা আসল
  practice-উত্তর থেকে সংগ্রহ ও যাচাই-করা সংশোধন, ভুয়া
  কার্যকলাপে ধারা বাড়ে না কিন্তু সম্পন্ন practice session
  যাচাই হয়, AI শিক্ষক সৎ ৫০৩ ও নিরাপদ বার্তা, ছিন্ন করা
  সঙ্গে সঙ্গে কার্যকর।
- pg-proof পুনঃগণনা: scope ৮৬ → ৯১ (৯০ মডিউল scope +
  platform; নতুন ai-ai-teacher, learning-mistake-notebook,
  learning-practice, learning-streak, safety-guardian-link),
  migration ১৬৮ → ১৭৩, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়)।
- Syntax ১২২১/১২২১, OpenAPI ১৪৯৮ operation (৬৬৯ আসল
  schema, ৮২৯ envelope-only), ১৩০১ path, ৪৯ মডিউল, drift
  নেই; পুরো রিপো ৩৮৩৩/৩৮৩৩ পাস, ব্যর্থ ০, typecheck
  ত্রুটি ০।

## আটকানো (সৎ)
আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof, অনুশীলনের
প্রশ্ন-উৎস ও লিখিত-মূল্যায়ন সরবরাহকারী, AI provider/key ও
পাঠ-উৎস/exam-state port, অভিভাবক প্রমাণ-যাচাই port ও
safety_officer staff grant, learner profile সময়-অঞ্চল,
ওয়েব/মোবাইল পর্দা আসল যন্ত্রে, স্থায়ী সংগ্রহ। কোনোটিই
পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
