# ধাপ ২০৬–২১০ — প্রতিষ্ঠান অনবোর্ডিং: Security যাচাই

পরীক্ষা: `onboarding/tests/security.test.js` — **১০/১০ পাস**
(মোট তালিকা ২৬/২৬)। সব আক্রমণ পর্দা এড়িয়ে সরাসরি
service/API স্তরে চালানো হয়েছে।

## হুমকি ধরে ফলাফল (spec ২১০)
- **অন্যের প্রতিষ্ঠান দাবি — আটকানো।** অন্য অ্যাকাউন্টের
  খসড়া পড়া/লেখা/complete/audit সব `NOT_FOUND` (অস্তিত্ব ফাঁস
  নয়), তালিকায়ও আসে না। প্রকাশিত/যাচাইকৃত EIIN অন্য
  প্রতিষ্ঠানে দাবি `EIIN_ALREADY_CLAIMED`, মালিকের পরিচয়
  ফাঁস ছাড়া।
- **সংরক্ষিত subdomain দখল — আটকানো।** `admin`, `student`,
  `api`, `gov`, hyphen-token (`student-school`,
  `official-school`, `my-ops-panel`), leet/look-alike
  (`0fficial`, `off-icial`) সব `SUBDOMAIN_RESERVED`; unicode/
  dot/অতিদীর্ঘ নাম `VALIDATION`। দ্বিতীয় দাবি সংঘর্ষ;
  সম্পন্নের পর বদলে পুরোনো নাম held থাকে, দখল করা যায় না।
- **প্রশাসক ভূমিকা নিজে বাড়ানো — আটকানো।** Designation-এ
  অধিকার মেলে না; নাম-করা অ্যাকাউন্ট ছাড়া অন্য কেউ গ্রহণ
  করতে পারে না (`NOT_FOUND`), pending admin লিখতে পারে না,
  transfer গ্রহণও শুধু নাম-করা অ্যাকাউন্টের। Body-তে
  role/owner/status/verified/isPublic বসিয়েও কিছু বদলায় না;
  actor শুধু host session থেকে।
- **tenant সীমানা পেরিয়ে সেটিং বদল — আটকানো।** Ops খসড়া
  পড়তে ও প্রকাশ/বদল অনুমোদন করতে পারে, কিন্তু তৈরি/
  সম্পাদনা পারে না (`FORBIDDEN`); নিজের প্রতিষ্ঠান ops-টুপি
  পরেও নিজে অনুমোদন `SELF_APPROVAL_FORBIDDEN`।
- **ভুয়া প্রতিষ্ঠান বানিয়ে বিশ্বাস — আটকানো।** অসম্পূর্ণ
  প্রতিষ্ঠান ops অনুমোদনেও প্রকাশ হয় না (`NOT_COMPLETED`),
  public পাঠ 404। EIIN যাচাই port ছাড়া `unverified`-ই থাকে,
  প্রকাশিত পর্দায় EIIN লুকানো ও যাচাই-অবস্থা স্পষ্ট পাঠ্যে;
  শিশু-ধরনে child-safety স্বীকৃতি ছাড়া প্রকাশ আটক।
- **গোপন তথ্য ফাঁস — নেই।** Structure/subdomain/verification
  port-এর ত্রুটি-বার্তা (পরীক্ষায় password/token/keyসহ)
  উত্তরে যায় না, শুধু স্থির code; audit detail-এ পূর্ণ EIIN
  থাকে না; নামে `<script>` প্রত্যাখ্যান ও screen escape করে।
- **Audit অখণ্ডতা:** hash-chain; একটি entry বদলালে
  `verifyAuditChain` false। DB-তে audit/claim/assignment
  `ON DELETE RESTRICT`, RLS forced, app role-এর permissive
  policy নেই, প্রকাশ-আগে-সম্পন্ন CHECK ও যাচাইকৃত EIIN
  আংশিক-অনন্য index।
- **বারবার চেষ্টা — হার সীমা।** Create ঘণ্টায় ৫/অ্যাকাউন্টের
  পর `RATE_LIMITED` (429); subdomain দাবি চেষ্টা ঘণ্টায় ২০।

## সৎ সীমা
Subdomain provisioning (tenant মডিউল), EIIN যাচাই প্রদানকারী ও
অনুমোদন/অডিট ব্যবস্থার আসল বাঁধন Coordinator-এর; এখানে চুক্তি
ও আক্রমণ-প্রতিরোধ যুক্তি প্রমাণিত, আসল PostgreSQL/DNS/সরকারি
যাচাই নয়। Wired না হওয়া পর্যন্ত live দাবি নেই।
