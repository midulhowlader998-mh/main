# ধাপ ২৫১–২৫৫ — ফি: Security যাচাই

পরীক্ষা: `fees/tests/security-0251-0255.test.js` — **৫/৫ পাস**
(মোট তালিকা ৩৬/৩৬)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি service/API
স্তরে চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ২৫৫)
- **পরিমাণ বদলে পরিশোধ দেখানো — আটকানো।** বকেয়ার বেশি সংগ্রহ
  `OVERPAYMENT`; body-তে `status:settled`/`paid:true` দিলে
  `INVALID_FIELD`; ছাড় বকেয়া−pending-এর বেশি অনুরোধে ও অনুমোদনের
  মুহূর্তে দুবারই আটকায় (দুটি ৬০০০০ ছাড়ের দ্বিতীয়টি অনুমোদনে
  `DISCOUNT_EXCEEDS_OUTSTANDING`, বকেয়া ঠিক ৪০০০০ থাকে)। Pending
  টাকা/ছাড় কখনো বকেয়া কমায় না, আয়ে ওঠে না।
- **অন্য tenant-এর ফি-তথ্য — আটকানো।** অন্য tenant-এর admin দিয়ে
  invoice/ছাড়-অনুমোদন/রসিদ-যাচাই সব `NOT_FOUND`; victim tenant
  দাবি করলেও `NOT_FOUND`; নিজের tenant-এর statement খালি (০) —
  অন্যের তথ্যের কোনো চিহ্ন নেই। DB-তে composite `(tenant_id, id)`
  FK ও forced RLS (`fees_discounts`-সহ)।
- **ছাড় নিজে অনুমোদন — আটকানো।** অনুরোধকারী admin নিজে অনুমোদন
  বা প্রত্যাখ্যান দুটোই `FOUR_EYES_REQUIRED`; অনুমোদনকারী নিজের
  অনুমোদন reverse-ও পারে না; DB CHECK-এও `decided_by <>
  requested_by`। নগদ সংগ্রহের চার-চোখ আগের মতোই অটুট।
- **রসিদ জাল — আটকানো।** জাল নম্বর `NOT_FOUND`, অন্য অভিভাবকের
  কাছে আসল নম্বরও `NOT_FOUND`, reversed সংগ্রহের রসিদ
  `valid:false`; রসিদ শুধু settled টাকায় তৈরি হয়, নম্বর অনন্য।
- **অভিভাবকের আর্থিক তথ্য ফাঁস — আটকানো।** অন্য সন্তানের অভিভাবক
  ও অন্য শিক্ষার্থী — invoice, রসিদ, statement, তালিকা সব
  `NOT_FOUND`/খালি। অভিভাবক-সংযোগ শুধু host session-এর
  `childAccountIds`; body-তে দাবি বসালে ৪০৪। Audit admin-only,
  তাতে idempotency key নেই।
- **ভূমিকা বদল / mass-assignment — আটকানো।** body-তে
  `role:admin`, অন্য `tenantId`, `status:paid`, `isOps` বসিয়েও
  ধার্য খসড়াই থাকে, tenant session-এরটাই। Actor শুধু host session।
- **বারবার চেষ্টা — হার সীমা।** অর্থ-বদল actor-প্রতি মিনিটে ৬০০,
  বেশি হলে `RATE_LIMITED` (৪২৯); পড়া খোলা থাকে।
- **ছাড়ের স্থায়িত্ব-ফাঁদ — এড়ানো।** ছাড়ের route ইচ্ছাকৃতভাবে
  খোলা হয়নি (পরীক্ষায় যাচাই: route তালিকায় discount নেই) —
  write-through wiring ছাড়া খুললে অনুমোদিত ছাড় restart-এ হারাত
  অথচ চূড়ান্ত দেখাত।

## সৎ সীমা
Session-এ `childAccountIds` বাঁধা, ছাড়ের write-through wiring ও
route, migration ০০০৫ আসল PostgreSQL-এ প্রয়োগ, OpenAPI —
Coordinator/host-এর; এখানে চুক্তি ও আক্রমণ-প্রতিরোধ যুক্তি
প্রমাণিত। Wired না হওয়া পর্যন্ত ছাড় live দাবি নেই। কোনো
gateway/merchant বানানো হয়নি; verifier না থাকলে সৎ
`PROVIDER_NOT_CONFIGURED`, কিছুই তৈরি হয় না।
