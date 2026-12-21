# ধাপ ৩২৬–৩৩০ Security রায় — ধারাবাহিকতা

গ্রাহক ০, আয় ০, পাইলট ০। প্রতিটি অপব্যবহার-চেষ্টা বাস্তব
service/route অনুরোধে চালানো; সংখ্যা test run থেকে গোনা।

## চালানো চেষ্টা

`node --test apps/api/src/modules/learning/streak/tests/security.test.js`
— **১৬টি test, ১৬ পাস, ০ ব্যর্থ** (প্রতিটি পাস = আক্রমণ আটকানো)।

আটকানো প্রমাণিত: login ছাড়া ও ops সর্বত্র প্রত্যাখ্যাত; শিক্ষার্থী
শুধু নিজের ধারা, শিক্ষক/admin কারো একক ধারা নয়; অভিভাবক শুধু
যাচাইকৃত সংযোগে, port না বাঁধলে সৎ 503 আটকানো; ভুয়া কার্যকলাপে
ধারা বাড়ে না (যাচাই ব্যর্থ, verifier অনুপস্থিত, পর্দা-খোলা
farming); payload-এর streak/তারিখ/tenant/role দাবি route
whitelist-এ বাদ, সার্ভার ঘড়ি+সময়-অঞ্চলই দিন ঠিক করে; অন্যের
নামে ঘটনা নথিভুক্তি নিষেধ; ভাড়াটে বিচ্ছিন্নতা (একই learner id
অন্য tenant-এ আলাদা, খালি); `sourceRef` hash আকারে সংরক্ষণ,
উত্তরে/পর্দায় কখনো নয়; একই `sourceRef` ভিন্ন type-এ সংঘাত;
হাতে freeze/repair-এর কোনো পথ নেই, ভুল method/path প্রত্যাখ্যাত;
সময়-অঞ্চল port ব্যর্থ হলে অনুমানে দিন নয়; ping flooding-এ rate
limit; উৎসাহ বার্তায় হুমকি/লজ্জা/তুলনার শব্দ নেই (সব অবস্থা,
বাংলা+EN); পর্দায় injected মান escape হয়; ভাঙন ঘটে যাওয়ার পর
পেছনের তারিখে pause দিয়ে ধারা উদ্ধার নয়; অন্যের জন্য pause/
সাপ্তাহিক লক্ষ্য বদল নিষেধ, অভিভাবক/শিক্ষক/admin pause দিতে
পারে না; সময়-অঞ্চল লাফিয়ে পঞ্জিকা-খেলা নয় (সামনে লাফে সৎ দিন,
পেছনে ফিরলে দ্বিগুণ গণনা নয়)।

## চক্রে পাওয়া ও ঠিক করা ত্রুটি

প্রথম Security run-এ ১টি ত্রুটি: ops `learnerId` ছাড়া ডাকলে
`FORBIDDEN`-এর বদলে `VALIDATION` ফিরত (তথ্য ফাঁস নয়, তবু চুক্তি
ভঙ্গ)। কাজ Architect-এ ফিরিয়ে `targetLearner`-এ ভূমিকা-যাচাই
আগে বসানো হয়েছে; তারপর QA+Security পুরো আবার চালিয়ে
**৩৬/৩৬ পাস** — পুরোনো সমস্যা গেছে, নতুন তৈরি হয়নি।

## আটকানো (সৎ)

- Live PostgreSQL-এ RLS প্রমাণ হয়নি (migration চালানো হয়নি);
  সার্ভার wiring/RBAC Coordinator-এর।
- `activityVerifier` port-এর আসল উৎস-ব্যবস্থা (practice/
  mistake-notebook অন্য দল) বাঁধা না থাকলে ঘটনা গণনাই হয় না —
  ভুয়া সাফল্য নয়, সৎ আটকানো।

**রায়: Security গেট পাস (১৬/১৬), আটকানো অংশ উপরে সৎভাবে লেখা।**

## Coordinator merge হালনাগাদ (ধাপ ৩১৬–৩৪০)

Coordinator merge-এ `learning/streak` একটাই সংস্করণ (৩৬/৩৬), spec-এর ৩টি + নকশা-বাঁধা settings/pauses/teacher-summary মোট ৭টি পথ wired, gate `tenant.resource.read`, audit chain বাঁধা। `activityVerifier` আসল practice-session/assessment-attempt/mistake-review/practice-answer store-এ বাঁধা (sourceRef = নথিভুক্ত সারির id), guardianLinks verified-only, teacherScope class-শিক্ষক সদস্যতায়; `learnerProfiles` বাঁধা নয় — ঘোষিত `Asia/Dhaka` default উত্তরে স্পষ্ট। বিস্তারিত `docs/qa/steps-0316-0340-merge-qa.md`।
গ্রাহক ০, আয় ০, পাইলট ০।
