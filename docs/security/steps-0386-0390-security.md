# ধাপ ৩৮৬–৩৯০: পণ্য — Security যাচাই

## গণনা (ফল থেকে)
- Security পরীক্ষা: **৯টি চলেছে, ৯ পাস, ০ ব্যর্থ**
  (`tests/security.test.js`; মোট নিজের পরীক্ষা ২১/২১ পাস)।

## অপব্যবহারের চেষ্টা ও ফল
- **অন্যের পণ্য নকল করে বেচা:** অন্য বিক্রেতা একই `assetRef`
  নিজের পণ্যে বসাতে গেলে `DUPLICATE_ASSET` (tenant-জুড়ে অনন্য,
  DB-তেও unique); অন্যের পণ্য সম্পাদনা/মূল্য/archive সব
  `NOT_FOUND`। অধিকার ঘোষণা ছাড়া প্রকাশই হয় না, licensed হলে
  licenceRef বাধ্যতামূলক, পর্যালোচক মালিক হতে পারেন না।
- **ফাইলের সরাসরি লিংক ফাঁস:** `assetRef` অস্বচ্ছ (URL বাতিল),
  মালিক/পর্যালোচক/ক্রেতা কারো উত্তরে যায় না (পরীক্ষায়
  payload খুঁজে যাচাই); অধিকার বিবৃতি ও ownerId ক্রেতার
  view-তে নেই। সরবরাহ শুধু entitlement + file-delivery পোর্টে,
  https URL ছাড়া গ্রহণ নয়; পোর্ট যুক্ত না থাকলে সৎ 503।
- **মূল্য বদলে কেনা:** quote ক্রেতার পাঠানো মূল্য নেয়ই না,
  সার্ভারের সংরক্ষিত মূল্য ফেরত দেয়; ক্রেতার setPrice চেষ্টা
  404 ও মূল্য অপরিবর্তিত। ভুয়া ছাড়/বিক্রি/রেটিং ক্ষেত্র বাতিল।
- **অপ্রকাশিত পণ্য টানা:** draft/in_review ক্রেতা, অন্য
  বিক্রেতা ও (খসড়া অবস্থায়) পর্যালোচকের কাছেও `NOT_FOUND`;
  তালিকাতেও আসে না; draft-এর ফাইল সরবরাহও `NOT_FOUND`।
- **ভাড়াটে বিচ্ছিন্নতা:** অন্য tenant-এর পড়া/লেখা/quote/
  সরবরাহ সব `NOT_FOUND`; একই slug অন্য tenant-এ আলাদা পণ্য।
  DB-তে composite `(tenant_id, id)` FK ও FORCE RLS (live
  PostgreSQL-এ এখনো চলেনি — নকশা-স্তরে প্রমাণিত)।
- **ভূমিকা/পরিচয় spoof:** payload-এর role/tenantId/status/
  ownerId whitelist-এ বাদ; actor শুধু host session থেকে।
  লগইন ছাড়া 401, ক্রেতা-ভূমিকায় পণ্য তৈরি 403।
- **শিশু-সুরক্ষা:** audience/minAge host session-এর দাবি দিয়ে
  view/list/quote/delivery — সব জায়গায় সার্ভারে যাচাই।
- **অর্ধেক লেখা:** প্রতিটি mutation snapshot-rollback-এ;
  audit sink ব্যর্থ হলে অবস্থা অপরিবর্তিত থাকে (পরীক্ষিত)।
  Optimistic version সংঘর্ষ 409, rate limit আছে।

## আটকানো / বাকি ঝুঁকি
- আসল entitlement (checkout) ও file-delivery পোর্ট যুক্ত নয় —
  সরবরাহের live প্রমাণ নেই, 503 সৎভাবে ফেরত যায়।
- Migration/RLS live PostgreSQL-এ প্রমাণিত নয়।
- Route factory shared wiring-এ যুক্ত নয় (Coordinator);
  wiring-এর সময় session থেকে actor বসানো ও rate limit-এর
  সার্ভার-স্তরের রূপ Coordinator-কে নিশ্চিত করতে হবে।
- গ্রাহক ০, আয় ০, pilot ০।
