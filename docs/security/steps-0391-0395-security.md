# ধাপ ৩৯১–৩৯৫: চেকআউট — Security যাচাই

## অপব্যবহারের চেষ্টা (বাস্তব অনুরোধে চালানো, সব আটকানো)
`security.test.js`-এর ৮টি পরীক্ষায় নিচের চেষ্টাগুলো চালানো হয়েছে;
মোট নিজস্ব পরীক্ষা ২৭/২৭ পাস (QA নথিতে গণনা)।

- **মূল্য কমিয়ে পাঠানো:** ঝুড়ি, session ও pay — তিন জায়গাতেই
  `priceMinor`/`totalMinor`/`amountMinor` পাঠালে
  `CLIENT_AMOUNT_FORBIDDEN` (422); মোট সবসময় catalog পোর্টের
  মূল্য থেকে। শারীরিক পণ্যের ক্ষেত্রও বাতিল।
- **ছাড় বারবার ব্যবহার:** একই ক্রেতার দ্বিতীয় মুক্তি বাতিল;
  দুই ক্রেতা একই সীমা-১ coupon-এ session বানালেও প্রথমজন `paid`
  হওয়ার পর দ্বিতীয়জনের pay `COUPON_INVALID` — ছাড়ের টাকা কাটা
  হয় না, session `pending_payment` থাকে। মুক্তি গণনা কেবল
  `paid`-তে, পরিত্যক্ত session coupon পোড়ায় না।
- **অন্যের ঝুড়ি/session দখল:** অন্য ক্রেতার session পড়া, pay,
  cancel, audit — সব `NOT_FOUND` (অস্তিত্ব ফাঁস নয়); অন্য tenant-এর
  ঝুড়ি খালি, পণ্য যোগ `NOT_FOUND`, coupon অদৃশ্য।
- **পরিশোধ ছাড়া প্রবেশাধিকার:** payload-এ `status: "paid"`,
  `accessGranted: true`, `verified: true` দাবি করলেও session
  `pending_payment`, pay 503, `accessGranted: false`। পোর্ট যুক্ত
  না থাকলে কোনো পথেই `paid` নয়; মোট ০ হলেও entitlement পোর্ট
  ছাড়া প্রবেশাধিকার নয়।
- **পরিচয় জালিয়াতি:** payload-এর tenant/buyer/role/status
  whitelist-এ বাদ; actor/tenant/ভূমিকা/শিশু-দাবি host session
  থেকে। লগইন ছাড়া `UNAUTHENTICATED`; idempotency চাবি ছাড়া
  session নয়।
- **শিশু-সুরক্ষা:** `adults_only` পণ্য শিশু ক্রেতার ঝুড়িতে ঢোকে
  না (`AUDIENCE_NOT_SUITABLE`); উপযোগিতা ঝুড়ি, session ও pay-তে
  যাচাই হয় host session-এর দাবি থেকে।

## তথ্য ফাঁস যাচাই
- ক্রেতা/বিক্রেতার view-তে payment reference, বিক্রেতা/ক্রেতার
  পরিচয়, coupon-এর সীমা/গণনা — কোনোটিই নেই (JSON মিলিয়ে যাচাই)।
  Payment reference কেবল ops বিতর্ক-নথিতে।
- ত্রুটি-বার্তা bn+en স্থিতিশীল কোডে; বার্তায় সারির তথ্য, অন্যের
  পরিচয় বা সরবরাহকারীর চাবি নেই।
- Catalog পোর্টের বিকৃত উত্তর (ভুল মূল্য/মুদ্রা/আকার) বিশ্বাস করা
  হয় না — `CATALOG_UNAVAILABLE`।
- প্রতিটি বদলে audit; audit sink ব্যর্থ হলে rollback। হার-সীমা
  প্রতি actor-এ। DB স্তরে composite `(tenant_id, id)` FK, FORCE
  RLS, মোটের হিসাব ও paid-এর প্রমাণ CHECK-এ বাঁধা, এক-মুক্তির
  unique — তবে live PostgreSQL-এ এখনো চলেনি।

## আটকানো / বাকি (সৎভাবে)
- আসল payment সরবরাহকারী, entitlement store ও catalog বাঁধাই
  Coordinator/host-এর কাজ; webhook/স্বাক্ষর যাচাই সরবরাহকারী
  বাঁধার সময় সেই পোর্টের ভেতরে হবে — এখানে দাবি করা হয়নি।
- Shared wiring-এ gate/RBAC ও OpenAPI যুক্ত নয়; route factory
  একা live নয়।
- গ্রাহক ০, আয় ০, pilot ০।
