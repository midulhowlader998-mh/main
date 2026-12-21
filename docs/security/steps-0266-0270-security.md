# ধাপ ২৬৬–২৭০ — ফল: Security যাচাই

পরীক্ষা: `exam/institution-result/tests/security.test.js` — **৭/৭
পাস** (মোট তালিকা ১৪/১৪)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি
service/API স্তরে চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ২৭০)
- **প্রকাশের আগে ফাঁস / অন্যের ফল — আটকানো।** প্রকাশের আগে
  শিক্ষার্থীর কাছে পত্র `NOT_FOUND`, তালিকা খালি; প্রকাশের পর শুধু
  নিজের সারি (অন্যের studentId/নম্বর JSON-এ নেই), অন্য সন্তানের
  অভিভাবকের কাছে `NOT_FOUND`; নাম/id অনুমান করে খোঁজাও `NOT_FOUND`
  — শিশুদের ফল জনসমক্ষে বা মেধা-তালিকা আকারে শিক্ষার্থীর কাছে যায়
  না।
- **মেধাক্রম কারসাজি / ভুয়া ফল — আটকানো।** body-তে
  `total: 200, rank: 1, gpa: 5, status: published`, নম্বরের সঙ্গে
  `grade: A+` বসিয়েও হিসাব সার্ভারেই হয় (মোট ২০, ফেল, ক্রম
  `null`, খসড়া)। হিসাবকারী নিজে প্রকাশ করতে পারে না
  (`PUBLISHER_MUST_DIFFER`); প্রকাশিত ফল বদলাতে দুই manager লাগে
  (অনুরোধকারী অনুমোদন করতে পারে না), পুরোনো revision অটুট থাকে।
- **ফল বদলে দেওয়া / কারসাজি শনাক্তকরণ — আটকানো ও ধরা পড়ে।**
  সংরক্ষিত entry হাতে বদলে দিলে `verify` পুনঃহিসাবে অমিল ধরে
  (`ok: false`); নম্বর-সেটের canonical hash প্রতিটি revision-এ
  থাকে। Audit ক্রম মিলিয়ে যাচাই (create→publish→correction.request→
  correction.apply→correction.approve)।
- **অন্য tenant-এর ফল — আটকানো।** অন্য tenant-এর admin দিয়ে পড়া,
  প্রকাশ, সংশোধন, audit সব `NOT_FOUND`; তালিকায় অন্য tenant-এর
  সারি ০। DB-তে composite `(tenant_id, id)` FK ও forced RLS, app
  role-এর permissive policy নেই; চার-চোখ ও অনুপস্থিত/ফেলের
  `null`-নিয়ম CHECK-এও বাঁধা।
- **ভূমিকার অপব্যবহার — আটকানো।** staff/teacher/student/ops দিয়ে
  প্রকাশ, প্রত্যাহার, সংশোধন সব `FORBIDDEN`; actor না থাকলে ৪০১।
  Teacher শুধু সামগ্রিক গণনা পায়, শিক্ষার্থীর সারি নয়; staff
  বোর্ড পড়ে কিন্তু revision/audit পায় না; ops শুধু পড়ে, কখনো
  বদলায় না। ফল-পত্রের hard-delete পথই নেই (DELETE ৪০৫)।
- **ভূমিকা বদল / mass-assignment — আটকানো।** body-র role/tenant/
  status/হিসাবি field whitelist-এ ফেলে দেওয়া হয়; actor শুধু host
  session থেকে।
- **দ্বৈত জমা / দুই সম্পাদক / ব্যর্থতায় আংশিক লেখা — আটকানো।**
  একই idempotency key-তে একই পত্র ফেরত, ভিন্ন payload-এ
  `IDEMPOTENCY_CONFLICT`; পুরোনো version-এ প্রকাশ
  `VERSION_CONFLICT`; audit sink ব্যর্থ হলে পুরো তৈরি ফিরে যায়
  (পত্র ০)।
- **বারবার চেষ্টা — হার সীমা।** বদল actor-প্রতি মিনিটে ১২০, তার
  বেশি `RATE_LIMITED` (৪২৯); জানালা পার হলে আবার চলে।

## সৎ সীমা
Session থেকে actor ও সদস্যতা (`studentId`/`childStudentIds`) বাঁধা,
পরীক্ষা মডিউল থেকে সম্পন্ন নম্বর টেনে আনা ও আসল PostgreSQL-এ
RLS/FK/CHECK প্রয়োগ Coordinator/host-এর; এখানে চুক্তি ও
আক্রমণ-প্রতিরোধ যুক্তি প্রমাণিত। Wired না হওয়া পর্যন্ত live দাবি
নেই।
