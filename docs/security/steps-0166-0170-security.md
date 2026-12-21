# ধাপ ১৬৬–১৭০ — অ্যাক্সেসিবিলিটি ভিত্তি: Security যাচাই

পরীক্ষা: `apps/api/src/modules/design/accessibility/tests/security.test.js`
— **৮/৮ পাস**, অর্থাৎ ৮টি আক্রমণই আটকানো।

## হুমকি ধরে ফল
1. **লুকানো লেবেলে অন্য নির্দেশ:** দৃশ্যমান "টাকা দিন" কিন্তু
   অ্যাক্সেসযোগ্য নাম "বাতিল করুন" — label-in-name নিয়মে bn+en
   দুটোতেই ধরা। নামে bidi-override (U+202E) বসালেও ধরা, আর
   পর্দা-মডেল render-এর আগে bidi/control অক্ষর মুছে দেয়।
2. **অদৃশ্য বোতামে ভুল কাজ:** `visible:false`, `ariaHidden:true`
   ও `opacity:0` — তিন রূপেই interactive উপাদান ব্যর্থ।
3. **ফোকাস আটকে বের হতে না দেওয়া:** Escape ছাড়া ও ফোকাস-ফেরত
   ছাড়া সংলাপ দুই ঘাটতিতেই ব্যর্থ; মডেলে দুটোই বাধ্যতামূলক।
4. **বৈপরীত্য কমিয়ে সতর্কবার্তা লুকানো:** হালকা হলুদ সতর্ক-লেখা
   সাদা পেছনে contrast-aa ব্যর্থ; টোকেন-যাচাইয়েও warning জোড়া
   আলাদা করে মাপা হয়।
5. **ভুয়া পাস রেকর্ড বসানো:** write পথ নেই — রিপোর্ট পথে
   POST/PUT/PATCH/DELETE সব 405, admin হলেও; রেকর্ড আসে শুধু
   host check-runner সার্ভারে পুনঃযাচাই করে। খালি অবস্থা সৎ
   `no_data`, ভুয়া passing নয়।
6. **অন্য ভাড়াটের রিপোর্ট:** tenant_admin শুধু নিজের ভাড়াটে;
   query-তে অন্য tenantId বা role=platform_admin বসালে 403,
   উত্তরে অন্য ভাড়াটের পর্দার নামও নেই। platform_admin স্পষ্ট
   filter দিতে পারে।
7. **লেবেল দিয়ে markup ভাঙা / নিবন্ধনের পর বদল:** রিপোর্ট
   পর্দায় title/detail/componentId HTML-escape; নিবন্ধিত স্পেসি-
   ফিকেশন গভীর copy, পরে caller বদলালেও পরীক্ষা বদলায় না।
   অতিরিক্ত বড় (১০০১ উপাদান) ও ভুল আকারের নিবন্ধন প্রত্যাখ্যান,
   আংশিক অবস্থা থাকে না।
8. **টেবিল সরাসরি পড়া:** migration-এ ২ টেবিলেই RLS FORCE,
   কোনো permissive policy নেই (service-role only); rule/
   severity/status CHECK বাঁধা।

## সৎ সীমা
হার-সীমা নিজে এই মডিউলের কাজ নয় — রিপোর্ট পথের হার-সীমা
shared wiring-এ Coordinator বসাবে। জীবন্ত PostgreSQL/RLS,
আসল পর্দা-পাঠকে যাচাই ও shared wiring Coordinator-এর gate-এ।
গ্রাহক ০, আয় ০, পাইলট ০।
