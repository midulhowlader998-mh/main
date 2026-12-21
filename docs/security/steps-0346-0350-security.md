# ধাপ ৩৪৬–৩৫০ — ছাত্র ড্যাশবোর্ড: Security যাচাই

গ্রাহক ০, আয় ০, পাইলট ০। Security suite ১৪/১৪ পাস
(`tests/security.test.js`)। Schedule-এর তিন অপব্যবহার বাস্তবে
চালিয়ে আটকানো প্রমাণিত:

## অপব্যবহারের চেষ্টা ও ফল

- **অন্যের ড্যাশবোর্ড দেখা:** শিক্ষার্থী অন্য `learnerId`
  দিলে ৪০৩। শিক্ষক/admin/ops/institution_admin — যে
  `learnerId`-ই দিক, ৪০৩। অভিভাবক কেবল বাঁধা port-এ ঠিক
  `true` যাচাইয়ে summary-রূপ পায় (ভুলের খাতা/ভাষা-পথ ও
  পরের পাঠের বিবরণ ছাড়া); port না বাঁধা/ব্যর্থ হলে ৫০৩,
  truthy অ-`true` উত্তরে যাচাই হয় না।
- **ভুয়া অগ্রগতি কার্ড বসানো:** caller-এর query-তে
  percent/streak/nextLessonId/tenant/role দাবি whitelist-এ
  ফেলা — সংখ্যা কেবল বাঁধা port থেকে। অবৈধ port-তথ্যও
  কার্ড আটকে দেয়, মেরামত হয় না।
- **পরামর্শের নামে বিজ্ঞাপন:** sponsored/ad ক্ষেত্র port
  ফেরত দিলেও whitelist-এ ফেলা; suggestion টেবিলে sponsored
  reason মানই নেই। পরের পাঠ কেবল নিজের অসম্পন্ন কোর্স থেকে।

## আরও যাচাই

- Tenant বিচ্ছিন্নতা: port কেবল session-এর tenant/learner
  পায়; payload-এর tenant দাবি উপেক্ষিত। অন্য learner-এর
  সারি/widget port ফেরত দিলে ফেলা হয়, সংখ্যা ফাঁস হয় না।
- Ranking/শ্রেণি-গড়/সহপাঠীর তালিকা — ক্ষেত্রই whitelist-এর
  বাইরে, API ও পর্দা দুটোতেই অনুপস্থিত।
- শিরোনাম HTML-escape (stored XSS আটকানো); শিশুর নাম/
  যোগাযোগ/বয়স/ছবি ক্ষেত্র নেওয়াই হয় না।
- Audit hook বাঁধা থাকলে প্রতিটি read নথিভুক্ত, ব্যর্থ হলে
  fail-closed ৫০৩; না বাঁধা থাকলে `audit: "unbound"` সৎ।
- Rate limit (২৪০/মিনিট/actor) scraping আটকায়; ত্রুটি-বার্তায়
  সারির তথ্য থাকে না, bn/en দুটোই থাকে।
- Migration-এ প্রতি টেবিলে `tenant_id` + `learner_id`, RLS
  enable+force; suggestion/audit append-only।

## আটকানো (সৎ)

আসল PostgreSQL-এ RLS প্রমাণ, আসল guardian/source port-এর
আচরণ, shared wiring/RBAC — Coordinator-এর হাতে, এখনো হয়নি।
গ্রাহক ০, আয় ০, পাইলট ০।
