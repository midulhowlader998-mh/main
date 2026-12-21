# ধাপ ৩৬১–৩৬৫ Security — খালি অবস্থা

নিজের পরীক্ষা: `tests/security.test.js` — ৭টি, সব পাস
(মোট ২২/২২-এর অংশ)।

## অপব্যবহারের চেষ্টা ও ফল
1. **খালি অবস্থার আড়ালে তথ্য লুকানো / অস্তিত্ব ফাঁস:**
   `no_permission` উত্তর তথ্য ০ থাকলেও, ৯৯৯ থাকলেও, অজানা
   প্রসঙ্গ হলেও byte-identical (deepEqual প্রমাণিত); প্রসঙ্গ,
   গণনা, মালিক — কিছুই ফাঁস হয় না। error/blocked উত্তরও
   প্রসঙ্গ/গণনা-নিরপেক্ষ ও পরস্পর অভিন্ন।
2. **Tenant বিচ্ছিন্নতা:** tenant override শুধু নিজ tenant-এর
   actor পায়; অন্য tenant প্ল্যাটফর্ম টেমপ্লেট পায়, override-এর
   অস্তিত্বও বোঝা যায় না। DB স্তরে RLS FORCE + tenant policy
   (migration; live PostgreSQL-এ এখনো চলেনি — সৎ সীমা)।
3. **Client থেকে facts জালিয়াতি:** query-র role/tenantId/
   itemCount উপেক্ষিত; অনুমতি ও গণনা সার্ভারের `facts` থেকে।
   query-তে admin দাবি করলেও no_permission-ই থাকে, query-তে
   শূন্য দাবি করলেও আসল তথ্যে `ready` থাকে।
4. **ভুয়া বার্তা বসানো:** লেখার route নেই (POST/PUT/PATCH/DELETE
   → 405); টেমপ্লেট শুধু host registration-এ, bn+en + অভ্যন্তরীণ
   href + সংখ্যা/demo-শব্দ নিষেধ validationসহ।
5. **গোপন তথ্য ফাঁস:** admin তালিকায় কাঁচা tenant id নেই
   (শুধু tenantScoped পতাকা); payload-এ secret-আকৃতির ক্ষেত্র,
   ডেমো তথ্য বা সাজানো গণনা নেই; অজানা প্রসঙ্গ echo হয় না;
   অবৈধ requestId বাদ যায়। শিশু-সংক্রান্ত তথ্য এই মডিউলে নেই।

## সৎ সীমা
Route factory এখনো shared wiring-এ যুক্ত নয়; migration live
PostgreSQL-এ চলেনি, তাই RLS-এর live প্রমাণ বাকি। গ্রাহক ০,
আয় ০, pilot ০। কোনো Security ব্যর্থতা পাওয়া যায়নি, তাই
Architect return-loop লাগেনি।
