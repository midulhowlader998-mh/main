# ধাপ ২৭৬–২৮০ — সার্টিফিকেট: Architect নকশা

## পরিধি ও সীমানা
কোর্স/পরীক্ষা সম্পন্নের প্রমাণের ভিত্তিতে প্রতিষ্ঠানের সার্টিফিকেট ইস্যু,
যাচাই-কোড, ছাঁচ, বাতিল ও পুনঃইস্যু — স্কুল, কলেজ, মাদ্রাসা,
বিশ্ববিদ্যালয়, পলিটেকনিক, কোচিং সবার জন্য (ধরন তথ্য, ছাঁচ নয়)।
**ভুয়া সার্টিফিকেট সম্পূর্ণ নিষেধ** — এটাই এই বিষয়ের কেন্দ্রীয় নিয়ম।

বাদ: সম্পন্নতা ছাড়া ইস্যু, অন্য প্রতিষ্ঠানের নামে ইস্যু, নম্বর/গ্রেড
বাড়িয়ে লেখা, যাচাই ছাড়া সত্যতার দাবি, হাতে লেখা তথ্যে ইস্যু।
কাজ শুধু `apps/api/src/modules/certificate/` ও এই বিষয়ের তিনটি ডকে
(নকশা/QA/Security)। Shared wiring, OpenAPI, PROGRESS-এ হাত নয় —
মিলন Coordinator-এর কাজ। Learning মডিউলের নিজস্ব কোর্স-সার্টিফিকেট
(`learning_certificates`) আলাদা ব্যবস্থা, এখানে ছোঁয়া হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।

## প্রমাণিত ফাঁক (কোড বদলের আগে probe, ২০২৬-১২-২১)
`modules/`-এ প্রতিষ্ঠান-সার্টিফিকেট মডিউল ছিল না; `certificates`,
`certificate_templates`, `certificate_verifications` টেবিল/কোড
apps/packages-এ ০টি মিল (শুধু learning-এর `learning_certificates`)।
সম্পন্নতার প্রমাণ বেঁধে ইস্যু, বাতিল-সহ যাচাই, ছাঁচ — কিছুই ছিল না।

## অপরিবর্তনীয় নিয়ম (spec ২৭৬–২৮০)
1. **ইস্যু শুধু সম্পন্নতার লেখা থেকে:** আগে `completion` রেকর্ড থাকতে
   হবে (শিক্ষার্থী, প্রতিষ্ঠান, কোর্স/পরীক্ষার উৎস, শিরোনাম, ফল,
   সম্পন্নের তারিখ, লেখকের পরিচয়)। ইস্যুর অনুরোধে শুধু
   `completionId` + `templateId` — নাম, গ্রেড, প্রতিষ্ঠান, তারিখ
   payload-এ দিলেও whitelist-এ ফেলে দেওয়া হয়; সার্টিফিকেটের প্রতিটি
   তথ্য completion থেকে snapshot। হাতে লেখা তথ্যে ইস্যুর পথই নেই।
2. **দুই-ব্যক্তি শৃঙ্খল:** completion যিনি লিখেছেন, তিনি নিজে ইস্যু
   করতে পারবেন না (`ISSUER_IS_RECORDER`) — শিক্ষক/ব্যবস্থা সম্পন্নতা
   লেখে, owner/admin ইস্যু করে, দুজন আলাদা হতেই হবে।
3. **এক সম্পন্নতায় এক সক্রিয় সার্টিফিকেট:** দ্বিতীয় ইস্যু
   `DUPLICATE_CERTIFICATE`; idempotency key-তে একই জমা একই ফল
   (`duplicate: true`, কোড আবার দেখানো হয় না)। বাতিলের পর পুনঃইস্যু
   নতুন সার্টিফিকেট, আগেরটার `supersedesId` সংযোগসহ।
4. **যাচাই-কোড অনুমান-রোধী:** ১২৮-bit এলোমেলো কোড, শুধু SHA-256
   hash সংরক্ষিত, plaintext ইস্যু/rotate-এর উত্তরে একবারই। হারালে
   rotate — পুরোনো কোড সঙ্গে সঙ্গে অকার্যকর। Serial ক্রমিক ও
   প্রকাশ্য, কোড গোপন — দুটো আলাদা জিনিস।
5. **বাতিল চিরস্থায়ী ও দৃশ্যমান:** কারণ ছাড়া বাতিল নয়
   (`REASON_REQUIRED`), un-revoke পথ নেই। যাচাইয়ে বাতিল সার্টিফিকেট
   স্পষ্ট `revoked` + বাতিলের তারিখ দেখায়, গ্রেড দেখায় না।
   Completion বাতিল হলে তার সক্রিয় সার্টিফিকেটও একই কাজে বাতিল হয়
   (`completion_revoked`) — ভিত্তি গেলে সার্টিফিকেট টেকে না।
6. **নাম সংশোধন:** completion-এ নাম বদল কারণসহ; সক্রিয় সার্টিফিকেট
   থাকলে তা `name_correction` কারণে বাতিল হয়ে যায়, তারপর নতুন
   নামে পুনঃইস্যু। পুরোনো নামের সার্টিফিকেট চুপচাপ বদলে যায় না।
7. **ছাঁচ বদলালে পুরোনো বদলায় না:** ইস্যুর সময় rendered লেখা
   (বাংলা+ইংরেজি) ও template version snapshot থাকে। Placeholder
   শুধু whitelist: `{studentName} {title} {institutionName}
   {result} {completedOn} {issuedOn} {serial}` — অজানা placeholder
   ছাঁচ তৈরিতেই বাতিল। ছাঁচ ও completion-এর প্রতিষ্ঠান না মিললে
   `INSTITUTION_MISMATCH` — অন্য প্রতিষ্ঠানের নামে ইস্যু অসম্ভব।
8. **শিশুর তথ্য-সীমা:** সার্টিফিকেটে জন্মতারিখ, ঠিকানা, অভিভাবকের
   তথ্য, নম্বরের বিস্তারিত — এসব field-ই নেই। জনসমক্ষের যাচাইয়ে
   শিশুর (`isMinor`) নাম আড়াল করা (প্রথম নাম + `***`), গ্রেড কখনোই
   জনসমক্ষে নয়, studentId নয়। ভুল/অজানা কোডে একই generic
   `invalid` — কোন অংশ ভুল তা ফাঁস হয় না।

## সিদ্ধান্ত
- **তথ্য মডেল:** `certificate_completions`, `certificate_templates`,
  `certificates`, `certificate_verifications` (প্রতিটি যাচাই-চেষ্টার
  লেখা: hash, ফল, সময় — কোড plaintext নয়), `certificate_audit`
  (append-only)। সব সারিতে `tenant_id`; composite `(tenant_id, id)`
  FK, RLS forced, প্রতি টেবিলে tenant policy। সক্রিয়
  সার্টিফিকেটের অনন্যতা partial unique index-এও বাঁধা।
- **অনুমতি-সারণি:** ছাঁচ তৈরি/বদল, ইস্যু, বাতিল, completion বাতিল/
  নাম-সংশোধন শুধু `owner`/`admin`। Completion লিখতে পারে
  `teacher`/`owner`/`admin` (উৎস-ব্যবস্থা)। পড়া: owner/admin/staff
  সব (কোড/hash ছাড়া); `student` শুধু নিজের, `guardian` শুধু
  সন্তানের — অন্যেরটা `NOT_FOUND`। Download শুধু মালিক/অভিভাবক/
  owner/admin। Ops শুধু পড়ে (audit-সহ), কখনো ইস্যু/বাতিল নয়।
  জনসমক্ষের যাচাই actor ছাড়া, শুধু কোডে, হার-সীমাসহ।
  সদস্যতার উৎস host session-এর `studentId`/`childStudentIds`;
  body/query-র ভূমিকা/tenant/নাম/গ্রেড উপেক্ষা।
- **মেয়াদ:** ছাঁচে `validityDays` থাকলে `expiresOn` বসে; মেয়াদ
  পেরোলে যাচাইয়ে `expired` — বৈধ বলে চালানো হয় না।
- **প্রতিষ্ঠান বন্ধ হলেও যাচাই চলে:** যাচাই সার্টিফিকেটের snapshot
  থেকেই উত্তর দেয়, প্রতিষ্ঠানের বর্তমান অবস্থা লাগে না।
- **Audit আগে:** প্রতিটি বদলে audit; host audit sink ব্যর্থ হলে
  পুরো বদল ফিরে যায় (`AUDIT_UNAVAILABLE`)। Audit-এ কোড, hash,
  idempotency key নেই। ব্যর্থতায় আংশিক লেখা ০ (snapshot rollback)।
- **হার সীমা:** বদল actor-প্রতি মিনিটে ১২০; জনসমক্ষের যাচাই
  caller-প্রতি মিনিটে ৩০ (`RATE_LIMITED` ৪২৯) — কোড অনুমান ঠেকাতে।
- **যাচাই:** নাম/শিরোনাম ১–১৬০ অক্ষর (বাংলা+ইংরেজি), তারিখ বৈধ ও
  ভবিষ্যতের নয়, `sourceType` শুধু `course`/`exam`, প্রতিষ্ঠান-ধরন
  নির্দিষ্ট তালিকায়। ত্রুটি বাংলা+ইংরেজি, স্থির code-সহ।

## API ও পর্দা (ধাপ ২৭৮)
`POST/GET /api/certificates/templates`, `PATCH …/templates/{id}`,
`POST /api/certificates/completions`,
`POST …/completions/{id}/revoke|correct-name`,
`POST /api/certificates/issue`, `GET /api/certificates`,
`GET /api/certificates/{id}`, `POST …/{id}/revoke|rotate-code`,
`GET …/{id}/download|screen|audit`,
`POST /api/certificates/verify` (জনসমক্ষে) — pure handler; shared
wiring/OpenAPI Coordinator-এর, wired না হওয়া পর্যন্ত live দাবি নয়।
পর্দা: প্রশাসকের ইস্যু-বোর্ড, শিক্ষার্থীর সার্টিফিকেট তালিকা,
জনসমক্ষের যাচাই-ফল — বাংলা/ইংরেজি, খালি অবস্থা সৎ, অবস্থা পাঠ্যে
(রঙে নয়), touch target ≥৪৪px, HTML escape, কোড/hash পর্দায় নয়।
Download সৎ text rendition (serial-সহ, কোড ছাড়া); আসল PDF তৈরি
host-এর কাজ, এখানে PDF বলে চালানো হয় না।

## সৎ সীমা
In-memory reference store; migration আসল PostgreSQL-এ চালানো হয়নি।
Session/wiring/OpenAPI, কোর্স/পরীক্ষা মডিউল থেকে completion-এর আসল
স্বয়ংক্রিয় সংযোগ (এখন উৎস-ব্যবস্থা/শিক্ষক লেখে, দুই-ব্যক্তি শৃঙ্খলে
বাঁধা), PDF তৈরি, QR ছবি — Coordinator/host-এর কাজ। Wired না হওয়া
পর্যন্ত কোনো পথ live দাবি করা হয় না।
