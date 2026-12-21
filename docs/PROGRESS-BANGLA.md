# অগ্রগতি — ১০০০ ধাপের হিসাব

সূচি: [QUALITY-SCHEDULE-BANGLA.md](QUALITY-SCHEDULE-BANGLA.md) — ঠিক
১০০০ ধাপ, ২০০ বিষয় × ৫ পর্যায়। প্রতিটি ধাপে Architect → Developer →
QA Engineer → Security চক্র; সমস্যা পেলে Architect-এর কাছে ফেরত,
সংশোধন, পুনঃপরীক্ষা — সব পাস না হলে পরের ধাপ নয়। গ্রাহক ০, আয় ০,
পাইলট ০। সামাজিক ফিড এখন নয়; ডিজিটাল-সীমা অটল।

## ধাপের অবস্থা

| ধাপ | বিষয় | অবস্থা | প্রমাণ |
|---|---|---|---|
| ১–৫ | নিবন্ধন | কোড-স্তর পাস; প্রান্ত-থেকে-প্রান্ত আটকানো | নকশা `docs/architecture/steps-0001-0005-registration-design.md`; QA `docs/qa/steps-0001-0005-qa.md`; Security `docs/security/steps-0001-0005-security.md` |
| ৬–১০ | লগইন | কোড-স্তর পাস; প্রান্ত-থেকে-প্রান্ত আটকানো | নকশা `docs/architecture/steps-0006-0010-login-design.md`; QA `docs/qa/steps-0006-0010-qa.md`; Security `docs/security/steps-0006-0010-security.md` |
| ১১–১৫ | সেশন | কোড-স্তর পাস; প্রান্ত-থেকে-প্রান্ত আটকানো | নকশা `docs/architecture/steps-0011-0015-session-design.md`; QA `docs/qa/steps-0011-0015-qa.md`; Security `docs/security/steps-0011-0015-security.md` |
| ১৬–২০ | পাসকি | কোড-স্তর পাস; প্রান্ত-থেকে-প্রান্ত আটকানো | উপসেট ১১৩/১১৩, Security ৮৫৯/৮৫৯ আটকানো, wiring+হার-সীমা smoke পাস |
| ২১–২৫ | পাসওয়ার্ড পুনরুদ্ধার | কোড-স্তর পাস; আটকানো অংশ নিচে | ৩১/৩১, wiring QA `docs/qa/steps-0021-0040-wiring-qa.md` |
| ২৬–৩০ | ভূমিকা | কোড-স্তর পাস; আটকানো অংশ নিচে | উপসেট ৭৫/৭৫, oracle wiring smoke ১৫/১৫ |
| ৩১–৩৫ | অনুমতি ম্যাট্রিক্স | কোড-স্তর পাস; আটকানো অংশ নিচে | ৩৫/৩৫, rbac ৪০/৪০ |
| ৩৬–৪০ | ভাড়াটে তৈরি | কোড-স্তর পাস; আটকানো অংশ নিচে | ৪১/৪১, tenant ৫৫/৫৫, RLS gate ৮/৮ |
| ৪১–৪৫ | সাবডোমেইন | কোড-স্তর পাস; আটকানো অংশ নিচে | QA `docs/qa/steps-0041-0045-qa.md`; Security `docs/security/steps-0041-0045-security.md` |
| ৪৬–৫০ | সংরক্ষিত নাম | কোড-স্তর পাস; আটকানো অংশ নিচে | QA `docs/qa/steps-0046-0050-qa.md`; Security `docs/security/steps-0046-0050-security.md` |
| ৫১–৫৫ | প্রোফাইল | কোড-স্তর পাস; আটকানো অংশ নিচে | QA `docs/qa/steps-0051-0055-qa.md`; Security `docs/security/steps-0051-0055-security.md` |
| ৫৬–৬০ | ছবি আপলোড | কোড-স্তর পাস; আটকানো অংশ নিচে | QA `docs/qa/steps-0056-0060-qa.md`; Security `docs/security/steps-0056-0060-security.md` |
| ৬১–৬৫ | সুনাম খাতা | কোড-স্তর পাস; আটকানো অংশ নিচে | QA `docs/qa/steps-0061-0065-qa.md`; Security `docs/security/steps-0061-0065-security.md` |
| ৬৬–৭০ | অডিট খাতা | কোড-স্তর পাস; আটকানো অংশ নিচে | ৫৩/৫৩, wiring QA `docs/qa/steps-0066-0090-merge-qa.md` |
| ৭১–৭৫ | বিজ্ঞপ্তি | কোড-স্তর পাস; আটকানো অংশ নিচে | ৬২/৬২, merge QA উপরে |
| ৭৬–৮০ | মেইল সৎ অবস্থা | কোড-স্তর পাস; আটকানো অংশ নিচে | মডিউল ৭৬/৭৬, merge QA উপরে |
| ৮১–৮৫ | ফাইল আপলোড | কোড-স্তর পাস; storage আটকানো সৎ ৫০৩ | ৫০/৫০, merge QA উপরে |
| ৮৬–৯০ | ফাইল যাচাই | কোড-স্তর পাস; scanner আটকানো fail-closed | ৩৬/৩৬, merge QA উপরে |
| ৯১–৯৫ | ওয়ালেট খতিয়ান | কোড-স্তর পাস; প্রোভাইডার আটকানো | QA/Security ডক + wiring ৬/৬, পুনঃযাচাই নিচে |
| ৯৬–১০০ | ব্যালেন্স | কোড-স্তর পাস; snapshot store আটকানো | ১৫/১৫, wiring ১০/১০, ওয়েব পর্দা |
| ১০১–১০৫ | বিলিং প্ল্যান | কোড-স্তর পাস; পেমেন্ট আটকানো সৎ ৫০৩ | ২২/২২, wiring ৭/৭ |
| ১০৬–১১০ | চালান | কোড-স্তর পাস; port আটকানো | ১৭/১৭, wiring ৮/৮, একীভূত route |
| ১১১–১১৫ | পেমেন্ট অ্যাডাপ্টার | কোড-স্তর পাস; মার্চেন্ট ০ সৎ ৫০৩ | ২৪/২৪, wiring ৭/৭ |
| ১১৬–১২০ | ওয়েবহুক যাচাই | কোড-স্তর পাস; মার্চেন্ট ০ সৎ blocked | ৩৩/৩৩, wiring ৪ route কাঁচা দেহসহ, merge QA নিচে |
| ১২১–১২৫ | ফেরত | কোড-স্তর পাস; মার্চেন্ট ০ সৎ blocked | ২১/২১, wiring ৪ route |
| ১২৬–১৩০ | পেআউট | কোড-স্তর পাস; সরবরাহকারী/port আটকানো | ২৩/২৩, wiring ১৩ route, একটাই hold পথ |
| ১৩১–১৩৫ | কর হিসাব | কোড-স্তর পাস; profile port আটকানো সৎ ৫০৩ | ২০/২০, wiring ৩ route |
| ১৩৬–১৪০ | অনুসন্ধান কাঠামো | কোড-স্তর পাস; source আটকানো সৎ ৫০৩ | ২৬/২৬, wiring ২ route |
| ১৪১–১৪৫ | হার সীমা | কোড-স্তর পাস; শ্রেণি-স্তর জীবন্ত, দ্বৈত-গণনা মেলানো | ২২/২২, wiring ২ route, merge QA নিচে |
| ১৪৬–১৫০ | পর্যবেক্ষণ | কোড-স্তর পাস; আসল probe, notify/audit আটকানো সৎ | ২৫/২৫, wiring ৩ route |
| ১৫১–১৫৫ | ব্যাকআপ | কোড-স্তর পাস; source/storage/key আটকানো সৎ ৫০৩ | ২০/২০, wiring ৩ route |
| ১৫৬–১৬০ | পুনরুদ্ধার মহড়া | কোড-স্তর পাস; restore পরিবেশ আটকানো সৎ ৫০৩ | ২৬/২৬, wiring ৩ route |
| ১৬১–১৬৫ | ত্রুটি বার্তা | কোড-স্তর পাস; catalog খামে জীবন্ত | ২৪/২৪, wiring ১ route |
| ১৬৬–১৯০ | অ্যাক্সেসিবিলিটি/API চুক্তি/তথ্য মডেল/মাইগ্রেশন/উল্টো মাইগ্রেশন | কোড-স্তর পাস; runner/drill আটকানো সৎ | ১১৮/১১৮, wiring ১৫ route, merge QA নিচে |
| ১৯১–২১৫ | বন্ধ সুইচ/গোপন তথ্য/পরিচয় যাচাই/অনবোর্ডিং/ক্লাস | কোড-স্তর পাস; audit/vault/KYC/EIIN আটকানো সৎ | ১৩০/১৩০, wiring ৩৯ route, merge QA নিচে |
| ২১৬–২৪০ | সেকশন/বিষয়/শিক্ষক আমন্ত্রণ/ওয়েবসাইট খসড়া/রুটিন | কোড-স্তর পাস; মেইল/directory আটকানো সৎ | ১৩০/১৩০, wiring ৮৮ route, merge QA নিচে |
| ২৪১–২৬৫ | উপস্থিতি/ভর্তি/ফি/নোটিশ/পরীক্ষা | কোড-স্তর পাস; ক্যালেন্ডার/সংযুক্তি/বিজ্ঞপ্তি আটকানো সৎ | ১৩০/১৩০, wiring ৪৮ route, merge QA নিচে |
| ২৬৬–২৯০ | ফল/প্রশ্নব্যাংক/সার্টিফিকেট/শিশু নিরাপত্তা/কোর্স | কোড-স্তর পাস; port আটকানো সৎ | ৭৯/৭৯, wiring ৮৪ route, merge QA নিচে |
| ২৯১–৩১৫ | পাঠ/বই/অগ্রগতি/মূল্যায়ন/ভাষা শেখা | কোড-স্তর পাস; port আটকানো সৎ | ১১১/১১১, wiring ৮৭ route, merge QA নিচে |
| ৩১৬–৩৪০ | অনুশীলন/ভুলের খাতা/ধারাবাহিকতা/AI শিক্ষক/অভিভাবক সংযোগ | কোড-স্তর পাস; port আটকানো সৎ | ১২৯/১২৯, wiring ৩৪ route, merge QA নিচে |
| ৩৪১–৩৬৫ | শিক্ষক ড্যাশবোর্ড/ছাত্র ড্যাশবোর্ড/প্রতিষ্ঠান ড্যাশবোর্ড/মোবাইল শেখা/খালি অবস্থা | কোড-স্তর পাস; port আটকানো সৎ | ১৩১/১৩১, wiring ২২ route, merge QA নিচে |
| ৩৬৬–৩৯০ | দ্বিভাষিক/অফলাইন খসড়া/অগ্রগতি প্রতিবেদন/ডিজিটাল দোকান/পণ্য তালিকা | কোড-স্তর পাস; port আটকানো সৎ | wiring ৪৯ route, merge QA নিচে |
| ৩৯১–৪১৫ | চেকআউট/অর্ডার/ফেরত প্রবাহ/ক্রিয়েটর প্রোফাইল/প্রকাশনা | কোড-স্তর পাস; port আটকানো সৎ | ১৫৩/১৫৩, wiring ৮৮ route, merge QA নিচে |
| ৪১৬–৪৪০ | আয় খাতা/ক্রিয়েটর পেআউট/রিভিউ/ফ্রিল্যান্স কাজ/প্রস্তাব | কোড-স্তর পাস; port আটকানো সৎ | ১৬০/১৬০, wiring ১০০ route, merge QA নিচে |
| ৪৪১–৪৬৫ | এসক্রো অবস্থা/বিরোধ/সুনাম সংযোগ/পোর্টফোলিও/ব্যক্তিগত প্রজেক্ট | কোড-স্তর পাস; port আটকানো সৎ | ১৩৯/১৩৯, wiring ৯৬ route, merge QA নিচে |
| ৪৬৬–৪৯০ | অ্যাফিলিয়েট/কুপন/বান্ডল/কমিউনিটি গ্রুপ/ফোরাম | কোড-স্তর পাস; port আটকানো সৎ | ১৩১/১৩১, wiring ৮৭ route, merge QA নিচে |
| ৪৯১–৫১৫ | চ্যাট/মডারেশন/রিপোর্ট ব্যবস্থা/অনুসন্ধান মান/প্রতারণা প্রতিরোধ | কোড-স্তর পাস; port আটকানো সৎ | ১৪৩/১৪৩, wiring ৭৭ route, merge QA নিচে |
| ৫১৬–১০০০ | বাকি ৯৭ বিষয় | সমান্তরাল চক্র চলমান | ধাপের দরজা দিয়ে যাচাই না হলে সম্পন্ন ধরা হয় না |

## ধাপ ১–৫-এর গোনা প্রমাণ

- ৫ Developer, পরস্পর-ছোঁয়াহীন ফাইল: identity core, routes/validation,
  tenant, migration, web পর্দা।
- পরীক্ষা: identity core ৩৭/৩৭, routes+validation ২৬/২৬, tenant ১৭/১৭,
  web ৩৪/৩৪, পুরো রিপো এক চালানোয় ৯১৮/৯১৮ পাস, ব্যর্থ ০।
- Migration loader ৩৪/৩৪, ব্যর্থ ০; identity টেবিল ৮টি।
- পাওয়া ত্রুটি ২টি (অস্তিত্ব-ফাঁস oracle, tenant ফাঁকা accountId) —
  দুটোই সংশোধন ও পুনঃপরীক্ষা পাস।
- আটকানো: আসল মেইল সরবরাহকারী, আসল PostgreSQL প্রয়োগ, মোবাইল পর্দা,
  শর্তাবলির আসল লেখা। এগুলো খুললেই ধাপ ১–৫ পূর্ণ পাসের যাচাই হবে।

## ধাপ ৬–১০-এর গোনা প্রমাণ

- চক্র: Architect নকশা → ৫ Developer (পরস্পর-ছোঁয়াহীন ফাইল) → QA
  কোড-স্তরে পাস → Security P1 পেয়ে ফেরত (লক চক্রে ভুক্তভোগীকে
  অনির্দিষ্টকাল বাইরে রাখা যায়) → Architect §৭ বিশ্বস্ত-যন্ত্র নকশা →
  ৫ Developer সংশোধন → QA ও Security দুজনেই একই P1 পেয়ে ফেরত
  (PostgreSQL adapter-এ বিশ্বস্ত-যন্ত্রের ৫ পদ্ধতি নেই) → Architect
  §৮ → ২ Developer সংশোধন → QA পাস, Security পাস → দুজনের নথিভুক্ত
  P3 (স্মৃতি-সংগ্রহে NaN/অসীম সীমা) সংশোধন।
- গোনা ফল: QA পুরো রিপো ১৩২২/১৩২২, লগইন-কেন্দ্রিক ১৬৩/১৬৩;
  Security আক্রমণ ৩৫২/৩৫২, বিদ্যমান পরীক্ষা ১৫৩/১৫৩ ও web ১০/১০;
  Coordinator নিজে লগইন-কেন্দ্রিক ৬ ফাইল চালিয়ে ১৬৪/১৬৪ পাস।
- আটকানো: আসল PostgreSQL প্রয়োগ, step-up যাচাই (মেইল/CAPTCHA
  সরবরাহকারী), default wiring-এ অডিট স্থায়ী সংরক্ষণ, ভূমিকা-ভিত্তিক
  গন্তব্য (RBAC বিষয়), আসল মোবাইল যন্ত্র, বহু-instance হার-সীমা।
  এগুলোর কোনোটিই পাস বলে চালানো হয়নি।

## ধাপ ১১–১৫-এর গোনা প্রমাণ

- চক্র: Architect নকশা (আগের চক্রে) → ৫ Developer (পরস্পর-ছোঁয়াহীন
  ফাইল) ফাঁক বন্ধ: `updateSession` উচ্ছেদ ও ছাপের পারমাণবিক পদ্ধতি,
  তিনটি সেশন পথের handler, ভাড়াটে প্রসঙ্গ সেশন রেকর্ডে (Map উচ্ছেদ),
  মৃত-কুকি লগআউট, দ্বৈত-কুকি নিয়ম, `onSessionEvent` অডিট হুক,
  `#/sessions` যন্ত্র-তালিকা পর্দা দুই ভাষায় → Coordinator সংযোগ
  মিলিয়েছেন (logout/fixation কারণ, `authenticate`-এ tenantId,
  তালিকার বিকল্প, OpenAPI পুনরুৎপাদন ১০০৫ অপারেশন) → QA পাস →
  Security পাস → Security-র পর্যবেক্ষণে `authenticate`-এ ৫১২-অক্ষর
  বাঁধন ও ধ্রুব-সময় হ্যাশ-মিল মেলানো।
- গোনা ফল: QA নিজস্ব আসল-HTTP প্রমাণ ৫৪/৫৪, বিদ্যমান স্যুট
  ২৪৩/২৪৩; Security আক্রমণ ১০৮৯/১০৮৯ আটকানো, অ-public
  ৯২২/৯২২ পথে বাতিল টোকেনে ৪০১; Coordinator নিজে পুরো রিপো
  চালিয়ে ১৯৬০/১৯৬০ পাস (আগের ভিত্তি ১৮৮৪), typecheck ত্রুটি ০।
- আটকানো: আসল PostgreSQL-এ migration ০০০৩ ও স্থায়ী সংগ্রহ,
  আসল মোবাইল যন্ত্র ও টোকেন-পরিবহন, অডিটের স্থায়ী সংরক্ষণ
  (wiring বাঁধন বাকি), নতুন-যন্ত্র বিজ্ঞপ্তি/step-up, বহু-instance
  হার-সীমা। এগুলোর কোনোটিই পাস বলে চালানো হয়নি।

## ধাপ ১৬–৪০-এর গোনা প্রমাণ

- সংঘর্ষ সংশোধন: পুরো রিপো ২২০৯ পাস/১১ ব্যর্থ থেকে পাসকি
  কঠোরকরণ + RLS শ্রেণিবিন্যাসের পর ২২৩৩/২২৩৩; QA ও Security
  দুজনেই পাস (Security ৭৪১/৭৪১ আটকানো, নিজস্ব আক্রমণ ৩২/৩২)।
- পাঁচ বিষয় সমান্তরাল চক্র শেষে wiring (পুনরুদ্ধার, ম্যাট্রিক্স,
  ভাড়াটে তৈরি, ভূমিকা oracle, পাসকি route+হার-সীমা) ও OpenAPI
  ১০২০ অপারেশন drift ছাড়া; পুরো রিপো ২২৬৫/২২৬৫ পাস,
  typecheck ত্রুটি ০।
- শেষ সংযোগ যাচাই: QA পাস (probe ৩২/৩২, server ৩০৪/৩০৪),
  Security পাস (আক্রমণ ৪৫/৪৫ আটকানো); ওয়েব/মোবাইল ক্লায়েন্টে
  ভাড়াটে-তৈরি idempotency key বসানো (e2e ১৬/১৬); ওয়েব পাসকি
  পর্দা (§৭.৫) তৈরি, Security ফেরতের P2 (options pin) ও P3 ৪টি
  সংশোধনের পর QA probe ১২৮/১২৮ ও Security probe ২১৪ চেষ্টায়
  P1/P2 ০ — দুজনেই পাস। ধাপ ১৬–৪০ কোড-স্তরে পাস।
- আটকানো: আসল PostgreSQL প্রয়োগ, আসল মেইল সরবরাহকারী, আসল
  যন্ত্র/ব্রাউজার WebAuthn ও RP ডোমেইন env, অডিট স্থায়ী সংরক্ষণ।
  কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৪১–৬৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: সাবডোমেইন, সংরক্ষিত নাম, প্রোফাইল,
  ছবি আপলোড, সুনাম খাতা — প্রতিটিতে Architect → Developer → QA →
  Security, তারপর Coordinator পাঁচটি wiring জীবন্ত পথে বসিয়েছেন।
- প্রথম wiring যাচাইয়ে QA ফেরত (P1 ১টি alias গেট, P2 ২টি) ও
  Security ফেরত (P1 ২টি, P2 ৪টি, P3 ৪টি); সংশোধনের পর চূড়ান্ত
  পুনঃযাচাইয়ে QA জীবন্ত HTTP probe ২৭/২৭ পাস, Security আক্রমণ
  ৪৩ রেকর্ডে ৪২টি প্রত্যাশিত (P3 অবশিষ্টাংশ নথিভুক্ত: domains
  availability oracle, domains dynamic exact-match, cache-control
  override সম্ভাবনা) — দুজনেই পাস।
- Coordinator নিজে পুরো রিপো চালিয়ে ২৪৯৪/২৪৯৪ পাস, typecheck
  ত্রুটি ০, OpenAPI ১০৩৩ অপারেশন drift ছাড়া।
- আটকানো: আসল PostgreSQL প্রয়োগ, আসল DNS/TLS ও wildcard,
  avatar storage/processor/scanner ও মেইল সরবরাহকারী — কোনোটিই
  পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৬৬–৯০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: অডিট খাতা, বিজ্ঞপ্তি, মেইল সৎ
  অবস্থা, ফাইল আপলোড, ফাইল যাচাই — মডিউল পরীক্ষা যথাক্রমে
  ৫৩/৫৩, ৬২/৬২, ৭৬/৭৬, ৫০/৫০, ৩৬/৩৬। Coordinator পাঁচটি
  wiring জীবন্ত পথে বসিয়েছেন: অডিট viewer/actorRole ও coverage,
  বিজ্ঞপ্তি cursor/read-all/open, মেইল status/outbox/requeue/
  recover, প্রসঙ্গ-বাঁধা আপলোড session, যাচাই route ও download
  gate; infected রায় terminal — clean callback দিয়ে ধোয়া যায়
  না (৪০৯)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, নতুন route
  ১৯/১৯ উপস্থিত (মোট route ১০৫১), পুরো রিপো এক চালানোয়
  ২৬৪০/২৬৪০ পাস, ব্যর্থ ০, typecheck ত্রুটি ০, OpenAPI ১০৫১
  অপারেশন (৫৬২ আসল schema, ৪৮৯ envelope-only), ৯০৬ path,
  ৪০ মডিউল, drift নেই।
- আটকানো: আসল object storage নেই (আপলোড শুরু সৎ ৫০৩, কোনো
  নথি তৈরি হয় না), আসল AV scanner নেই (যাচাই unavailable,
  download বন্ধ — fail-closed), মেইল সরবরাহকারী ও receipt
  webhook প্রমাণিত নয় (no_provider সৎ অবস্থা), push/SMS
  সরবরাহকারী নেই, আসল PostgreSQL-এ migration/RLS/write-through
  প্রমাণ নেই, আপলোড session ও যাচাই নথি স্মৃতিতে। কোনোটিই পাস
  বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৬৬–১১৫ পুনঃযাচাইয়ের গোনা প্রমাণ

- ৬৬–৯০ wiring QA ফেরত (P2 ২টি, P3 ৩টি) সংশোধন: client sha
  দিয়ে cleared ফাইল ধ্বংস বন্ধ (host-পর্যবেক্ষিত hash ছাড়া নথি
  বদলায় না), ওয়েব আপলোড ফর্মে context, dot-segment বাতিল,
  inbox total স্থির + remaining, double-complete idempotent।
  সংশ্লিষ্ট পরীক্ষা ১৩৯/১৩৯ + infra ৭/৭।
- ৯১–১১৫ পাঁচ বিষয় wiring মাউন্ট: ১৭টি route ঠিক একবার
  (খতিয়ান ২, ব্যালেন্স ৩, প্ল্যান ৫, চালান ৪ একীভূত — দুটি
  চালান-ব্যবস্থা live নয়, অ্যাডাপ্টার ৩), merge পরীক্ষা ৫/৫,
  OpenAPI ১০৬৬ operation / ৯২১ path, drift নেই, typecheck ০
  ত্রুটি। ওয়েব balance পর্দা যোগ (web ২০৮/২০৮)।
- QA পুনঃযাচাই পাস: জীবন্ত HTTP probe ১৯৯/১৯৯, P1/P2/P3 ০
  (`docs/qa/steps-0066-0115-wiring-recheck-qa.md`)। Security
  পাস: ৮৯ আক্রমণে ৮০ আটকানো, খোলা P3 ৩টি পরে সংশোধিত ও
  regression ৫৩/৫৩ (`docs/security/steps-0066-0115-wiring-recheck-security.md`)।
- Coordinator নিজে পুরো রিপো চালিয়ে ২৭৭৯/২৭৭৯ পাস, ব্যর্থ ০।
- আটকানো: আসল PostgreSQL প্রয়োগ, লাইসেন্সধারী প্রোভাইডার/
  মার্চেন্ট (০), usage গণনা, snapshot store, চালানের
  price/tax/ledger/gateway port, settlement port, storage/
  scanner/মেইল সরবরাহকারী। কোনোটিই পাস বলে চালানো হয়নি।
  গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ১১৬–১৪০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: ওয়েবহুক যাচাই, ফেরত, পেআউট, কর হিসাব,
  অনুসন্ধান কাঠামো — মডিউল পরীক্ষা যথাক্রমে ৩৩/৩৩, ২১/২১, ২৩/২৩,
  ২০/২০, ২৬/২৬ (মোট ১২৩/১২৩, Coordinator নিজে চালিয়ে যাচাই)।
  Coordinator ২৬টি route জীবন্ত পথে বসিয়েছেন (ওয়েবহুক ৪, ফেরত ৪,
  পেআউট ১৩, কর ৩, অনুসন্ধান ২), প্রতিটি ঠিক একবার, বিদ্যমান
  catalog gate-এ; ভুয়া মডিউল নাম নেই (payments/billing/search-এর
  ভেতরে)।
- ওয়েবহুক কাঁচা দেহ: `app.js`-এ `route.rawBody` (শুধু
  signature-verified route-এ অনুমোদিত, router যাচাই করে) — JSON
  parse/বিষয়বস্তু-ধরনের গেটের আগে কাঁচা বাইট অক্ষত পৌঁছায়, সীমা
  ২৫৬KiB, হার-সীমা bucket-এ নতুন পথ যোগ। আসল HTTP smoke: অদ্ভুত
  ফাঁক ও unicode-escapeসহ হুবহু বাইটে স্বাক্ষর মিলে held ২০২, একই
  ঘটনা আবার একই রেকর্ড, বদলানো দেহে পুরোনো স্বাক্ষর ৪০০, স্বাক্ষর
  মেলা বিকৃত JSON মডিউলের রেকর্ডকৃত প্রত্যাখ্যান (আগাম parse নয়)।
  `attemptPort` একই payment-adapter attempt store-এ বাঁধা;
  মার্চেন্ট ০ — সরবরাহকারী নিবন্ধিত নেই, ledger/invoice মীমাংসা
  port আটকানো (settlement_pending, ভুয়া পরিশোধ নয়)।
- ফেরত: `invoicePort` পুরনো billing চালানে বাঁধা (পরিশোধিত অঙ্ক/
  মুদ্রা/পরিশোধক সার্ভার রেকর্ড থেকে); মার্চেন্ট adapter নেই বলে
  অনুমোদিত ফেরত `approved_awaiting_provider`-এ আটকে থাকে। পুরনো
  `POST /api/v1/billing/refunds` অক্ষত, নতুন তালিকা `GET` একই পথে।
- পেআউট একটাই hold পথের সিদ্ধান্ত: এই মডিউলের reservation-ই
  সৃষ্টিকর্তা আয়ের পেআউটের আটক; wallet `requestPayout` শুধু
  ওয়ালেট ব্যালেন্সের। একই টাকায় দ্বৈত আটক ঠেকাতে ledger/
  destination port ওয়ালেট entry-তে বাঁধা হয়নি — entry-স্তরের আয়
  খতিয়ান ও destination সংস্করণ না থাকায় port আটকানো সৎ
  (ব্যালেন্স/আবেদন ৪০৪, কোনো আটক তৈরি হয় না), লাইসেন্সপ্রাপ্ত
  সরবরাহকারী ০।
- কর: কোনো আসল হার বসানো হয়নি, tenant-profile port আটকানো
  (ভাড়াটে রেকর্ডে দেশ/অঞ্চল নেই) — preview সৎ ৫০৩, ক্লায়েন্টের
  কর-অঙ্ক ৪২২ প্রত্যাখ্যান। অনুসন্ধান: পুরনো search অক্ষত, core
  সূচি host-পথে (`enqueueIndex`) খাওয়ানো হয় — বিষয়বস্তু মডিউল
  এখনো ডাকে না বলে ফল সৎ খালি; `sourcePort` আটকানো, reindex
  সৎ ৫০৩। বাংলা প্রশ্নে ইংরেজি কোর্স মিল smoke-এ প্রমাণিত।
- গোনা ফল: merge regression আসল HTTP-তে ৩/৩, OpenAPI ১০৯২
  operation (৬০৩ আসল schema, ৪৮৯ envelope-only), ৯৪৩ path,
  ৪১ মডিউল, drift নেই; পুরো রিপো ২৯০৫/২৯০৫ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০। বিস্তারিত
  `docs/qa/steps-0116-0140-merge-qa.md`।
- আটকানো: আসল মার্চেন্ট/লাইসেন্সপ্রাপ্ত সরবরাহকারী (০), হিসাব
  খতিয়ান ও mark-paid/recordRefund/entitlement port, entry-স্তরের
  আয় খতিয়ান ও destination সংস্করণ, tenant-profile দেশ/অঞ্চল,
  বিষয়বস্তু থেকে অনুসন্ধান enqueue ও আসল sourcePort, আসল
  PostgreSQL-এ migration প্রয়োগ। কোনোটিই পাস বলে চালানো হয়নি।
  গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ১৪১–১৬৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: হার সীমা, পর্যবেক্ষণ, ব্যাকআপ,
  পুনরুদ্ধার মহড়া, ত্রুটি বার্তা — মডিউল পরীক্ষা যথাক্রমে
  ২২/২২, ২৫/২৫, ২০/২০, ২৬/২৬, ২৪/২৪ (মোট ১১৭/১১৭,
  Coordinator নিজে চালিয়ে যাচাই)। Coordinator ১২টি route জীবন্ত
  পথে বসিয়েছেন (হার সীমা ২, পর্যবেক্ষণ ৩, ব্যাকআপ ৩, মহড়া ৩,
  catalog ১), প্রতিটি ঠিক একবার, বিদ্যমান catalog gate-এ;
  মডিউল নাম platform/observability/backup (ভুয়া নাম নেই),
  ওয়েব/মোবাইল catalog ৪১ → ৪৪ (পর্দা UI-not-built সৎ)।
- হার সীমা দ্বৈত-গণনা মেলানো: শ্রেণি-স্তর login subject/IP ও
  search/upload/payment/general user/tenant/IP-এর এক কর্তৃপক্ষ;
  login/MFA পথে auth-strict ও declared IP bucket চাপা, global/
  account সমষ্টি ছাদ ও sso/webhook/slug/invite strict অক্ষত,
  স্বাক্ষর-যাচাই ওয়েবহুক ছাড়। জীবন্ত প্রমাণ: ভুল login-এ store
  hit ঠিক ৩টি (global + subject + IP), subject-এর ১১তম চেষ্টা
  ৪২৯ (details-এ শুধু retryAfterSeconds), অন্য subject তখনো
  পৌঁছায়। PostgreSQL store-এ cost সমর্থন যোগ।
- পর্যবেক্ষণে আসল probe (api/database/mail/backup/rate-limit,
  health পাঠে তাজা) ও request/error/latency feed; default কখনো
  ভুয়া healthy নয়, notify/audit আটকানো সৎ `not_configured`।
  ব্যাকআপ port আটকানো: run সৎ ৫০৩, ব্যর্থ run + পর্যবেক্ষণে
  সতর্কতা নথিভুক্ত, download/delete route নেই। মহড়ায় backupPort
  আসল ব্যাকআপ সার্ভিসে বাঁধা, manifest-এ tableCounts না থাকায়
  verified ব্যাকআপেও সৎ ৪০৯; restore পরিবেশ আটকানো সৎ ৫০৩,
  ভুয়া নথি নেই। ত্রুটি catalog (২৬ code) প্রতিটি catalog-জানা
  ত্রুটির খামে title/guidance/retryable জীবন্ত।
- Migration আবিষ্কার সংশোধন: nested submodule migration নীরবে
  বাদ যেত — এখন scope ৫৮, migration ১৩৮, প্রতিটির down আছে
  (আসল PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ৫/৫, OpenAPI ১১০৪
  operation (৬১৫ আসল schema, ৪৮৯ envelope-only), ৯৫৪ path,
  ৪৪ মডিউল, drift নেই; পুরো রিপো ৩০২৭/৩০২৭ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০। বিস্তারিত
  `docs/qa/steps-0141-0165-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও বহু-instance হার
  সীমা, আসল ব্যাকআপ source/storage/key/scheduler, বাইরের
  সতর্কতা গন্তব্য ও audit chain, বিচ্ছিন্ন restore পরিবেশ ও
  manifest সংখ্যা, স্থায়ী সংগ্রহ, catalog DB sync, ওয়েব/মোবাইল
  পর্দা। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০,
  পাইলট ০।

## ধাপ ১৬৬–১৯০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: অ্যাক্সেসিবিলিটি ভিত্তি, API চুক্তি,
  তথ্য মডেল, মাইগ্রেশন, উল্টো মাইগ্রেশন — মডিউল পরীক্ষা
  যথাক্রমে ২১/২১, ১৯/১৯, ২৩/২৩, ২১/২১, ৩৪/৩৪ (মোট
  ১১৮/১১৮, Coordinator নিজে চালিয়ে যাচাই)। Coordinator ১৫টি
  route জীবন্ত পথে বসিয়েছেন (রিপোর্ট ১, চুক্তি ৬, তথ্য মডেল
  ২, অবস্থা ১, উল্টো মাইগ্রেশন ৫), প্রতিটি ঠিক একবার, নতুন
  RBAC code ছাড়া; মডিউল নাম design/platform (ভুয়া নাম নেই),
  ওয়েব/মোবাইল catalog ৪৪ → ৪৫ (পর্দা UI-not-built সৎ)।
- সংঘর্ষ দুটি মেলানো: চুক্তির OpenAPI নথি জীবন্ত ops নথির
  (`/api/v1/openapi.json`) পাশে আলাদা পথে
  (`/developer/api-contract/openapi.json`, শুধু প্রকাশিত,
  খসড়া অদৃশ্য); মাইগ্রেশন ও উল্টো মাইগ্রেশনের একই অবস্থা-পথ
  একটাই route-এ ভূমিকা-ভাগে (admin দুই অংশ, QA/auditor শুধু
  rollback অংশ)। Developer/architect ভূমিকা self-registered
  অ্যাকাউন্টে বাঁধা হয়নি (ক্ষমতা বাড়ত) — লেখক/পরিকল্পক
  লাইভে admin-only, QA ফল platform_ops staff-এর, লেখক নিজের
  পাস নিজে লিখতে পারে না।
- অ্যাক্সেসিবিলিটি রিপোর্টে platform_admin সব ভাড়াটে, tenant
  owner/admin শুধু নিজের ভাড়াটে (অন্যের নামে ৪০৩), default
  সৎ `no_data`; write route নেই। তথ্য মডেলের migration
  অবস্থা এখন জীবন্ত মাইগ্রেশন সার্ভিসে বাঁধা (unknown বানানো
  নয়)। মাইগ্রেশনে backupPort আসল ব্যাকআপ সার্ভিসে বাঁধা,
  runnerPort আটকানো সৎ (applied seed ও rowsAffected নেই —
  host apply `MIGRATION_RUNNER_NOT_CONFIGURED`), apply-এর
  HTTP route নেই। উল্টো মাইগ্রেশনে gate/পরিকল্পনা জীবন্ত,
  drill/executor/approval/audit আটকানো সৎ ৫০৩/৪০৯, ভুয়া
  port-এ drill → অনুমোদিত execute → verified ও idempotent
  replay প্রমাণিত (wiring প্রমাণ মাত্র)।
- Migration আবিষ্কার সংশোধন: দুই স্তর নিচের rollback scope
  নীরবে বাদ যেত — আবিষ্কার recursive, scope ৫৮ → ৬৩,
  migration ১৩৮ → ১৪৩, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ৫/৫, OpenAPI ১১১৯
  operation (৬৩০ আসল schema, ৪৮৯ envelope-only), ৯৬৭ path,
  ৪৫ মডিউল, drift নেই; পুরো রিপো ৩১৫০/৩১৫০ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০। বিস্তারিত
  `docs/qa/steps-0166-0190-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  runner বাঁধা, drill পরিবেশ ও executor/approval/audit,
  ব্যাকআপ manifest-এ migration version, আসল পর্দা-বাঁধন ও
  সহায়ক-প্রযুক্তি যাচাই, অন্য মডিউলের তথ্য-মডেল সংজ্ঞা,
  developer/architect staff grant, ওয়েব/মোবাইল পর্দা, স্থায়ী
  সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০,
  পাইলট ০।

## ধাপ ১৯১–২১৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: বন্ধ সুইচ, গোপন তথ্য সুরক্ষা,
  পরিচয় যাচাই, প্রতিষ্ঠান অনবোর্ডিং, ক্লাস — মডিউল পরীক্ষা
  যথাক্রমে ২৭/২৭, ২৬/২৬, ২৪/২৪, ২৬/২৬, ২৭/২৭ (মোট
  ১৩০/১৩০, Coordinator নিজে চালিয়ে যাচাই)। Coordinator
  ৩৯টি route জীবন্ত পথে বসিয়েছেন (বন্ধ সুইচ ৩, গোপন তথ্য
  ২, পরিচয় যাচাই ৮, অনবোর্ডিং ১৩, ক্লাস ১৩), প্রতিটি ঠিক
  একবার, নতুন RBAC code ছাড়া; মডিউল নাম
  platform/identity/institution/academic (ভুয়া নাম নেই),
  ওয়েব/মোবাইল catalog ৪৫ → ৪৬ (academic পর্দা
  UI-not-built সৎ)।
- সংঘর্ষ মেলানো: পুরনো identity core-এর স্তর-ভিত্তিক
  verification stub route (`POST /identity/verifications`)
  অবসর দিয়ে নতুন নথি-ভিত্তিক handler বসানো — router
  ১১১৯ → ১১৫৭ (নিট +৩৮)। Architect ও identity_reviewer
  ভূমিকা self-registered অ্যাকাউন্টে বাঁধা হয়নি (ক্ষমতা
  বাড়ত) — বন্ধ সুইচ/গোপন তথ্য admin/ops/auditor-এ,
  পরিচয় যাচাই platform admin ও নিজের tenant-এর
  owner/admin-এ সীমিত। ক্লাসের ভূমিকা tenant membership
  থেকে প্রতি অনুরোধে নতুন করে পড়া; body-র role/tenant
  বিশ্বাস করা হয় না।
- বাঁধা বনাম আটকানো সৎ: পরিচয় যাচাইয়ে account ও
  tenant-audit আসল সার্ভিসে বাঁধা, KYC প্রদানকারী ও
  ফাইল-port আটকানো (৫০৩, অনুমোদন মানুষের হাতেই);
  অনবোর্ডিংয়ে কাঠামো (১০ ধরন) ও subdomain (সংরক্ষিত
  নাম + জীবন্ত tenant slug) বাঁধা, EIIN যাচাই আটকানো
  ৫০৩ ও tenant/DNS provisioning বাঁধা হয়নি (খসড়া
  প্রকাশ্যে নয়, ops অনুমোদন ছাড়া public ৪০৪); ক্লাসে
  audit chain বাঁধা, অনবোর্ডিংয়ের ক্লাস academic
  store-এ মেশানো হয়নি। বন্ধ সুইচে audit port ও গোপন
  তথ্যে vault/consumer/audit আটকানো — default সৎ খালি,
  পরিবর্তন ৫০৩, গোপন মান কখনো অনুরোধে নয় (৪০০)।
  ভুয়া port-এ audited toggle, KYC সংকেত (auto-approve
  নয়), EIIN প্রমাণ প্রমাণিত (wiring প্রমাণ মাত্র)।
- pg-proof পুনঃগণনা: scope ৬৩ → ৬৮ (নতুন
  academic-classes, identity-verification,
  institution-onboarding, platform-kill-switch,
  platform-secrets), migration ১৪৩ → ১৪৮, প্রতিটির down
  আছে (আসল PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ৬/৬, সংশ্লিষ্ট
  স্যুট ৭২/৭২, syntax ১০৩৯/১০৩৯, OpenAPI ১১৫৭
  operation (৬৬৯ আসল schema, ৪৮৮ envelope-only), ১০০১
  path, ৪৬ মডিউল, drift নেই; পুরো রিপো ৩২৮৬/৩২৮৬ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০; HTTP smoke-এ health ২০০,
  বেনামি সুরক্ষিত পথ ৪০১, অজানা public প্রতিষ্ঠান ৪০৪।
  বিস্তারিত `docs/qa/steps-0191-0215-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত
  pg-proof, বন্ধ সুইচের audit port ও প্রতি-ফিচারে
  assertEnabled বাঁধন, আসল vault/consumer ও ঘোষিত
  গোপন সংজ্ঞা, আসল KYC ও ফাইল-port, EIIN প্রদানকারী,
  অনবোর্ডিং থেকে tenant/DNS provisioning ও কাঠামো
  জীবন্ত রেকর্ডে যোগ, architect/identity-reviewer staff
  grant, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস
  বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ২১৬–২৪০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: সেকশন, বিষয়, শিক্ষক আমন্ত্রণ,
  ওয়েবসাইট খসড়া, রুটিন — মডিউল পরীক্ষা যথাক্রমে ২৯/২৯,
  ২৮/২৮, ২৭/২৭, ২৪/২৪, ২২/২২ (মোট ১৩০/১৩০, Coordinator
  নিজে চালিয়ে যাচাই)। Coordinator ৮৮টি route জীবন্ত পথে
  বসিয়েছেন (সেকশন ১৬, বিষয় ২৩, আমন্ত্রণ ১২, খসড়া ২১,
  রুটিন ১৬), প্রতিটি ঠিক একবার, নতুন RBAC code ছাড়া;
  মডিউল নাম academic/institution/site-builder (ভুয়া নাম
  নেই), catalog ৪৬-ই থাকে। Router ১১৫৭ → ১২৪৫।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে (manager→
  staff, member→student, viewer→guardian; সংকীর্ণ teacher
  দৃশ্য বাঁধা হয়নি, সৎ সীমা); অভিভাবকের childIds ও রুটিনের
  class/section id আসল সদস্যতা থেকে। বিষয়ের ঐচ্ছিক বাছাই
  শিক্ষার্থীর নিজের read gate-এ, আমন্ত্রণ গ্রহণ authenticated
  (tenant আমন্ত্রণের নথি থেকে, ভূমিকা invitee-তে আটকানো —
  অন্য tenant-এর manager ক্ষমতা পায় না), ওয়েবসাইট প্রকাশ
  ops অনুমোদনে (নিজের অনুরোধ নিজে নয়), public শুধু
  অনুমোদিত snapshot।
- বাঁধা বনাম আটকানো সৎ: পাঁচটিরই audit chain বাঁধা;
  সেকশন/বিষয়ের ক্লাস-ভর্তি-অভিভাবক port আসল ক্লাস store-এ,
  রুটিনের assignmentChecker বিষয়ের শিক্ষক-নির্ধারণে (ভুল
  শিক্ষক ৪০৯), আমন্ত্রণের subjectDirectory বিষয় store-এ।
  মেইল সরবরাহকারী নেই বলে আমন্ত্রণ `not_sent_no_provider`
  (কখনো sent নয়), institution/account directory আটকানো
  (ইমেইল আমন্ত্রণ গ্রহণ HTTP-তে আটক, account আমন্ত্রণ
  `pending_verification`-এ গ্রহণ চলে)। ভুয়া port-এ queued
  dispatch ও যাচাই-করা ইমেইল গ্রহণ প্রমাণিত (wiring প্রমাণ
  মাত্র)।
- pg-proof পুনঃগণনা: scope ৬৮ → ৭৩ (নতুন academic-routine,
  academic-sections, academic-subjects,
  institution-teacher-invitations, site-builder-website-draft),
  migration ১৪৮ → ১৫৩, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ৪/৪, আগের তিন
  mergeসহ ২০/২০, syntax ১০৭৭/১০৭৭, OpenAPI ১২৪৫ operation
  (৬৬৯ আসল schema, ৫৭৬ envelope-only), ১০৭৪ path, ৪৬
  মডিউল, drift নেই; পুরো রিপো ৩৪২০/৩৪২০ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০; HTTP smoke-এ health ২০০, বেনামি
  সুরক্ষিত পথ ৪০১, অজানা public সাইট ৪০৪। বিস্তারিত
  `docs/qa/steps-0216-0240-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  আসল মেইল সরবরাহকারী, institution/account directory ও
  পরিচয়-যাচাইয়ের আসল উৎস, teacher staff grant, ওয়েবসাইট
  facts sync/media/সম্মতি/domain, রুটিন ও অভিভাবক বিজ্ঞপ্তি
  পৌঁছানো, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস
  বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ২৪১–২৬৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: উপস্থিতি, ভর্তি, ফি, নোটিশ,
  পরীক্ষা — মডিউল পরীক্ষা যথাক্রমে ১৭/১৭, ৪১/৪১, ৩৬/৩৬,
  ২০/২০, ১৬/১৬ (মোট ১৩০/১৩০, Coordinator নিজে চালিয়ে
  যাচাই)। Coordinator ৪৮টি route জীবন্ত পথে বসিয়েছেন
  (উপস্থিতি ৯, ভর্তি ৫, ফি ৮, নোটিশ ১২, পরীক্ষা ১৪),
  প্রতিটি ঠিক একবার, নতুন RBAC code ছাড়া; মডিউল নাম
  academic/admission/fees/communication/exam (ভুয়া নাম নেই),
  communication আসল নতুন মডিউল বলে catalog ৪৬ → ৪৭
  (ওয়েব/মোবাইলে সৎ UI-not-built)। Router ১২৪৫ → ১২৯৩।
  পুরনো `/attendance` ও `/exam` আলাদা পরিধিতে থাকে, কিছু
  অবসর নয়।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ (ক্লাস/সেকশন/বিষয় নির্ধারণ) থাকলে এই
  বিষয়গুলোতে teacher। হাজিরার তালিকা ও নোটিশের দর্শক আসল
  ক্লাস/সেকশন store-এ যাচাই হয়; নোটিশ প্রকাশে লেখকের
  নিজের প্রকাশ নয়, প্রশাসকের পর্যালোচনা; পরীক্ষার নম্বর
  শুধু মূল্যায়নকারী শিক্ষক, প্রশাসক নয়; অভিভাবকের সম্মতি
  শুধু অভিভাবকের session থেকে।
- বাঁধা বনাম আটকানো সৎ: উপস্থিতি/নোটিশ/পরীক্ষার audit
  chain বাঁধা; ফির ছাড় route write-through তালিকা ও
  `discounts` collection-সহ খোলা (restart-এ হারায় না),
  ভর্তির সম্মতি/সেকশন write-through-এ যোগ। ছুটির
  ক্যালেন্ডার ও সংযুক্তি-যাচাই port আটকানো (সৎ
  `portsBound`), বিজ্ঞপ্তি outbox pending মাত্র, কখনো
  পাঠানো দাবি নয়।
- pg-proof পুনঃগণনা: scope ৭৩ → ৭৬ (নতুন
  academic-attendance, communication-notice,
  exam-institution-exam), migration ১৫৩ → ১৫৮, প্রতিটির
  down আছে (আসল PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ৩/৩, সংশ্লিষ্ট
  স্যুট ২৯/২৯, syntax ১১০৭/১১০৭, OpenAPI ১২৯৩ operation
  (৬৬৯ আসল schema, ৬২৪ envelope-only), ১১১৫ path, ৪৭
  মডিউল, drift নেই; পুরো রিপো ৩৫০৮/৩৫০৮ পাস, ব্যর্থ ০,
  typecheck ত্রুটি ০; HTTP smoke-এ health ২০০, বেনামি
  সুরক্ষিত পথ ৪০১। বিস্তারিত
  `docs/qa/steps-0241-0265-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  ছুটির ক্যালেন্ডার, সংযুক্তি যাচাই/আপলোড, প্রশ্নপত্র
  সংরক্ষণ, অভিভাবক পরিচয়-যাচাইয়ের আসল উৎস, বিজ্ঞপ্তি
  পৌঁছানো, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস
  বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ২৬৬–২৯০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র: ফল, প্রশ্নব্যাংক, সার্টিফিকেট,
  শিশু নিরাপত্তা, কোর্স — মডিউল পরীক্ষা যথাক্রমে ১৪/১৪,
  ১৬/১৬, ১৮/১৮, ১৪/১৪, ১৭/১৭ (মোট ৭৯/৭৯, Coordinator নিজে
  চালিয়ে যাচাই)। Coordinator ৮৪টি route জীবন্ত পথে বসিয়েছেন
  (ফল ১২, প্রশ্নব্যাংক ১৪, সার্টিফিকেট ১৬, শিশু নিরাপত্তা ১৮,
  কোর্স ২৪), প্রতিটি ঠিক একবার, নতুন RBAC code ছাড়া; মডিউল
  নাম exam/certificate/safety/learning (ভুয়া নাম নেই),
  certificate ও safety আসল নতুন মডিউল বলে catalog ৪৭ → ৪৯
  (ওয়েব/মোবাইলে সৎ UI-not-built)। Router ১২৯৩ → ১৩৭৭। পুরনো
  অনলাইন পরীক্ষা ও learning সার্টিফিকেট আলাদা পরিধিতে থাকে,
  কিছু অবসর নয়।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। ফলে চার-চোখ প্রকাশ ও
  শিক্ষার্থীর নিজের কার্ড, প্রশ্নব্যাংকে উত্তর-চাবি
  শিক্ষার্থীর কাছে নয়, সার্টিফিকেটে completion থেকে ইস্যু
  (ইস্যুকারী লেখক থেকে আলাদা) ও public যাচাইয়ে শিশুর নাম
  আড়াল, শিশু নিরাপত্তায় যাচাই করা সংযোগ ছাড়া অভিভাবক প্রবেশ
  নয় ও জন্ম-বছর উত্তরে নয়, কোর্সে মালিক-নন পর্যালোচনায়
  প্রকাশ ও বয়স-দাবি শিশু-নিরাপত্তা store থেকে।
- বাঁধা বনাম আটকানো সৎ: পাঁচটিরই audit chain বাঁধা।
  `safety_officer` ও `course_reviewer` self-registered
  অ্যাকাউন্টে বাঁধা হয়নি — প্রতিবেদন পর্যালোচনা জীবন্তে সৎ
  ৪০৩, manager চাপা দিতে পারে না। কোর্স entitlement বাঁধা নয়
  (paid ভর্তি `pending_payment`), নম্বর সরাসরি টানা, ছবি/
  প্রমাণ-ফাইল/PDF/QR, completion স্বয়ংক্রিয় সংযোগ ও বিজ্ঞপ্তি
  পৌঁছানো আটকানো সৎ অবস্থায়।
- pg-proof পুনঃগণনা: scope ৭৬ → ৮১ (নতুন certificate,
  exam-institution-result, exam-question-bank,
  learning-course-catalog, safety-child-safety), migration
  ১৫৮ → ১৬৩, প্রতিটির down আছে (আসল PostgreSQL প্রয়োগ
  প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১১৪৫/১১৪৫, OpenAPI ১৩৭৭ operation (৬৬৯ আসল schema, ৭০৮
  envelope-only), ১১৮৮ path, ৪৯ মডিউল, drift নেই; পুরো রিপো
  ৩৫৮৯/৩৫৮৯ পাস, ব্যর্থ ০, typecheck ত্রুটি ০; HTTP smoke-এ
  health ২০০, বেনামি সুরক্ষিত পথ ৪০১, public সার্টিফিকেট
  যাচাই অজানা কোডে generic invalid। বিস্তারিত
  `docs/qa/steps-0266-0290-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  safety-officer/course-reviewer staff grant, entitlement/
  পেমেন্ট, নম্বর টানা, ফাইল সংরক্ষণ, অভিভাবক-নথি যাচাই,
  বিজ্ঞপ্তি পৌঁছানো, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ।
  কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ২৯১–৩১৫-এর গোনা প্রমাণ

- দুই স্ট্রিমের সংঘর্ষ মেলানো হয়েছে: অন্য স্ট্রিম সক্রিয়
  থাকায় স্থিতিশীলতা পর্যন্ত অপেক্ষা, তারপর প্রতিটি
  প্রার্থীর পরীক্ষা Coordinator নিজে চালিয়ে গণনা। বিজয়ী
  প্রতি বিষয়ে একটি: পাঠ `learning/lesson` ১৬/১৬, বই
  `books/book-catalog` ৩০/৩০ (অন্য `books/library` ১৭/১৭
  রিপোর বাইরে সংরক্ষিত), অগ্রগতি `learning/progress`
  ২৩/২৩, মূল্যায়ন `learning/assessment` ১৮/১৮, ভাষা শেখা
  `language/language-learning` ২৪/২৪ (অন্য
  `language/academy` ২৩/২৩ রিপোর বাইরে সংরক্ষিত) — মোট
  ১১১/১১১। অগ্রগতির নকশা বিজয়ী অনুযায়ী সংশোধিত ও তার
  QA/Security নতুন লেখা; ভাষার QA/Security বিজয়ী অনুযায়ী
  আবার লেখা।
- Coordinator ৮৭টি route জীবন্ত পথে বসিয়েছেন (পাঠ ১৯, বই
  ২৩, অগ্রগতি ৬, মূল্যায়ন ১৯, ভাষা ২০), প্রতিটি ঠিক
  একবার, নতুন RBAC code ছাড়া; মডিউল নাম
  learning/books/language (ভুয়া নাম নেই), catalog ৪৯-ই
  থাকে। Router ১৩৭৭ → ১৪৬৪।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। অভিভাবকের সন্তান-সংযোগ
  শুধু child-safety যাচাই-করা সংযোগ, বয়স-দাবি child-safety
  store থেকে। পাঠের ভর্তি-প্রবেশ, অগ্রগতির কাঠামো/ভর্তি ও
  মূল্যায়নের কোর্স-প্রবেশ আসল course-catalog store-এ
  (শুধু সক্রিয় ভর্তি); অগ্রগতির শিক্ষক-পরিধি আসল
  শ্রেণি-শিক্ষক সদস্যতায়; পাঁচটিরই audit chain বাঁধা।
- বাঁধা বনাম আটকানো সৎ: বইয়ের entitlement বাঁধা নয় (paid
  প্রবেশ `pending_payment`) ও ফাইল-সরবরাহ সৎ 503; পাঠের
  অনুশীলনী-যাচাই ও মাধ্যম সৎ 503; অগ্রগতির প্রমাণ-যাচাই
  port বাঁধা নয় (নিজে-জানানো সম্পন্ন যাচাই-করা শতাংশ
  বাড়ায় না); ভাষার বিষয়বস্তু/প্রমাণ/speech/SRS সৎ
  আটকানো (প্রকাশ ও শব্দ-খোঁজ 503, ভুয়া অর্থ/পাস নয়)।
  পাঠ/বই পর্যালোচক self-registered অ্যাকাউন্টে বাঁধা হয়নি।
- pg-proof পুনঃগণনা: scope ৮১ → ৮৬ (৮৫ মডিউল scope +
  platform; নতুন books-book-catalog,
  language-language-learning, learning-assessment,
  learning-lesson, learning-progress), migration ১৬৩ → ১৬৮,
  প্রতিটির down আছে (আসল PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১১৮২/১১৮২, OpenAPI ১৪৬৪ operation (৬৬৯ আসল schema, ৭৯৫
  envelope-only), ১২৬৭ path, ৪৯ মডিউল, drift নেই; পুরো
  রিপো ৩৭০২/৩৭০২ পাস, ব্যর্থ ০, typecheck ত্রুটি ০।
  বিস্তারিত `docs/qa/steps-0291-0315-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  বইয়ের entitlement/পেমেন্ট ও ফাইল-সরবরাহ, পাঠের
  অনুশীলনী-যাচাই ও মাধ্যম-সংরক্ষণ, অগ্রগতির প্রমাণ-যাচাই
  port, ভাষার বিষয়বস্তু/প্রমাণ/speech/SRS সরবরাহকারী,
  পাঠ/বই পর্যালোচক staff grant, ধারাবাহিকতা ও সাপ্তাহিক
  লক্ষ্য, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস
  বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৩১৬–৩৪০-এর গোনা প্রমাণ

- দুই স্ট্রিমের সংঘর্ষ মেলানো হয়েছে: অন্য স্ট্রিম সক্রিয়
  থাকায় স্থিতিশীলতা পর্যন্ত অপেক্ষা, তারপর প্রতিটি
  প্রার্থীর পরীক্ষা Coordinator নিজে চালিয়ে গণনা। বিজয়ী
  প্রতি বিষয়ে একটি: অনুশীলন `learning/practice` ২৬/২৬,
  ভুলের খাতা `learning/mistake-notebook` ৩৬/৩৬,
  ধারাবাহিকতা `learning/streak` ৩৬/৩৬ (spec-এর ৩টি +
  নকশা-বাঁধা settings/pauses/শিক্ষক-সারাংশ), AI শিক্ষক
  `ai/ai-teacher` মেরামতসহ ১৫/১৫ (একীভূত route, payload
  দাবি বাদ, অজানা বয়স অপ্রাপ্তবয়স্ক, audit rollback),
  অভিভাবক সংযোগ `safety/guardian-link` ১৬/১৬ (অন্য
  `safety/parent-link` ১৩/১৩ রিপোর বাইরে সংরক্ষিত) —
  মোট ১২৯/১২৯।
- Coordinator ৩৪টি route জীবন্ত পথে বসিয়েছেন (অনুশীলন ৩,
  ভুলের খাতা ৩, ধারাবাহিকতা ৭, AI শিক্ষক ৬, অভিভাবক
  সংযোগ ১৫), প্রতিটি ঠিক একবার, নতুন RBAC code ছাড়া;
  মডিউল নাম learning/ai/safety (ভুয়া নাম নেই), catalog
  ৪৯-ই থাকে। Router ১৪৬৪ → ১৪৯৮।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। অভিভাবকের
  সন্তান-সংযোগ শুধু যাচাই-করা সংযোগ (child-safety verified
  + সক্রিয় guardian-link), বয়স-দাবি child-safety store
  থেকে (অজানা বয়স বানানো নয়)। ভুলের খাতার চেষ্টা আসল
  practice/প্রকাশিত assessment store থেকে, ধারাবাহিকতার
  কার্যকলাপ-যাচাই আসল নথিভুক্ত সারি থেকে; পাঁচটিরই audit
  chain বাঁধা।
- বাঁধা বনাম আটকানো সৎ: অনুশীলনের প্রশ্ন-উৎস বাঁধা নয়
  (সৎ ৫০৩) ও লিখিত মূল্যায়ন `pending_review`; AI provider/
  পাঠ-উৎস/exam-state বাঁধা নয় (সৎ ৫০৩, কখনো canned উত্তর
  AI বলে নয়); অভিভাবক প্রমাণ-port বাঁধা নয় (৫০৩);
  ধারাবাহিকতার profile সময়-অঞ্চল বাঁধা নয় (ঘোষিত
  `Asia/Dhaka` default)। safety_officer self-registered
  অ্যাকাউন্টে বাঁধা হয়নি।
- pg-proof পুনঃগণনা: scope ৮৬ → ৯১ (৯০ মডিউল scope +
  platform; নতুন ai-ai-teacher, learning-mistake-notebook,
  learning-practice, learning-streak, safety-guardian-link),
  migration ১৬৮ → ১৭৩, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১২২১/১২২১, OpenAPI ১৪৯৮ operation (৬৬৯ আসল schema,
  ৮২৯ envelope-only), ১৩০১ path, ৪৯ মডিউল, drift নেই;
  পুরো রিপো ৩৮৩৩/৩৮৩৩ পাস, ব্যর্থ ০, typecheck ত্রুটি ০।
  বিস্তারিত `docs/qa/steps-0316-0340-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  অনুশীলনের প্রশ্ন-উৎস/লিখিত-মূল্যায়ন, AI provider/key ও
  পাঠ-উৎস, অভিভাবক প্রমাণ-port ও safety_officer staff
  grant, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস
  বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৩৪১–৩৬৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: শিক্ষক ড্যাশবোর্ড
  `learning/teacher-dashboard` ২১/২১, ছাত্র ড্যাশবোর্ড
  `learning/student-dashboard` ২৯/২৯, প্রতিষ্ঠান ড্যাশবোর্ড
  `institution/institution-dashboard` ৩৪/৩৪, মোবাইল শেখা
  `learning/mobile-learning` ২৫/২৫, খালি অবস্থা
  `platform/empty-states` ২২/২২ — মোট ১৩১/১৩১, Coordinator
  নিজে চালিয়ে যাচাই। স্থিতিশীলতা যাচাইয়ের পর merge।
- Coordinator ২২টি route জীবন্ত পথে বসিয়েছেন (শিক্ষক ৩,
  ছাত্র ৩, প্রতিষ্ঠান ৪, মোবাইল ১০, খালি অবস্থা ২), প্রতিটি
  ঠিক একবার, নতুন RBAC code ছাড়া; মডিউল নাম
  learning/institution/platform (ভুয়া নাম নেই), catalog
  ৪৯-ই থাকে। Router ১৪৯৮ → ১৫২০।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। অভিভাবকের
  সন্তান-সংযোগ শুধু যাচাই-করা সংযোগ (child-safety verified
  + সক্রিয় guardian-link); ops-এর tenant তথ্য নেই।
  ড্যাশবোর্ডের সব সংখ্যা আসল store-এর নথিভুক্ত সারি থেকে
  (শ্রেণি/বিষয়/course-catalog/streak/ভুলের খাতা/ভাষা/
  প্রকাশিত ফল/ভর্তি), ছোট-দল দমন (k=৫, secondary-সহ) অটল,
  আটকানো অংশে null — বানানো শূন্য নয়; চারটিরই audit chain
  বাঁধা।
- বাঁধা বনাম আটকানো সৎ: শিক্ষকের upcoming/widgets বাঁধা
  নয় (blocked/default); মোবাইলের recorder/device-registry/
  push বাঁধা নয় (pending/৫০৩, client দাবি সম্পন্ন নয়);
  খালি অবস্থার list facts বাঁধা নয় (`listFacts:false`)।
- pg-proof পুনঃগণনা: scope ৯১ → ৯৬ (৯৫ মডিউল scope +
  platform; নতুন institution-institution-dashboard,
  learning-mobile-learning, learning-student-dashboard,
  learning-teacher-dashboard, platform-empty-states),
  migration ১৭৩ → ১৭৮, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১২৫৮/১২৫৮, OpenAPI ১৫২০ operation (৬৬৯ আসল schema,
  ৮৫১ envelope-only), ১৩২২ path, ৪৯ মডিউল, drift নেই;
  পুরো রিপো ৩৯৬৬/৩৯৬৬ পাস, ব্যর্থ ০, typecheck ত্রুটি ০।
  বিস্তারিত `docs/qa/steps-0341-0365-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  শিক্ষকের আসন্ন-কাজ/widget store, মোবাইলের recorder/
  device registry/push ও মাধ্যম variant, খালি অবস্থার
  তালিকা-ভিত্তিক facts, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ।
  কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৩৬৬–৩৯০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: বাংলা ইংরেজি
  `platform/bilingual` ২৭/২৭, অফলাইন খসড়া
  `platform/offline-draft` ৪৩/৪৩, অগ্রগতি প্রতিবেদন
  `learning/progress-report` ৩০/৩০, ডিজিটাল দোকান
  `shop/digital-shop` ২৮/২৮, পণ্য `shop/product-catalog`
  ২১/২১ — মোট ১৪৯/১৪৯, Coordinator নিজে চালিয়ে যাচাই।
  স্থিতিশীলতা যাচাইয়ের পর merge।
- Coordinator ৪৯টি route জীবন্ত পথে বসিয়েছেন (দ্বিভাষিক ২,
  খসড়া ৩, প্রতিবেদন ৩, দোকান ১৮, পণ্য ২৩), প্রতিটি ঠিক
  একবার, নতুন RBAC code ছাড়া; মডিউল নাম
  platform/learning/shop (ভুয়া নাম নেই), catalog ৪৯-ই
  থাকে। Router ১৫২০ → ১৫৬৯।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। অভিভাবকের
  সন্তান-সংযোগ শুধু যাচাই-করা সংযোগ (child-safety verified
  + সক্রিয় guardian-link); ops-এর tenant তথ্য নেই।
  দোকানের পর্যালোচক-নাম প্রতি অনুরোধে আসল tenant grant
  থেকে মানচিত্র করা (tenant.content.moderate /
  tenant.audit.read), নিজে পর্যালোচনা বাতিল; পণ্যের
  product_reviewer self-registered অ্যাকাউন্টে বাঁধা নয়।
  প্রতিবেদনের সব সংখ্যা আসল store-এর নথিভুক্ত সারি থেকে
  (ভর্তি/মার্ক করা মূল্যায়ন/ভুলের খাতা/শ্রেণি), ছোট-দল
  দমন (k=৫) অটল; প্রতিবেদন ও পণ্যের audit chain বাঁধা।
- বাঁধা বনাম আটকানো সৎ: ভাষা-পছন্দের টেকসই সংরক্ষণ বাঁধা
  নয় (`preferenceDurable:false`); খসড়ার এনক্রিপশন-চাবি
  বাঁধা নয় (`encryptionAtRest:false`); দোকানের
  payment/entitlement বাঁধা নয় (অভিপ্রায়
  `pending_payment`, confirm সৎ ৫০৩); প্রতিবেদনের
  PDF/file exporter বাঁধা নয় (রপ্তানি সৎ ৫০৩); পণ্যের
  entitlement/file-delivery বাঁধা নয় (সরবরাহ সৎ ৫০৩)।
- pg-proof পুনঃগণনা: scope ৯৬ → ১০১ (১০০ মডিউল scope +
  platform; নতুন learning-progress-report,
  platform-bilingual, platform-offline-draft,
  shop-digital-shop, shop-product-catalog), migration
  ১৭৮ → ১৮৩, প্রতিটির down আছে (আসল PostgreSQL প্রয়োগ
  প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১২৯৫/১২৯৫, OpenAPI ১৫৬৯ operation (৬৬৯ আসল schema,
  ৯০০ envelope-only), ১৩৬৭ path, ৪৯ মডিউল, drift নেই;
  পুরো রিপো ৪১১৭/৪১১৭ পাস, ব্যর্থ ০, typecheck ত্রুটি ০।
  বিস্তারিত `docs/qa/steps-0366-0390-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  ভাষা-পছন্দের টেকসই সংরক্ষণ, খসড়ার এনক্রিপশন-চাবি,
  দোকানের payment/entitlement ও বিক্রেতা-যাচাই
  সরবরাহকারী, প্রতিবেদনের PDF/file exporter, পণ্যের
  entitlement/file-delivery, ওয়েব/মোবাইল পর্দা, স্থায়ী
  সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০,
  পাইলট ০।

## ধাপ ৩৯১–৪১৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: চেকআউট
  `shop/checkout` ২৭/২৭, অর্ডার `shop/order` ৩২/৩২,
  ফেরত প্রবাহ `shop/refund-flow` ১৬/১৬, ক্রিয়েটর
  প্রোফাইল `creator/creator-profile` ৪৬/৪৬, প্রকাশনা
  `creator/publishing` ৩২/৩২ — মোট ১৫৩/১৫৩, Coordinator
  নিজে চালিয়ে যাচাই। স্থিতিশীলতা যাচাইয়ের পর merge।
- Coordinator ৮৮টি route জীবন্ত পথে বসিয়েছেন (চেকআউট ১৪,
  অর্ডার ২০, ফেরত ১০, প্রোফাইল ১৬, প্রকাশনা ২৮), প্রতিটি
  ঠিক একবার, নতুন RBAC code ছাড়া; মডিউল নাম shop/creator
  (ভুয়া নাম নেই), catalog ৪৯-ই থাকে। Router ১৫৬৯ → ১৬৫৭।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। বয়স-দাবি child-safety
  store থেকে, অভিভাবক-সম্মতি কেবল যাচাই-করা সংযোগে; ops-এর
  tenant তথ্য নেই। অর্ডার তৈরি host-checkout-অভ্যন্তরীণ —
  কোনো ব্যবহারকারী-ভূমিকা checkout/system-এ মানচিত্র নয়,
  ক্রেতা মুখের কথায় পরিশোধ বানাতে পারেন না। ফেরতের
  অনুমতি-নাম প্রতি অনুরোধে আসল tenant grant থেকে
  (tenant.content.moderate / tenant.audit.read), চার-চোখ
  মডিউলেই অটল; publication_reviewer self-registered
  অ্যাকাউন্টে বাঁধা নয়।
- বাঁধা বনাম আটকানো সৎ: চেকআউট catalog আসল product-catalog
  store-এ (নথিভুক্ত মূল্যেই ঝুড়ি/session), চারটির audit
  chain বাঁধা, প্রোফাইলের works প্রকাশিত প্রকাশনায় ও
  সম্পন্ন-অর্ডার গণনা fulfilled অর্ডারে; payment/
  entitlement বাঁধা নয় (session pending_payment, pay সৎ
  ৫০৩, প্রবেশাধিকার নয়), ফেরতের order/provider/ledger
  বাঁধা নয় (অর্ডার store-এ নীতি-সংস্করণ নেই, নীতি বানানো
  হয়নি — আবেদন সৎ ORDER_NOT_REFUNDABLE), প্রোফাইলের
  reviews/verification বাঁধা নয় (reviewSummary null, চিহ্ন
  সৎ ৫০৩), প্রকাশনার entitlement/file-delivery বাঁধা নয়
  (সরবরাহ সৎ ৫০৩, fileRef উত্তরে নয়)।
- pg-proof পুনঃগণনা: scope ১০১ → ১০৬ (১০৫ মডিউল scope +
  platform; নতুন shop-checkout, shop-order, shop-refund-flow,
  creator-creator-profile, creator-publishing), migration
  ১৮৩ → ১৮৮, প্রতিটির down আছে (আসল PostgreSQL প্রয়োগ
  প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১৩৩৩/১৩৩৩, OpenAPI ১৬৫৭ operation (৬৬৯ আসল schema,
  ৯৮৮ envelope-only), ১৪৫০ path, ৪৯ মডিউল, drift নেই;
  পুরো রিপো ৪২৭২/৪২৭২ পাস, ব্যর্থ ০, typecheck ত্রুটি ০।
  বিস্তারিত `docs/qa/steps-0391-0415-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  আসল payment/entitlement সরবরাহকারী (চেকআউট→অর্ডার তখনই
  বাঁধা যাবে), ফেরতের নীতি-বহনকারী অর্ডার উৎস ও
  provider/ledger, রসিদ exporter, রিভিউ store ও যাচাই
  সরবরাহকারী, প্রকাশনার entitlement/file-delivery, ওয়েব/
  মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে চালানো
  হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৪১৬–৪৪০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: আয় খাতা
  `earning/earning-ledger` ৩৩/৩৩, ক্রিয়েটর পেআউট
  `creator/creator-payout` ৪২/৪২, রিভিউ `creator/review`
  ৩০/৩০, ফ্রিল্যান্স কাজ `freelance/freelance-work`
  ৩৬/৩৬, প্রস্তাব `freelance/proposal` ১৯/১৯ — মোট
  ১৬০/১৬০, Coordinator নিজে চালিয়ে যাচাই।
  স্থিতিশীলতা যাচাইয়ের পর merge।
- Coordinator ১০০টি route জীবন্ত পথে বসিয়েছেন (আয় খাতা
  ১৮, পেআউট ২১, রিভিউ ২৪, ফ্রিল্যান্স কাজ ২৪, প্রস্তাব
  ১৩), প্রতিটি ঠিক একবার, নতুন RBAC code ছাড়া; মডিউল
  নাম earning/creator/freelance (ভুয়া নাম নেই), catalog
  ৪৯-ই থাকে। Router ১৬৫৭ → ১৭৫৭। স্থির segment `:id`-এর
  আগে, ফ্রিল্যান্স কাজ + প্রস্তাব marketplace-এর পরে —
  jobs board/employers/my-* literal ছায়ামুক্ত।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; manager-এর
  আসল শিক্ষক-প্রমাণ থাকলে teacher। বয়স-দাবি child-safety
  store থেকে (অজানা বয়স প্রাপ্তবয়স্ক যাচাই নয়); ops-এর
  tenant তথ্য নেই। আয় খাতার internal posting ও ops
  adjustment এবং রিভিউর purchase-refunded সব
  ব্যবহারকারীকে বাতিল করে; `review_moderator`
  self-registered অ্যাকাউন্টে বাঁধা নয়। পেআউটে
  institution_admin/owner নিজ tenant-এ ops (চার-চোখ
  অটল), ফ্রিল্যান্সে owner অন্যের কাজ মডারেশন করেন।
- বাঁধা বনাম আটকানো সৎ: চারটির audit chain বাঁধা,
  প্রস্তাবের jobPort আসল freelance-work store-এ,
  ফ্রিল্যান্সের proposalStats জীবন্ত প্রস্তাব গুনে,
  প্রোফাইলের reviewSummary প্রকাশিত রিভিউ গুনে (না
  থাকলে ০/null); পেআউটের KYC/ledger/provider বাঁধা নয়
  (সৎ ৫০৩, ব্যালান্স null, কখনো paid নয়), রিভিউর
  purchase verification/reputation বাঁধা নয় (সৎ ৫০৩,
  গড় null), ফ্রিল্যান্সের payment verification/escrow/
  completion/consent বাঁধা নয় (সৎ ৫০৩, কাজ খসড়াতেই),
  প্রস্তাবের escrow/reputation/portfolio বাঁধা নয় (গ্রহণ
  সৎ ৫০৩, চুক্তি নয়)।
- pg-proof পুনঃগণনা: scope ১০৬ → ১১১ (১১০ মডিউল scope +
  platform; নতুন earning-earning-ledger,
  creator-creator-payout, creator-review,
  freelance-freelance-work, freelance-proposal), migration
  ১৮৮ → ১৯৩, প্রতিটির down আছে (আসল PostgreSQL প্রয়োগ
  প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১৩৭১/১৩৭১, OpenAPI ১৭৫৭ operation (৬৬৯ আসল schema,
  ১০৮৮ envelope-only), ১৫৩৯ path, ৪৯ মডিউল, drift নেই;
  পুরো রিপো ৪৪৩৪/৪৪৩৪ পাস, ব্যর্থ ০, typecheck ত্রুটি ০।
  বিস্তারিত `docs/qa/steps-0416-0440-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  KYC/পরিচয় যাচাই, পেআউটের খাতা-hold ও লাইসেন্সপ্রাপ্ত
  প্রদানকারী, রিভিউর ক্রয়-যাচাই/reputation ও মডারেটর
  grant, ফ্রিল্যান্সের পরিশোধ-যাচাই/এসক্রো/সমাপ্তি/সম্মতি
  ও প্রাপ্তবয়স্ক যাচাইয়ের উৎস, প্রস্তাবের এসক্রো/
  reputation/portfolio, ওয়েব/মোবাইল পর্দা, স্থায়ী
  সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয়
  ০, পাইলট ০।

## ধাপ ৪৪১–৪৬৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: এসক্রো অবস্থা
  `freelance/escrow-status` ৩০/৩০, বিরোধ
  `freelance/dispute` ৩৬/৩৬, সুনাম সংযোগ
  `reputation/reputation-link` ৩০/৩০, পোর্টফোলিও
  `portfolio/portfolio-items` ২২/২২, ব্যক্তিগত প্রজেক্ট
  `portfolio/personal-project` ২১/২১ — মোট ১৩৯/১৩৯,
  Coordinator নিজে চালিয়ে যাচাই। স্থিতিশীলতা যাচাইয়ের
  পর merge।
- Coordinator ৯৬টি route জীবন্ত পথে বসিয়েছেন (এসক্রো
  ২০, বিরোধ ২০, সুনাম সংযোগ ১৭, পোর্টফোলিও ১৯,
  প্রজেক্ট ২০), প্রতিটি ঠিক একবার, নতুন RBAC code ছাড়া;
  মডিউল নাম freelance/reputation/portfolio (ভুয়া নাম
  নেই), catalog ৪৯-ই থাকে। Router ১৭৫৭ → ১৮৫৩। দুই
  সংঘর্ষ মেলানো: সুনাম ingest জীবন্ত reputation-core
  route-এর সঙ্গে মিলত বলে `reputation/link/events`-এ,
  আর `portfolio-reports` OpenAPI operationId সংঘর্ষে
  `portfolio-item-reports` নামে — জীবন্ত route অক্ষত।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে; ops
  read-all tenant route-এ বাঁধা নয়। কোনো tenant
  ব্যবহারকারী ops/মধ্যস্থতাকারী/সিদ্ধান্তদাতা/সুনাম
  মডারেটর-ingestor/পোর্টফোলিও মডারেটর নন — আসল grant
  না আসা পর্যন্ত ওই পথগুলো বাতিল, টাকা বা সুনাম মুখের
  কথায় সরে না।
- বাঁধা বনাম আটকানো সৎ: সুনাম সংযোগের audit chain ও
  slugPort প্রকাশিত ক্রিয়েটর প্রোফাইলে (ঘটনা না থাকলে
  score null/new), পোর্টফোলিও তৈরিতে কেবল নথিভুক্ত
  ক্রিয়েটর slug (দাবি-করা slug বাতিল, না থাকলে সৎ
  ৪০৯), প্রজেক্ট ভাগে আসল tenant membership যাচাই;
  এসক্রোর contract/provider বাঁধা নয় (তৈরি সৎ ৫০৩,
  কখনো held/paid নয়), বিরোধের contract/escrow/scan
  বাঁধা নয় (খোলা সৎ ৫০৩), সুনাম source verification
  বাঁধা নয়, পোর্টফোলিওর file/verified-work বাঁধা নয়
  (সৎ ৫০৩, badge null), প্রজেক্ট scanner বাঁধা নয়
  (`unverified_no_port`, download বন্ধ)।
- pg-proof পুনঃগণনা: scope ১১১ → ১১৬ (১১৫ মডিউল scope +
  platform; নতুন freelance-escrow-status,
  freelance-dispute, reputation-reputation-link,
  portfolio-portfolio-items, portfolio-personal-project),
  migration ১৯৩ → ১৯৮, প্রতিটির down আছে (আসল PostgreSQL
  প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১৪০৯/১৪০৯, OpenAPI ১৮৫৩ operation (৬৬৯ আসল schema,
  ১১৮৪ envelope-only), ১৬২৭ path, ৪৯ মডিউল, drift নেই;
  পুরো রিপো ৪৫৭৫/৪৫৭৫ পাস, ব্যর্থ ০, typecheck ত্রুটি ০।
  বিস্তারিত `docs/qa/steps-0441-0465-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত pg-proof,
  এসক্রোর চুক্তি উৎস ও লাইসেন্সপ্রাপ্ত provider, বিরোধের
  চুক্তি/escrow/scan, ops/mediator/moderator grant, সুনাম
  উৎস-যাচাই, পোর্টফোলিওর file/verified-work, প্রজেক্ট
  scanner, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই
  পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৪৬৬–৪৯০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: অ্যাফিলিয়েট
  `earning/affiliate` ২০/২০, কুপন `shop/coupon`
  ২৩/২৩, বান্ডল `shop/bundle` ৩৪/৩৪, কমিউনিটি গ্রুপ
  `community/community-group` ৩০/৩০, ফোরাম
  `community/forum` ২৪/২৪ — মোট ১৩১/১৩১, Coordinator
  নিজে চালিয়ে যাচাই। স্থিতিশীলতা যাচাইয়ের পর merge।
- Coordinator ৮৭টি route জীবন্ত পথে বসিয়েছেন
  (অ্যাফিলিয়েট ১৭, কুপন ৯, বান্ডল ২২, কমিউনিটি গ্রুপ
  ১০, ফোরাম ২৯), প্রতিটি ঠিক একবার, নতুন RBAC code
  ছাড়া; মডিউল নাম earning/shop/community (ভুয়া নাম
  নেই), catalog ৪৯-ই থাকে। Router ১৮৫৩ → ১৯৪০।
  সংঘর্ষ মেলানো: কমিউনিটি গ্রুপের spec জীবন্ত community
  groups route-এর সঙ্গে মিলত বলে
  `community/member-groups`-এ — জীবন্ত route অক্ষত।
  বান্ডলের প্রস্তাবিত নতুন অনুমতি code তৈরি হয়নি:
  `shop.audit.read` → বিদ্যমান `tenant.audit.read`,
  `shop.bundle.dispute.resolve` ও
  `shop.bundle.entitlement.moderate` → বিদ্যমান
  `tenant.content.moderate`, প্রতি অনুরোধে আসল grant
  থেকে।
- ভূমিকা tenant membership থেকে প্রতি অনুরোধে;
  মালিক/পরিচালক/কর্মী নিজ tenant-এ বিক্রেতা, বাকিরা
  প্রচারক/ক্রেতা। কোনো tenant ব্যবহারকারী অ্যাফিলিয়েট
  ops, প্ল্যাটফর্ম-বহনকারী কুপনের স্রষ্টা, ফোরাম
  মডারেটর বা কমিউনিটি মডারেটর নন — ওই পথগুলো বাতিল,
  টাকা বা প্রাপ্তবয়স্ক দাবি মুখের কথায় হয় না।
- বাঁধা বনাম আটকানো সৎ: কুপনের audit chain বাঁধা
  (বিক্রেতা কুপনের সারি আসল, fail-closed); অ্যাফিলিয়েটের
  catalog/sale/refund/identity-risk বাঁধা নয় (লিংক
  তৈরি সৎ ৫০৩, আয় গণনা-করা খালি), কুপনের catalog/
  order/ledger বাঁধা নয় (quote/redemption সৎ ৫০৩),
  বান্ডলের catalog/consent/payment/entitlement/refund/
  notify বাঁধা নয় (তৈরি সৎ ৫০৩, তালিকা গণনা-করা
  খালি, প্রবেশাধিকার কখনো নয়), কমিউনিটি গ্রুপ ও
  ফোরামের প্রাপ্তবয়স্ক যাচাই বাঁধা নয়
  (`adultVerified:false`, `ageBand:"unknown"` — গ্রুপ
  সৎ `ADULT_ONLY`, ফোরামে লেখা সৎ `AGE_RESTRICTED`),
  ফোরামের membership/reputation/search বাঁধা নয়।
- pg-proof পুনঃগণনা: scope ১১৬ → ১২১ (১২০ মডিউল
  scope + platform; নতুন earning-affiliate, shop-coupon,
  shop-bundle, community-community-group,
  community-forum), migration ১৯৮ → ২০৩, প্রতিটির down
  আছে (আসল PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১৪৪৭/১৪৪৭, OpenAPI ১৯৪০ operation (৬৬৯ আসল schema,
  ১২৭১ envelope-only), ১৭০৪ path, ৪৯ মডিউল, drift
  নেই; পুরো রিপো ৪৭০৮/৪৭০৮ পাস, ব্যর্থ ০, typecheck
  ত্রুটি ০। বিস্তারিত
  `docs/qa/steps-0466-0490-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত
  pg-proof, অ্যাফিলিয়েটের catalog ও যাচাইকৃত বিক্রি/
  ফেরত উৎস, কুপনের catalog/অর্ডার/ledger, বান্ডলের
  catalog/সম্মতি/পরিশোধ/entitlement/ফেরত, প্রাপ্তবয়স্ক
  যাচাইয়ের উৎস, ফোরামের membership/reputation/search,
  ops/moderator grant, ওয়েব/মোবাইল পর্দা, স্থায়ী
  সংগ্রহ। কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয়
  ০, পাইলট ০।

## ধাপ ৪৯১–৫১৫-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: চ্যাট কোর
  `chat/chat-core` ২২/২২, মডারেশন
  `community/moderation` ২৮/২৮, রিপোর্ট ব্যবস্থা
  `community/report-system` ২৫/২৫, অনুসন্ধান মান
  `search/search-quality` ৩৬/৩৬, প্রতারণা প্রতিরোধ
  `platform/fraud-prevention` ৩২/৩২ — মোট ১৪৩/১৪৩,
  Coordinator নিজে চালিয়ে যাচাই। স্থিতিশীলতা
  যাচাইয়ের পর merge।
- Coordinator ৭৭টি route জীবন্ত পথে বসিয়েছেন (চ্যাট
  ২২, মডারেশন ২১, রিপোর্ট ১৪, অনুসন্ধান মান ১০,
  প্রতারণা ১০), প্রতিটি ঠিক একবার, নতুন RBAC code
  ছাড়া; মডিউল নাম chat/community/search/platform
  (ভুয়া নাম নেই), catalog ৪৯-ই থাকে। Router
  ১৯৪০ → ২০১৭। সংঘর্ষ মেলানো: মডারেশন ও রিপোর্ট
  ব্যবস্থা দুটোই `POST /api/reports` দাবি করে বলে
  মডারেশনের জমা `moderation/reports`-এ — রিপোর্ট
  ব্যবস্থার `reports` পৃষ্ঠ অক্ষত।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে; অজানা বয়স
  প্রাপ্তবয়স্ক প্রমাণ নয়। মডারেটর grant না থাকলে
  বাতিল — কোনো tenant ব্যবহারকারী চ্যাট/মডারেশন
  মডারেটর, রিপোর্ট পর্যালোচক, অনুসন্ধান platform
  admin বা প্রতারণার internal/reviewer নন; অনুসন্ধান
  tenant admin কেবল আসল owner/admin membership থেকে।
- বাঁধা বনাম আটকানো সৎ: প্রতারণা প্রতিরোধের audit
  chain বাঁধা (fail-closed); চ্যাটের context/delivery/
  notification/file বাঁধা নয় (তৈরি সৎ ৫০৩
  `CONTEXT_REQUIRED`, তালিকা গণনা-করা খালি, পৌঁছানো
  কখনো দাবি নয়), মডারেশনের content/effect/
  reputation/notify বাঁধা নয় (জমা সৎ ৫০৩
  `CONTENT_PORT_NOT_CONNECTED`), রিপোর্টের resolver/
  executor/notifier/evidence বাঁধা নয় (জমা সৎ ৫০৩
  `TARGET_UNVERIFIABLE`, আমার অভিযোগ গণনা-করা খালি),
  অনুসন্ধানের source বাঁধা নয় (ফল গণনা-করা খালি,
  পুনঃসূচক সৎ ৫০৩ `NOT_CONNECTED`)।
- pg-proof পুনঃগণনা: scope ১২১ → ১২৬ (১২৫ মডিউল
  scope + platform; নতুন chat-chat-core,
  community-moderation, community-report-system,
  search-search-quality, platform-fraud-prevention),
  migration ২০৩ → ২০৮, প্রতিটির down আছে (আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১৪৮৪/১৪৮৪, OpenAPI ২০১৭ operation (৬৬৯ আসল
  schema, ১৩৪৮ envelope-only), ১৭৭৬ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৪৮৫৩/৪৮৫৩ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০। বিস্তারিত
  `docs/qa/steps-0491-0515-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত
  pg-proof, চ্যাটের প্রসঙ্গ/পৌঁছানো/ফাইল port,
  মডারেশনের বিষয়বস্তু ও কার্যকর ব্যবস্থা, রিপোর্টের
  লক্ষ্য যাচাই ও কার্যকর ব্যবস্থা, অনুসন্ধানের সূচক
  উৎস, moderator/reviewer/internal grant, ওয়েব/
  মোবাইল পর্দা, স্থায়ী সংগ্রহ। কোনোটিই পাস বলে
  চালানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ধাপ ৫১৬–৫৪০-এর গোনা প্রমাণ

- পাঁচ বিষয় সমান্তরাল চক্র, সংঘর্ষ নেই: বিজ্ঞাপন
  কাঠামো `ads/ads-structure` ৩২/৩২, বিশ্লেষণ
  `analytics/analytics-core` ২২/২২, বহু বিক্রেতা
  `shop/multi-vendor` ৪৬/৪৬, সদস্যপদ
  `billing/membership` ৩৪/৩৪, অনলাইন বুকিং
  `booking/online-booking` ২৬/২৬ — মোট ১৬০/১৬০,
  Coordinator নিজে চালিয়ে যাচাই। স্থিতিশীলতা
  যাচাইয়ের পর merge।
- Coordinator ৮৯টি route জীবন্ত পথে বসিয়েছেন
  (বিজ্ঞাপন ১৯, বিশ্লেষণ ৯, বহু বিক্রেতা ২৪, সদস্যপদ
  ২০, অনলাইন বুকিং ১৭), প্রতিটি ঠিক একবার, নতুন
  RBAC code ছাড়া; মডিউল নাম
  ads/analytics/shop/billing/booking (ভুয়া নাম নেই),
  catalog ৪৯-ই থাকে। Router ২০১৭ → ২১০৬। সংঘর্ষ
  মেলানো: জীবন্ত ads পৃষ্ঠে campaigns submit/pause/
  report ও জীবন্ত analytics পৃষ্ঠে POST events আগেই
  থাকায় নতুন পরিবার দুটো `ads-structure` ও
  `analytics-core` পথে — জীবন্ত পৃষ্ঠ অক্ষত।
- ভূমিকা tenant membership থেকে ও বয়সের শ্রেণি
  child-safety store থেকে প্রতি অনুরোধে; অজানা বয়স
  প্রাপ্তবয়স্ক প্রমাণ নয় (বিজ্ঞাপন পরিবেশিত হয় না,
  বুকিং ধরা যায় না)। কর্মী grant না থাকলে বাতিল —
  কোনো tenant ব্যবহারকারী বিজ্ঞাপন পর্যালোচক/platform
  admin, বিশ্লেষণের internal/director/super admin,
  marketplace admin/internal service, সদস্যপদের
  platform admin/billing manager বা বুকিং platform
  admin নন; মুখের কথায় টাকা/প্রাপ্তবয়স্ক/ops দাবি
  হয় না।
- বাঁধা বনাম আটকানো সৎ: বিজ্ঞাপন/বিশ্লেষণ/বহু
  বিক্রেতার audit chain বাঁধা (fail-closed); বিজ্ঞাপনের
  payment/bot সংকেত বাঁধা নয় (অর্থায়ন সৎ ৫০৩
  `PAYMENT_NOT_BOUND`), বিশ্লেষণের ঘটনা-উৎপাদক/scope
  উৎস বাঁধা নয় (গণনা-করা শূন্য/লেখা ঘটনাই), বহু
  বিক্রেতার order/refund/payout বাঁধা নয়
  (অনুমোদনের আগে সব বাতিল, পেআউট সৎ
  `PAYOUT_UNAVAILABLE`), সদস্যপদের payment/refund
  বাঁধা নয় (পরিকল্পনা তালিকা গণনা-করা খালি, অধিকার
  সৎ `none`), বুকিংয়ের payment/refund বাঁধা নয়
  (নিশ্চিতকরণ সৎ ৫০৩ `PAYMENT_PORT_UNBOUND`, ফেরত
  অপেক্ষমাণ)।
- pg-proof পুনঃগণনা: scope ১২৬ → ১৩১ (১৩০ মডিউল
  scope + platform; নতুন ads-ads-structure,
  analytics-analytics-core, shop-multi-vendor,
  billing-membership, booking-online-booking),
  migration ২০৮ → ২১৩, প্রতিটির down আছে (আসল
  PostgreSQL প্রয়োগ প্রমাণিত নয়)।
- গোনা ফল: merge regression আসল HTTP-তে ২/২, syntax
  ১৫২৩/১৫২৩, OpenAPI ২১০৬ operation (৬৬৯ আসল
  schema, ১৪৩৭ envelope-only), ১৮৬১ path, ৪৯
  মডিউল, drift নেই; পুরো রিপো ৫০১৫/৫০১৫ পাস,
  ব্যর্থ ০, typecheck ত্রুটি ০। বিস্তারিত
  `docs/qa/steps-0516-0540-merge-qa.md`।
- আটকানো: আসল PostgreSQL migration/RLS ও জীবন্ত
  pg-proof, বিজ্ঞাপনের অর্থ সংগ্রহ ও bot সংকেত,
  বিশ্লেষণের ঘটনা-উৎপাদক ও scope উৎস, বহু বিক্রেতার
  অর্ডার/ফেরত/পেআউট, সদস্যপদ ও বুকিংয়ের পরিশোধ/
  ফেরত, reviewer/marketplace-admin/billing/internal/
  platform grant, ওয়েব/মোবাইল পর্দা, স্থায়ী সংগ্রহ।
  কোনোটিই পাস বলে চালানো হয়নি। গ্রাহক ০, আয় ০,
  পাইলট ০।

## পরের ধাপ

ধাপ ৫৪১ থেকে সমান্তরাল ৫ বিষয় (২৫ ধাপ): পডকাস্ট
(৫৪১–৫৪৫), অনলাইন ইভেন্ট (৫৪৬–৫৫০), থিম কাঠামো
(৫৫১–৫৫৫), প্লাগইন স্যান্ডবক্স (৫৫৬–৫৬০), SDK
(৫৬১–৫৬৫) — পরস্পর-ছোঁয়াহীন ফাইল, যৌথ ফাইল
Coordinator-এর, প্রতি বিষয়ে Architect → Developer →
QA → Security, সংঘর্ষে থামা, মান আগে।
বাকি ধাপ ৫৪১–১০০০, বাকি ৯২ বিষয়।
