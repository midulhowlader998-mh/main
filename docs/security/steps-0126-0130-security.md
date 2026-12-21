# ধাপ ১২৬–১৩০ — পেআউট: Security যাচাই

## আক্রমণ-চেষ্টা ও ফল (সব পরীক্ষায় চালানো)
| চেষ্টা | ফল |
|---|---|
| অন্যের আয় নিজের হিসাবে তোলা (অন্যের destination/ব্যালেন্স) | `DESTINATION_NOT_VERIFIED`; ব্যালেন্স শুধু নিজের খতিয়ান থেকে |
| অন্য owner/tenant-এর আবেদন পড়া/অনুমোদন/dispatch | একই 404 `PAYOUT_NOT_FOUND`; অস্তিত্বের oracle নেই; admin queue-তেও আসে না |
| প্রাপক বদলে টাকা ঘোরানো (আবেদনের পর version বদল) | পুনঃযাচাই + দ্বিতীয় অনুমোদন বাধ্যতামূলক; একই অ্যাডমিনের দ্বিতীয় অনুমোদন `SAME_APPROVER` |
| অযাচাই প্রাপকে অনুমোদন | `DESTINATION_NOT_VERIFIED`, অনুমোদন রেকর্ড হয় না, blockedReason লেখা থাকে |
| dispatch-এর ঠিক আগে প্রাপক বদল | `DESTINATION_CHANGED`, অনুমোদন মুছে আবার দুই অনুমোদনের সারিতে; সরবরাহকারী ডাকাই হয় না |
| দ্বৈত আবেদনে দ্বিগুণ পেআউট (একই ব্যালেন্স, concurrent-সহ) | lock-ভিতরে reservation; দ্বিতীয়টি `INSUFFICIENT_BALANCE`; idempotency replay একই আবেদন, ভিন্ন payload conflict |
| অ্যাডমিন একা অনুমোদন ও পাঠানো | `APPROVER_CANNOT_DISPATCH`; সৃষ্টিকর্তা নিজের আবেদনে সিদ্ধান্ত নিলে 403; dispatcher অনুমোদন দিতে পারে না |
| সরবরাহকারী ছাড়া paid দাবি | dispatch 503 `PROVIDER_NOT_CONFIGURED`, অবস্থা approved+blocked, settlement ০; screen success নয় |
| সরবরাহকারীর ভুয়া/ভুল নিশ্চিতকরণ | echo না থাকলে `pending_verification`, ভুল echo `quarantined`; দুটোতেই paid নয়, আটক থাকে |
| অজানা ফলাফলে অন্ধ পুনঃপ্রেরণ / মাঝপথে reject করে আটক ছাড়া | `RECONCILE_REQUIRED`; dispatch-পরবর্তী reject `INVALID_STATE`; reconcile-ই একমাত্র পথ |
| ফেরতে আয় কমে গেলেও পুরো অঙ্ক পাঠানো | FIFO coverage পুনঃযাচাইয়ে `INSUFFICIENT_AFTER_REFUND`, shortfall গণনাসহ সৎ আটক |
| body দিয়ে পরিচয়/অবস্থা ভান (accountId/tenantId/status: paid) | actor শুধু host-bound session থেকে; body পরিচয়/অবস্থা পড়াই হয় না (route পরীক্ষা) |
| কাঁচা ব্যাংক/কার্ড/secret পাঠানো | body scan-এ `SENSITIVE_DATA_FORBIDDEN`; provider নিবন্ধনে secret-shaped ক্ষেত্র প্রত্যাখ্যান; উত্তরে/অডিটে masked ref পর্যন্তও নয় অডিটে |
| stale/অনুপস্থিত step-up দিয়ে আবেদন/সিদ্ধান্ত | `STEP_UP_REQUIRED` (host-bound timestamp, body দাবি নয়) |
| অপব্যবহার: আবেদন বন্যা, বিশাল তালিকা/ব্যাচ | হার-সীমা 429; তালিকা ≤১০০, ব্যাচ ≤১০০ ও এক মুদ্রা/tenant; kill-switch-এ সব 503 |
| খতিয়ান কারসাজি (duplicate/ভগ্নাংশ/ঋণাত্মক/মুদ্রা অমিল entry) | `LEDGER_MISMATCH`; ব্যালেন্স/আবেদন দুটোই আটকায়, মান দেখানো হয় না |

## সিদ্ধান্ত ও সীমা
- অনুমতি: `payout:request/read/approve/dispatch`; RBAC-তে gate
  বসানো Coordinator-এর wiring কাজ। Tenant সীমানা: অ্যাডমিন actor
  যে tenant scope-এ বাঁধা, শুধু সেই tenant-এর সারি দেখে/সিদ্ধান্ত
  নেয়; platform-জোড়া queue চাইলে host-কে tenant ধরে বাঁধতে হবে।
- Ledger/destination port বাস্তবায়নের দায়িত্ব সংশ্লিষ্ট দলের;
  এই মডিউল চুক্তি পরীক্ষা করে double দিয়ে। Admin coverage পড়ায়
  ledger port-কে সৃষ্টিকর্তার পরিচয়ে ডাকা হয় নিজের SoD যাচাইয়ের
  পরে — আসল বাস্তবায়নে এই call shape সমর্থন wiring-এর সময়
  যাচাই করতে হবে। **একটাই hold পথ** (এই reservation অথবা wallet
  hold) বাছা না হলে দ্বৈত আটকের ঝুঁকি থাকে।
- Migration-এ FORCE RLS tenant policy, অঙ্ক > 0, `paid`-এ provider
  id + settlement entry CHECK, একই অ্যাডমিনের দ্বৈত অনুমোদনে
  PRIMARY KEY বাধা, idempotency UNIQUE। জীবন্ত PostgreSQL-এ
  চালানো হয়নি এবং nested migration scope shared discovery-তে
  এখনো নিবন্ধিত নয় — স্থির পাঠই প্রমাণ, live প্রমাণ Coordinator-এর
  তালিকায়।
- `quarantined` পেআউটের মুক্তি এই মডিউলে নেই (মানব পর্যালোচনা);
  আটক ততক্ষণ থাকে — সুবিধার জন্য ছাড় দেওয়া হয়নি।
- Rate-limit মডিউলে আবেদন তৈরির জন্য; সাধারণ API হার-সীমা
  shared server স্তরের। অডিট sink host-কে অডিট খাতায় বাঁধতে হবে;
  sink ব্যর্থ হলেও অর্থের ফলাফল বদলায় না।

## ফল
উপরের সব চেষ্টা আটকানো — পরীক্ষা ২৩/২৩ পাস
(`payments/payouts/tests/payouts.test.ts`), whole-repo ২৯০২/২৯০২।
খোলা পথ পাওয়া যায়নি এই স্তরে; লাইসেন্সপ্রাপ্ত সরবরাহকারী না
থাকায় আসল অর্থ চলাচল blocked-ই আছে, live wiring/PG/ব্রাউজার
প্রমাণ বাকি বলে QA ডকে লেখা আছে।
