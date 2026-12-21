# ধাপ ২৬৬–২৯০ Coordinator merge QA

পরিধি: ফল (২৬৬–২৭০), প্রশ্নব্যাংক (২৭১–২৭৫), সার্টিফিকেট
(২৭৬–২৮০), শিশু নিরাপত্তা (২৮১–২৮৫), কোর্স (২৮৬–২৯০) — পাঁচ
বিষয়ের shared wiring, pg-proof পুনঃগণনা, OpenAPI, PROGRESS।
Push করা হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## মডিউল পরীক্ষা (Coordinator নিজে চালিয়ে গোনা)

| বিষয় | ফল |
|---|---|
| ফল | ১৪/১৪ |
| প্রশ্নব্যাংক | ১৬/১৬ |
| সার্টিফিকেট | ১৮/১৮ |
| শিশু নিরাপত্তা | ১৪/১৪ |
| কোর্স | ১৭/১৭ |
| মোট | ৭৯/৭৯, ব্যর্থ ০ |

## Wiring সিদ্ধান্ত

- ৮৪টি নতুন operation, প্রতিটি ঠিক একবার (ফল ১২, প্রশ্নব্যাংক
  ১৪, সার্টিফিকেট ১৬, শিশু নিরাপত্তা ১৮, কোর্স ২৪), সবই
  `wiring-steps-0266-0290.js` থেকে; router ১২৯৩ → ১৩৭৭। মডিউল
  নাম exam (ফল+প্রশ্নব্যাংক), certificate, safety, learning —
  certificate ও safety আসল নতুন discovered মডিউল (catalog
  ৪৭ → ৪৯, ওয়েব/মোবাইল catalog-এ সৎ UI-not-built পর্দা); ভুয়া
  institution-result/question-bank/child-safety/course-catalog
  মডিউল নাম নেই। `exam/index.js`-এ institutionResult ও
  questionBank, নতুন `safety/index.js`-এ childSafety namespace।
  নতুন RBAC code যোগ হয়নি — বিদ্যমান catalog gate প্রয়োজনীয়,
  মডিউল নিজে সঠিক ভূমিকা আবার যাচাই করে।
- সংঘর্ষ মেলানো: পুরনো অনলাইন পরীক্ষা (`/exam` attempt) ও
  learning সার্টিফিকেট (`/learning/certificates`,
  `/courses/certificates/verify`) আলাদা পরিধিতে থাকে — নতুন
  `/institution-results`, `/question-bank`, `/certificates`,
  `/child-safety`, `/course-catalog`-এর সঙ্গে কোনো route মেলে
  না, তাই কিছু অবসর দেওয়া হয়নি। Hard-delete শুধু
  প্রশ্নব্যাংকের exam-selection link ও কোর্সের module/lesson
  সারি মোছা (নকশা অনুযায়ী); ফল-পত্র, প্রশ্ন, সার্টিফিকেট,
  শিশু-প্রোফাইল, অভিভাবক-সংযোগ, প্রতিবেদন ও কোর্স মোছা যায় না।
- Gate: ফল পড়া `tenant.exam.read` (শিক্ষার্থী/অভিভাবক শুধু
  নিজের কার্ড, প্রকাশিত হলেই — মডিউলে), লেখা
  `tenant.exam.manage` (মডিউলে owner/admin, চার-চোখ), audit
  `tenant.audit.read`। প্রশ্নব্যাংক পড়া `tenant.exam.read`
  (শিক্ষার্থী/অভিভাবক/staff প্রকাশযোগ্য, উত্তর-চাবি ছাড়া),
  লেখা ও বাছাই `tenant.exam.manage` (শিক্ষক লেখক/পর্যালোচক,
  প্রশাসক প্রকাশ — মডিউলে), audit `tenant.audit.read`।
  সার্টিফিকেট যাচাই public (শুধু কোড, hash করা caller key-তে
  হার-সীমা; শিশুর নাম আড়াল, গ্রেড কখনো জনসমক্ষে নয়), পড়া
  `tenant.resource.read`, completion লেখা
  `tenant.resource.create` (শিক্ষক/প্রশাসক), ছাঁচ/ইস্যু/বাতিল/
  rotate `tenant.resource.publish` (মডিউলে owner/admin, ইস্যুকারী
  লেখক থেকে আলাদা; শিক্ষার্থীর নিজের rotate gate-এ আটক —
  self-service code না থাকা পর্যন্ত সৎ সীমা), audit
  `tenant.audit.read`। শিশু নিরাপত্তায় পড়া/contact-check
  `tenant.institution.read`, প্রতিবেদন ও সংযোগ-অনুরোধ
  `authenticated` (যেকোনো সদস্য প্রতিবেদন করতে পারে, পরিচয়
  session থেকে), নিবন্ধন/সিদ্ধান্ত/প্রত্যাহার/adult-transition/
  stats `tenant.institution.manage`, প্রতিবেদন transition/action
  `tenant.institution.manage` ও audit `tenant.audit.read` —
  কিন্তু মডিউলে শুধু `safety_officer`, আর সেই ভূমিকা
  self-registered অ্যাকাউন্টে বাঁধা হয়নি (manager প্রতিবেদন
  পর্যালোচনা/চাপা দিতে পারবে না), তাই পর্যালোচনা জীবন্তে সৎ
  ৪০৩ যতদিন staff grant ব্যবস্থা নেই। কোর্সে পড়া/ভর্তি/drop/
  সম্পন্ন/my-enrollments `tenant.resource.read`, তৈরি
  `tenant.resource.create`, সম্পাদনা/module/পাঠ/জমা/মূল্য/
  toggle/archive/edition/transfer `tenant.resource.update`,
  পর্যালোচনা `tenant.resource.publish` (মালিক-নন
  reviewer/admin/owner; `course_reviewer` বাঁধা হয়নি), audit
  `tenant.audit.read`।
- ভূমিকা: session-বাঁধা tenant membership থেকে প্রতি অনুরোধে
  নতুন করে পড়া (owner/admin নিজ নামে, manager→staff,
  member→student, viewer→guardian; আসল শিক্ষক-প্রমাণ থাকলে
  manager এই বিষয়গুলোতে `teacher`)। কোর্সে actor মানচিত্র:
  admin→`institution_admin`, student/guardian/staff→`learner`,
  teacher/owner নিজ নামে; বয়স-দাবি শিশু-নিরাপত্তা store থেকে
  (প্রোফাইলের জন্ম-বছর + যাচাই করা অভিভাবক-সংযোগ; প্রোফাইল না
  থাকলে বয়স অজানা, বানানো নয়)। শিশু নিরাপত্তায়
  `teacherOfChildIds` আসল ক্লাস শিক্ষক-সদস্যতা থেকে; অভিভাবক
  প্রবেশ শুধু মডিউলের যাচাই করা সংযোগে। body/query-র
  role/tenant বিশ্বাস করা হয় না। Ops read-all tenant route-এ
  বাঁধা হয়নি।
- বাঁধা port: পাঁচটিরই auditSink আসল per-tenant audit chain-এ
  (ব্যর্থ হলে মডিউলের ভেতরে rollback)। প্রতিটি JSON উত্তরে
  `portsBound` সৎ অবস্থা জানায়।
- আটকানো port (সৎ অবস্থা, ভুয়া সাফল্য নয়): কোর্স entitlement
  বাঁধা নয় — paid ভর্তি `pending_payment`, কখনো ভুয়া paid নয়;
  ফলের নম্বর institution-exam থেকে সরাসরি টানা হয় না (নম্বর-সেট
  ইনপুট, hash-বাঁধা); প্রশ্নের ছবি সংরক্ষণ/অস্তিত্ব যাচাই নয়;
  সার্টিফিকেট PDF/QR ও course/exam থেকে completion স্বয়ংক্রিয়
  সংযোগ নয় (download সৎ text); শিশু নিরাপত্তায় প্রমাণ-ফাইল
  সংরক্ষণ, অভিভাবক-নথি যাচাইয়ের আসল প্রক্রিয়া ও mail/SMS
  পৌঁছানো নয় (`pending_provider` মাত্র)।

## pg-proof পুনঃগণনা

- Scope ৭৬ → ৮১, migration ১৫৮ → ১৬৩ — ডিস্ক থেকে গোনা
  (`discoverMigrationPlan`)। নতুন পাঁচ scope: certificate,
  exam-institution-result, exam-question-bank,
  learning-course-catalog, safety-child-safety (প্রতিটিতে ১টি
  migration)। প্রতিটির down আছে, platform scope শেষে। Fake-pool
  harness শুধু আবিষ্কার/orchestration প্রমাণ করে; আসল
  PostgreSQL-এ migration/RLS প্রয়োগ প্রমাণিত নয়।

## গোনা ফল

- Merge regression আসল HTTP-তে ২/২ (route/gate একবার করে,
  বেনামি প্রত্যাখ্যান ও public যাচাইয়ে generic invalid; ফল
  চার-চোখ→প্রশ্নব্যাংক চাবি-গোপন→সার্টিফিকেট public যাচাই→
  শিশু-সংযোগ ও প্রতিবেদন পর্যালোচনা আটক→কোর্স ভর্তি/অগ্রগতি
  শৃঙ্খল শিক্ষক-প্রমাণসহ)।
- Syntax ১১৪৫/১১৪৫ ফাইল parse।
- OpenAPI পুনরুৎপাদন: ১৩৭৭ operation (৬৬৯ আসল schema, ৭০৮
  envelope-only — নতুন ৮৪টিই envelope-only), ১১৮৮ path, ৪৯
  মডিউল; `openapi:check` drift নেই।
- পুরো রিপো `npm test` ৩৫৮৯/৩৫৮৯ পাস, ব্যর্থ ০; typecheck ত্রুটি ০।
  প্রথম পূর্ণ চালানোয় ৪টি ব্যর্থ ছিল (wired-তালিকা, entry-point
  তালিকা, ওয়েব UI-not-built তালিকা ও মোবাইল notWired গণনায়
  certificate/safety বাদ) — ঠিক করে পুনঃচালানোয় ১টি অনিয়মিত ব্যর্থতা ধরা পড়ে — ফলের
  security পরীক্ষায় substring scan (`"41"`) UUID-তে মিথ্যা
  মিলছিল; কাঠামোগত যাচাইয়ে বদলে তৃতীয় পূর্ণ চালানোয় সব পাস।
- HTTP smoke: `GET /health` ২০০; বেনামি
  `/institution-results`, `/question-bank/questions`,
  `/certificates`, `/child-safety/children`,
  `/course-catalog/courses` সব ৪০১; বেনামি
  `POST /certificates/verify` অজানা কোডে ২০০ generic `invalid`। Router ১৩৭৭, discovered ৪৯, wired
  ৪৮ (avatars আবিষ্কৃত, import নয় — আগের অবস্থা)।

## প্রমাণিত নয় / আটকানো

- আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof; নতুন
  সার্ভিসগুলো in-memory (স্থায়ী সংগ্রহ নয়)।
- `safety_officer` ও `course_reviewer` staff grant (প্রতিবেদন
  পর্যালোচনা জীবন্তে আটক), কোর্স entitlement/পেমেন্ট, নম্বর
  সরাসরি টানা, ছবি/প্রমাণ-ফাইল/PDF/QR সংরক্ষণ, completion
  স্বয়ংক্রিয় সংযোগ, অভিভাবক-নথি যাচাই, বিজ্ঞপ্তি পৌঁছানো,
  শিক্ষার্থীর নিজের সার্টিফিকেট-code rotate gate।
- ওয়েব/মোবাইল পর্দা (certificate/safety UI-not-built সৎ)।
- গ্রাহক ০, আয় ০, পাইলট ০। Push করা হয়নি।
