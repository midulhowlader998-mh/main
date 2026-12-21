# ধাপ ২৩৬–২৪০ — রুটিন: Security যাচাই

পরীক্ষা: `academic/routine/tests/security.test.js` — **৮/৮ পাস**
(মোট তালিকা ২২/২২)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি service/API স্তরে
চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ২৪০)
- **অন্য প্রতিষ্ঠানের রুটিন বদল — আটকানো।** অন্য tenant-এর admin দিয়ে
  পড়া, victim tenant দাবি করে পড়া, নাম বদল, revise, বিকল্প বসানো,
  audit — সব `NOT_FOUND`; তালিকায় অন্য tenant-এর সারি ০। DB-তে
  composite `(tenant_id, id)` FK ও forced RLS, app role-এর permissive
  policy নেই।
- **অনুমতি ছাড়া প্রকাশ/বদল — আটকানো।** teacher/student/staff/ops —
  তৈরি, revise, বিকল্প সব `FORBIDDEN`; actor না থাকলে ৪০১। Ops পড়তে
  পারে, কখনো বদলায় না। রুটিনের hard-delete পথই নেই (DELETE ৪০৫)।
- **শিশুদের অবস্থান-সূচি ফাঁস — আটকানো।** অন্য সেকশনের শিক্ষার্থীর কাছে
  রুটিন `NOT_FOUND`; নিজ সেকশনের শিক্ষার্থীর উত্তরে অন্য সেকশন/শিক্ষকের
  কোনো চিহ্ন নেই (JSON ধরে যাচাই)। শিক্ষকও শুধু নিজের পর্ব দেখে, পুরো
  বোর্ড নয়। খসড়া ও revise-চলমান বদল শিক্ষার্থী/শিক্ষকের কাছে ফাঁস হয়
  না — প্রকাশিত স্ন্যাপশটই একমাত্র দৃশ্য।
- **সংঘর্ষ-সতর্কতা পাশ কাটানো — আটকানো।** API body-তে `force`/
  `ignoreConflicts` দিয়েও সংঘর্ষসহ প্রকাশ ৪০৯ `ROUTINE_CONFLICT`,
  সংঘর্ষের তালিকাসহ। অসম্পূর্ণ পর্বও একইভাবে আটকায়।
- **ভূমিকা বদল / mass-assignment — আটকানো।** body-তে `role: admin`,
  `isOps`, `status: published`, `publishedVersion: 99`, অন্য `tenantId`
  বসিয়েও শিক্ষার্থী ৪০৩ এবং admin-এর তৈরি রুটিন খসড়া v0-ই থাকে।
  Actor শুধু host session থেকে।
- **Audit ও বিজ্ঞপ্তি।** প্রতিটি বদলে কে/কী/কোন রুটিন লেখা থাকে
  (create→slot.add→publish ক্রম মিলিয়ে); idempotency key audit/উত্তরে
  ফাঁস হয় না; audit/বিজ্ঞপ্তি পড়া শুধু owner/admin/ops; audit sink
  ব্যর্থ হলে বদলই হয় না। বিজ্ঞপ্তি outbox-এ `pending` — পৌঁছানোর
  মিথ্যা দাবি নেই।
- **বারবার চেষ্টা — হার সীমা।** বদল actor-প্রতি মিনিটে ১২০, তার বেশি
  `RATE_LIMITED` (৪২৯); জানালা পার হলে আবার চলে।
- **নাম অনুমান করে তথ্য টানা — আটকানো।** নাম দিয়ে খোঁজার endpoint
  নেই, নামকে id হিসেবে দিলে `NOT_FOUND`; id এলোমেলো UUID v4। অনলাইন
  কক্ষের URL শুধু `https:` ও credential-ছাড়া।

## সৎ সীমা
Session থেকে actor ও সদস্যতা (`classIds`/`sectionIds`) বাঁধা,
`assignmentChecker` wiring, আসল PostgreSQL-এ RLS/FK প্রয়োগ ও বিজ্ঞপ্তি
পৌঁছানো Coordinator/host-এর; এখানে চুক্তি ও আক্রমণ-প্রতিরোধ যুক্তি
প্রমাণিত। Wired না হওয়া পর্যন্ত live দাবি নেই।
