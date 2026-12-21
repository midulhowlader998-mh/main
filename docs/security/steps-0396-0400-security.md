# ধাপ ৩৯৬–৪০০: অর্ডার — Security যাচাই

## গণনা (ফল থেকে)
- Security পরীক্ষা: **১০টি চলেছে, ১০ পাস, ০ ব্যর্থ**
  (`tests/security.test.js`; মোট নিজের পরীক্ষা ৩২/৩২ পাস)।

## অপব্যবহারের চেষ্টা ও ফল
- **অন্যের অর্ডার দেখা:** অন্য ক্রেতা/বিক্রেতার বিবরণ, রসিদ,
  access যাচাই ও ফেরতের আবেদন সব `NOT_FOUND`; তালিকাতেও
  আসে না। বিক্রেতা ক্রেতার access অবস্থা যাচাই করতে পারেন
  না। Audit-ও পক্ষ-সীমাবদ্ধ।
- **ভুয়া রসিদ বানানো:** রসিদ তৈরির POST পথই নেই (405);
  বানানো id-তে 404; সংরক্ষিত স্ন্যাপশট বদলে দিলে integrity
  hash ধরে ফেলে (`RECEIPT_INTEGRITY_FAILED`), বদলানো সংখ্যা
  পরিবেশন হয় না। রসিদ শুধু যাচাই করা পরিশোধের পর জারি হয়।
- **ফেরত নিয়ে পণ্য ব্যবহার চালিয়ে যাওয়া:** অনুমোদনের
  সঙ্গে access স্থগিত, যাচাই করা ফেরতের পর revoked ও access
  যাচাই `refunded` কারণে ব্যর্থ; refunded অর্ডারে আবার
  fulfil চালালেও grant ফেরে না। Revoke পোর্ট ব্যর্থ হলেও
  স্থানীয় বাতিল কার্যকর, `revocationPending` খোলাখুলি থাকে।
- **পরিশোধ ছাড়া প্রবেশ:** verifier যুক্ত না থাকলে/অযাচাই
  বললে/পরিমাণ না মিললে কোনো entitlement হয় না; ক্রেতা
  নিজে অর্ডার বানিয়ে "পরিশোধ হয়েছে" দাবি করতে পারেন না
  (তৈরি শুধু host checkout-এর); `status`/`paymentVerified`/
  `delivered` ক্ষেত্র পাঠালে বাতিল। পুনঃচেষ্টায় paymentRef
  বদলে অন্যের পরিশোধ বসানো বাতিল; মোট কমিয়ে পাঠানো বাতিল।
- **ভাড়াটে বিচ্ছিন্নতা:** একই userId অন্য tenant-এ বিবরণ/
  রসিদ/তালিকা/সিদ্ধান্ত সব `NOT_FOUND` বা খালি; admin তালিকা
  tenant-সীমাবদ্ধ ও ভূমিকা-বাঁধা। DB-তে composite
  `(tenant_id, id)` FK, FORCE RLS, tenant-এ অনন্য
  paymentRef (live PostgreSQL-এ এখনো চলেনি — নকশা-স্তরে
  প্রমাণিত)।
- **নিজের সিদ্ধান্ত নিজে:** ক্রেতা/বিক্রেতা admin হলেও নিজের
  অর্ডারের ফেরত/বিতর্কের সিদ্ধান্ত `SELF_DECISION_FORBIDDEN`;
  সাধারণ ক্রেতা/বিক্রেতার সিদ্ধান্তের চেষ্টা `NOT_FOUND`।
- **দ্বৈত ফেরত:** একই item-এ খোলা আবেদন থাকতে দ্বিতীয়
  আবেদন `REFUND_ALREADY_OPEN`; idempotent replay একই আবেদন
  ফেরত দেয়, দ্বিতীয় তৈরি হয় না; ক্রেতার পাঠানো ফেরতের
  পরিমাণ বাতিল — পরিমাণ সার্ভারের item হিসাব থেকে।
- **গোপন তথ্য ফাঁস:** `paymentRef`, `checkoutRef`,
  `entitlementRef`, `refundRef` কোনো view/রসিদ/audit/access
  উত্তরে নেই (payload খুঁজে যাচাই); রসিদে শুধু মুখোশ-রূপ।
  ক্রেতার ইমেইল/নাম সংরক্ষণই হয় না।
- **ভূমিকা/পরিচয় spoof:** payload-এর role/tenantId whitelist-এ
  বাদ; actor শুধু host session থেকে। লগইন ছাড়া 401।
- **শিশু-সুরক্ষা:** adults-only/guardian-required/minAge
  checkout-এর দেওয়া ক্রেতা-দাবি দিয়ে সার্ভারে যাচাই; শর্ত
  না মিললে অর্ডার তৈরিই বাতিল।
- **অর্ধেক লেখা:** sync বদলে snapshot rollback (audit sink
  ব্যর্থতায় পরীক্ষিত); পোর্ট-প্রবাহে যুগপৎ duplicate
  তৈরি/fulfil lock-এ একবারই grant করে, পুনঃচেষ্টা
  idempotent। Optimistic version সংঘর্ষ 409, rate limit আছে।

## আটকানো / বাকি ঝুঁকি
- আসল payment/entitlement/refund/export পোর্ট যুক্ত নয় —
  টাকা ও প্রবেশের live প্রমাণ নেই; যুক্ত না থাকলে pending
  বা 503 সৎভাবে ফেরত যায়।
- Migration/RLS live PostgreSQL-এ প্রমাণিত নয়।
- Route factory shared wiring-এ যুক্ত নয় (Coordinator);
  wiring-এর সময় session থেকে actor বসানো ও checkout
  ভূমিকা শুধু host-এর ভিতরের ডাকেই সীমাবদ্ধ রাখা
  Coordinator-কে নিশ্চিত করতে হবে।
- গ্রাহক ০, আয় ০, pilot ০।
