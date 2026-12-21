# ধাপ ৩৬৬–৩৭০ Security — বাংলা ইংরেজি

নিজের পরীক্ষা: `tests/security.test.js` — ৯টি, সব পাস
(মোট ২৭/২৭-এর অংশ)।

## অপব্যবহারের চেষ্টা ও ফল
1. **অন্যের ভাষা-সেটিং বদল:** PUT body-তে অন্যের accountId,
   tenantId ও platform_admin role নাম দিলেও শুধু আহ্বানকারীর নিজের
   পছন্দ বদলায়; অন্যের পছন্দ ও version অপরিবর্তিত (পরীক্ষায়
   প্রমাণিত)। actor শুধু সেশন থেকে, body/query থেকে নয়।
2. **ক্যাটালগে ক্ষতিকর লেখা ঢোকানো:** লেখার route নেই
   (POST/PUT/PATCH/DELETE → 405); host নিবন্ধনে মার্কআপ
   (`<script>`, `<img>`), bidi নিয়ন্ত্রণ-চিহ্ন ও ভুল-লিপির মান
   প্রত্যাখ্যাত। অবৈধ পুরনো সারি পরিবেশিতই হয় না, বাদ যায়।
   Migration-এও একই CHECK: মার্কআপ নিষেধ, bn-তে বাংলা লিপি
   বাধ্যতামূলক, en-তে বাংলা লিপি নিষেধ, যন্ত্রের লেখা reviewed
   হলে যাচাইকারীর নাম বাধ্যতামূলক।
3. **Tenant বিচ্ছিন্নতা:** tenant override শুধু নিজ tenant-এর
   actor পায়; অন্য tenant-এর উত্তর override-ছাড়া উত্তরের সঙ্গে
   deepEqual — অস্তিত্বও ফাঁস হয় না, ক্যাটালগে কাঁচা tenant id
   নেই। একই account id দুই tenant-এ পছন্দ আলাদা। DB স্তরে তিন
   টেবিলেই RLS FORCE; পছন্দের সারি শুধু নিজ account + নিজ tenant
   সেটিংয়ে (migration; live PostgreSQL-এ এখনো চলেনি — সৎ সীমা)।
4. **যন্ত্র-অনুবাদকে যাচাই করা বলে চালানো:** নিবন্ধনে প্রত্যাখ্যাত
   (যাচাইকারীর নাম ছাড়া); পরিবেশনে সবসময় `machine_unreviewed`
   চিহ্ন ও বিজ্ঞপ্তি। উৎস (`origin`) উত্তরে থাকে, লুকানো হয় না।
5. **তথ্য ফাঁস:** ঘাটতি-গণনা শুধু platform_admin পান; অন্য ভূমিকার
   উত্তরে tenant id, accountId, reviewedBy বা গোপন-আকৃতির ক্ষেত্র
   নেই। অজানা চাবি/ভুল locale echo হয় না। সাইন-ইন ছাড়া সব
   পৃষ্ঠে 401/UNAUTHENTICATED। শিশু-সংক্রান্ত তথ্য এই মডিউলে নেই।

## সৎ সীমা
Route factory shared wiring-এ যুক্ত নয়; migration live
PostgreSQL-এ চলেনি, তাই RLS-এর live প্রমাণ বাকি। পছন্দের ডিফল্ট
store in-memory (`preferenceDurable: false`) — টেকসই সংরক্ষণ host
টেবিল বাঁধলে তবেই। গ্রাহক ০, আয় ০, pilot ০। কোনো Security
ব্যর্থতা পাওয়া যায়নি, তাই Architect return-loop লাগেনি।
