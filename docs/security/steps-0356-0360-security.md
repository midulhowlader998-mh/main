# ধাপ ৩৫৬–৩৬০ — মোবাইল শেখা: Security

পরীক্ষা: `learning/mobile-learning/tests/security.test.js`
**১০/১০ পাস** (মোট ২৫/২৫, `node --test`)। আটকানো
অপব্যবহার-চেষ্টা গণনা: নিচের ১০টি পরীক্ষায় সব চেষ্টা
আটকানো; খোলা পথ ০। গ্রাহক ০, আয় ০, পাইলট ০।

## চালানো অপব্যবহার-চেষ্টা (সব আটকানো)

- **মোবাইল API দিয়ে অন্যের তথ্য টানা:** অন্য শিক্ষার্থীর
  হোম `FORBIDDEN`; ভুক্তভোগীর deviceId + চুরি করা token অন্য
  অ্যাকাউন্ট থেকে sync/status/পাঠ — সব
  `DEVICE_BINDING_INVALID` (বাঁধন মালিকের অ্যাকাউন্টেই বাঁধা)।
- **ভুয়া যন্ত্র-পরিচয়ে সেশন দখল:** registry যাচাই না করলে
  `DEVICE_NOT_VERIFIED`, port না বাঁধা/ব্যর্থ হলে `503
  DEVICE_REGISTRY_UNAVAILABLE` — কোনো বাঁধন তৈরি হয়নি।
- **Token অনুমান:** ভুল token গণনা হয় (ব্যর্থ অনুরোধেও গণনা
  থাকে), সীমায় বাঁধন `locked` — সঠিক token-ও তখন বাতিল;
  পুনঃনিবন্ধনে token ঘোরে ও পুরোনো token মরে যায়। কোন অংশ
  ভুল তা উত্তরে বলা হয় না।
- **প্রত্যাহার ও সীমা:** প্রত্যাহারের সঙ্গে সঙ্গে token মরে;
  সক্রিয় যন্ত্রের সীমা পেরোলে `DEVICE_LIMIT`; idempotent
  replay-তে token দ্বিতীয়বার দেখানো হয় না।
- **ভূমিকার সীমা:** শিক্ষক/অভিভাবক/admin/ops শিক্ষার্থীর
  অগ্রগতি লিখতে পারে না; অভিভাবক যন্ত্র বাঁধতে পারে না;
  admin/ops-এর হোম/পাঠ প্রবেশ নেই। অভিভাবক কেবল যাচাই করা
  সংযোগে সারাংশ দেখে।
- **অন্য tenant-এর তথ্য:** অন্য tenant থেকে একই userId/device/
  token — বাঁধন, queue, অগ্রগতি, audit সব অদৃশ্য বা বাতিল।
- **Mass assignment:** body-র tenant/role/learnerId/অবস্থান/
  মডেল/সিরিয়াল whitelist-এ ফেলে দেওয়া হয়; actor কেবল host
  session থেকে। শিশুর অবস্থান/যন্ত্র-তথ্য সংরক্ষণের ক্ষেত্রই
  নেই।
- **গোপন তথ্য ফাঁস:** binding token কেবল hash আকারে থাকে,
  plaintext state/audit/তালিকা/পর্দা/ত্রুটিতে যায় না; push
  token সংরক্ষণই হয় না (কেবল subscription id)।
- **অখণ্ডতা:** audit hook ব্যর্থ হলে নিবন্ধন ও sync দুটোই
  rollback — আংশিক লেখা থাকে না।
- **অননুমোদিত প্রবেশ:** actor না থাকলে `401`, বিকৃত actor
  `VALIDATION`, token ছাড়া লেখা `DEVICE_BINDING_INVALID`।

## আটকানো (সৎ)

Migration আসল PostgreSQL-এ চালিয়ে RLS প্রমাণ করা হয়নি।
Device-registry/push/catalog/recorder/guardian port বাঁধা নেই
বলে সেই পথের আসল আচরণ অপ্রমাণিত ও সৎভাবে আটকানো (503/
pending)। Shared wiring হয়নি; আসল যন্ত্রে token সংরক্ষণের
নিরাপত্তা (keystore ইত্যাদি) client-এর দায়িত্ব, এখানে যাচাই
হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।
