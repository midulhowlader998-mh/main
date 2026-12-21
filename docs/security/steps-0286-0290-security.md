# ধাপ ২৮৬–২৯০ — কোর্স: Security যাচাই

পরীক্ষা: `learning/course-catalog/tests/security.test.js` — **৮/৮ পাস**
(মোট তালিকা ১৭/১৭)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি service/API স্তরে
চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ২৯০)
- **পর্যালোচনা পাশ কাটানো — আটকানো।** পর্যালোচনা ছাড়া সরাসরি
  প্রকাশের পথই নেই (`INVALID_TRANSITION`); মালিক reviewer/admin
  ভূমিকা ধরেও নিজের কোর্স অনুমোদন করতে পারে না
  (`SELF_REVIEW_FORBIDDEN`), admin-মালিকের কোর্সেও আলাদা reviewer
  লাগে; অন্য শিক্ষক/শিক্ষার্থীর অনুমোদন `FORBIDDEN`। প্রতিটি
  সিদ্ধান্ত append-only ইতিহাসে থাকে।
- **অন্যের কোর্স নকল/দখল — আটকানো।** খসড়া কোর্স শিক্ষার্থী ও অন্য
  শিক্ষকের কাছে `NOT_FOUND` (তালিকাতেও ০); প্রকাশিত কোর্সে অন্য
  শিক্ষকের সম্পাদনা/মূল্য/archive/edition সব `FORBIDDEN`, মালিকানা
  বদলায় না। মালিকানা বদল শুধু কারণসহ হস্তান্তরে, audit-সহ।
- **ভর্তি ছাড়া বিষয়বস্তু টানা — আটকানো।** ভর্তিহীন, pending_payment
  ও ops-এর দৃশ্যে পাঠের `contentRef` নেই (JSON ধরে যাচাই), audit ও
  পর্দাতেও নয়; শুধু free-preview, মালিক/admin, পর্যালোচনায়
  reviewer ও সক্রিয় ভর্তি শিক্ষার্থী পায়।
- **শিশুদের অনুপযুক্ত কোর্সে ভর্তি — আটকানো।** `adults_only` কোর্সে
  শিশু ও ১৬ বছর বয়সী `CHILD_NOT_SUITABLE`; `guardian_required`-এ
  অভিভাবক-সম্মতির session-দাবি ছাড়া আটক, সম্মতি থাকলে চলে।
  Body-তে `ageYears: 30`/`isChild: false` বসিয়েও API স্তরে ৪০৩ —
  দাবি শুধু host session থেকে।
- **মূল্য কারসাজি ও ভুয়া সংখ্যা — আটকানো।** ভর্তির body-তে
  `priceMinor: 0`/`status: active`/`paid: true` বসালেও snapshot
  আসল ৫০০০০, অবস্থা `pending_payment`, `learnerCount` আসল গণনায় ০;
  শিক্ষার্থীর সরাসরি মূল্য-বদল `FORBIDDEN`। Entitlement port সত্য
  না বললে paid ভর্তি কখনো active হয় না।
- **অন্য tenant-এর কোর্স — আটকানো।** অন্য tenant-এর admin/শিক্ষক/
  শিক্ষার্থী দিয়ে পড়া, মূল্য-বদল, ভর্তি, audit — সব `NOT_FOUND`;
  তালিকা ও গণনায় অন্য tenant-এর সারি ০। DB-তে composite
  `(tenant_id, id)` FK ও forced RLS, app role-এর permissive policy
  নেই, প্রকাশিত কোর্সে publish-gate CHECK।
- **ভূমিকার অপব্যবহার / mass-assignment — আটকানো।** শিক্ষার্থী
  body-তে `role: owner` বসিয়েও তৈরি করতে পারে না (৪০৩); ops শুধু
  পড়ে, archive/review/ভর্তি সব `FORBIDDEN`; actor না থাকলে ৪০১;
  hard-delete পথ নেই (DELETE ৪০৫)। Audit ক্রম মিলিয়ে যাচাই
  (created→module_added→lesson_added→submitted→published)।
- **বারবার চেষ্টা — হার সীমা।** বদল actor-প্রতি মিনিটে ১২০, তার
  বেশি `RATE_LIMITED` (৪২৯); জানালা পার হলে আবার চলে। একই
  idempotency key-তে ভিন্ন payload `IDEMPOTENCY_CONFLICT`, একই
  payload-এ একই ফল; key দৃশ্য/audit-এ ফাঁস হয় না।

## সৎ সীমা
Session থেকে actor ও বয়স/শিশু/সম্মতি-দাবি বাঁধা, entitlement
(পেমেন্ট) port, প্রচ্ছদ/content ফাইলের আসল সংরক্ষণ ও signed URL,
আসল PostgreSQL-এ RLS/FK প্রয়োগ Coordinator/host-এর; এখানে চুক্তি
ও আক্রমণ-প্রতিরোধ যুক্তি প্রমাণিত। Wired না হওয়া পর্যন্ত live
দাবি নেই।
