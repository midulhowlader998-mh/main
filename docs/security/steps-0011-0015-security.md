# ধাপ ১১–১৫: সেশন — Security যাচাই প্রতিবেদন

নকশা: `docs/architecture/steps-0011-0015-session-design.md` §৫-এর
আক্রমণ তালিকা। Security নিজে আসল HTTP সার্ভার (`createWiredApp`,
স্মৃতি-সংগ্রহ) বসিয়ে প্রতিটি আক্রমণ চালিয়েছেন; QA প্রতিবেদনের ফল
পড়ে রায় দেওয়া হয়নি। কোড বদলানো হয়নি। গ্রাহক ০, আয় ০, পাইলট ০।

## ১. গোনা ফল

মূল আক্রমণ-চালনা **১০৮৯টি চেষ্টা, ১০৮৯টি আটকানো, ০টি খোলা**।
এর বাইরে প্রান্ত-পরখ আরও ১৬টি: ১৪টি আটকানো, ২টি কুকি-স্বাভাবিকীকরণে
গৃহীত (§৩-এর পর্যবেক্ষণ — টোকেন জানা ছাড়া প্রবেশ নয়), খোলা পথ ০টি।

| আক্রমণ | চেষ্টা | আটকানো | খোলা |
|---|---|---|---|
| কুকির পতাকা (আসল HTTP উত্তর) | ১৭ | ১৭ | ০ |
| চুরি: যন্ত্র-তালিকা থেকে বাতিল | ৭ | ৭ | ০ |
| চুরি: সব-বাতিল (revoke-all) | ৬ | ৬ | ০ |
| চুরি: পাসওয়ার্ড পুনরুদ্ধার | ৯ | ৯ | ০ |
| অন্য ব্যবহারকারীর সেশন আইডি | ৮ | ৮ | ০ |
| সেশন তথ্যে গোপন মান ফাঁস | ১৫ | ১৫ | ০ |
| ঘূর্ণনের পারমাণবিকতা ও পুরোনো টোকেন | ১১ | ১১ | ০ |
| নবায়ন-CSRF ও body-টোকেন | ৭ | ৭ | ০ |
| লগআউট-CSRF ও মৃত-কুকি মোছা | ১১ | ১১ | ০ |
| দ্বৈত কুকি বসানো | ৭ | ৭ | ০ |
| Bearer দিয়ে সেশন টোকেন | ৭ | ৭ | ০ |
| বিশ্বস্ত-যন্ত্র টোকেন দিয়ে একা প্রবেশ | ৬ | ৬ | ০ |
| লক দিয়ে জীবন্ত সেশন মারা | ৬ | ৬ | ০ |
| ভাড়াটে প্রসঙ্গ বাঁধা/আটকে রাখা | ৮ | ৮ | ০ |
| অডিট ঘটনা (গোপন তথ্য ও কারণ) | ১৭ | ১৭ | ০ |
| মৃত সেশন ফেরানো | ১৫ | ১৫ | ০ |
| প্রতিটি অ-public পথে বাতিল টোকেন | ৯২৪ | ৯২৪ | ০ |
| ঐচ্ছিক-অভিনেতা public পথে বাতিল টোকেন | ২ | ২ | ০ |
| ঊর্ধ্বসীমা দিয়ে মালিককে আটকানো | ৬ | ৬ | ০ |
| **মোট** | **১০৮৯** | **১০৮৯** | **০** |

## ২. প্রতিটি আক্রমণের প্রমাণ

- **চুরির তিন পথই মারে:** চুরি যাওয়া টোকেন আগে `/auth/me`-তে ২০০,
  তারপর (ক) যন্ত্র-তালিকা থেকে `DELETE` করলে সেই টোকেনে
  `/auth/me`, নবায়ন ও তালিকা — তিনটিতেই ৪০১, মালিকের সেশন অটল;
  (খ) `revoke-all` (`keepCurrent: true`) অন্য টোকেন মারে, বর্তমান
  বাঁচে, কুকি মোছে না; `keepCurrent: "true"` (string) ব্যর্থ-বন্ধ —
  সবই মরে ও কুকি মোছে; (গ) পুনরুদ্ধার সম্পন্ন হলে দুটি জীবন্ত
  সেশনই ৪০১, সেশন+CSRF+বিশ্বস্ত-যন্ত্র তিন কুকিই মোছার নির্দেশ,
  পুরোনো পাসওয়ার্ড অচল, নতুন পাসওয়ার্ড চলে, পুনরুদ্ধার টোকেন
  দ্বিতীয়বার অচল।
- **কুকির পতাকা আসল উত্তরে:** লগইনের সেশন ও বিশ্বস্ত-যন্ত্র কুকিতে
  HttpOnly, Secure, SameSite=Lax, Path=/, Domain নেই; CSRF কুকিতে
  HttpOnly ছাড়া বাকি সব একই। নবায়নের নতুন কুকিতেও একই পতাকা।
  লগইন ও নবায়নের body-তে কাঁচা টোকেন বা তার SHA-256 হ্যাশ নেই।
- **অন্যের সেশন আইডি:** আক্রমণকারী ভুক্তভোগীর সেশন আইডি বাতিল
  করতে গেলে ব্যর্থ, উত্তর নেই-এমন আইডির সঙ্গে হুবহু এক (অস্তিত্বের
  খোঁজ মেলে না), ভুক্তভোগীর সেশন জীবন্ত থাকে। সেশন আইডি কুকি
  টোকেন হিসেবে বা Bearer হিসেবে প্রবেশ দেয় না। আক্রমণকারীর তালিকায়
  শুধু নিজের সেশন; তার revoke-all ভুক্তভোগীকে ছোঁয় না;
  `x-account-id`/`x-session-id` header উপেক্ষিত।
- **ফাঁস নেই:** `GET /auth/session`, `GET /auth/sessions` ও হিসাব
  রপ্তানিতে কাঁচা টোকেন, হ্যাশ, `tokenHash` ক্ষেত্র বা IP ক্ষেত্র
  নেই। একক সেশনের দৃশ্যে ঠিক ৬টি ক্ষেত্র, তালিকার দৃশ্যে ঠিক
  ৭টি — ভাড়াটে আইডি কোনোটিতেই নেই।
- **ঘূর্ণন পারমাণবিক:** একই টোকেনে সমান্তরাল দুই নবায়নে ঠিক একজন
  ২০০, অন্যজন ৪০১ এবং হারানো উত্তরে কুকি মোছার নির্দেশ ০টি।
  সেশন আইডি, `createdAt` ও `expiresAt` অপরিবর্তিত; পুরোনো টোকেন
  `/auth/me` ও নবায়ন দুটিতেই ৪০১; পুরোনো CSRF মৃত (৪০৩), নতুন
  টোকেন জীবন্ত।
- **মৃত ফেরে না:** `updateSession` স্মৃতি-সংগ্রহ, PostgreSQL
  সংগ্রহ ও service — তিন জায়গাতেই অনুপস্থিত (prototype ও উৎস
  দুটোই মাপা)। বাতিলের আগের পুরোনো অনুলিপি আবার বসানো, একই
  `tokenHash` নতুন আইডিতে বসানো, মৃত সেশনে ঘূর্ণন,
  `setSessionTenant`, activity-ছাপ — সব ব্যর্থ/মিথ্যা; দ্বিতীয়
  বাতিল `already_revoked`; জীবন্ত সেশনের একই আইডি বা একই হ্যাশ
  আবার বসানোও প্রত্যাখ্যাত। PostgreSQL-এ ঘূর্ণন শর্তযুক্ত একক
  UPDATE (`token_hash` মিল + বাতিল নয়) এবং সেশন বসানোয়
  `ON CONFLICT` upsert নেই — এটি SQL-আকারের প্রমাণ, আসল
  PostgreSQL চালানো হয়নি (§৪)।
- **ঊর্ধ্বসীমা মালিককে আটকায় না:** সীমা ৩ রেখে ৬টি লগইনের সবকটিই
  সফল, জীবন্ত সেশন ঠিক ৩টি, সবচেয়ে পুরোনোগুলো ৪০১, নতুনগুলো
  জীবন্ত — সেশন ভরে মালিককে বাইরে রাখা যায় না।
- **লক জীবন্ত সেশন মারে না:** ভুল পাসওয়ার্ডে লক চালু হওয়ার পরও
  আগের জীবন্ত সেশন `/auth/me` ও নবায়নে চলে; নতুন যন্ত্রে সঠিক
  পাসওয়ার্ড ৪২৯ `LOGIN_LOCKED`; বিশ্বস্ত যন্ত্র + সঠিক পাসওয়ার্ড
  ছাড় পায় (নকশা অনুযায়ী) ও পুরোনো বিশ্বস্ত টোকেন ঘূর্ণনে মরে।
- **লগআউট-CSRF বন্ধ, মৃত কুকি সৎভাবে মোছে:** জীবন্ত সেশনে
  cross-site Origin বা same-origin — CSRF ছাড়া দুটোই ৪০৩, সেশন
  জীবন্ত; GET লগআউট কাজ করে না। সঠিক লগআউটে সেশন+CSRF মোছে,
  বিশ্বস্ত কুকি থাকে। মৃত কুকিতে প্রমাণ ছাড়া ৪০১ ও কুকি অটল,
  ভুয়া Origin-এও ৪০১; CSRF প্রমাণ বা same-origin প্রমাণে ২০০
  `{alreadySignedOut: true}` ও কুকি মোছে। কুকি না থাকলেও একই নিয়ম।
- **নবায়ন-CSRF বন্ধ:** CSRF ছাড়া ৪০৩, cross-site Origin + বৈধ
  CSRF-তেও ৪০৩, টোকেন অক্ষত। body-তে টোকেন (কুকি ছাড়া) নবায়ন বা
  প্রবেশ দেয় না; আক্রমণকারীর কুকির সঙ্গে ভুক্তভোগীর টোকেন
  body-তে দিলে আক্রমণকারীর নিজের সেশনই ঘোরে, ভুক্তভোগীরটা অটল।
  GET নবায়ন ঘোরায় না।
- **দ্বৈত কুকি:** ভিন্ন মানের দুটি সেশন কুকি দুই ক্রমেই ৪০১
  (Bearer সঙ্গে থাকলেও), একই মান দুবার বৈধ; ভিন্ন CSRF কুকিতে
  লেখা ৪০৩ ও সেশন জীবন্ত; ভিন্ন বিশ্বস্ত-যন্ত্র কুকিতে লকের ছাড়
  মেলে না (৪২৯)।
- **Bearer:** সেশন টোকেন Bearer হিসেবে `/auth/me`,
  `/auth/session`, তালিকা, নবায়ন, লগআউট — পাঁচটিতেই ৪০১, সেশন
  অক্ষত; কুকি+Bearer থাকলেও লেখায় CSRF লাগে। SSO userinfo-তেও
  সেশন টোকেন Bearer হিসেবে অচল (প্রান্ত-পরখ)।
- **অডিট ঘটনা:** হুক বসিয়ে মাপা — `session_refreshed`,
  `session_revoked` কারণসহ (`device_list`, `logout`, `fixation`,
  `cap_pruned`), `sessions_revoked_all` কারণসহ (`revoke_all`,
  `recovery`, `closure`) ঠিক পৌঁছায়। কোনো ঘটনায় কাঁচা টোকেন,
  হ্যাশ, ইমেইল বা IP নেই; ক্ষেত্র শুধু অনুমোদিত তালিকার।
  ব্যর্থ নবায়ন, অন্যের সেশন বাতিলের ব্যর্থ চেষ্টা ও দ্বৈত বাতিলের
  দ্বিতীয় ডাকে কোনো ঘটনা ওঠে না। হিসাব বন্ধে তিন কুকিই মোছে ও
  টোকেন মরে।
- **প্রতিটি অ-public পথ (§২.৯ নিজে মাপা):** wired router-এ মোট
  **১০০৫টি পথ** — public ৭৫, signature-verified ৮, authenticated
  ৪৯৩, dotted (RBAC) ৪২৯; অ-public **৯২২টির প্রতিটিতে** সত্যিই
  বাতিল করা টোকেনে ৪০১ `UNAUTHENTICATED`, ব্যতিক্রম ০টি। যন্ত্র
  বসানো handler দিয়ে প্রমাণ: authenticated ও dotted handler
  বাতিল টোকেনে একবারও চলেনি। ঐচ্ছিক-অভিনেতা দুই public পৃষ্ঠে
  (community, earning) বাতিল টোকেন বেনামির সমান, ৪০১ নয়,
  অভিনেতাও নয়। signature-verified ব্যতিক্রম ৮টি:
  `POST /api/v1/billing/webhooks/:gateway`,
  `POST /api/v1/payments/webhooks/:provider`,
  `POST /api/v1/files/links/redeem`,
  `POST /api/v1/files/scan-callback`, `POST /api/v1/sso/token`,
  `POST /api/v1/sso/revoke`, `POST /api/v1/sso/introspect`,
  `POST /api/v1/automation/tenants/:tenantId/workflows/:id/webhook`।
  public ৭৫টির তালিকা পরিশিষ্টে।
- **ভাড়াটে প্রসঙ্গ:** অ-সদস্য অন্যের ভাড়াটেতে প্রসঙ্গ বদলাতে
  পারে না (ব্যর্থ, প্রসঙ্গ শূন্য থাকে); সংগ্রহ স্তরে অন্য হিসাবের
  সেশনে `setSessionTenant` দুই দিকেই মিথ্যা। প্রসঙ্গ ঘূর্ণনে টেকে;
  সদস্য নয় এমন বাঁধন পরের অনুরোধেই রেকর্ড থেকে মুছে যায়, অনুরোধ
  প্রসঙ্গহীন চলে, সেশন মরে না — পুরোনো প্রসঙ্গ আটকে থাকে না।
  স্থিরীকরণ-লগইনে পুরোনো সেশন ও তার প্রসঙ্গ একসঙ্গে মরে, নতুন
  সেশন প্রসঙ্গহীন শুরু হয়।
- **বিশ্বস্ত-যন্ত্র একা প্রবেশ দেয় না:** শুধু যন্ত্র কুকিতে
  `/auth/me`, `/auth/session`, তালিকা — ৪০১; যন্ত্র টোকেন সেশন
  কুকি বা Bearer হিসেবেও ৪০১; যন্ত্র টোকেন + ভুল পাসওয়ার্ডে
  প্রবেশ নেই।

প্রান্ত-পরখে আরও আটকানো: query/body-তে টোকেন, অন্য সেশনের CSRF,
CSRF ছাড়া DELETE ও revoke-all, ৫১৩-অক্ষর ও ১,০০,০০০-অক্ষর টোকেন,
URL-এনকোড করা ও হরফ-বদলানো টোকেন, public search-এ পরিচয়-ভান।

## ৩. পর্যবেক্ষণ (খোলা পথ নয়, Architect-এর জানার জন্য)

1. কুকি পার্সার মানের চারপাশের উদ্ধৃতি ও প্রান্তের ফাঁকা জায়গা
   স্বাভাবিক করে (`session.js`-এর `presentedCookie`/`parseCookies`),
   তাই উদ্ধৃতি-মোড়া বা প্রান্তে ফাঁকা-সহ আসল টোকেন গৃহীত হয়।
   টোকেন জানা ছাড়া এটি কোনো প্রবেশ দেয় না — খোলা পথ নয়।
2. নকশা §২.১-এর «৫১২ অক্ষরের বেশি টোকেন সংগ্রহে না গিয়েই
   প্রত্যাখ্যান» ও ধ্রুব-সময় হ্যাশ-মিল নবায়নে আছে, কিন্তু
   `service.ts`-এর `authenticate`-এ নেই — সেখানে যেকোনো দৈর্ঘ্যের
   মান হ্যাশ হয়ে খোঁজে যায়। HTTP স্তরে header-আকারের সীমা খরচ
   বাঁধে এবং প্রবেশের কোনো পথ খোলে না (৫১৩-অক্ষর ও বিশাল টোকেন
   দুটোই প্রত্যাখ্যাত মাপা হয়েছে), তবু নকশার বাঁধনটি service
   স্তরে অসম্পূর্ণ — পরের বিষয়ে মেলানো উচিত।

## ৪. যা যাচাই হয়নি (পাস বলে চালানো নয়, নকশা §৬)

- আসল PostgreSQL-এ migration `0003` প্রয়োগ/ফেরত, পারমাণবিক
  বিবৃতিগুলোর আসল আচরণ ও স্থায়ী সংগ্রহে সেশন/প্রসঙ্গ টেকা —
  পরিবেশ আটকানো; এই প্রতিবেদনের প্রমাণ স্মৃতি-সংগ্রহে আসল HTTP
  ও PostgreSQL-এর ক্ষেত্রে SQL-আকার পর্যন্ত। default wiring
  স্মৃতি-ভিত্তিক বলে restart-এ সেশন হারায়।
- অডিট ঘটনার স্থায়ী সংরক্ষণ: হুক ও ঘটনার আকার প্রমাণিত, কিন্তু
  wiring-এ audit service-এর সঙ্গে বাঁধন বসানো হয়নি — হুক আছে
  বলেই «অডিট হচ্ছে» দাবি করা হচ্ছে না।
- আসল মোবাইল যন্ত্রে কুকি/কীবোর্ড আচরণ ও মোবাইল টোকেন-পরিবহন,
  নতুন যন্ত্রে লগইনের বিজ্ঞপ্তি/step-up (মেইল/push সরবরাহকারী
  আটকানো), বহু-instance-এ ভাগ-করা হার-সীমা গণনা,
  যন্ত্র-তালিকায় IP/অবস্থান — সবই §৬-এর আটকানো তালিকায় অটল।

## ৫. রায়

**Security পাস (কোড-স্তর; প্রান্ত-থেকে-প্রান্ত §৬ অনুযায়ী
আটকানো)।** §৫-এর প্রতিটি আক্রমণ নিজে চালিয়ে মাপা: মূল চালনায়
১০৮৯টি চেষ্টার ১০৮৯টিই আটকানো, খোলা পথ ০টি; প্রান্ত-পরখের
১৬টির মধ্যে খোলা পথ ০টি। §৩-এর দুটি পর্যবেক্ষণ প্রবেশের পথ
খোলে না, তবে দ্বিতীয়টি নকশা §২.১-এর সঙ্গে service স্তরের
অমিল হিসেবে লিখে রাখা হলো। গ্রাহক ০, আয় ০, পাইলট ০।

## পরিশিষ্ট: public পথ ৭৫টি (ব্যতিক্রম তালিকা, §২.৯)

`GET /`, `GET /health`, `GET /health/ready`, `GET /health/modules`,
`POST /api/v1/identity/accounts`, `POST /api/v1/auth/register`,
`POST /api/v1/auth/verify-email`, `POST /api/v1/auth/verify-email/resend`,
`GET /api/v1/identity/handles/:handle`, `GET /api/v1/identity/profiles/:handle`,
`POST /api/v1/auth/login`, `POST /api/v1/auth/login/mfa`,
`GET /api/v1/identity/terms`, `POST /api/v1/auth/recovery`,
`POST /api/v1/auth/recovery/consume`, `GET /api/v1/learning/health`,
`POST /api/v1/learning/certificates/verify`, `GET /api/v1/courses`,
`GET /api/v1/courses/by-slug/:slug`, `POST /api/v1/courses/certificates/verify`,
`GET /api/v1/books`, `GET /api/v1/community/groups`,
`GET /api/v1/community/groups/by-slug/:slug`,
`GET /api/v1/community/groups/:id/posts`,
`GET /api/v1/community/posts/:id/comments`,
`GET /api/v1/community/groups/:id/questions`,
`GET /api/v1/community/questions/:id/answers`,
`GET /api/v1/community/users/:id/reputation`,
`GET /api/v1/site-builder/templates`, `GET /api/v1/site-builder/sites/:id`,
`GET /api/v1/site-builder/sites/:id/content-types`,
`GET /api/v1/site-builder/sites/:id/taxonomies`,
`GET /api/v1/site-builder/sites/:id/taxonomies/:tax/terms`,
`GET /api/v1/site-builder/sites/:id/entries`,
`GET /api/v1/site-builder/entries/:entryId`,
`GET /api/v1/site-builder/sites/:id/pages`,
`GET /api/v1/site-builder/sites/:id/menus`,
`GET /api/v1/site-builder/sites/:id/render/:pageSlug`,
`GET /api/v1/miniapps/store`, `GET /api/v1/miniapps/store/:slug`,
`GET /api/v1/miniapps/scopes`, `GET /api/v1/developer/listings`,
`GET /api/v1/developer/listings/:slug`, `POST /api/v1/search`,
`GET /api/v1/search/suggest`, `GET /api/v1/reputation/profiles/:subjectId`,
`POST /api/v1/reputation/credentials/verify`, `GET /api/v1/shop/shops`,
`GET /api/v1/shop/shops/:id`, `GET /api/v1/shop/products`,
`GET /api/v1/shop/products/:id`, `GET /api/v1/freelance/gigs`,
`GET /api/v1/freelance/gigs/:id`, `GET /api/v1/creator/creators`,
`GET /api/v1/creator/creators/:id`, `GET /api/v1/creator/creators/:id/tiers`,
`GET /api/v1/creator/contents`, `GET /api/v1/creator/contents/:id`,
`GET /api/v1/portfolio/public`, `GET /api/v1/portfolio/public/:slug`,
`GET /api/v1/portfolio/public/:slug/cv`, `GET /api/v1/jobs/board`,
`GET /api/v1/jobs/employers`, `GET /api/v1/jobs/employers/:id`,
`GET /api/v1/booking/offerings`, `GET /api/v1/booking/offerings/:id`,
`GET /api/v1/booking/offerings/:id/slots`, `GET /api/v1/booking/slots/:id`,
`GET /api/v1/ai/status`, `GET /api/v1/earning/listings`,
`GET /api/v1/earning/listings/:slug`,
`GET /api/v1/earning/listings/:id/reviews`, `GET /api/v1/language/health`,
`GET /api/v1/sso/userinfo`, `GET /api/v1/ads/eligible`।
